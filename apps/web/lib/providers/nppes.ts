import type { LeadCandidate, RawRecord } from "@pyro/core";
import { normalizePhone } from "@pyro/core/normalize";

const NPPES_API_BASE = "https://npiregistry.cms.hhs.gov/api/";
const MAX_PAGE_SIZE = 200;
const MAX_TOTAL_RECORDS = 1200;
const MAX_SKIP = 1000;

export interface NppesSearchInput {
  city?: string;
  state?: string;
  postal_code?: string;
  taxonomy_description?: string;
  enumeration_type?: "NPI-1" | "NPI-2" | ""; // NPI-1 = Individual, NPI-2 = Organization
  limit?: number;
}

export interface NppesSearchMeta {
  resultCount: number;
  returned: number;
  hasMore: boolean;
  apiCeilingReached: boolean;
  requests: number;
}

export interface NormalizedNppesInput {
  city?: string;
  state?: string;
  postalCode?: string;
  taxonomyDescription?: string;
  enumerationType: "" | "NPI-1" | "NPI-2";
  limit: number;
}

/**
 * Niche-driven NPPES taxonomy presets for PyrexxAI's clinic verticals: MedSpas,
 * Dental Clinics, Therapeutic Clinics, Chiropractic, Physical Therapy, Audiology,
 * Medical Weight Loss (GLP-1), Hormone Therapy (HRT). Values are NUCC Health Care
 * Provider Taxonomy fragments that the live NPPES API accepts (it rejects
 * comma-joined descriptions such as "Clinic/Center, Dental"), and NPPES
 * text-matches against its taxonomy description field.
 *
 * Dental Clinics and Therapeutic Clinics have real NUCC ORGANIZATIONAL
 * taxonomies (NPI-2), so one record carries the clinic name and its authorized
 * official. MedSpas have no equivalent NUCC organizational code; those presets
 * search individual clinicians (NPI-1), whose NPPES record has no employer or
 * clinic name.
 */
export interface NppesNichePreset {
  group:
    | "MedSpas"
    | "Dental Clinics"
    | "Therapeutic Clinics"
    | "Chiropractic Clinics"
    | "Physical Therapy & Sports Rehab"
    | "Audiology Clinics"
    | "Medical Weight Loss (GLP-1)"
    | "Hormone Therapy (HRT)";
  label: string;
  value: string;
  recommendedEnumerationType: "" | "NPI-1" | "NPI-2";
}

