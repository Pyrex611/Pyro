import type { BudgetUnits } from "./budget";

export interface ToolSpec {
  providerId: string;
  toolId: string;
  /** Cost units deducted before a paid provider call. Empty for free tools. */
  estimateUnits(input: Record<string, unknown>): BudgetUnits;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

function serpPages(input: Record<string, unknown>): number {
  const queryCount = Math.max(
    String(input.queries ?? "med spas near Columbus OH")
      .split(/\r?\n/)
      .map((q) => q.trim())
      .filter(Boolean).length,
    1
  );
  const pages = clampInt(input.maxPagesPerQuery, 1, 1, 100);
  return queryCount * pages * 10;
}

const TOOL_SPECS: ToolSpec[] = [
  { providerId: "nppes", toolId: "search_npi", estimateUnits: () => ({}) },

  {
    providerId: "apify",
    toolId: "facebook-ads",
    estimateUnits: (input) => ({ "apify.items": clampInt(input.count, 20, 1, 100) }),
  },
  {
    providerId: "apify",
    toolId: "linkedin-jobs",
    estimateUnits: (input) => ({ "apify.items": clampInt(input.limit, 20, 1, 100) }),
  },
  {
    providerId: "apify",
    toolId: "google-search",
    estimateUnits: (input) => ({ "apify.items": serpPages(input) }),
  },
  {
    providerId: "apify",
    toolId: "google-maps",
    estimateUnits: (input) => ({ "apify.items": clampInt(input.maxResults, 20, 1, 500) }),
  },
  {
    providerId: "apify",
    toolId: "website-crawler",
    estimateUnits: (input) => ({ "apify.items": clampInt(input.maxCrawlPages, 5, 1, 20) }),
  },
  {
    providerId: "apify",
    toolId: "serp-leads",
    estimateUnits: (input) => ({ "apify.items": serpPages(input) }),
  },

  {
    providerId: "moltsets",
    toolId: "search_people",
    estimateUnits: (input) => ({ "moltsets.records": clampInt(input.limit, 20, 1, 100) }),
  },
  {
    providerId: "moltsets",
    toolId: "search_companies",
    estimateUnits: (input) => ({ "moltsets.records": clampInt(input.limit, 10, 1, 25) }),
  },
  {
    providerId: "moltsets",
    toolId: "batch_domains",
    estimateUnits: (input) => ({ "moltsets.records": clampInt(input.limit, 25, 1, 100) }),
  },
  {
    providerId: "moltsets",
    toolId: "linkedin_to_mobile_phone",
    estimateUnits: () => ({ "moltsets.phone_tokens": 1 }),
  },
  ...[
    "linkedin_to_best_email",
    "linkedin_to_business_email",
    "linkedin_to_best_personal_email_usa",
    "reverse_email_lookup",
    "reverse_linkedin_lookup",
    "email_to_linkedin",
    "search_linkedin_profile",
    "search_business_email_by_name",
    "search_business_profile_by_name",
  ].map<ToolSpec>((toolId) => ({
    providerId: "moltsets",
    toolId,
    estimateUnits: () => ({ "moltsets.records": 1 }),
  })),

  {
    providerId: "treg",
    toolId: "maps-places",
    estimateUnits: () => ({ "treg.calls": 1 }),
  },
  {
    providerId: "treg",
    toolId: "companies-search",
    estimateUnits: () => ({ "treg.calls": 1 }),
  },
  {
    providerId: "treg",
    toolId: "people-search",
    estimateUnits: () => ({ "treg.calls": 1 }),
  },
  {
    providerId: "treg",
    toolId: "people-enrich",
    estimateUnits: () => ({ "treg.calls": 1 }),
  },
  {
    providerId: "treg",
    toolId: "email-find",
    estimateUnits: () => ({ "treg.calls": 1 }),
  },
  {
    providerId: "treg",
    toolId: "phone-find",
    estimateUnits: () => ({ "treg.calls": 1 }),
  },
  {
    providerId: "treg",
    toolId: "decision-maker-email",
    estimateUnits: () => ({ "treg.calls": 1 }),
  },

  {
    providerId: "gmaps",
    toolId: "legacy-scrape",
    estimateUnits: () => ({ "gmaps.runs": 1 }),
  },
  { providerId: "mock", toolId: "synthetic-medspa", estimateUnits: () => ({}) },
];

const specMap = new Map(TOOL_SPECS.map((spec) => [`${spec.providerId}:${spec.toolId}`, spec]));

export function getToolSpec(providerId: string, toolId: string): ToolSpec | undefined {
  return specMap.get(`${providerId}:${toolId}`);
}

export function getAllToolSpecs(): ToolSpec[] {
  return TOOL_SPECS;
}
