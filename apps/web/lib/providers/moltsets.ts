import { config } from "@/lib/config";
import { stableRef } from "@pyro/core/normalize";
import type { LeadCandidate, RawRecord } from "@pyro/core";

const MOLTSETS_BASE_URL = "https://api.moltsets.com/api/v1/tools";
const USER_AGENT = "Pyro/1.0 (PyrexxAI Lead Engine; +https://pyrexxai.com)";

export const VALID_SENIORITIES = [
  "Intern",
  "Entry",
  "Senior",
  "Manager",
  "Director",
  "VP",
  "Head",
  "C Suite",
  "Owner",
  "Partner",
] as const;
export type MoltsetsSeniority = typeof VALID_SENIORITIES[number];

export const EXECUTIVE_SENIORITY_PRESET: MoltsetsSeniority[] = [
  "Owner",
  "C Suite",
  "Partner",
  "VP",
  "Head",
  "Director",
];

export const VALID_INDUSTRIES = [
  "Health and Pharmaceuticals",
  "Professional and Business Services",
  "Information Technology",
  "Retail",
  "Consumer Services",
  "Finance and Banking",
  "Marketing & Advertising",
  "Real Estate",
  "Education",
  "Non-Profit and Social Services",
] as const;

export const VALID_EMPLOYEE_RANGES = [
  "1-10",
  "11-20",
  "21-50",
  "51-200",
  "201-500",
  "501-1000",
  "1001-5000",
  "5001+",
] as const;

export interface MoltsetsResponse<T = any> {
  results: T;
  status: "ok" | "not_found";
  metadata?: {
    tokens_used?: number;
    tokens_remaining?: number;
    retry_after?: number;
    fair_use?: {
      records_remaining_5h?: number;
      records_reset_5h?: string;
      records_remaining_1w?: number;
      records_reset_1w?: string;
    };
    phone_tokens_used?: number;
    phone_tokens_remaining?: number;
  };
  error?: {
    code: string;
    message: string;
  };
}

export class MoltsetsApiError extends Error {
  constructor(
    public code: string,
    public status: number,
    public retryAfter?: number,
    message?: string
  ) {
    super(message ?? describeMoltsetsError(code, "Unknown MoltSets error", retryAfter));
    this.name = "MoltsetsApiError";
  }
}

export function describeMoltsetsError(code: string, message: string, retryAfter?: number): string {
  const wait = retryAfter && retryAfter > 0 ? ` Retry after ${Math.ceil(retryAfter)}s.` : "";
  switch (code) {
    case "insufficient_tokens":
      return "MoltSets token balance exhausted. Please top up at app.moltsets.com.";
    case "insufficient_phone_tokens":
      return "MoltSets phone token balance exhausted. Buy phone tokens or skip mobile resolution.";
    case "fair_use_limit_exceeded":
      return `MoltSets fair-use record limit reached for this window.${wait}`;
    case "fair_use_requests_exceeded":
      return `MoltSets request limit reached for this window.${wait}`;
    case "rate_limited":
      return `MoltSets rate limit active for this key.${wait || " Wait before retrying."}`;
    case "search_concurrency_exceeded":
    case "concurrency_exceeded":
      return `MoltSets concurrency limit reached.${wait || " Wait and lower parallelism."}`;
    case "plan_restricted":
      return "MoltSets account plan does not allow this request yet.";
    case "unauthorized":
      return "MoltSets API key is invalid or revoked.";
    default:
      return `MoltSets [${code}]: ${message}${wait}`;
  }
}

function retryDelaySeconds(res: Response, json: unknown): number | undefined {
  const header = Number(res.headers.get("retry-after"));
  const body = Number((json as any)?.metadata?.retry_after);
  const value = Number.isFinite(header) && header > 0 ? header : Number.isFinite(body) && body > 0 ? body : undefined;
  return value;
}

export const MAX_MOLTSETS_ATTEMPTS = 4;

