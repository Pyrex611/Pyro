import { config } from "@/lib/config";
import { normalizeDomain, stableRef } from "@pyro/core/normalize";
import type { LeadCandidate, RawRecord } from "@pyro/core";

const TREG_BASE_URL = "https://treg.to";
const USER_AGENT = "Pyro/1.0 (PyrexxAI Lead Engine; +https://pyrexxai.com)";
const MAX_ATTEMPTS = 3;

export interface TregCallOptions {
  maxCostUsd?: number;
  idempotencyKey?: string;
  meta?: Record<string, string>;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface TregCallResult<T = any> {
  data: T;
  status: number;
  callId: string | null;
  costMicro: number | null;
  servedBy: string | null;
  routeVariant: string | null;
  resultState: string | null;
}

export interface TregToolResult {
  rawRecords: RawRecord[];
  candidates: LeadCandidate[];
  metadata?: Record<string, any>;
}

export class TregApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string,
    public retryAfter?: number
  ) {
    super(message);
    this.name = "TregApiError";
  }
}

export function isRetryableTregStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503;
}

export function describeTregError(status: number, code: string, message: string): string {
  switch (code) {
    case "route_max_cost":
      return `Treg refused the call: it would exceed the per-call cap (${message || "raise TREG_ROUTE_MAX_COST_USD"}). Nothing was charged.`;
    case "insufficient_balance":
      return "Treg balance is exhausted. Top up at treg.to before retrying.";
    case "invalid_identity":
    case "catalog_parameter_invalid":
      return `Treg rejected the request parameters: ${message}`;
    case "unauthorized":
    case "not_authenticated":
      return "TREG_TOKEN is missing, invalid, or revoked.";
    case "rate_limited":
    case "provider_rate_limited":
      return `Treg rate limited the call.${message ? ` ${message}` : ""}`;
    case "provider_capacity_unavailable":
      return "Treg's provider capacity is temporarily unavailable. Retry later.";
    case "opted_out":
    case "opted_out_answer":
      return "This person has opted out; do not retry or contact them.";
    default:
      return `Treg error (HTTP ${status}${code ? `, ${code}` : ""}): ${message || "unknown error"}`;
  }
}

function numberOrNull(value: string | null): number | null {
  if (value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function retryDelayMs(res: Response, attempt: number): number {
  const header = Number(res.headers.get("retry-after"));
  if (Number.isFinite(header) && header >= 0) return Math.min(Math.max(header * 1000, 250), 10_000);
  return Math.min(400 * 2 ** attempt, 4_000);
}

export async function callTregEndpoint<T = any>(
  endpointId: string,
  body: Record<string, any> = {},
  options: TregCallOptions = {}
): Promise<TregCallResult<T>> {
  if (!config.tregToken) {
    throw new Error("TREG_TOKEN is missing. Please add it to your environment variables.");
  }

  const maxCost = options.maxCostUsd ?? config.tregRouteMaxCostUsd;
  const headers: Record<string, string> = {
    "X-Treg-Token": config.tregToken,
    "Content-Type": "application/json",
    "User-Agent": USER_AGENT,
    "X-Treg-Route-Max-Cost": String(maxCost),
    ...(options.meta && Object.keys(options.meta).length
      ? { "X-Treg-Meta": Object.entries(options.meta).map(([k, v]) => `${k}=${v}`).join(",") }
      : {}),
    ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {}),
    ...(options.headers || {}),
  };

  const url = `${TREG_BASE_URL}/call/${endpointId}`;
  let lastError: Error | undefined;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
      });
    } catch (err: any) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") {
        throw new Error(`Treg ${endpointId} request timed out.`);
      }
      if (attempt < MAX_ATTEMPTS - 1) {
        lastError = err instanceof Error ? err : new Error(String(err));
        await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
        continue;
      }
      throw err;
    }

    const json: any = await res.json().catch(() => null);

    if (res.ok) {
      return {
        data: json as T,
        status: res.status,
        callId: res.headers.get("x-treg-call-id"),
        costMicro: numberOrNull(res.headers.get("x-treg-cost-micro")),
        servedBy: res.headers.get("x-treg-served-by"),
        routeVariant: res.headers.get("x-treg-route-variant"),
        resultState: res.headers.get("x-treg-result-state"),
      };
    }

    const tregOwnError = res.headers.get("x-treg-error") === "1";
    const detail = json?.detail;
    const detailObj = detail && typeof detail === "object" ? detail : {};
    const code =
      (tregOwnError ? detailObj.error : undefined) ||
      json?.error?.code ||
      (typeof json?.error === "string" ? json.error : undefined) ||
      detailObj.error ||
      `http_${res.status}`;
    const rawMessage =
      detailObj.message ||
      (typeof detail === "string" ? detail : undefined) ||
      json?.error?.message ||
      json?.message ||
      `HTTP ${res.status}`;
    const retryAfter = Number(res.headers.get("retry-after"));
    const error = new TregApiError(
      describeTregError(res.status, String(code), String(rawMessage)),
      res.status,
      String(code),
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined
    );
    lastError = error;

    if (attempt < MAX_ATTEMPTS - 1 && isRetryableTregStatus(res.status)) {
      const wait = retryDelayMs(res, attempt);
      console.warn(`[TREG] ${endpointId} ${code} (attempt ${attempt + 1}/${MAX_ATTEMPTS}); retrying in ${wait}ms.`);
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    throw error;
  }

  throw lastError ?? new Error(`Treg ${endpointId} failed.`);
}

