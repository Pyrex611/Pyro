import { config } from "@/lib/config";
import { stableRef } from "@pyro/core/normalize";
import type { LeadCandidate, RawRecord } from "@pyro/core";

const SEARCH_DIRECTORY_EXCLUSIONS = new Set([
  "google.com",
  "expedia.com",
  "hotels.com",
  "trivago.com",
  "kayak.com",
  "booking.com",
  "tripadvisor.com",
  "airbnb.com",
  "vrbo.com",
  "yelp.com",
  "yellowpages.com",
  "wikipedia.org",
]);

// Helper: Builds official Facebook Ads Library URL
export function buildFacebookAdsUrl(query: string, country = "ALL"): string {
  if (query.startsWith("http://") || query.startsWith("https://")) {
    return query;
  }
  const encodedQuery = encodeURIComponent(query.trim());
  return `https://web.facebook.com/ads/library/?active_status=active&ad_type=all&country=${country}&is_targeted_country=false&media_type=all&q=${encodedQuery}&search_type=keyword_unordered&sort_data[direction]=desc&sort_data[mode]=total_impressions`;
}

const APIFY_API_BASE = "https://api.apify.com/v2";

export interface ApifyWebhookDefinition {
  eventTypes: string[];
  requestUrl: string;
  idempotencyKey?: string;
}

export function encodeApifyWebhooks(webhooks: ApifyWebhookDefinition[]): string {
  return Buffer.from(JSON.stringify(webhooks), "utf8").toString("base64");
}

function apifyHeaders(extra: Record<string, string> = {}): Record<string, string> {
  if (!config.apifyToken) {
    throw new Error("APIFY_TOKEN is missing. Please add it to your environment variables.");
  }
  return {
    Authorization: `Bearer ${config.apifyToken}`,
    ...extra,
  };
}

async function apifyError(res: Response, label: string): Promise<Error> {
  const errText = await res.text().catch(() => "Unknown Apify error");
  return new Error(`${label} (HTTP ${res.status}): ${errText.slice(0, 300)}`);
}

// ============================================================================
// LOW-LEVEL APIFY REST ENGINE (ASYNC START + POLLING)
// ============================================================================

export interface ApifyRunOptions {
  webhooks?: ApifyWebhookDefinition[];
  maxItems?: number;
  maxTotalChargeUsd?: number;
}

export async function startApifyActorRun(
  actorId: string,
  input: Record<string, any>,
  options: ApifyRunOptions = {}
): Promise<{
  apifyRunId: string;
  defaultDatasetId: string;
  status: string;
}> {
  const normalizedActorId = actorId.replace("/", "~");
  const url = new URL(`${APIFY_API_BASE}/acts/${normalizedActorId}/runs`);
  if (options.webhooks?.length) {
    url.searchParams.set("webhooks", encodeApifyWebhooks(options.webhooks));
  }
  if (options.maxItems && options.maxItems > 0) {
    url.searchParams.set("maxItems", String(Math.trunc(options.maxItems)));
  }
  if (options.maxTotalChargeUsd && options.maxTotalChargeUsd > 0) {
    url.searchParams.set("maxTotalChargeUsd", String(options.maxTotalChargeUsd));
  }

  console.log(`[APIFY] Starting actor run: ${normalizedActorId}`);

  const res = await fetch(url, {
    method: "POST",
    headers: apifyHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    throw await apifyError(res, `Apify [${normalizedActorId}] failed to start`);
  }

  const json = await res.json();
  const run = json?.data;

  if (!run?.id || !run?.defaultDatasetId) {
    throw new Error("Apify did not return run ID or dataset ID.");
  }

  console.log(`[APIFY] Run started! ID: ${run.id}, Dataset ID: ${run.defaultDatasetId}, Status: ${run.status}`);
  return {
    apifyRunId: run.id,
    defaultDatasetId: run.defaultDatasetId,
    status: run.status,
  };
}

async function apifyGetWithRetry(url: URL, label: string, timeoutMs: number): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: apifyHeaders(),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return res;
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        lastError = await apifyError(res, label);
        await new Promise((r) => setTimeout(r, 300 * 2 ** attempt));
        continue;
      }
      throw await apifyError(res, label);
    } catch (err) {
      if (err instanceof Error && !/HTTP \d+/.test(err.message) && attempt < 2) {
        lastError = err;
        await new Promise((r) => setTimeout(r, 300 * 2 ** attempt));
        continue;
      }
      throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(label);
}