export function isRetryableMoltsetsError(status: number, code: string): boolean {
  if (
    ["insufficient_tokens", "insufficient_phone_tokens", "fair_use_limit_exceeded", "plan_restricted", "unauthorized", "invalid_json"].includes(code)
  ) {
    return false;
  }
  if (["search_concurrency_exceeded", "concurrency_exceeded", "rate_limited", "fair_use_requests_exceeded"].includes(code)) {
    return true;
  }
  return status === 429 || status >= 500;
}

export function computeMoltSetsRetryDelayMs(retryAfterSecs: number | undefined, attempt: number): number {
  const hasHint = Boolean(retryAfterSecs && retryAfterSecs > 0);
  const base = hasHint ? retryAfterSecs! * 1000 : 500 * 2 ** attempt;
  const jitter = hasHint ? 0 : Math.floor(Math.random() * 100);
  return Math.min(Math.max(base + jitter, 250), 30_000);
}

function getMoltsetsMaxConcurrency(): number {
  const raw = Number(process.env.MOLTSETS_MAX_CONCURRENCY);
  if (!Number.isFinite(raw) || raw < 1) return 3;
  return Math.min(Math.trunc(raw), 10);
}

let moltsetsActive = 0;
const moltsetsWaiters: Array<() => void> = [];

async function withMoltsetsSlot<T>(fn: () => Promise<T>): Promise<T> {
  while (moltsetsActive >= getMoltsetsMaxConcurrency()) {
    await new Promise<void>((resolve) => moltsetsWaiters.push(resolve));
  }
  moltsetsActive++;
  try {
    return await fn();
  } finally {
    moltsetsActive--;
    const next = moltsetsWaiters.shift();
    if (next) next();
  }
}