// ============================================================================
// Field extraction helpers — routed Treg answers are provider-native rows whose
// field names differ by provider, so every mapper reads aliases defensively.
// ============================================================================

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : {};
}

function pickString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function pickNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function firstArray(...values: unknown[]): any[] {
  for (const value of values) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

function unwrapRouted(body: any): { output: any; treg: Record<string, any>; raw: any } {
  if (body && typeof body === "object" && !Array.isArray(body) && "output" in body) {
    return { output: body.output, treg: asRecord(body._treg), raw: body.raw };
  }
  return { output: body, treg: {}, raw: body };
}

function isDirectoryUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return (
      host === "google.com" ||
      host.endsWith(".google.com") ||
      host === "maps.google.com" ||
      host === "facebook.com" ||
      host === "instagram.com" ||
      host === "yelp.com" ||
      host === "linktr.ee"
    );
  } catch {
    return false;
  }
}

function websiteFrom(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value !== "string" || !value.trim()) continue;
    const raw = value.trim();
    const candidate = /^https?:\/\//i.test(raw) ? raw : raw.includes(".") && !raw.includes(" ") ? `https://${raw}` : undefined;
    if (!candidate) continue;
    if (isDirectoryUrl(candidate)) continue;
    return candidate;
  }
  return undefined;
}

function registerMeta(endpointId: string, result: TregCallResult<any>, extra: Record<string, any> = {}) {
  return {
    endpointId,
    servedBy: result.servedBy,
    callId: result.callId,
    routeVariant: result.routeVariant,
    resultState: result.resultState,
    costMicro: result.costMicro,
    costUsd: result.costMicro != null ? result.costMicro / 1_000_000 : undefined,
    ...extra,
  };
}

// ============================================================================
// 1. Clinic discovery — Google Maps places via Treg routing
// ============================================================================
export function mapTregPlace(p: any, query: string, endpointId: string, servedBy?: string | null) {
  const place = asRecord(p);
  const name =
    pickString(place.name, place.title, place.business_name, place.displayName, place.place_name) || "Unnamed Clinic";
  const website = websiteFrom(place.website, place.url, place.site, place.domain, place.website_url);
  const phone = pickString(
    place.phone,
    place.phone_number,
    place.phoneUnformatted,
    place.formatted_phone_number,
    place.international_phone_number
  );
  const address = pickString(place.address, place.formatted_address, place.full_address, place.street_address);
  const city = pickString(place.city, place.locality);
  const state = pickString(place.state, place.region);
  const zip = pickString(place.postal_code, place.postalCode, place.zip);
  const lat = pickNumber(place.lat, place.latitude, place.location?.lat, place.gps_coordinates?.latitude);
  const lng = pickNumber(place.lng, place.longitude, place.location?.lng, place.gps_coordinates?.longitude);
  const rating = pickNumber(place.rating, place.totalScore, place.reviews_rating);
  const reviewCount = pickNumber(place.reviews, place.reviewsCount, place.review_count, place.user_ratings_total);
  const placeId = pickString(place.place_id, place.placeId, place.id, place.cid, place.data_id, place.data_cid);
  const category = pickString(place.category, place.type, place.categories?.[0], place.types?.[0]);

  const raw: RawRecord = {
    sourceId: "treg:maps-places",
    sourceRef: placeId ? `treg_maps_${placeId}` : stableRef("treg_maps", `${name}|${address || ""}|${phone || ""}`),
    payload: place,
  };

  const candidate: LeadCandidate = {
    name,
    niche: query || category || "Healthcare",
    phone,
    website,
    address,
    city,
    state,
    zip,
    lat,
    lng,
    signals: [
      { type: "treg_source", value: endpointId },
      ...(servedBy ? [{ type: "treg_served_by", value: servedBy }] : []),
      ...(placeId ? [{ type: "place_id", value: placeId }] : []),
      ...(category ? [{ type: "category", value: category }] : []),
      ...(rating !== undefined ? [{ type: "rating", value: rating }] : []),
      ...(reviewCount !== undefined ? [{ type: "review_count", value: reviewCount }] : []),
      ...(!website ? [{ type: "no_website", value: true }] : []),
    ],
  };

  return { raw, candidate };
}

