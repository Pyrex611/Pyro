import { describe, expect, it } from "vitest";
import { normalizePhone, normalizeDomain, normalizeAddress, GENERIC_DOMAINS, stableRef } from "./normalize";
import { collectProvidedFields, sourceConfidenceTier } from "./provenance";
import { generateDedupeKey } from "./dedupe";
import { calculateLeadScore } from "./scoring";
import { Budget, BudgetExceeded } from "./budget";
import { extractAutoCustomFields, humanizeFieldKey, mergeDiscoveredDefinitions } from "./field-discovery";
import type { LeadCandidate } from "./types";

describe("normalize", () => {
  it("normalizes phone numbers to E.164", () => {
    expect(normalizePhone("(614) 555-0101")).toBe("+16145550101");
    expect(normalizePhone("1-614-555-0101")).toBe("+16145550101");
    expect(normalizePhone("123")).toBeUndefined();
  });

  it("normalizes domains and strips www", () => {
    expect(normalizeDomain("https://www.Foo.com/a?b")).toBe("foo.com");
    expect(normalizeDomain("nope")).toBeUndefined();
  });

  it("flags known generic domains", () => {
    expect(GENERIC_DOMAINS.has("facebook.com")).toBe(true);
    expect(GENERIC_DOMAINS.has("acme-clinic.com")).toBe(false);
  });

  it("collapses whitespace in addresses", () => {
    expect(normalizeAddress("100  N   High St")).toBe("100 N High St");
    expect(normalizeAddress(undefined)).toBeUndefined();
  });
});

describe("dedupe key generation", () => {
  it("prefers a non-generic website domain over everything else", () => {
    const key = generateDedupeKey({
      name: "Glow Aesthetics",
      website: "https://glowaesthetics.example.com",
      phone: "+16145550101",
    });
    expect(key).toBe("dom:glowaesthetics.example.com");
  });

  it("falls back to phone when there is no usable domain", () => {
    const key = generateDedupeKey({ name: "Columbus Skin Lab", phone: "614-555-0102" });
    expect(key).toBe("ph:+16145550102");
  });

  it("falls back to npi when present and no website/phone", () => {
    const key = generateDedupeKey({ name: "Dr. Jane Doe", npi: "1234567890" });
    expect(key).toBe("npi:1234567890");
  });

  it("is deterministic for identical inputs", () => {
    const lead: Partial<LeadCandidate> = { name: "Buckeye Med Clinic", city: "Columbus", state: "OH", zip: "43215" };
    expect(generateDedupeKey(lead)).toBe(generateDedupeKey({ ...lead }));
  });
});

describe("lead scoring", () => {
  it("penalizes uncontactable, generically-named leads", () => {
    const { score, reasons } = calculateLeadScore({ name: "Unnamed", niche: "med spa", signals: [] });
    expect(score).toBeLessThanOrEqual(10);
    expect(reasons.some((r) => r.includes("Uncontactable"))).toBe(true);
  });

  it("rewards a fully contactable lead with a named decision-maker", () => {
    const { score } = calculateLeadScore({
      name: "Glow Aesthetics",
      niche: "med spa",
      phone: "+16145550101",
      email: "info@glowaesthetics.com",
      website: "https://glowaesthetics.com",
      decisionMaker: { name: "Dr. Sarah Vance", title: "Medical Director", confidence: "HIGH" },
      signals: [{ type: "ad_active", value: true }],
    });
    expect(score).toBeGreaterThan(80);
  });

  it("does not award a decision-maker bonus when the contact is the lead itself", () => {
    const asIndividual = calculateLeadScore({
      name: "Dr. Jane Doe, MD",
      niche: "Dermatology",
      phone: "+16145550101",
      decisionMaker: { name: "Jane Doe", title: "MD / Healthcare Provider", confidence: "MEDIUM" },
      signals: [{ type: "registry_entity_type", value: "individual" }],
    });
    const asClinic = calculateLeadScore({
      name: "Glow Aesthetics",
      niche: "Dermatology",
      phone: "+16145550101",
      decisionMaker: { name: "Jane Doe", title: "Medical Director", confidence: "MEDIUM" },
      signals: [],
    });
    expect(asIndividual.reasons.some((r) => r.includes("decision-maker"))).toBe(false);
    expect(asClinic.reasons.some((r) => r.includes("decision-maker"))).toBe(true);
  });

  it("clamps scores to the 0-100 range", () => {
    const { score } = calculateLeadScore({ name: "", niche: "x", signals: [] });
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(100);
  });
});