export async function callMoltsetsTool<T = any>(
  toolName: string,
  payload: Record<string, any> = {}
): Promise<MoltsetsResponse<T>> {
  if (!config.moltsetsApiKey) {
    throw new Error("MOLTSETS_API_KEY is missing. Please add it to your environment variables.");
  }

  const url = `${MOLTSETS_BASE_URL}/${toolName}`;
  let lastError: Error | undefined;

  for (let attempt = 0; attempt < MAX_MOLTSETS_ATTEMPTS; attempt++) {
    let res: Response;
    try {
      res = await withMoltsetsSlot(() =>
        fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.moltsetsApiKey}`,
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(30_000),
        })
      );
    } catch (err: any) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") {
        throw new Error(`MoltSets ${toolName} request timed out after 30s.`);
      }
      throw err;
    }

    const json: MoltsetsResponse<T> = await res.json().catch(() => ({
      results: {} as T,
      status: "not_found",
      error: { code: "invalid_json", message: `HTTP ${res.status}: Failed to parse JSON response` },
    }));

    if (res.ok && !json.error) return json;

    const errCode = json.error?.code || `http_${res.status}`;
    const errMsg = json.error?.message || "Unknown MoltSets error";
    const retryAfter = retryDelaySeconds(res, json);
    const error = new MoltsetsApiError(
      errCode,
      res.status,
      retryAfter,
      describeMoltsetsError(errCode, errMsg, retryAfter)
    );
    lastError = error;

    if (attempt < MAX_MOLTSETS_ATTEMPTS - 1 && isRetryableMoltsetsError(res.status, errCode)) {
      const waitMs = computeMoltSetsRetryDelayMs(retryAfter, attempt);
      console.warn(
        `[MOLTSETS] ${toolName} ${errCode} (attempt ${attempt + 1}/${MAX_MOLTSETS_ATTEMPTS}); retrying in ${waitMs}ms.`
      );
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    throw error;
  }

  throw lastError ?? new Error(`MoltSets ${toolName} failed.`);
}

function toCleanArray(val: unknown): string[] | undefined {
  if (!val) return undefined;
  if (Array.isArray(val)) {
    const cleaned = val.map((s) => String(s).trim()).filter(Boolean);
    return cleaned.length ? cleaned : undefined;
  }
  if (typeof val === "string") {
    const cleaned = val
      .split(/[\n,]/)
      .map((s) => s.trim().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, ""))
      .filter(Boolean);
    return cleaned.length ? cleaned : undefined;
  }
  return undefined;
}

// ============================================================================
// 1. MULTI-PAGE & COMPANY-BALANCED PEOPLE SEARCH (search_people)
// ============================================================================
export interface MoltsetsPeopleInput {
  query?: string;
  title?: string | string[];
  company?: string | string[];
  company_domain?: string | string[];
  country?: string | string[];
  state?: string | string[];
  city?: string | string[];
  seniority?: string | string[];
  industry?: string | string[];
  employee_range?: string | string[];
  exclude_company_domain?: string[];
  limit?: number; // Total target leads (e.g. 20, 50, 100)
  maxPerCompany?: number; // Limit contacts per company (e.g. 1, 2, 3)
}

export async function searchMoltsetsPeople(input: MoltsetsPeopleInput): Promise<{
  rawRecords: RawRecord[];
  candidates: LeadCandidate[];
  metadata?: any;
}> {
  const domains = toCleanArray(input.company_domain);
  const titles = toCleanArray(input.title);
  const countries = toCleanArray(input.country) || ["United States"];
  const states = toCleanArray(input.state);
  const cities = toCleanArray(input.city);

  let seniorities: string[] | undefined = toCleanArray(input.seniority);
  if (seniorities) {
    seniorities = seniorities.filter((s) => VALID_SENIORITIES.includes(s as MoltsetsSeniority));
  } else {
    seniorities = [...EXECUTIVE_SENIORITY_PRESET];
  }

  const targetCount = Math.min(Math.max(Number(input.limit || 20), 1), 100);
  const maxPerCompany = Math.max(Number(input.maxPerCompany || 2), 1);

  const rawRecords: RawRecord[] = [];
  const candidates: LeadCandidate[] = [];
  const companyCounts: Record<string, number> = {};

  let currentOffset = 0;
  let totalAvailable = Infinity;
  let iterations = 0;
  let lastMetadata: any = null;

  console.log(`[MOLTSETS] Starting search: Target=${targetCount} leads, MaxPerCompany=${maxPerCompany}`);

  // Automated pagination loop with inter-company quota protection
  while (candidates.length < targetCount && currentOffset < totalAvailable && iterations < 5) {
    iterations++;
    const pageSize = Math.min(25, (targetCount - candidates.length) * 2); // Fetch in chunks up to 25

    const payload: Record<string, any> = {
      limit: Math.max(pageSize, 10),
      offset: currentOffset,
      country: countries,
      seniority: seniorities.length ? seniorities : undefined,
    };

    if (input.query) payload.query = input.query;
    if (titles) payload.title = titles.length === 1 ? titles[0] : titles;
    if (domains) payload.company_domain = domains.slice(0, 100);
    if (states) payload.state = states.length === 1 ? states[0] : states;
    if (cities) payload.city = cities.length === 1 ? cities[0] : cities;
    if (input.industry) payload.industry = input.industry;
    if (input.employee_range) payload.employee_range = input.employee_range;
    if (input.exclude_company_domain?.length) payload.exclude_company_domain = input.exclude_company_domain.slice(0, 100);

    const response = await callMoltsetsTool<any>("search_people", payload);
    lastMetadata = response.metadata;

    if (response.status === "not_found" || !response.results?.results?.length) {
      console.log(`[MOLTSETS] No further records found at offset ${currentOffset}.`);
      break;
    }

    totalAvailable = response.results.total || totalAvailable;
    const batchPeople: any[] = response.results.results;

    for (const p of batchPeople) {
      if (candidates.length >= targetCount) break;

      const company = p.company || {};
      const companyKey = (company.domain || company.name || p.full_name || "unknown").toLowerCase().trim();

      // Enforce Max Contacts Per Company Quota Guard
      const currentCompanyCount = companyCounts[companyKey] || 0;
      if (maxPerCompany < 99 && currentCompanyCount >= maxPerCompany) {
        // Skip over-represented company to guarantee practice diversity
        continue;
      }
      companyCounts[companyKey] = currentCompanyCount + 1;

      const raw: RawRecord = {
        sourceId: "moltsets",
        sourceRef: String(p._id || p.linkedin_url || stableRef("ms_p", JSON.stringify(p).slice(0, 1000))),
        payload: p,
      };

      const riskScore = p.business_email_risk_score;
      const isDeliverable = riskScore === "A" || riskScore === "B";

      const candidate: LeadCandidate = {
        name: company.name || `${p.full_name}'s Medical Practice`,
        niche: p.current_industry || "Healthcare",
        website: company.website_url || (company.domain ? `https://${company.domain}` : undefined),
        city: p.city || undefined,
        state: p.state || undefined,
        email: isDeliverable ? p.business_email : undefined,
        decisionMaker: {
          name: p.full_name || `${p.first_name || ""} ${p.last_name || ""}`.trim(),
          title: p.title || "Decision Maker",
          email: isDeliverable ? p.business_email : undefined,
          confidence: isDeliverable ? "HIGH" : "MEDIUM",
        },
        signals: [
          ...(p.linkedin_url ? [{ type: "linkedin_url", value: p.linkedin_url }] : []),
          ...(riskScore ? [{ type: "email_risk_score", value: riskScore }] : []),
          ...(p.seniority ? [{ type: "seniority", value: p.seniority }] : []),
          ...(company.size ? [{ type: "company_size", value: company.size }] : []),
          ...(company.domain ? [{ type: "company_domain", value: company.domain }] : []),
        ],
      };

      rawRecords.push(raw);
      candidates.push(candidate);
    }

    currentOffset += batchPeople.length;
    if (batchPeople.length < 10) break; // End of index
  }

  console.log(`[MOLTSETS] Completed! Harvested ${candidates.length} unique candidates across ${Object.keys(companyCounts).length} distinct practices.`);
  return { rawRecords, candidates, metadata: lastMetadata };
}