export async function searchTregMapsPlaces(input: {
  query: string;
  country?: string;
  maxCostUsd?: number;
}): Promise<TregToolResult> {
  const result = await callTregEndpoint<any>(
    "treg.google.serp.maps",
    { q: String(input.query || "").trim(), country: input.country || "us", language: "en" },
    { maxCostUsd: input.maxCostUsd }
  );
  const { output } = unwrapRouted(result.data);
  const out = asRecord(output);
  const places = firstArray(out.places, out.results, out.rows, output);

  const rawRecords: RawRecord[] = [];
  const candidates: LeadCandidate[] = [];
  for (const place of places) {
    if (!place || typeof place !== "object") continue;
    const mapped = mapTregPlace(place, String(input.query || "Healthcare"), "treg.google.serp.maps", result.servedBy);
    rawRecords.push(mapped.raw);
    candidates.push(mapped.candidate);
  }

  return {
    rawRecords,
    candidates,
    metadata: registerMeta("treg.google.serp.maps", result, { recordsFound: rawRecords.length }),
  };
}

// ============================================================================
// 2. Company sourcing — routed company search
// ============================================================================
export function mapTregCompany(c: any, query: string, endpointId: string, servedBy?: string | null) {
  const row = asRecord(c);
  // Some providers (e.g. LeadOcean) nest the firmographics under company_data.
  const nested = asRecord(row.company_data);
  const company = Object.keys(nested).length ? { ...row, ...nested } : row;
  const webAddress = asRecord(company.company_web_address);
  const primaryAddress = asRecord(company.company_primary_address);
  const socialLinks = asRecord(company.company_social_links);
  const linkedinObj = asRecord(socialLinks.linkedin);
  const industries = firstArray(company.company_industries, company.industries);
  const firstIndustry = asRecord(industries[0]);
  const employees = asRecord(company.company_employees);

  const name =
    pickString(company.name, company.company_name, company.legal_name, company.company_domain, company.domain) ||
    "Unnamed Clinic";
  const website = websiteFrom(
    company.website,
    company.website_url,
    company.url,
    webAddress.url,
    company.domain,
    company.company_domain,
    company.homepage
  );
  const domain =
    normalizeDomain(website) || pickString(company.domain, company.company_domain);
  const industry = pickString(
    company.industry,
    company.industry_name,
    company.category,
    firstIndustry.name3,
    firstIndustry.name2,
    firstIndustry.name
  );
  const linkedinUrl = websiteFrom(
    company.linkedin_url,
    company.linkedin,
    company.company_linkedin_url,
    linkedinObj.url
  );
  const employeeCount = pickNumber(
    company.employee_count,
    company.size,
    company.employees,
    employees.number_of_employees
  );

  const raw: RawRecord = {
    sourceId: "treg:companies-search",
    sourceRef: stableRef("treg_company", `${name}|${domain || ""}|${linkedinUrl || ""}`),
    payload: row,
  };

  const candidate: LeadCandidate = {
    name,
    niche: industry || query || "Healthcare",
    website: website || (domain ? `https://${domain}` : undefined),
    city: pickString(company.city, company.locality, primaryAddress.city, primaryAddress.locality),
    state: pickString(company.state, company.region, primaryAddress.state, primaryAddress.region),
    zip: pickString(company.postal_code, company.zip, primaryAddress.postal_code, primaryAddress.zip),
    signals: [
      { type: "treg_source", value: endpointId },
      ...(servedBy ? [{ type: "treg_served_by", value: servedBy }] : []),
      ...(domain ? [{ type: "company_domain", value: domain }] : []),
      ...(industry ? [{ type: "industry", value: industry }] : []),
      ...(linkedinUrl ? [{ type: "company_linkedin", value: linkedinUrl }] : []),
      ...(employeeCount !== undefined ? [{ type: "company_size", value: employeeCount }] : []),
      ...(company.company_description
        ? [{ type: "company_description", value: String(company.company_description).slice(0, 500) }]
        : []),
    ],
  };

  return { raw, candidate };
}