export async function getApifyRunStatus(apifyRunId: string, waitForFinishSecs = 0): Promise<{
  status: "READY" | "RUNNING" | "SUCCEEDED" | "FAILED" | "ABORTED" | "TIMED-OUT";
  defaultDatasetId: string;
  exitCode?: number;
  usageTotalUsd?: number;
}> {
  const wait = Math.min(Math.max(Math.trunc(waitForFinishSecs), 0), 60);
  const url = new URL(`${APIFY_API_BASE}/actor-runs/${apifyRunId}`);
  if (wait > 0) url.searchParams.set("waitForFinish", String(wait));

  const res = await apifyGetWithRetry(url, "Failed to check Apify run status", (wait + 10) * 1000);
  const json = await res.json();
  const data = json?.data;
  return {
    status: data?.status,
    defaultDatasetId: data?.defaultDatasetId,
    exitCode: data?.exitCode,
    usageTotalUsd: data?.usageTotalUsd,
  };
}

export async function fetchApifyDatasetItems<T = any>(
  datasetId: string,
  maxItems = 10_000
): Promise<T[]> {
  const pageSize = 1000;
  const items: T[] = [];
  let offset = 0;

  while (items.length < maxItems) {
    const url = new URL(`${APIFY_API_BASE}/datasets/${datasetId}/items`);
    url.searchParams.set("clean", "true");
    url.searchParams.set("offset", String(offset));

    const requestLimit = Math.min(pageSize, maxItems - items.length);
    url.searchParams.set("limit", String(requestLimit));
    const res = await apifyGetWithRetry(url, "Failed to fetch Apify dataset items", 20_000);
    const page = await res.json().catch(() => []);
    if (!Array.isArray(page) || page.length === 0) break;

    items.push(...(page as T[]));
    offset += page.length;
    if (page.length < requestLimit) break;
  }

  return items;
}

export async function executeApifyActorWithWait<T = any>(
  actorId: string,
  input: Record<string, any>,
  maxWaitSecs = 40
): Promise<{
  apifyRunId: string;
  defaultDatasetId: string;
  status: "SUCCEEDED";
  items: T[];
}> {
  const { apifyRunId, defaultDatasetId } = await startApifyActorRun(actorId, input);

  console.log(`[APIFY] Waiting up to ${maxWaitSecs}s for run ${apifyRunId} to conclude...`);
  const runInfo = await getApifyRunStatus(apifyRunId, maxWaitSecs);
  console.log(`[APIFY] Run status after wait: ${runInfo.status}`);

  if (runInfo.status === "SUCCEEDED") {
    const items = await fetchApifyDatasetItems<T>(defaultDatasetId);
    console.log(`[APIFY] Scrape finished! Retrieved ${items.length} records from dataset.`);
    return { apifyRunId, defaultDatasetId, status: "SUCCEEDED", items };
  }

  if (runInfo.status === "FAILED" || runInfo.status === "ABORTED" || runInfo.status === "TIMED-OUT") {
    throw new Error(`Apify actor run ${apifyRunId} terminated with status: ${runInfo.status}`);
  }

  throw new Error(
    `Apify actor run ${apifyRunId} did not finish within ${maxWaitSecs}s (status: ${runInfo.status})`
  );
}

export async function callApifyActor<T = any>(
  actorId: string,
  input: Record<string, any>,
  timeoutSecs = 45
): Promise<T[]> {
  const outcome = await executeApifyActorWithWait<T>(actorId, input, timeoutSecs);
  return outcome.items;
}

function positiveInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

/** Hard ceilings passed to Apify itself so a misconfigured input cannot over-spend or over-scrape. */
export function apifyToolRunLimits(
  toolId: string,
  input: Record<string, any>
): { maxItems?: number; maxTotalChargeUsd?: number } {
  let maxItems: number | undefined;
  if (toolId === "facebook-ads") maxItems = positiveInt(input.count, 20, 1, 100);
  else if (toolId === "linkedin-jobs") maxItems = positiveInt(input.limit, 20, 1, 100);
  else if (toolId === "google-search" || toolId === "serp-leads") {
    const queryCount = Math.max(
      String(input.queries || "")
        .split(/\r?\n/)
        .map((q) => q.trim())
        .filter(Boolean).length,
      1
    );
    maxItems = Math.min(queryCount * positiveInt(input.maxPagesPerQuery, 1, 1, 100) * 10, 1000);
  } else if (toolId === "google-maps") maxItems = positiveInt(input.maxResults, 20, 1, 500);
  else if (toolId === "website-crawler") maxItems = positiveInt(input.maxCrawlPages, 5, 1, 20);

  return {
    maxItems,
    maxTotalChargeUsd: config.apifyMaxChargeUsd,
  };
}