// ============================================================================
// 2. BATCH DOMAIN DECISION-MAKER FINDER
// ============================================================================
export async function findDecisionMakersForDomains(
  domains: string[],
  options: { title?: string; limit?: number; maxPerCompany?: number; excludedDomains?: string[] } = {}
) {
  return searchMoltsetsPeople({
    company_domain: domains.slice(0, 100),
    seniority: [...EXECUTIVE_SENIORITY_PRESET],
    title: options.title,
    limit: options.limit || 25,
    maxPerCompany: options.maxPerCompany || 2,
    exclude_company_domain: options.excludedDomains,
  });
}

// ============================================================================
// 3. COMPANY SEARCH (search_companies)
// ============================================================================
export async function searchMoltsetsCompanies(input: {
  query?: string;
  industry?: string;
  country?: string[];
  limit?: number;
  offset?: number;
}) {
  const payload = {
    query: input.query || "med spa",
    industry: input.industry || undefined,
    country: input.country || ["United States"],
    limit: Math.min(Math.max(Number(input.limit || 10), 1), 25),
    offset: Number(input.offset || 0),
  };

  const response = await callMoltsetsTool<any>("search_companies", payload);

  if (response.status === "not_found" || !response.results?.results) {
    return { rawRecords: [], candidates: [], metadata: response.metadata };
  }

  const companies: any[] = response.results.results || [];
  const rawRecords: RawRecord[] = [];
  const candidates: LeadCandidate[] = [];

  for (const c of companies) {
    const raw: RawRecord = {
      sourceId: "moltsets",
      sourceRef: String(c._id || c.domain || stableRef("ms_c", JSON.stringify(c).slice(0, 1000))),
      payload: c,
    };

    const candidate: LeadCandidate = {
      name: c.name || "Unnamed Clinic",
      niche: c.industry || input.query || "Healthcare",
      website: c.website_url || (c.domain ? `https://${c.domain}` : undefined),
      city: c.city || undefined,
      state: c.state || undefined,
      signals: [
        ...(c.size ? [{ type: "company_size", value: c.size }] : []),
        ...(c.linkedin_url ? [{ type: "company_linkedin", value: c.linkedin_url }] : []),
      ],
    };

    rawRecords.push(raw);
    candidates.push(candidate);
  }

  return { rawRecords, candidates, metadata: response.metadata };
}