export async function searchTregCompanies(input: {
  query?: string;
  industry?: string;
  keywords?: string;
  city?: string;
  state?: string;
  country?: string;
  limit?: number;
  maxCostUsd?: number;
}): Promise<TregToolResult> {
  const body: Record<string, any> = {
    limit: Math.min(Math.max(Number(input.limit || 10), 1), 100),
  };
  if (input.query) body.q = String(input.query);
  if (input.industry) body.industry = String(input.industry);
  if (input.keywords) body.keywords = String(input.keywords);
  if (input.city) body.city = String(input.city);
  if (input.state) body.state = String(input.state);
  if (input.country) body.country = String(input.country);

  const result = await callTregEndpoint<any>("treg.companies.search", body, { maxCostUsd: input.maxCostUsd });
  const { output } = unwrapRouted(result.data);
  const out = asRecord(output);
  const rows = firstArray(out.companies, out.results, out.rows, output);

  const rawRecords: RawRecord[] = [];
  const candidates: LeadCandidate[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const mapped = mapTregCompany(row, String(input.query || input.industry || "Healthcare"), "treg.companies.search", result.servedBy);
    rawRecords.push(mapped.raw);
    candidates.push(mapped.candidate);
  }

  return {
    rawRecords,
    candidates,
    metadata: registerMeta("treg.companies.search", result, { recordsFound: rawRecords.length }),
  };
}

// ============================================================================
// 3. Decision-maker people search — routed people search
// ============================================================================
function mapTregPerson(
  p: any,
  fallback: { domain?: string; query?: string },
  endpointId: string,
  servedBy?: string | null
) {
  const person = asRecord(p);
  const fullName =
    pickString(person.full_name, person.name, person.display_name, person.profile_name) ||
    [pickString(person.first_name), pickString(person.last_name)].filter(Boolean).join(" ") ||
    undefined;
  const title = pickString(person.title, person.job_title, person.position, person.headline, person.role);
  const linkedinUrl = websiteFrom(person.linkedin_url, person.linkedin, person.profile_url, person.linkedin_profile_url);
  const emailCandidate = pickString(person.email, person.work_email, person.business_email, person.email_address);
  const emailStatus = pickString(person.email_status, person.verification_status)?.toLowerCase();
  const emailVerified = emailStatus === "valid" || person.email_verified === true;
  const emailRejected = emailStatus === "invalid" || emailStatus === "not_found" || emailStatus === "risky";
  const email = emailCandidate && !emailRejected ? emailCandidate : undefined;

  const companyObj = asRecord(person.company);
  const companyName = pickString(
    person.company_name,
    typeof person.company === "string" ? person.company : undefined,
    companyObj.name,
    person.organization_name
  );
  const rawDomain = pickString(
    person.company_domain,
    person.domain,
    companyObj.domain,
    companyObj.website,
    companyObj.website_url,
    typeof person.company === "string" && person.company.includes(".") ? person.company : undefined
  );
  const domain = normalizeDomain(rawDomain) || fallback.domain;
  const industry = pickString(person.industry, companyObj.industry, fallback.query);
  const location = asRecord(person.location);
  const city = pickString(person.city, location.city);
  const state = pickString(person.state, location.state);
  const seniority = pickString(person.seniority, person.seniority_level);

  const raw: RawRecord = {
    sourceId: "treg:people-search",
    sourceRef: stableRef("treg_person", `${linkedinUrl || fullName || ""}|${domain || ""}`),
    payload: person,
  };

  const candidate: LeadCandidate = {
    name: companyName || (domain ? domain : fullName ? `${fullName}'s Practice` : "Treg People Search"),
    niche: industry || "Healthcare",
    website: domain ? `https://${domain}` : websiteFrom(companyObj.website, companyObj.website_url),
    city,
    state,
    email: emailVerified ? email : undefined,
    decisionMaker: fullName
      ? {
          name: fullName,
          title: title || "Decision Maker",
          email: emailVerified ? email : undefined,
          phone: pickString(person.phone, person.phone_number, person.mobile_phone),
          confidence: emailVerified ? "HIGH" : email ? "MEDIUM" : "MEDIUM",
        }
      : undefined,
    signals: [
      { type: "treg_source", value: endpointId },
      ...(servedBy ? [{ type: "treg_served_by", value: servedBy }] : []),
      ...(linkedinUrl ? [{ type: "linkedin_url", value: linkedinUrl }] : []),
      ...(seniority ? [{ type: "seniority", value: seniority }] : []),
      ...(domain ? [{ type: "company_domain", value: domain }] : []),
      ...(companyName ? [{ type: "company_name", value: companyName }] : []),
      ...(emailStatus ? [{ type: "email_status", value: emailStatus }] : []),
      ...(email && !emailVerified ? [{ type: "unverified_email", value: email }] : []),
    ],
  };

  return { raw, candidate, person: fullName ? { name: fullName, title, linkedinUrl, domain, email: emailVerified ? email : undefined } : undefined };
}

