import { afterEach, describe, expect, it, vi } from "vitest";
import { mapNppesRecord, normalizeNppesInput, searchNppesRegistry } from "./nppes";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("NPPES input validation", () => {
  it("requires at least one location filter", () => {
    expect(() => normalizeNppesInput({ taxonomy_description: "Dermatology" })).toThrow(/location filter/);
  });

  it("normalizes state/zip and clamps the record limit to the CMS ceiling", () => {
    const out = normalizeNppesInput({
      city: " Columbus ",
      state: "oh",
      postal_code: "43215-1234",
      enumeration_type: "NPI-2",
      limit: 5000,
    });
    expect(out).toMatchObject({
      city: "Columbus",
      state: "OH",
      postalCode: "43215",
      enumerationType: "NPI-2",
      limit: 1200,
    });
  });

  it("rejects malformed state, ZIP, and enumeration type", () => {
    expect(() => normalizeNppesInput({ state: "Ohio" })).toThrow(/2-letter/);
    expect(() => normalizeNppesInput({ postal_code: "4321" })).toThrow(/5 digits/);
    expect(() => normalizeNppesInput({ state: "OH", enumeration_type: "NPI-9" as any })).toThrow(/enumeration_type/);
  });
});

describe("NPPES record mapping", () => {
  it("maps an organization with its authorized official as an unverified contact", () => {
    const { raw, candidate } = mapNppesRecord({
      number: 1234567890,
      enumeration_type: "NPI-2",
      basic: {
        organization_name: "GLOW AESTHETICS LLC",
        authorized_official_first_name: "SARAH",
        authorized_official_last_name: "VANCE",
        authorized_official_title_or_position: "MEDICAL DIRECTOR",
        authorized_official_telephone_number: "6145550199",
      },
      addresses: [
        { address_purpose: "MAILING", address_1: "PO BOX 1", city: "DUBLIN", state: "OH", postal_code: "43017" },
        { address_purpose: "LOCATION", address_1: "100 N HIGH ST", city: "COLUMBUS", state: "OH", postal_code: "43215", telephone_number: "614-555-0101" },
      ],
      taxonomies: [{ primary: true, code: "261QD0000X", desc: "Dental Clinic/Center" }],
    });

    expect(raw.sourceRef).toBe("1234567890");
    expect(candidate.name).toBe("Glow Aesthetics Llc");
    expect(candidate.city).toBe("Columbus");
    expect(candidate.phone).toBe("+16145550101");
    expect(candidate.decisionMaker?.name).toBe("Sarah Vance");
    expect(candidate.decisionMaker?.confidence).toBe("LOW");
    expect(candidate.signals).toContainEqual({ type: "registry_entity_type", value: "organization" });
    expect(candidate.signals).toContainEqual({ type: "authorized_official_unverified", value: true });
  });

  it("does not invent a clinic name or credential for an individual NPI", () => {
    const { candidate } = mapNppesRecord({
      number: 9876543210,
      enumeration_type: "NPI-1",
      basic: { first_name: "JANE", last_name: "DOE" },
      addresses: [{ address_purpose: "LOCATION", address_1: "1 MAIN ST", city: "COLUMBUS", state: "OH", postal_code: "43215" }],
      taxonomies: [{ primary: true, code: "207N00000X", desc: "Dermatology" }],
    });

    expect(candidate.name).toBe("Jane Doe");
    expect(candidate.name).not.toContain("MD");
    expect(candidate.decisionMaker?.name).toBe("Jane Doe");
    expect(candidate.decisionMaker?.confidence).toBe("LOW");
    expect(candidate.signals).toContainEqual({ type: "registry_entity_type", value: "individual" });
    expect(candidate.signals).toContainEqual({ type: "individual_npi_seed", value: true });
  });
});

describe("NPPES pagination", () => {
  it("pages until the requested limit or CMS 1,200-record ceiling", async () => {
    const makeOrg = (i: number) => ({
      number: String(1000000000 + i),
      enumeration_type: "NPI-2",
      basic: { organization_name: `CLINIC ${i}` },
      addresses: [],
      taxonomies: [],
    });

    const fetchMock = vi.fn(async (input: any) => {
      const url = new URL(String(input));
      const skip = Number(url.searchParams.get("skip") || 0);
      const limit = Number(url.searchParams.get("limit") || 0);
      const remaining = Math.max(300 - skip, 0);
      const count = Math.min(limit, remaining);
      const body = {
        result_count: 300,
        results: Array.from({ length: count }, (_, idx) => makeOrg(skip + idx)),
      };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const out = await searchNppesRegistry({ state: "OH", enumeration_type: "NPI-2", limit: 250 });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondUrl = new URL(String((fetchMock.mock.calls[1] as any[])[0]));
    expect(secondUrl.searchParams.get("skip")).toBe("200");
    expect(secondUrl.searchParams.get("limit")).toBe("50");
    expect(out.rawRecords).toHaveLength(250);
    expect(out.meta).toMatchObject({ resultCount: 300, returned: 250, hasMore: true, requests: 2 });
  });
});