// ============================================================================
// 4. LINKEDIN TOOLS (Email, Personal Email, Mobile)
// ============================================================================
export async function moltsetsLinkedinToBestEmail(linkedinUrl: string) {
  const normalizedUrl = linkedinUrl.startsWith("http") ? linkedinUrl : `https://${linkedinUrl}`;
  const response = await callMoltsetsTool<any>("linkedin_to_best_email", { linkedin_url: normalizedUrl });

  if (response.status === "not_found" || !response.results?.email) {
    return { rawRecords: [], candidates: [], metadata: response.metadata };
  }

  const r = response.results;
  const isDeliverable = r.risk_score === "A" || r.risk_score === "B";

  const raw: RawRecord = {
    sourceId: "moltsets",
    sourceRef: `li_best_${Buffer.from(normalizedUrl).toString("base64").substring(0, 16)}`,
    payload: { linkedin_url: normalizedUrl, ...r },
  };

  const candidate: LeadCandidate = {
    name: "Enriched Professional",
    niche: "Enrichment",
    email: isDeliverable ? r.email : undefined,
    decisionMaker: {
      email: isDeliverable ? r.email : undefined,
      confidence: isDeliverable ? "HIGH" : "MEDIUM",
    },
    signals: [
      { type: "linkedin_url", value: normalizedUrl },
      { type: "best_email", value: r.email },
      ...(r.risk_score ? [{ type: "email_risk_score", value: r.risk_score }] : []),
      ...(r.type ? [{ type: "email_type", value: r.type }] : []),
    ],
  };

  return { rawRecords: [raw], candidates: [candidate], metadata: response.metadata };
}

export async function moltsetsLinkedinToMobilePhone(linkedinUrl: string) {
  const normalizedUrl = linkedinUrl.startsWith("http") ? linkedinUrl : `https://${linkedinUrl}`;
  const response = await callMoltsetsTool<any>("linkedin_to_mobile_phone", { linkedin_url: normalizedUrl });

  // Real response field is `mobile_phone` (confirmed against developer.moltsets.com docs) -
  // this previously checked `r.phone`, which never exists, so every actual hit was silently
  // reported as not_found.
  if (response.status === "not_found" || !response.results?.mobile_phone) {
    return { rawRecords: [], candidates: [], metadata: response.metadata };
  }

  const r = response.results;
  const raw: RawRecord = {
    sourceId: "moltsets",
    sourceRef: `li_mob_${Buffer.from(normalizedUrl).toString("base64").substring(0, 16)}`,
    payload: { linkedin_url: normalizedUrl, ...r },
  };

  const candidate: LeadCandidate = {
    name: "Enriched Mobile Contact",
    niche: "Enrichment",
    phone: r.mobile_phone,
    decisionMaker: {
      phone: r.mobile_phone,
      confidence: "HIGH",
    },
    signals: [
      { type: "linkedin_url", value: normalizedUrl },
      { type: "carrier_verified_mobile", value: r.mobile_phone },
      ...(r.last_validated_at ? [{ type: "phone_last_validated_at", value: r.last_validated_at }] : []),
    ],
  };

  return { rawRecords: [raw], candidates: [candidate], metadata: response.metadata };
}