export async function searchTregPeople(input: {
  domain?: string;
  title?: string | string[];
  location?: string;
  query?: string;
  country?: string;
  limit?: number;
  maxCostUsd?: number;
}): Promise<TregToolResult> {
  const body: Record<string, any> = {
    limit: Math.min(Math.max(Number(input.limit || 10), 1), 100),
  };
  if (input.domain) {
    const domain = normalizeDomain(input.domain) || input.domain;
    body.company_domain = domain;
  }
  if (input.title) body.title = input.title;
  if (input.location) body.location = input.location;
  if (input.query) body.q = input.query;
  if (input.country) body.country = input.country;

  const result = await callTregEndpoint<any>("treg.people.search", body, { maxCostUsd: input.maxCostUsd });
  const { output } = unwrapRouted(result.data);
  const out = asRecord(output);
  const rows = firstArray(out.people, out.results, out.rows, output);

  const fallbackDomain = input.domain ? normalizeDomain(input.domain) || input.domain : undefined;
  const rawRecords: RawRecord[] = [];
  const candidates: LeadCandidate[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const mapped = mapTregPerson(row, { domain: fallbackDomain, query: input.query }, "treg.people.search", result.servedBy);
    rawRecords.push(mapped.raw);
    candidates.push(mapped.candidate);
  }

  return {
    rawRecords,
    candidates,
    metadata: registerMeta("treg.people.search", result, { recordsFound: rawRecords.length }),
  };
}

// ============================================================================
// 4. People enrich — routed profile lookup
// ============================================================================
export async function enrichTregPerson(input: {
  linkedinUrl?: string;
  domain?: string;
  fullName?: string;
  email?: string;
  maxCostUsd?: number;
}): Promise<TregToolResult> {
  const body: Record<string, any> = {};
  const domain = input.domain ? normalizeDomain(input.domain) || input.domain : undefined;
  if (input.linkedinUrl) body.linkedin_url = input.linkedinUrl;
  if (domain) body.domain = domain;
  if (input.fullName) body.full_name = input.fullName;
  if (input.email) body.email = input.email;
  if (!input.linkedinUrl && !input.email && !(domain && input.fullName)) {
    return { rawRecords: [], candidates: [], metadata: { skipped: "people-enrich needs linkedin_url, email, or domain + full_name." } };
  }

  const result = await callTregEndpoint<any>("treg.people.enrich", body, {
    maxCostUsd: input.maxCostUsd,
    idempotencyKey: `pyro-enrich:${input.linkedinUrl || input.email || `${domain}:${input.fullName}`}`,
  });
  const { output } = unwrapRouted(result.data);
  const profile = asRecord(output);
  if (!Object.keys(profile).length) {
    return { rawRecords: [], candidates: [], metadata: registerMeta("treg.people.enrich", result, { recordsFound: 0 }) };
  }

  const mapped = mapTregPerson(
    {
      ...profile,
      company_domain: profile.company_domain || domain,
      full_name: profile.full_name || input.fullName,
    },
    { domain },
    "treg.people.enrich",
    result.servedBy
  );

  const raw: RawRecord = {
    sourceId: "treg:people-enrich",
    sourceRef: stableRef("treg_enrich", `${input.linkedinUrl || input.email || ""}|${domain || ""}|${input.fullName || ""}`),
    payload: profile,
  };

  return {
    rawRecords: [raw],
    candidates: [mapped.candidate],
    metadata: registerMeta("treg.people.enrich", result, { recordsFound: 1 }),
  };
}