export const NPPES_NICHE_PRESETS: NppesNichePreset[] = [
  { group: "MedSpas", label: "MedSpas — Dermatology (Medical Director, individual)", value: "Dermatology", recommendedEnumerationType: "NPI-1" },
  { group: "MedSpas", label: "MedSpas — Plastic Surgery (individual)", value: "Plastic Surgery", recommendedEnumerationType: "NPI-1" },
  { group: "MedSpas", label: "MedSpas — Facial Plastic Surgery (individual)", value: "Facial Plastic Surgery", recommendedEnumerationType: "NPI-1" },
  { group: "MedSpas", label: "MedSpas — Nurse Practitioner / Injector (individual)", value: "Nurse Practitioner", recommendedEnumerationType: "NPI-1" },
  { group: "MedSpas", label: "MedSpas — Family Medicine Director (individual)", value: "Family Medicine", recommendedEnumerationType: "NPI-1" },

  { group: "Dental Clinics", label: "Dental Clinics — Practice/Clinic (recommended)", value: "Dental", recommendedEnumerationType: "NPI-2" },
  { group: "Dental Clinics", label: "Dental Clinics — General Dentist (individual)", value: "Dentist", recommendedEnumerationType: "NPI-1" },
  { group: "Dental Clinics", label: "Dental Clinics — Pediatric Dentistry (individual)", value: "Pediatric Dentistry", recommendedEnumerationType: "NPI-1" },
  { group: "Dental Clinics", label: "Dental Clinics — Orthodontics (individual)", value: "Orthodontics and Dentofacial Orthopedics", recommendedEnumerationType: "NPI-1" },

  { group: "Therapeutic Clinics", label: "Therapeutic Clinics — Practice/Clinic (recommended)", value: "Mental Health", recommendedEnumerationType: "NPI-2" },
  { group: "Therapeutic Clinics", label: "Therapeutic Clinics — Counselor (individual)", value: "Counselor", recommendedEnumerationType: "NPI-1" },
  { group: "Therapeutic Clinics", label: "Therapeutic Clinics — Marriage & Family Therapist (individual)", value: "Marriage & Family Therapist", recommendedEnumerationType: "NPI-1" },
  { group: "Therapeutic Clinics", label: "Therapeutic Clinics — Psychologist (individual)", value: "Psychologist", recommendedEnumerationType: "NPI-1" },

  { group: "Chiropractic Clinics", label: "Chiropractic Clinics — Chiropractor (individual)", value: "Chiropractor", recommendedEnumerationType: "NPI-1" },

  { group: "Physical Therapy & Sports Rehab", label: "Physical Therapy & Sports Rehab — Practice/Clinic (recommended)", value: "Physical Therapy", recommendedEnumerationType: "NPI-2" },
  { group: "Physical Therapy & Sports Rehab", label: "Physical Therapy & Sports Rehab — Physical Therapist (individual)", value: "Physical Therapist", recommendedEnumerationType: "NPI-1" },

  { group: "Audiology Clinics", label: "Audiology Clinics — Practice/Clinic (recommended)", value: "Hearing and Speech", recommendedEnumerationType: "NPI-2" },
  { group: "Audiology Clinics", label: "Audiology Clinics — Audiologist (individual)", value: "Audiologist", recommendedEnumerationType: "NPI-1" },

  { group: "Medical Weight Loss (GLP-1)", label: "Medical Weight Loss (GLP-1) — Obesity Medicine (individual)", value: "Obesity Medicine", recommendedEnumerationType: "NPI-1" },
  { group: "Hormone Therapy (HRT)", label: "Hormone Therapy (HRT) — Endocrinologist (individual)", value: "Endocrinology", recommendedEnumerationType: "NPI-1" },
];

function toTitleCase(str?: string): string {
  if (!str) return "";
  return str
    .toLowerCase()
    .replace(/(^|[\s\-/,'()])([a-z])/g, (_, prefix: string, char: string) => prefix + char.toUpperCase());
}

function cleanString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
}

export function normalizeNppesInput(input: NppesSearchInput): NormalizedNppesInput {
  const city = cleanString(input.city);
  const state = cleanString(input.state)?.toUpperCase();
  const postalCodeRaw = cleanString(input.postal_code);
  const taxonomyDescription = cleanString(input.taxonomy_description);
  const enumerationType = input.enumeration_type ?? "";

  if (!city && !state && !postalCodeRaw) {
    throw new Error("NPPES search requires at least one location filter: city, state, or postal_code.");
  }
  if (state && !/^[A-Z]{2}$/.test(state)) {
    throw new Error(`Invalid NPPES state "${input.state}": use a 2-letter US state code.`);
  }
  if (postalCodeRaw && !/^\d{5}(-\d{4})?$/.test(postalCodeRaw)) {
    throw new Error(`Invalid NPPES ZIP code "${input.postal_code}": use 5 digits.`);
  }
  if (enumerationType !== "" && enumerationType !== "NPI-1" && enumerationType !== "NPI-2") {
    throw new Error(`Invalid NPPES enumeration_type "${String(enumerationType)}".`);
  }

  const requestedLimit = Number(input.limit ?? 20);
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(Math.trunc(requestedLimit), 1), MAX_TOTAL_RECORDS)
    : 20;

  return {
    city,
    state,
    postalCode: postalCodeRaw ? postalCodeRaw.slice(0, 5) : undefined,
    taxonomyDescription,
    enumerationType,
    limit,
  };
}

function buildPageParams(
  input: NormalizedNppesInput,
  limit: number,
  skip: number
): URLSearchParams {
  const params = new URLSearchParams({ version: "2.1" });
  if (input.city) params.set("city", input.city);
  if (input.state) params.set("state", input.state);
  if (input.postalCode) params.set("postal_code", input.postalCode);
  if (input.taxonomyDescription) params.set("taxonomy_description", input.taxonomyDescription);
  if (input.enumerationType) params.set("enumeration_type", input.enumerationType);
  params.set("limit", String(limit));
  if (skip > 0) params.set("skip", String(skip));
  return params;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchNppesPage(params: URLSearchParams): Promise<{ results: any[]; resultCount: number }> {
  const url = `${NPPES_API_BASE}?${params.toString()}`;
  let lastError: unknown;

  for (let attempt = 0; attempt < 3; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err: any) {
      lastError = new Error(
        err?.name === "TimeoutError" || err?.name === "AbortError"
          ? "NPPES registry request timed out after 15s."
          : `NPPES registry request failed: ${err?.message ?? "network error"}`
      );
      if (attempt < 2) {
        await sleep(200 * 2 ** attempt);
        continue;
      }
      throw lastError;
    }

    if (res.status === 429 || res.status >= 500) {
      const errText = await res.text().catch(() => "Unknown NPPES error");
      lastError = new Error(`NPPES registry returned HTTP ${res.status}: ${errText.slice(0, 300)}`);
      if (attempt < 2) {
        await sleep(200 * 2 ** attempt);
        continue;
      }
      throw lastError;
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "Unknown NPPES error");
      throw new Error(`NPPES registry returned HTTP ${res.status}: ${errText.slice(0, 300)}`);
    }

    const data = await res.json().catch(() => null);
    if (!data || typeof data !== "object") {
      lastError = new Error("NPPES registry returned invalid JSON.");
      if (attempt < 2) {
        await sleep(200 * 2 ** attempt);
        continue;
      }
      throw lastError;
    }

    const results = Array.isArray((data as any).results) ? ((data as any).results as any[]) : [];
    const resultCount = Number((data as any).result_count ?? results.length) || 0;
    return { results, resultCount };
  }

  throw lastError instanceof Error ? lastError : new Error("NPPES registry request failed.");
}