// ============================================================================
// 5. REVERSE LOOKUPS — resolve a bare email or LinkedIn URL into a full profile.
// This is the "NPPES decision-maker -> full profile" and "SERP contact email ->
// full profile" chain: NPPES and the SERP scraper can hand you a name+phone or
// a bare email with no company context; these close that gap.
// ============================================================================
function personCandidateFromProfile(
  r: any,
  linkedinUrl: string | undefined,
  sourceRefSeed: string
): { rawRecord: RawRecord; candidate: LeadCandidate } {
  const fullName = r.full_name || [r.first_name, r.last_name].filter(Boolean).join(" ") || undefined;
  const company = r.company || {};
  const isDeliverable = r.business_email_risk_score ? ["A", "B"].includes(r.business_email_risk_score) : Boolean(r.business_email);

  const rawRecord: RawRecord = {
    sourceId: "moltsets",
    sourceRef: `rev_${Buffer.from(sourceRefSeed).toString("base64").substring(0, 16)}`,
    payload: { linkedin_url: linkedinUrl, ...r },
  };

  const candidate: LeadCandidate = {
    name: company.name || (fullName ? `${fullName}'s Company` : "Enriched Contact"),
    niche: company.industry || company.linkedin_industry || "Enrichment",
    website: company.website_url || (company.domain ? `https://${company.domain}` : undefined),
    city: r.city || company.city || undefined,
    state: r.state || company.state || undefined,
    email: isDeliverable ? r.business_email : undefined,
    decisionMaker: {
      name: fullName,
      title: r.title || r.position_summary || "Decision Maker",
      email: isDeliverable ? r.business_email : undefined,
      phone: r.phone || undefined,
      confidence: isDeliverable ? "HIGH" : "MEDIUM",
    },
    signals: [
      ...(linkedinUrl ? [{ type: "linkedin_url", value: linkedinUrl }] : []),
      ...(r.seniority ? [{ type: "seniority", value: r.seniority }] : []),
      ...(r.business_email_risk_score ? [{ type: "email_risk_score", value: r.business_email_risk_score }] : []),
      ...(r.personal_email ? [{ type: "personal_email", value: r.personal_email }] : []),
      ...(company.domain ? [{ type: "company_domain", value: company.domain }] : []),
      ...(company.employee_range ? [{ type: "company_size", value: company.employee_range }] : []),
      ...(company.revenue_range ? [{ type: "company_revenue_range", value: company.revenue_range }] : []),
    ],
  };

  return { rawRecord, candidate };
}

/** Resolves a bare email (e.g. from a SERP scrape or a website crawl) into a full business profile. */
export async function moltsetsReverseEmailLookup(email: string) {
  const response = await callMoltsetsTool<any>("reverse_email_lookup", { email });
  if (response.status === "not_found" || !response.results) {
    return { rawRecords: [], candidates: [], metadata: response.metadata };
  }
  const { rawRecord, candidate } = personCandidateFromProfile(response.results, response.results.linkedin_url, email);
  return { rawRecords: [rawRecord], candidates: [candidate], metadata: response.metadata };
}

/**
 * Resolves a LinkedIn URL into MoltSets' most complete profile: name, title,
 * seniority, business + personal email, and full company firmographics
 * (industry, NAICS/SIC codes, headcount, revenue) in one call. Richer than
 * linkedin_to_best_email, which only returns an email.
 */
export async function moltsetsReverseLinkedinLookup(linkedinUrl: string, includeExperience = false) {
  const normalizedUrl = linkedinUrl.startsWith("http") ? linkedinUrl : `https://${linkedinUrl}`;
  const response = await callMoltsetsTool<any>("reverse_linkedin_lookup", {
    linkedin_url: normalizedUrl,
    ...(includeExperience ? { include_experience: true } : {}),
  });
  if (response.status === "not_found" || !response.results) {
    return { rawRecords: [], candidates: [], metadata: response.metadata };
  }
  const { rawRecord, candidate } = personCandidateFromProfile(response.results, normalizedUrl, normalizedUrl);
  return { rawRecords: [rawRecord], candidates: [candidate], metadata: response.metadata };
}

// ============================================================================
// 6. NAME + COMPANY DOMAIN FINDERS — the NPPES chain: NPPES gives you a
// decision-maker's name but only sometimes an organization, never a domain.
// These need a domain to work; pair with a company lookup (or the clinic's
// known website) when NPPES itself doesn't supply one.
// ============================================================================
export interface MoltsetsNameAndCompanyInput {
  fullName?: string;
  firstName?: string;
  lastName?: string;
  companyDomain: string;
}

/** Finds a person's LinkedIn URL from their name + employer domain, without spending a full enrichment call. */
export async function moltsetsSearchLinkedinProfile(input: MoltsetsNameAndCompanyInput) {
  const payload: Record<string, any> = { company_domain: input.companyDomain };
  if (input.fullName) payload.full_name = input.fullName;
  if (input.firstName) payload.first_name = input.firstName;
  if (input.lastName) payload.last_name = input.lastName;

  const response = await callMoltsetsTool<any>("search_linkedin_profile", payload);
  if (response.status === "not_found" || !response.results?.linkedin_url) {
    return { rawRecords: [], candidates: [], metadata: response.metadata };
  }

  const r = response.results;
  const raw: RawRecord = {
    sourceId: "moltsets",
    sourceRef: `li_search_${Buffer.from(r.linkedin_url).toString("base64").substring(0, 16)}`,
    payload: r,
  };
  const candidate: LeadCandidate = {
    name: `${input.fullName || [input.firstName, input.lastName].filter(Boolean).join(" ")}'s Company`,
    niche: "Enrichment",
    website: `https://${input.companyDomain}`,
    decisionMaker: {
      name: input.fullName || [input.firstName, input.lastName].filter(Boolean).join(" "),
      title: r.title || "Decision Maker",
      confidence: "MEDIUM",
    },
    signals: [{ type: "linkedin_url", value: r.linkedin_url }, { type: "company_domain", value: input.companyDomain }],
  };
  return { rawRecords: [raw], candidates: [candidate], metadata: response.metadata };
}