// ============================================================================
// 5. Work email find — Pro route returns verified addresses only
// ============================================================================
function emailDomainOf(email: string): string {
  return email.split("@")[1]?.trim().toLowerCase().replace(/^www\./, "") || "";
}

function verifiedEmailVerdict(
  treg: Record<string, any>,
  output: Record<string, any>,
  expectedDomain?: string
): {
  email?: string;
  verdict?: string;
  domainMatch?: boolean | null;
  offDomain?: boolean;
  confidence: "HIGH" | "MEDIUM" | "LOW";
} {
  const email = pickString(output.email, output.work_email, output.business_email);
  const verdict = pickString(treg.verification?.verdict, output.verification_status);
  const domainMatch = typeof treg.domain_match === "boolean" ? treg.domain_match : null;
  const explicitlyInvalid = verdict === "invalid" || verdict === "dead" || output.verified === false;
  const emailDomain = email ? emailDomainOf(email) : "";
  const offDomain = Boolean(
    email &&
      expectedDomain &&
      (domainMatch === false || (emailDomain && emailDomain !== expectedDomain.toLowerCase()))
  );
  const valid =
    !offDomain &&
    domainMatch !== false &&
    (verdict === "valid" ||
      verdict === "deliverable" ||
      (!verdict && !explicitlyInvalid && (output.verified === true || output.email_status === "valid")));
  if (!email) return { verdict, domainMatch, confidence: "LOW" };
  return {
    email: valid ? email : undefined,
    verdict,
    domainMatch,
    offDomain,
    confidence: valid ? "HIGH" : "MEDIUM",
  };
}