export function mapNppesRecord(
  item: any,
  input: Partial<NppesSearchInput> = {}
): { raw: RawRecord; candidate: LeadCandidate } {
  const npiNumber = String(item.number ?? "").trim();
  const basic = item.basic ?? {};
  const isOrg = item.enumeration_type === "NPI-2";

  const taxonomies: any[] = Array.isArray(item.taxonomies) ? item.taxonomies : [];
  const primaryTaxonomy = taxonomies.find((t) => t?.primary) || taxonomies[0] || {};
  const specialtyDesc = primaryTaxonomy.desc
    ? toTitleCase(String(primaryTaxonomy.desc))
    : input.taxonomy_description
      ? toTitleCase(String(input.taxonomy_description))
      : "Healthcare";

  const addresses: any[] = Array.isArray(item.addresses) ? item.addresses : [];
  const locationAddr =
    addresses.find((a) => a?.address_purpose === "LOCATION") ||
    addresses.find((a) => a?.address_purpose === "MAILING") ||
    addresses[0] ||
    {};

  const personName = [cleanString(basic.first_name), cleanString(basic.last_name)].filter(Boolean).join(" ");
  const credential = cleanString(basic.credential);
  const credentialSuffix = credential ? `, ${credential.toUpperCase().replace(/\./g, "")}` : "";

  let businessName: string;
  if (isOrg) {
    const orgName = cleanString(basic.organization_name);
    businessName = orgName ? toTitleCase(orgName) : `Organization ${npiNumber}`;
  } else {
    businessName = personName ? `${toTitleCase(personName)}${credentialSuffix}` : `NPI ${npiNumber}`;
  }

  const street = toTitleCase(
    [cleanString(locationAddr.address_1), cleanString(locationAddr.address_2)].filter(Boolean).join(" ")
  );
  const city = toTitleCase(cleanString(locationAddr.city) || cleanString(input.city));
  const state =
    cleanString(locationAddr.state)?.toUpperCase() || cleanString(input.state)?.toUpperCase();
  const zip = cleanString(locationAddr.postal_code)?.slice(0, 5) || cleanString(input.postal_code)?.slice(0, 5);
  const fullAddress = [street, city, state, zip].filter(Boolean).join(", ");

  const mailingAddr = addresses.find((a) => a?.address_purpose === "MAILING");
  const rawPhone =
    cleanString(locationAddr.telephone_number) ||
    cleanString(basic.authorized_official_telephone_number) ||
    cleanString(mailingAddr?.telephone_number);
  const phone = rawPhone ? normalizePhone(rawPhone) : undefined;

  let decisionMaker: LeadCandidate["decisionMaker"];
  if (isOrg) {
    const officialName = [
      cleanString(basic.authorized_official_first_name),
      cleanString(basic.authorized_official_last_name),
    ]
      .filter(Boolean)
      .join(" ");
    if (officialName) {
      decisionMaker = {
        name: toTitleCase(officialName),
        title: toTitleCase(cleanString(basic.authorized_official_title_or_position) || "Authorized Official"),
        phone: cleanString(basic.authorized_official_telephone_number)
          ? normalizePhone(cleanString(basic.authorized_official_telephone_number))
          : phone,
        confidence: "LOW",
      };
    }
  } else if (personName) {
    decisionMaker = {
      name: toTitleCase(personName),
      title: credential ? `${credential.toUpperCase().replace(/\./g, "")} / Healthcare Provider` : specialtyDesc,
      phone,
      confidence: "LOW",
    };
  }

  const signals: LeadCandidate["signals"] = [
    { type: "npi_number", value: npiNumber },
    { type: "enumeration_type", value: item.enumeration_type },
    { type: "registry_entity_type", value: isOrg ? "organization" : "individual" },
    { type: "taxonomy_code", value: primaryTaxonomy.code },
    { type: "taxonomy_description", value: primaryTaxonomy.desc },
    ...(primaryTaxonomy.license ? [{ type: "state_medical_license", value: primaryTaxonomy.license }] : []),
    ...(basic.enumeration_date ? [{ type: "npi_enumeration_date", value: basic.enumeration_date }] : []),
    ...(basic.last_updated ? [{ type: "npi_last_updated", value: basic.last_updated }] : []),
    ...(taxonomies.length > 1 ? [{ type: "taxonomy_count", value: taxonomies.length }] : []),
    ...(isOrg ? [{ type: "authorized_official_unverified", value: true }] : [{ type: "individual_npi_seed", value: true }]),
  ];

  const raw: RawRecord = {
    sourceId: "nppes",
    sourceRef: npiNumber,
    payload: item,
  };

  const candidate: LeadCandidate = {
    name: businessName,
    niche: specialtyDesc,
    phone,
    address: fullAddress || undefined,
    city,
    state,
    zip,
    npi: npiNumber,
    decisionMaker,
    signals,
  };

  return { raw, candidate };
}

