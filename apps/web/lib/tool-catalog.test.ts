import { describe, expect, it } from "vitest";
import { getAllProviderManifests } from "./manifest";
import { getAllToolSpecs, getToolSpec } from "./tool-catalog";
import { getBudgetCaps } from "./budget";

describe("tool catalog", () => {
  it("covers exactly the provider/tool combinations exposed in the UI manifests", () => {
    const manifestKeys = getAllProviderManifests()
      .flatMap((provider) => provider.tools.map((tool) => `${provider.id}:${tool.id}`))
      .sort();
    const catalogKeys = getAllToolSpecs()
      .map((spec) => `${spec.providerId}:${spec.toolId}`)
      .sort();

    expect(catalogKeys).toEqual(manifestKeys);
  });

  it("fails closed for unknown provider/tool combinations", () => {
    expect(getToolSpec("apify", "leads-scraper")).toBeUndefined();
    expect(getToolSpec("nope", "search_npi")).toBeUndefined();
  });

  it("estimates paid units before dispatch", () => {
    expect(getToolSpec("apify", "google-maps")?.estimateUnits({ maxResults: 50 })).toEqual({ "apify.items": 50 });
    expect(getToolSpec("apify", "serp-leads")?.estimateUnits({ queries: "a\nb", maxPagesPerQuery: 2 })).toEqual({
      "apify.items": 40,
    });
    expect(getToolSpec("moltsets", "search_people")?.estimateUnits({ limit: 25 })).toEqual({
      "moltsets.records": 25,
    });
    expect(getToolSpec("nppes", "search_npi")?.estimateUnits({})).toEqual({});
    expect(getToolSpec("moltsets", "linkedin_to_mobile_phone")?.estimateUnits({})).toEqual({
      "moltsets.phone_tokens": 1,
    });
  });
});

describe("budget caps", () => {
  it("parses caps and allows zero caps", () => {
    expect(getBudgetCaps({ BUDGET_CAPS: '{"apify.items":100,"moltsets.records":0}' } as any)).toEqual({
      "apify.items": 100,
      "moltsets.records": 0,
    });
  });

  it("returns no caps when unset and rejects malformed values", () => {
    expect(getBudgetCaps({} as any)).toEqual({});
    expect(() => getBudgetCaps({ BUDGET_CAPS: "not-json" } as any)).toThrow(/valid JSON/);
    expect(() => getBudgetCaps({ BUDGET_CAPS: '{"apify.items":-1}' } as any)).toThrow(/non-negative/);
  });
});