export async function findTregWorkEmail(input: {
  domain?: string;
  fullName?: string;
  linkedinUrl?: string;
  maxCostUsd?: number;
}): Promise<TregToolResult> {
  const domain = input.domain ? normalizeDomain(input.domain) || input.domain : undefined;
  const body: Record<string, any> = {};
  if (domain) body.domain = domain;
  if (input.fullName) body.full_name = input.fullName;
  if (input.linkedinUrl) body.linkedin_url = input.linkedinUrl;
  if (!(domain && input.fullName) && !input.linkedinUrl) {
    return { rawRecords: [], candidates: [], metadata: { skipped: "email-find needs domain + full_name or linkedin_url." } };
  }

  const identityKey = `${domain || ""}:${input.fullName || ""}:${input.linkedinUrl || ""}`;
  const result = await callTregEndpoint<any>("treg.people.email.find", body, {
    maxCostUsd: input.maxCostUsd,
    idempotencyKey: `pyro-email:${identityKey}`,
    headers: domain ? { "X-Treg-Route-Domain-Match": "strict" } : undefined,
  });
  const { output, treg } = unwrapRouted(result.data);
  const out = asRecord(output);
  const emailInfo = verifiedEmailVerdict(treg, out, domain);

  const firstName = pickString(out.first_name);
  const lastName = pickString(out.last_name);
  const personName = input.fullName || [firstName, lastName].filter(Boolean).join(" ") || pickString(out.full_name) || "Enriched Contact";
  const companyName = pickString(out.company_name, asRecord(out.company).name) || (domain ? domain : undefined);

  const raw: RawRecord = {
    sourceId: "treg:email-find",
    sourceRef: stableRef("treg_email", identityKey),
    payload: { input: body, output: out, _treg: treg },
  };

  const candidate: LeadCandidate = {
    name: companyName || personName,
    niche: pickString(out.industry, out.company?.industry) || "Enrichment",
    website: domain ? `https://${domain}` : undefined,
    email: emailInfo.email,
    decisionMaker: {
      name: personName,
      title: pickString(out.title, out.job_title, out.position) || "Decision Maker",
      email: emailInfo.email,
      confidence: emailInfo.confidence,
    },
    signals: [
      { type: "treg_source", value: "treg.people.email.find" },
      ...(result.servedBy ? [{ type: "treg_served_by", value: result.servedBy }] : []),
      ...(domain ? [{ type: "company_domain", value: domain }] : []),
      ...(input.linkedinUrl ? [{ type: "linkedin_url", value: input.linkedinUrl }] : []),
      ...(emailInfo.verdict ? [{ type: "email_verdict", value: emailInfo.verdict }] : []),
      ...(emailInfo.domainMatch !== null ? [{ type: "email_domain_match", value: emailInfo.domainMatch }] : []),
      ...(emailInfo.offDomain ? [{ type: "off_domain_email_rejected", value: pickString(out.email) }] : []),
      ...(emailInfo.email ? [{ type: "verified_email", value: emailInfo.email }] : []),
      ...(!emailInfo.email && pickString(out.email) ? [{ type: "unverified_email", value: pickString(out.email) }] : []),
    ],
  };

  const found = Boolean(emailInfo.email || emailInfo.verdict);
  return {
    rawRecords: found ? [raw] : [],
    candidates: found ? [candidate] : [],
    metadata: registerMeta("treg.people.email.find", result, {
      recordsFound: found ? 1 : 0,
      emailFound: Boolean(emailInfo.email),
      verdict: emailInfo.verdict ?? null,
    }),
  };
}

// ============================================================================
// 6. Phone find — routed mobile/direct phone lookup
// ============================================================================
export async function findTregPhone(input: {
  domain?: string;
  fullName?: string;
  linkedinUrl?: string;
  email?: string;
  maxCostUsd?: number;
}): Promise<TregToolResult> {
  const domain = input.domain ? normalizeDomain(input.domain) || input.domain : undefined;
  const body: Record<string, any> = {};
  if (domain) body.domain = domain;
  if (input.fullName) body.full_name = input.fullName;
  if (input.linkedinUrl) body.linkedin_url = input.linkedinUrl;
  if (input.email) body.email = input.email;
  if (!input.linkedinUrl && !input.email && !(domain && input.fullName)) {
    return { rawRecords: [], candidates: [], metadata: { skipped: "phone-find needs linkedin_url, email, or domain + full_name." } };
  }

  const identityKey = `${domain || ""}:${input.fullName || ""}:${input.linkedinUrl || ""}:${input.email || ""}`;
  const result = await callTregEndpoint<any>("treg.people.phone.find", body, {
    maxCostUsd: input.maxCostUsd,
    idempotencyKey: `pyro-phone:${identityKey}`,
  });
  const { output, treg } = unwrapRouted(result.data);
  const out = asRecord(output);
  const phone = pickString(out.phone, out.mobile_phone, out.phone_number, out.number);
  const verdict = pickString(treg.verification?.verdict, out.verdict);
  const personName = input.fullName || pickString(out.full_name, [pickString(out.first_name), pickString(out.last_name)].filter(Boolean).join(" ")) || "Enriched Contact";
  const companyName = pickString(out.company_name, asRecord(out.company).name) || (domain ? domain : undefined);

  if (!phone) {
    return { rawRecords: [], candidates: [], metadata: registerMeta("treg.people.phone.find", result, { recordsFound: 0 }) };
  }

  const raw: RawRecord = {
    sourceId: "treg:phone-find",
    sourceRef: stableRef("treg_phone", identityKey),
    payload: { input: body, output: out, _treg: treg },
  };

  const candidate: LeadCandidate = {
    name: companyName || personName,
    niche: pickString(out.industry, out.company?.industry) || "Enrichment",
    website: domain ? `https://${domain}` : undefined,
    phone,
    decisionMaker: {
      name: personName,
      title: pickString(out.title, out.job_title, out.position) || "Decision Maker",
      phone,
      confidence: verdict && /valid|live|verified/i.test(verdict) ? "HIGH" : "MEDIUM",
    },
    signals: [
      { type: "treg_source", value: "treg.people.phone.find" },
      ...(result.servedBy ? [{ type: "treg_served_by", value: result.servedBy }] : []),
      ...(domain ? [{ type: "company_domain", value: domain }] : []),
      ...(input.linkedinUrl ? [{ type: "linkedin_url", value: input.linkedinUrl }] : []),
      ...(verdict ? [{ type: "phone_verdict", value: verdict }] : []),
    ],
  };

  return {
    rawRecords: [raw],
    candidates: [candidate],
    metadata: registerMeta("treg.people.phone.find", result, { recordsFound: 1 }),
  };
}

