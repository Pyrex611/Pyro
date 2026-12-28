import { describe, expect, it, vi } from "vitest";
import {
  buildSuppressionIndex,
  dispatchExport,
  exportLeadRow,
  isExportTarget,
  preflightExport,
} from "./exports";

const lead = (overrides: Record<string, any> = {}) =>
  exportLeadRow({
    id: "11111111-1111-1111-1111-111111111111",
    name: "Glow Aesthetics",
    niche: "MedSpa",
    phone_e164: "+16145550101",
    email: "hello@glow.example.com",
    website: "https://www.glow.example.com",
    domain: "glow.example.com",
    city: "Columbus",
    state: "OH",
    score: 88,
    decision_maker: { name: "Sarah Vance", title: "Medical Director", email: "sarah@glow.example.com" },
    signals: [{ type: "ad_active", value: true }],
    ...overrides,
  });

describe("export preflight and suppression", () => {
  it("recognizes valid export targets", () => {
    expect(isExportTarget("midas")).toBe(true);
    expect(isExportTarget("csv")).toBe(true);
    expect(isExportTarget("ftp")).toBe(false);
  });

  it("normalizes suppression values for matching", () => {
    const index = buildSuppressionIndex([
      { kind: "email", value: "Hello@Glow.example.com" },
      { kind: "domain", value: "https://www.Blocked.com/path" },
      { kind: "phone", value: "(614) 555-0199" },
    ]);
    expect(index.emails.has("hello@glow.example.com")).toBe(true);
    expect(index.domains.has("blocked.com")).toBe(true);
    expect(index.phones.has("+16145550199")).toBe(true);
  });

  it("skips leads matching a suppressed email, domain, or phone on any channel", () => {
    const index = buildSuppressionIndex([
      { kind: "email", value: "blocked@example.com" },
      { kind: "domain", value: "blocked.example.com" },
      { kind: "phone", value: "+16145550199" },
    ]);
    const { allowed, skipped } = preflightExport(
      [
        lead(),
        lead({ id: "22222222-2222-2222-2222-222222222222", domain: "blocked.example.com", email: null, decision_maker: {} }),
        lead({ id: "33333333-3333-3333-3333-333333333333", phone_e164: "+16145550199", email: null, domain: null, decision_maker: {} }),
        lead({ id: "44444444-4444-4444-4444-444444444444", email: "blocked@example.com", domain: null, decision_maker: {} }),
      ],
      index
    );
    expect(allowed).toHaveLength(1);
    expect(allowed[0]?.id).toBe("11111111-1111-1111-1111-111111111111");
    expect(skipped.map((s) => s.reason)).toEqual([
      "domain:blocked.example.com",
      "phone:+16145550199",
      "email:blocked@example.com",
    ]);
  });

  it("also suppresses a lead when its decision-maker email is on the list", () => {
    const index = buildSuppressionIndex([{ kind: "email", value: "sarah@glow.example.com" }]);
    const { allowed, skipped } = preflightExport([lead()], index);
    expect(allowed).toHaveLength(0);
    expect(skipped[0]?.reason).toBe("email:sarah@glow.example.com");
  });
});

describe("export dispatch", () => {
  it("produces a CSV attachment without calling the network", async () => {
    const result = await dispatchExport("csv", [lead()], { exportId: "abcdef12-0000-0000-0000-000000000000" });
    expect(result.ok).toBe(true);
    expect(result.csv).toContain("name,phone,email,website,address,city,state,zip,niche,score,decision_maker");
    expect(result.csv).toContain("Glow Aesthetics");
    expect(result.filename).toMatch(/^pyro_export_abcdef12_/);
  });

  it("posts leads to the Midas endpoint with auth and export id headers", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ accepted: 1 }), { status: 200, headers: { "content-type": "application/json" } })
    );
    const result = await dispatchExport("midas", [lead()], {
      exportId: "export-1",
      midasUrl: "https://midas.example.com/api/leads/import",
      midasToken: "secret-token",
      fetchImpl: fetchMock as any,
    });
    expect(result.ok).toBe(true);
    expect(result.response).toMatchObject({ statusCode: 200, accepted: 1 });
    const [, init] = fetchMock.mock.calls[0] as any[];
    expect(init.headers.authorization).toBe("Bearer secret-token");
    expect(init.headers["x-pyro-export-id"]).toBe("export-1");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ source: "pyro", exportId: "export-1" });
    expect(body.leads[0].decisionMaker.name).toBe("Sarah Vance");
  });

  it("fails closed when the target endpoint is unconfigured or returns an error", async () => {
    const missing = await dispatchExport("midas", [lead()], { exportId: "x" });
    expect(missing.ok).toBe(false);
    expect(missing.error).toMatch(/MIDAS_EXPORT_URL/);

    const failing = await dispatchExport("midas", [lead()], {
      exportId: "x",
      midasUrl: "https://midas.example.com/api/leads/import",
      fetchImpl: (async () => new Response("nope", { status: 503 })) as any,
    });
    expect(failing.ok).toBe(false);
    expect(failing.error).toMatch(/HTTP 503/);
  });
});