/** Finds a person's work email from their name + employer domain in one call (no LinkedIn URL needed upfront). */
export async function moltsetsSearchBusinessEmailByName(input: MoltsetsNameAndCompanyInput) {
  const payload: Record<string, any> = { company_domain: input.companyDomain };
  if (input.fullName) payload.full_name = input.fullName;
  if (input.firstName) payload.first_name = input.firstName;
  if (input.lastName) payload.last_name = input.lastName;

  const response = await callMoltsetsTool<any>("search_business_email_by_name", payload);
  if (response.status === "not_found" || !response.results?.email) {
    return { rawRecords: [], candidates: [], metadata: response.metadata };
  }

  const r = response.results;
  const isDeliverable = r.risk_score === "A" || r.risk_score === "B";
  const personName = input.fullName || [input.firstName, input.lastName].filter(Boolean).join(" ");
  const raw: RawRecord = {
    sourceId: "moltsets",
    sourceRef: `biz_email_${Buffer.from(input.companyDomain + personName).toString("base64").substring(0, 16)}`,
    payload: r,
  };
  const candidate: LeadCandidate = {
    name: `${personName}'s Company`,
    niche: "Enrichment",
    website: `https://${input.companyDomain}`,
    email: isDeliverable ? r.email : undefined,
    decisionMaker: {
      name: personName,
      title: "Decision Maker",
      email: isDeliverable ? r.email : undefined,
      confidence: isDeliverable ? "HIGH" : "MEDIUM",
    },
    signals: [
      ...(r.linkedin_url ? [{ type: "linkedin_url", value: r.linkedin_url }] : []),
      ...(r.risk_score ? [{ type: "email_risk_score", value: r.risk_score }] : []),
      { type: "company_domain", value: input.companyDomain },
    ],
  };
  return { rawRecords: [raw], candidates: [candidate], metadata: response.metadata };
}

/** Finds a person's full business profile (title, firmographics, emails) from their name + employer domain. */
export async function moltsetsSearchBusinessProfileByName(input: MoltsetsNameAndCompanyInput, includeExperience = false) {
  const payload: Record<string, any> = { company_domain: input.companyDomain };
  if (input.fullName) payload.full_name = input.fullName;
  if (input.firstName) payload.first_name = input.firstName;
  if (input.lastName) payload.last_name = input.lastName;
  if (includeExperience) payload.include_experience = true;

  const response = await callMoltsetsTool<any>("search_business_profile_by_name", payload);
  if (response.status === "not_found" || !response.results) {
    return { rawRecords: [], candidates: [], metadata: response.metadata };
  }
  const { rawRecord, candidate } = personCandidateFromProfile(
    response.results,
    response.results.linkedin_url,
    input.companyDomain + (input.fullName || input.lastName || "")
  );
  return { rawRecords: [rawRecord], candidates: [candidate], metadata: response.metadata };
}

// ============================================================================
// 7. EMAIL <-> LINKEDIN, and the two remaining email-finder siblings
// ============================================================================