async function startApifyToolRun(
  toolId: string,
  input: Record<string, any>,
  options: ApifyRunOptions = {}
): Promise<{ actorId: string; apifyRunId: string; defaultDatasetId: string; status: string }> {
  let actorId: string;
  let actorInput: Record<string, any>;

  if (toolId === "facebook-ads") {
    actorId = "curious_coder/facebook-ads-library-scraper";
    const query = String(input.query || "MedSpa in Ohio");
    actorInput = {
      urls: [{ url: buildFacebookAdsUrl(query, String(input.country || "ALL")) }],
      count: Math.min(Number(input.count || 20), 100),
      "scrapePageAds.period": "",
      "scrapePageAds.activeStatus": "active",
      "scrapePageAds.sortBy": "impressions_desc",
      "scrapePageAds.countryCode": input.country || "ALL",
    };
  } else if (toolId === "linkedin-jobs") {
    actorId = "valig/linkedin-jobs-scraper";
    actorInput = {
      keywords: String(input.keywords || "Medical Director"),
      location: String(input.location || "Columbus, OH"),
      datePosted: input.datePosted ? String(input.datePosted) : "r604800",
      limit: Math.min(Number(input.limit || 20), 100),
    };
  } else if (toolId === "google-search") {
    actorId = "apify/google-search-scraper";
    actorInput = {
      queries: String(input.queries || "med spas in Columbus OH"),
      countryCode: input.countryCode ? String(input.countryCode) : "us",
      languageCode: "en",
      maxPagesPerQuery: Math.max(Number(input.maxPagesPerQuery || 1), 1),
      mobileResults: false,
      includeUnfilteredResults: false,
    };
  } else if (toolId === "serp-leads") {
    actorId = "memo23/google-search-scraper";
    const queryList = String(input.queries || "med spas near Columbus OH")
      .split(/\r?\n/)
      .map((q) => q.trim())
      .filter(Boolean);
    const enrichEmails = String(input.enrichEmails) === "true";
    actorInput = {
      queries: queryList,
      countryCode: input.countryCode ? String(input.countryCode) : "US",
      languageCode: "en",
      maxPagesPerQuery: Math.max(Number(input.maxPagesPerQuery || 1), 1),
      appendUdm14: true,
      enrichEmails,
      maxEnrichedDomainsPerPage: 3,
      qualifyByPayment: enrichEmails && String(input.qualifyByPayment) === "true",
      proxy: { useApifyProxy: true, apifyProxyGroups: ["GOOGLE_SERP"] },
    };
  } else if (toolId === "google-maps") {
    actorId = "compass/crawler-google-places";
    const searchString = `${String(input.keyword || "med spa")} in ${String(input.city || "Columbus, OH")}`;
    actorInput = {
      searchStringsArray: [searchString],
      maxCrawledPlacesPerSearch: Number(input.maxResults || 20),
      language: "en",
      skipClosedPlaces: true,
    };
  } else if (toolId === "website-crawler") {
    actorId = "apify/website-content-crawler";
    const rawUrl = String(input.url || "").trim();
    if (!rawUrl) throw new Error("website-crawler requires input.url");
    actorInput = {
      startUrls: [{ url: rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}` }],
      maxCrawlPages: Math.min(Math.max(Number(input.maxCrawlPages || 5), 1), 20),
      crawlerType: "cheerio",
    };
  } else {
    throw new Error(`Unsupported Apify tool: ${toolId}`);
  }

  const started = await startApifyActorRun(actorId, actorInput, {
    ...apifyToolRunLimits(toolId, input),
    ...options,
  });
  return { actorId, ...started };
}

export function mapApifyDatasetItems(
  toolId: string,
  items: any[],
  input: Record<string, any>
): { rawRecords: RawRecord[]; candidates: LeadCandidate[] } {
  if (toolId === "facebook-ads") {
    return mapFacebookAdsItems(items, String(input.query || "ads"));
  }
  if (toolId === "linkedin-jobs") {
    return mapLinkedinJobsItems(items, String(input.keywords || "jobs"));
  }
  if (toolId === "google-search") {
    return mapGoogleSearchItems(items, String(input.queries || "search"));
  }
  if (toolId === "serp-leads") {
    const queryList = String(input.queries || "search")
      .split(/\r?\n/)
      .map((q: string) => q.trim())
      .filter(Boolean);
    return mapSerpLeadItems(items, queryList);
  }
  if (toolId === "google-maps") {
    return mapGooglePlacesItems(items, String(input.keyword || "places"));
  }
  if (toolId === "website-crawler") {
    return mapWebsiteCrawlerItems(items, {
      url: String(input.url || ""),
      companyName: input.companyName ? String(input.companyName) : undefined,
    });
  }
  throw new Error(`No Apify dataset mapper registered for tool: ${toolId}`);
}

export { startApifyToolRun };

// ============================================================================
// DATASET NORMALIZATION MAPPERS
// ============================================================================

export function mapFacebookAdsItems(items: any[], query: string) {
  const rawRecords: RawRecord[] = [];
  const candidates: LeadCandidate[] = [];

  for (const item of items) {
    const raw: RawRecord = {
      sourceId: "apify:facebook-ads",
      sourceRef: String(item.adArchiveID || item.id || stableRef("fb_ad", JSON.stringify(item).slice(0, 1000))),
      payload: item,
    };

    // Robust Name Extraction: Checks all official Facebook Ad Library properties
    const resolvedName =
      item.page_name ||
      item.pageName ||
      item.snapshot?.page_name ||
      item.page_profile_name ||
      item.advertiser_name ||
      item.advertiserName ||
      item.title ||
      item.page_title ||
      "Facebook Advertiser";

    const adBody = item.adCreativeBody || item.adBody || item.body || item.snapshot?.body?.markup || "";
    const snapshotUrl = item.adSnapshotURL || item.snapshotUrl || item.snapshot?.ad_snapshot_url;
    const publisherPlatforms = Array.isArray(item.publisherPlatform)
      ? item.publisherPlatform.join(", ")
      : item.publisherPlatform || item.snapshot?.publisher_platform?.join(", ");

    let website = item.linkUrl || item.pageProfileUri || item.snapshot?.link_url;
    if (website && (website.includes("facebook.com") || website.includes("fb.me"))) {
      website = item.linkUrl || undefined;
    }

    const candidate: LeadCandidate = {
      name: resolvedName,
      niche: query.startsWith("http") ? "Healthcare Ads" : query,
      website: website || undefined,
      signals: [
        { type: "ad_active", value: true },
        { type: "ad_source", value: "Facebook Ad Library" },
        ...(adBody ? [{ type: "ad_creative", value: String(adBody).slice(0, 500) }] : []),
        ...(snapshotUrl ? [{ type: "ad_snapshot_url", value: snapshotUrl }] : []),
        ...(publisherPlatforms ? [{ type: "ad_platforms", value: publisherPlatforms }] : []),
        ...(item.page_likes ? [{ type: "facebook_page_likes", value: item.page_likes }] : []),
      ],
    };

    rawRecords.push(raw);
    candidates.push(candidate);
  }

  return { rawRecords, candidates };
}

export function mapLinkedinJobsItems(items: any[], keywords: string) {
  const rawRecords: RawRecord[] = [];
  const candidates: LeadCandidate[] = [];

  for (const item of items) {
    const raw: RawRecord = {
      sourceId: "apify:linkedin-jobs",
      sourceRef: String(item.id || item.url || stableRef("li_job", JSON.stringify(item).slice(0, 1000))),
      payload: item,
    };

    const decisionMaker = item.recruiterName
      ? {
          name: item.recruiterName,
          title: "Hiring Manager / Recruiter",
          confidence: "MEDIUM" as const,
        }
      : undefined;

    const locParts = item.location ? item.location.split(",") : [];
    const city = locParts[0]?.trim();
    const state = locParts[1]?.trim();

    const candidate: LeadCandidate = {
      name: item.companyName || "Hiring Employer",
      niche: keywords,
      website: item.companyUrl || undefined,
      city,
      state,
      decisionMaker,
      signals: [
        { type: "hiring_active", value: true },
        { type: "open_role", value: item.title },
        ...(item.salary ? [{ type: "role_salary", value: item.salary }] : []),
        ...(item.url ? [{ type: "job_posting_url", value: item.url }] : []),
        ...(item.recruiterUrl ? [{ type: "recruiter_linkedin", value: item.recruiterUrl }] : []),
      ],
    };

    rawRecords.push(raw);
    candidates.push(candidate);
  }

  return { rawRecords, candidates };
}

export function mapGoogleSearchItems(items: any[], queries: string) {
  const rawRecords: RawRecord[] = [];
  const candidates: LeadCandidate[] = [];

  for (const batch of items) {
    const organicResults: any[] = batch?.organicResults || [];
    const queryTerm = batch?.searchQuery?.term || queries;

    for (const res of organicResults) {
      if (!res.url) continue;

      let domain = "";
      try {
        const u = new URL(res.url);
        domain = u.hostname.replace(/^www\./, "").toLowerCase();
      } catch {
        continue;
      }

      if (SEARCH_DIRECTORY_EXCLUSIONS.has(domain)) continue;

      const raw: RawRecord = {
        sourceId: "apify:google-search",
        sourceRef: `g_search_${Buffer.from(res.url).toString("base64").substring(0, 16)}`,
        payload: { query: queryTerm, ...res },
      };

      let cleanName = res.emphasizedKeywords?.[0];
      if (!cleanName || cleanName.length < 3) {
        cleanName = res.title?.split(/[|\-–]/)[0]?.trim() || domain;
      }

      const candidate: LeadCandidate = {
        name: cleanName,
        niche: queryTerm,
        website: res.url,
        signals: [
          { type: "google_search_query", value: queryTerm },
          { type: "google_search_rank", value: res.position },
          ...(res.description ? [{ type: "meta_description", value: res.description }] : []),
        ],
      };

      rawRecords.push(raw);
      candidates.push(candidate);
    }
  }

  return { rawRecords, candidates };
}

/**
 * Maps output from memo23/google-search-scraper (the cheap SERP + optional
 * lead-enrichment actor). One input item per (query, page); each item's
 * organicResults carry the SERP entry plus, when enrichEmails was on, a
 * documented `contactEmail` field and an `emailEnrichment` object whose
 * internal shape isn't published - rather than guess at its sub-fields, that
 * whole object (and anything else the actor adds, e.g. from qualifyByPayment)
 * is left for field-discovery's auto-capture to pick up into custom_fields.
 */
export function mapSerpLeadItems(items: any[], queries: string[]) {
  const rawRecords: RawRecord[] = [];
  const candidates: LeadCandidate[] = [];
  const fallbackNiche = queries.join(", ");

  for (const page of items) {
    const organicResults: any[] = page?.organicResults || [];
    const queryTerm = page?.query || fallbackNiche;

    for (const res of organicResults) {
      if (!res.url) continue;

      let domain = "";
      try {
        domain = new URL(res.url).hostname.replace(/^www\./, "").toLowerCase();
      } catch {
        continue;
      }
      if (SEARCH_DIRECTORY_EXCLUSIONS.has(domain)) continue;

      const raw: RawRecord = {
        sourceId: "apify:serp-leads",
        sourceRef: `serp_${Buffer.from(res.url).toString("base64").substring(0, 16)}`,
        payload: { query: queryTerm, page: page?.page, ...res },
      };

      const cleanName = res.title?.split(/[|\-–]/)[0]?.trim() || domain;
      // Only the explicitly documented enrichment field - no guessing at
      // emailEnrichment's internal shape.
      const enrichedEmail: string | undefined = res.contactEmail || undefined;

      const candidate: LeadCandidate = {
        name: cleanName,
        niche: queryTerm,
        website: res.url,
        email: enrichedEmail,
        signals: [
          { type: "google_search_query", value: queryTerm },
          { type: "google_search_rank", value: res.position },
          ...(res.description ? [{ type: "meta_description", value: res.description }] : []),
          ...(enrichedEmail ? [{ type: "serp_enriched_email", value: enrichedEmail }] : []),
          // qualifyByPayment's documented top-level fields, when present
          ...(res.takesPayments !== undefined ? [{ type: "takes_payments", value: res.takesPayments }] : []),
          ...(res.paymentConfidence ? [{ type: "payment_confidence", value: res.paymentConfidence }] : []),
          ...(res.paymentProcessors ? [{ type: "payment_processors", value: res.paymentProcessors }] : []),
        ],
      };

      rawRecords.push(raw);
      candidates.push(candidate);
    }
  }

  return { rawRecords, candidates };
}

export function mapGooglePlacesItems(items: any[], keyword: string) {
  const rawRecords: RawRecord[] = [];
  const candidates: LeadCandidate[] = [];

  for (const item of items) {
    const raw: RawRecord = {
      sourceId: "apify:gmaps",
      sourceRef: String(item.placeId || item.id || stableRef("apify_g", `${item.title || item.name || ""}|${item.address || ""}|${item.phone || item.phoneUnformatted || ""}`)),
      payload: item,
    };

    const candidate: LeadCandidate = {
      name: item.title || item.name || "Unnamed Practice",
      niche: keyword,
      phone: item.phoneUnformatted || item.phone || undefined,
      website: item.website || undefined,
      address: item.address || undefined,
      city: item.city || undefined,
      state: item.state || undefined,
      zip: item.postalCode || undefined,
      lat: item.location?.lat,
      lng: item.location?.lng,
      signals: [
        ...(item.totalScore ? [{ type: "rating", value: item.totalScore }] : []),
        ...(item.reviewsCount ? [{ type: "review_count", value: item.reviewsCount }] : []),
        ...(!item.website ? [{ type: "no_website", value: true }] : []),
      ],
    };

    rawRecords.push(raw);
    candidates.push(candidate);
  }

  return { rawRecords, candidates };
}


export function mapWebsiteCrawlerItems(
  items: any[],
  input: { url: string; companyName?: string }
): { rawRecords: RawRecord[]; candidates: LeadCandidate[] } {
  const rawRecords: RawRecord[] = [];
  const candidates: LeadCandidate[] = [];

  for (const item of items) {
    const rawText = (item.text || "").slice(0, 150000); // ReDoS defense buffer

    const emailMatches = rawText.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi) || [];

    const uniqueEmails: string[] = [];
    const seenEmails = new Set<string>();

    for (const match of emailMatches) {
      const lower = match.toLowerCase();
      if (
        !seenEmails.has(lower) &&
        !lower.includes("wixpress") &&
        !lower.includes("sentry") &&
        !lower.includes("example.com")
      ) {
        seenEmails.add(lower);
        uniqueEmails.push(lower);
      }
    }

    const phoneMatches = rawText.match(/(?:\+?1\s*(?:[.-]\s*)?)?(?:\(\s*([2-9]1[02-9]|[2-9][02-8]1|[2-9][02-8][02-9])\s*\)|([2-9]1[02-9]|[2-9][02-8]1|[2-9][02-8][02-9]))\s*(?:[.-]\s*)?([2-9]1[02-9]|[2-9][02-8]1|[2-9][02-8][02-9])\s*(?:[.-]\s*)?([0-9]{4})/gi) || [];

    const raw: RawRecord = {
      sourceId: "apify:website-crawler",
      sourceRef: `web_${Buffer.from(item.url || input.url).toString("base64").slice(0, 16)}`,
      payload: item,
    };

    const primaryEmail: string | undefined = uniqueEmails[0];
    const primaryPhone: string | undefined = phoneMatches[0];

    const candidate: LeadCandidate = {
      name: input.companyName || "Discovered Clinic",
      niche: "Healthcare",
      website: item.url || input.url,
      email: primaryEmail,
      phone: primaryPhone,
      signals: [
        { type: "crawled_emails", value: uniqueEmails },
        ...(phoneMatches.length > 0 ? [{ type: "crawled_phones", value: phoneMatches.slice(0, 3) }] : []),
      ],
    };

    rawRecords.push(raw);
    candidates.push(candidate);
  }

  return { rawRecords, candidates };
}

export async function runApifyWebsiteContentCrawler(input: {
  url: string;
  companyName?: string;
}): Promise<{ rawRecords: RawRecord[]; candidates: LeadCandidate[] }> {
  const targetUrl = input.url.startsWith("http") ? input.url : `https://${input.url}`;
  const actorInput = {
    startUrls: [{ url: targetUrl }],
    maxCrawlPages: 5,
    crawlerType: "cheerio",
  };

  const items = await callApifyActor<any>("apify/website-content-crawler", actorInput, 45);
  return mapWebsiteCrawlerItems(items, input);
}
