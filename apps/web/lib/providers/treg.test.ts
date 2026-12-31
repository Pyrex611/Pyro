import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function loadTreg() {
  vi.resetModules();
  vi.stubEnv("TREG_TOKEN", "test-token");
  return import("./treg");
}

function jsonResponse(body: unknown, headers: Record<string, string> = {}, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("Treg provider routing", () => {
  it("maps routed Google Maps places into leads with contact channels", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse(
        {
          output: {
            places: [
              {
                name: "Glow Aesthetics",
                website: "glowaesthetics.com",
                phone: "(614) 555-0101",
                address: "123 Main St",
                city: "Columbus",
                state: "OH",
                postal_code: "43215",
                rating: 4.9,
                reviews: 120,
                place_id: "place-1",
              },
              { title: "No Site Clinic", phone: "614-555-0102", place_id: "place-2" },
            ],
          },
          raw: {},
          _treg: { served_by: "dataforseo" },
        },
        { "x-treg-cost-micro": "280", "x-treg-call-id": "call-1" }
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    const { searchTregMapsPlaces } = await loadTreg();

    const res = await searchTregMapsPlaces({ query: "med spa in Columbus, OH" });

    expect(res.candidates).toHaveLength(2);
    const glow = res.candidates[0]!;
    expect(glow.name).toBe("Glow Aesthetics");
    expect(glow.website).toBe("https://glowaesthetics.com");
    expect(glow.phone).toBe("(614) 555-0101");
    expect(glow.city).toBe("Columbus");
    expect(glow.lat).toBeUndefined();
    expect(res.candidates[1]!.signals.some((s) => s.type === "no_website")).toBe(true);
    expect(res.rawRecords[0]!.sourceId).toBe("treg:maps-places");
    expect(res.metadata?.costUsd).toBeCloseTo(0.00028, 8);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://treg.to/call/treg.google.serp.maps");
    expect((init as RequestInit).headers).toMatchObject({
      "X-Treg-Token": "test-token",
      "X-Treg-Route-Max-Cost": "0.05",
    });
  });

  it("finds a verified work email with strict domain matching and a replay-safe key", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse(
        {
          output: { email: "sarah@glowaesthetics.com", verified: true },
          raw: {},
          _treg: { served_by: "hunter", domain_match: true, verification: { verdict: "valid" } },
        },
        { "x-treg-cost-micro": "990" }
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    const { findTregWorkEmail } = await loadTreg();

    const res = await findTregWorkEmail({ domain: "https://www.glowaesthetics.com", fullName: "Dr. Sarah Vance" });

    expect(res.candidates).toHaveLength(1);
    expect(res.candidates[0]!.decisionMaker?.email).toBe("sarah@glowaesthetics.com");
    expect(res.candidates[0]!.decisionMaker?.confidence).toBe("HIGH");
    expect(res.metadata?.emailFound).toBe(true);

    const [, init] = fetchMock.mock.calls[0]!;
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers["X-Treg-Route-Domain-Match"]).toBe("strict");
    expect(headers["Idempotency-Key"]).toContain("glowaesthetics.com");
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      domain: "glowaesthetics.com",
      full_name: "Dr. Sarah Vance",
    });
  });

  it("never exposes an email whose verdict is not valid", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        output: { email: "guess@glowaesthetics.com" },
        raw: {},
        _treg: { verification: { verdict: "invalid" }, domain_match: true },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const { findTregWorkEmail } = await loadTreg();

    const res = await findTregWorkEmail({ domain: "glowaesthetics.com", fullName: "Dr. Sarah Vance" });
    expect(res.candidates[0]!.email).toBeUndefined();
    expect(res.candidates[0]!.decisionMaker?.email).toBeUndefined();
    expect(res.candidates[0]!.decisionMaker?.confidence).toBe("MEDIUM");
    expect(res.candidates[0]!.signals.some((s) => s.type === "unverified_email")).toBe(true);
    expect(res.metadata?.emailFound).toBe(false);
  });

  it("maps an Anymail Finder decision-maker response with a verified email", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse(
        {
          credits_charged: 2,
          decision_maker_category: "ceo",
          email: "satya@microsoft.com",
          email_status: "valid",
          valid_email: "satya@microsoft.com",
          person_full_name: "Satya Nadella",
          person_job_title: "Chairman and CEO",
          person_linkedin_url: "https://www.linkedin.com/in/satyanadella/",
        },
        { "x-treg-cost-micro": "39000" }
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    const { findTregDecisionMakerEmail } = await loadTreg();

    const res = await findTregDecisionMakerEmail({ domain: "microsoft.com" });

    expect(res.candidates[0]!.decisionMaker).toMatchObject({
      name: "Satya Nadella",
      title: "Chairman and CEO",
      email: "satya@microsoft.com",
      confidence: "HIGH",
    });
    expect(res.metadata?.creditsCharged).toBe(2);
    const [url] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/call/anymailfinder.people.decision_makers");
  });

  it("fails fast on a per-call cap refusal without retrying", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse(
        { detail: { error: "route_max_cost", message: "cost exceeds ceiling" } },
        { "x-treg-error": "1" },
        402
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    const { searchTregPeople, TregApiError } = await loadTreg();

    await expect(searchTregPeople({ domain: "example.com", limit: 5 })).rejects.toBeInstanceOf(TregApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries rate-limited calls once the Retry-After window passes", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ detail: { error: "rate_limited", message: "slow down" } }, { "retry-after": "0.01" }, 429)
      )
      .mockResolvedValueOnce(jsonResponse({ output: { people: [] }, raw: {}, _treg: {} }));
    vi.stubGlobal("fetch", fetchMock);
    const { searchTregPeople } = await loadTreg();

    const res = await searchTregPeople({ domain: "example.com", limit: 5 });
    expect(res.candidates).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("Treg live-shape regression coverage", () => {
  it("ignores Google Maps permalinks returned in the website field", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        output: {
          places: [
            {
              name: "Skinfinity Spa",
              website: "https://www.google.com/maps/place/?q=place_id:abc",
              url: "https://www.google.com/maps/place/?q=place_id:abc",
              phone: "+1 380-246-3284",
            },
          ],
        },
        raw: {},
        _treg: {},
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const { searchTregMapsPlaces } = await loadTreg();

    const res = await searchTregMapsPlaces({ query: "med spa in Columbus, OH" });
    expect(res.candidates[0]!.website).toBeUndefined();
    expect(res.candidates[0]!.signals.some((s) => s.type === "no_website")).toBe(true);
  });

  it("unwraps nested company_data rows from LeadOcean", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        output: {
          companies: [
            {
              company_data: {
                company_name: "Mobo Med Spa",
                company_domain: "mobomedspa.com",
                company_web_address: { url: "https://mobomedspa.com" },
                company_primary_address: { city: "Columbus", state: "Ohio", postal_code: "43215" },
                company_industries: [{ name3: "Medical Practices" }],
                company_employees: { number_of_employees: 5 },
                company_social_links: { linkedin: { url: "https://www.linkedin.com/company/mobomedspa" } },
              },
            },
          ],
        },
        raw: {},
        _treg: { served_by: "leadocean.companies.search" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const { searchTregCompanies } = await loadTreg();

    const res = await searchTregCompanies({ query: "med spa", city: "Columbus", state: "Ohio", limit: 1 });
    expect(res.candidates[0]).toMatchObject({
      name: "Mobo Med Spa",
      website: "https://mobomedspa.com",
      city: "Columbus",
      state: "Ohio",
      zip: "43215",
      niche: "Medical Practices",
    });
    expect(res.candidates[0]!.signals).toEqual(
      expect.arrayContaining([
        { type: "company_domain", value: "mobomedspa.com" },
        { type: "company_linkedin", value: "https://www.linkedin.com/company/mobomedspa" },
        { type: "company_size", value: 5 },
      ])
    );
  });
});

describe("off-domain email protection", () => {
  it("rejects a verified-looking email that belongs to another domain", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        output: { email: "hvesha@digitaldesignsdl.com" },
        raw: {},
        _treg: { verification: { verdict: "valid" }, domain_match: false },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const { findTregWorkEmail } = await loadTreg();

    const res = await findTregWorkEmail({ domain: "merionvillagedental.com", fullName: "Harvey Vesha" });
    expect(res.candidates[0]!.email).toBeUndefined();
    expect(res.candidates[0]!.decisionMaker?.email).toBeUndefined();
    expect(res.candidates[0]!.decisionMaker?.confidence).not.toBe("HIGH");
    expect(res.candidates[0]!.signals.some((s) => s.type === "off_domain_email_rejected")).toBe(true);
    expect(res.metadata?.emailFound).toBe(false);
  });

  it("rejects an address whose domain differs even without a domain_match flag", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        output: { email: "someone@othercompany.com", verified: true },
        raw: {},
        _treg: { verification: { verdict: "valid" } },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const { findTregWorkEmail } = await loadTreg();

    const res = await findTregWorkEmail({ domain: "merionvillagedental.com", fullName: "Harvey Vesha" });
    expect(res.candidates[0]!.email).toBeUndefined();
  });
});