/** Resolves a bare email to its highest-confidence LinkedIn profile URL. */
export async function moltsetsEmailToLinkedin(email: string) {
  const response = await callMoltsetsTool<any>("email_to_linkedin", { email });
  if (response.status === "not_found" || !response.results?.linkedin_url) {
    return { rawRecords: [], candidates: [], metadata: response.metadata };
  }
  const r = response.results;
  const raw: RawRecord = {
    sourceId: "moltsets",
    sourceRef: `email_li_${Buffer.from(email).toString("base64").substring(0, 16)}`,
    payload: { email, ...r },
  };
  const candidate: LeadCandidate = {
    name: "Enriched Contact",
    niche: "Enrichment",
    email,
    decisionMaker: { email, confidence: "MEDIUM" },
    signals: [{ type: "linkedin_url", value: r.linkedin_url }],
  };
  return { rawRecords: [raw], candidates: [candidate], metadata: response.metadata };
}

/** Work-email-only sibling of linkedin_to_best_email (no personal-email fallback). */
export async function moltsetsLinkedinToBusinessEmail(linkedinUrl: string) {
  const normalizedUrl = linkedinUrl.startsWith("http") ? linkedinUrl : `https://${linkedinUrl}`;
  const response = await callMoltsetsTool<any>("linkedin_to_business_email", { linkedin_url: normalizedUrl });
  if (response.status === "not_found" || !response.results?.email) {
    return { rawRecords: [], candidates: [], metadata: response.metadata };
  }
  const r = response.results;
  const isDeliverable = r.risk_score === "A" || r.risk_score === "B";
  const raw: RawRecord = {
    sourceId: "moltsets",
    sourceRef: `li_biz_${Buffer.from(normalizedUrl).toString("base64").substring(0, 16)}`,
    payload: { linkedin_url: normalizedUrl, ...r },
  };
  const candidate: LeadCandidate = {
    name: "Enriched Professional (Business Email)",
    niche: "Enrichment",
    email: isDeliverable ? r.email : undefined,
    decisionMaker: { email: isDeliverable ? r.email : undefined, confidence: isDeliverable ? "HIGH" : "MEDIUM" },
    signals: [
      { type: "linkedin_url", value: normalizedUrl },
      ...(r.risk_score ? [{ type: "email_risk_score", value: r.risk_score }] : []),
    ],
  };
  return { rawRecords: [raw], candidates: [candidate], metadata: response.metadata };
}

/** Highest-confidence personal email in one call (vs. linkedin_to_personal_email_usa's plain lookup). US-only. */
export async function moltsetsLinkedinToBestPersonalEmail(linkedinUrl: string) {
  const normalizedUrl = linkedinUrl.startsWith("http") ? linkedinUrl : `https://${linkedinUrl}`;
  const response = await callMoltsetsTool<any>("linkedin_to_best_personal_email_usa", { linkedin_url: normalizedUrl });
  if (response.status === "not_found" || !response.results?.email) {
    return { rawRecords: [], candidates: [], metadata: response.metadata };
  }
  const r = response.results;
  const isDeliverable = r.risk_score === "A" || r.risk_score === "B";
  const raw: RawRecord = {
    sourceId: "moltsets",
    sourceRef: `li_best_pers_${Buffer.from(normalizedUrl).toString("base64").substring(0, 16)}`,
    payload: { linkedin_url: normalizedUrl, ...r },
  };
  const candidate: LeadCandidate = {
    name: "Enriched US Professional (Best Personal Email)",
    niche: "Enrichment",
    email: isDeliverable ? r.email : undefined,
    decisionMaker: { email: isDeliverable ? r.email : undefined, confidence: isDeliverable ? "HIGH" : "MEDIUM" },
    signals: [
      { type: "linkedin_url", value: normalizedUrl },
      ...(r.risk_score ? [{ type: "email_risk_score", value: r.risk_score }] : []),
    ],
  };
  return { rawRecords: [raw], candidates: [candidate], metadata: response.metadata };
}

export async function getMoltsetsBilling() {
  try {
    const res = await callMoltsetsTool<any>("get_billing", {});
    return { active: true, billing: res.results };
  } catch (err: any) {
    return { active: false, error: err.message };
  }
}

export async function getMoltsetsAccountUsage() {
  try {
    const res = await callMoltsetsTool<any>("get_account", {});
    return {
      active: true,
      tokensRemaining: res.metadata?.tokens_remaining,
      fairUse: res.metadata?.fair_use,
    };
  } catch (err: any) {
    return { active: false, error: err.message };
  }
}