describe("field discovery (auto-capture of unmapped raw fields)", () => {
  it("captures every raw field not already covered by an explicit mapping", () => {
    const payload = { name: "Glow Aesthetics", page_likes: 1200, facebook_page_id: "123", adCreativeBody: "Book now!" };
    const mappings = { name: "name" }; // "name" is already consumed structurally
    const { autoFields, discoveredKeys } = extractAutoCustomFields(payload, mappings);

    expect(discoveredKeys.sort()).toEqual(["adCreativeBody", "facebook_page_id", "page_likes"].sort());
    expect(autoFields).toEqual({
      page_likes: 1200,
      facebook_page_id: "123",
      adCreativeBody: "Book now!",
    });
    expect(autoFields.name).toBeUndefined();
  });

  it("drops null and empty values, and oversized structured values, rather than storing junk", () => {
    const payload = {
      empty_string: "",
      null_field: null,
      huge_object_blob: { nested: "x".repeat(5000) }, // oversized object -> dropped (a truncated JSON blob is useless)
      long_text: "y".repeat(2500), // long but plain string -> kept, truncated (ad copy etc. is still useful clipped)
      keeper: "fine",
    };
    const { autoFields, discoveredKeys } = extractAutoCustomFields(payload, {});
    expect(discoveredKeys.sort()).toEqual(["keeper", "long_text"].sort());
    expect(autoFields.keeper).toBe("fine");
    expect(autoFields.long_text).toHaveLength(2001); // 2000 chars + the truncation ellipsis
    expect(autoFields.huge_object_blob).toBeUndefined();
  });

  it("humanizes raw keys into readable labels", () => {
    expect(humanizeFieldKey("adCreativeBody")).toBe("Ad Creative Body");
    expect(humanizeFieldKey("facebook_page_id")).toBe("Facebook Page Id");
    expect(humanizeFieldKey("page-likes")).toBe("Page Likes");
  });

  it("registers newly-seen keys without duplicating already-known ones", () => {
    const existing = [
      { key: "page_likes", label: "Page Likes", autoDiscovered: true, firstSeenAt: "2026-01-01T00:00:00Z", sampleValue: 500 },
    ];
    const discovered = new Map<string, unknown>([
      ["page_likes", 999], // already known - must not duplicate or overwrite the original sample
      ["facebook_page_id", "123"], // new
    ]);
    const merged = mergeDiscoveredDefinitions(existing, discovered);
    expect(merged).toHaveLength(2);
    expect(merged.find((d) => d.key === "page_likes")?.sampleValue).toBe(500);
    expect(merged.find((d) => d.key === "facebook_page_id")).toBeTruthy();
  });

  it("returns the same array reference when nothing new was discovered (cheap no-op check)", () => {
    const existing = [
      { key: "page_likes", label: "Page Likes", autoDiscovered: true, firstSeenAt: "2026-01-01T00:00:00Z", sampleValue: 500 },
    ];
    const merged = mergeDiscoveredDefinitions(existing, new Map([["page_likes", 999]]));
    expect(merged).toBe(existing);
  });
});

describe("budget", () => {
  it("leaves undeclared cost units unlimited by default", () => {
    const b = new Budget({});
    expect(b.remaining("apify.usd")).toBe(Infinity);
    expect(() => b.spend("apify.usd", 1)).not.toThrow();
  });

  it("can be made strict: an undeclared cost unit then has zero allowance", () => {
    const b = new Budget({}, true);
    expect(() => b.spend("apify.usd", 1)).toThrow(BudgetExceeded);
  });

  it("allows spend up to the declared cap and hard-stops past it", () => {
    const b = new Budget({ "apify.usd": 5 });
    b.spend("apify.usd", 5);
    expect(b.remaining("apify.usd")).toBe(0);
    expect(() => b.spend("apify.usd", 0.01)).toThrow(BudgetExceeded);
  });

  it("snapshot reflects cumulative spend per unit", () => {
    const b = new Budget({ "moltsets.tokens": 100 });
    b.spend("moltsets.tokens", 30);
    b.spend("moltsets.tokens", 20);
    expect(b.snapshot()).toEqual({ "moltsets.tokens": 50 });
  });
});

describe("stable refs and provenance", () => {
  it("produces deterministic source refs for identical seeds", () => {
    expect(stableRef("fb_ad", "page-1|ad-2")).toBe(stableRef("fb_ad", "page-1|ad-2"));
    expect(stableRef("fb_ad", "a")).not.toBe(stableRef("fb_ad", "b"));
  });

  it("maps source trust tiers", () => {
    expect(sourceConfidenceTier("nppes:search_npi")).toBe("HIGH");
    expect(sourceConfidenceTier("apify:google-maps")).toBe("MEDIUM");
    expect(sourceConfidenceTier("moltsets:search_people")).toBe("MEDIUM");
    expect(sourceConfidenceTier("mock")).toBe("LOW");
  });

  it("records which fields a candidate actually provided", () => {
    const fields = collectProvidedFields({
      name: "Glow Aesthetics",
      niche: "med spa",
      phone: "+16145550101",
      website: "https://glow.example.com",
      city: "Columbus",
      state: "OH",
      signals: [{ type: "ad_active", value: true }],
      decisionMaker: { name: "Sarah Vance", confidence: "HIGH" },
    });
    expect(fields).toEqual(
      expect.arrayContaining(["name", "niche", "phone", "website", "city", "state", "decision_maker", "signals"])
    );
    expect(fields).not.toContain("email");
    expect(fields).not.toContain("npi");
  });
});