export async function searchNppesRegistry(input: NppesSearchInput): Promise<{
  rawRecords: RawRecord[];
  candidates: LeadCandidate[];
  meta: NppesSearchMeta;
}> {
  const normalized = normalizeNppesInput(input);
  const rawRecords: RawRecord[] = [];
  const candidates: LeadCandidate[] = [];
  const seenNpis = new Set<string>();

  let skip = 0;
  let requests = 0;
  let resultCount = 0;

  while (rawRecords.length < normalized.limit && skip <= MAX_SKIP) {
    const pageLimit = Math.min(MAX_PAGE_SIZE, normalized.limit - rawRecords.length);
    const params = buildPageParams(normalized, pageLimit, skip);

    console.log(`[NPPES] Querying federal registry (skip=${skip}, limit=${pageLimit})`);
    const page = await fetchNppesPage(params);
    requests++;
    resultCount = Math.max(resultCount, page.resultCount);

    if (page.results.length === 0) break;

    for (const item of page.results) {
      const npi = String(item?.number ?? "").trim();
      if (!npi || seenNpis.has(npi)) continue;
      seenNpis.add(npi);
      const mapped = mapNppesRecord(item, input);
      rawRecords.push(mapped.raw);
      candidates.push(mapped.candidate);
      if (rawRecords.length >= normalized.limit) break;
    }

    skip += page.results.length;
    if (rawRecords.length >= normalized.limit) break;
    if (page.results.length < pageLimit) break;
    if (resultCount > 0 && skip >= resultCount) break;
  }

  const returned = rawRecords.length;
  return {
    rawRecords,
    candidates,
    meta: {
      resultCount: Math.max(resultCount, returned),
      returned,
      hasMore: Math.max(resultCount, returned) > returned,
      apiCeilingReached: resultCount > MAX_TOTAL_RECORDS,
      requests,
    },
  };
}
