import type { Pool } from "pg";
import { NeonStore } from "@pyro/core";
import { stableRef } from "@pyro/core/normalize";
import { mapPlaceToCandidate } from "@pyro/source-gmaps";
import { config } from "@/lib/config";

const SERVICE_TIMEOUT_MS = 180_000;

export function buildLegacyGmapsPayload(input: Record<string, any>): Record<string, any> {
  const payload: Record<string, any> = {
    city: input?.city || "Columbus, OH",
    keyword: input?.keyword || "med spa",
    radius: Number(input?.radius) || 3000,
  };
  if (Array.isArray(input?.areas) && input.areas.length) payload.areas = input.areas;
  return payload;
}

export function mapLegacyGmapsResults(
  rawResults: any[],
  keyword: string
): { rawRecords: Array<{ sourceId: string; sourceRef: string; payload: any }>; candidates: any[] } {
  const rawRecords: Array<{ sourceId: string; sourceRef: string; payload: any }> = [];
  const candidates: any[] = [];
  for (const place of rawResults) {
    const raw = {
      sourceId: "gmaps",
      sourceRef: String(
        place?.place_id ||
          stableRef("cr", `${place?.name || ""}|${place?.formatted_address || ""}|${place?.formatted_phone_number || ""}`)
      ),
      payload: { ...place, searchKeyword: keyword },
    };
    rawRecords.push(raw);
    candidates.push(mapPlaceToCandidate(raw as any, keyword));
  }
  return { rawRecords, candidates };
}

export async function runLegacyGmapsScrape(
  pool: Pool,
  runId: string,
  input: Record<string, any>
): Promise<{ recordsFound: number; recordsDeduped: number }> {
  const serviceUrl = (config.gmapsServiceUrl || "").trim().replace(/\/$/, "");
  if (!serviceUrl) {
    throw new Error("GMAPS_SERVICE_URL is not configured.");
  }

  const res = await fetch(`${serviceUrl}/scrape`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(config.gmapsServiceToken ? { authorization: `Bearer ${config.gmapsServiceToken}` } : {}),
    },
    body: JSON.stringify(buildLegacyGmapsPayload(input)),
    signal: AbortSignal.timeout(SERVICE_TIMEOUT_MS),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "Unknown scraper error");
    throw new Error(`Legacy GMaps scraper returned ${res.status}: ${errText.slice(0, 300)}`);
  }

  const data = await res.json().catch(() => ({}));
  const rawResults: any[] = Array.isArray(data?.results) ? data.results : [];
  const keyword = String(input?.keyword || "med spa");
  const { rawRecords, candidates } = mapLegacyGmapsResults(rawResults, keyword);

  const store = new NeonStore(config.databaseUrl);
  let dedupedCount = 0;
  try {
    dedupedCount = rawRecords.length ? await store.ingestBatch(runId, "gmaps", rawRecords.map((raw, i) => ({ raw, candidate: candidates[i]! }))) : 0;
  } finally {
    await store.close().catch(() => {});
  }

  return { recordsFound: rawRecords.length, recordsDeduped: dedupedCount };
}