// ============================================================================
// 7. Decision-maker verified email via Anymail Finder (direct, in-catalog)
// ============================================================================
export async function findTregDecisionMakerEmail(input: {
  domain?: string;
  companyName?: string;
  categories?: string[];
  maxCostUsd?: number;
}): Promise<TregToolResult> {
  const domain = input.domain ? normalizeDomain(input.domain) || input.domain : undefined;
  if (!domain && !input.companyName) {
    return { rawRecords: [], candidates: [], metadata: { skipped: "decision-maker-email needs a domain or company name." } };
  }
  const categories = (input.categories && input.categories.length
    ? input.categories
    : ["ceo", "operations", "finance"]
  ).map((c) => String(c).toLowerCase());

  const body: Record<string, any> = { decision_maker_category: categories };
  if (domain) body.domain = domain;
  else if (input.companyName) body.company_name = input.companyName;

  const result = await callTregEndpoint<any>("anymailfinder.people.decision_makers", body, {
    maxCostUsd: input.maxCostUsd,
    idempotencyKey: `pyro-dm-email:${domain || input.companyName}`,
  });
  const bodyData = asRecord(result.data);
  const emailStatus = pickString(bodyData.email_status)?.toLowerCase();
  const email =
    pickString(bodyData.valid_email) ||
    (emailStatus === "valid" ? pickString(bodyData.email) : undefined);
  const personName = pickString(bodyData.person_full_name) || pickString(bodyData.person_first_name, bodyData.person_last_name);
  const title = pickString(bodyData.person_job_title);
  const linkedinUrl = websiteFrom(bodyData.person_linkedin_url);

  if (!email && !personName) {
    return { rawRecords: [], candidates: [], metadata: registerMeta("anymailfinder.people.decision_makers", result, { recordsFound: 0, emailFound: false }) };
  }

  const raw: RawRecord = {
    sourceId: "treg:decision-maker-email",
    sourceRef: stableRef("treg_dm", `${domain || input.companyName || ""}|${personName || ""}|${email || ""}`),
    payload: bodyData,
  };

  const candidate: LeadCandidate = {
    name: input.companyName || (domain ? domain : personName || "Decision Maker"),
    niche: "Enrichment",
    website: domain ? `https://${domain}` : undefined,
    email: email || undefined,
    city: pickString(bodyData.city),
    state: pickString(bodyData.state),
    decisionMaker: {
      name: personName,
      title: title || "Decision Maker",
      email: email || undefined,
      confidence: email ? "HIGH" : "MEDIUM",
    },
    signals: [
      { type: "treg_source", value: "anymailfinder.people.decision_makers" },
      ...(bodyData.decision_maker_category ? [{ type: "decision_maker_category", value: bodyData.decision_maker_category }] : []),
      ...(emailStatus ? [{ type: "email_status", value: emailStatus }] : []),
      ...(linkedinUrl ? [{ type: "linkedin_url", value: linkedinUrl }] : []),
      ...(domain ? [{ type: "company_domain", value: domain }] : []),
      ...(email ? [{ type: "verified_email", value: email }] : []),
      ...(bodyData.mx_domain ? [{ type: "email_mx_domain", value: bodyData.mx_domain }] : []),
    ],
  };

  return {
    rawRecords: [raw],
    candidates: [candidate],
    metadata: registerMeta("anymailfinder.people.decision_makers", result, {
      recordsFound: 1,
      emailFound: Boolean(email),
      creditsCharged: pickNumber(bodyData.credits_charged) ?? null,
    }),
  };
}
