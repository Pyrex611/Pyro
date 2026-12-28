import { describe, expect, it } from "vitest";
import {
  apifyToolRunLimits,
  encodeApifyWebhooks,
  mapApifyDatasetItems,
  mapWebsiteCrawlerItems,
} from "./apify";

describe("Apify workflow hooks and mappings", () => {
  it("encodes ad-hoc webhook definitions as base64 JSON", () => {
    const webhooks = [
      {
        eventTypes: ["ACTOR.RUN.SUCCEEDED"],
        requestUrl: "https://glowclinic.com/api/webhooks/apify?token=secret",
        idempotencyKey: "pyro-wf-1-step",
      },
    ];
    const decoded = JSON.parse(Buffer.from(encodeApifyWebhooks(webhooks), "base64").toString("utf8"));
    expect(decoded).toEqual(webhooks);
  });

  it("maps website crawler items without inventing a person", () => {
    const out = mapWebsiteCrawlerItems(
      [
        {
          url: "https://glow.glowclinic.com/contact",
          text: "Call (614) 555-0101 or email hello@glow.glowclinic.com",
        },
      ],
      { url: "https://glow.glowclinic.com", companyName: "Glow Aesthetics" }
    );

    expect(out.candidates).toHaveLength(1);
    expect(out.candidates[0]?.email).toBe("hello@glow.glowclinic.com");
    expect(out.candidates[0]?.decisionMaker).toBeUndefined();
  });

  it("maps website-crawler datasets through the central dispatcher and rejects unknown tools", () => {
    const mapped = mapApifyDatasetItems(
      "website-crawler",
      [{ url: "https://glow.glowclinic.com", text: "contact@glow.glowclinic.com" }],
      { url: "https://glow.glowclinic.com", companyName: "Glow" }
    );
    expect(mapped.candidates[0]?.email).toBe("contact@glow.glowclinic.com");
    expect(() => mapApifyDatasetItems("unknown-tool", [], {})).toThrow(/No Apify dataset mapper/);
  });
});

describe("Apify guard rails", () => {
  it("clamps actor run ceilings per tool", () => {
    expect(apifyToolRunLimits("google-maps", { maxResults: 900 }).maxItems).toBe(500);
    expect(apifyToolRunLimits("website-crawler", { maxCrawlPages: 100 }).maxItems).toBe(20);
    expect(apifyToolRunLimits("serp-leads", { queries: "a\nb", maxPagesPerQuery: 2 }).maxItems).toBe(40);
    expect(apifyToolRunLimits("facebook-ads", {}).maxItems).toBe(20);
  });

  it("keeps raw source refs deterministic across re-parses", () => {
    const item = { title: "Glow Aesthetics", address: "1 Main St", phone: "6145550101" };
    const first = mapApifyDatasetItems("google-maps", [item], { keyword: "med spa" });
    const second = mapApifyDatasetItems("google-maps", [item], { keyword: "med spa" });
    expect(first.rawRecords[0]?.sourceRef).toBe(second.rawRecords[0]?.sourceRef);
    expect(first.rawRecords[0]?.sourceRef).toMatch(/^apify_g_/);
  });
});
