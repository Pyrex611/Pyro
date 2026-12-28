import { NextRequest, NextResponse } from "next/server";
import { getDbPool } from "@/lib/db";
import { config, isNeonConfigured } from "@/lib/config";
import { NeonStore } from "@pyro/core";
import { stableRef } from "@pyro/core/normalize";
import { mapPlaceToCandidate } from "@pyro/source-gmaps";
import { chargeBudget, BudgetExceededError } from "@/lib/budget";
import { getToolSpec } from "@/lib/tool-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60; // 60s timeout

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const runId = params.id;

  if (!isNeonConfigured()) {
    return NextResponse.json({ error: "DATABASE_URL is not configured" }, { status: 500 });
  }

  const pool = getDbPool();
  const store = new NeonStore(config.databaseUrl);

  try {
    const runRes = await pool.query(`SELECT * FROM runs WHERE id = $1`, [runId]);
    if (!runRes.rows.length) {
      return NextResponse.json({ error: "Run not found" }, { status: 404 });
    }

    const run = runRes.rows[0];
    if (!String(run.source_id || "").startsWith("gmaps")) {
      return NextResponse.json({ error: "This run is not a legacy GMaps run." }, { status: 400 });
    }
    const input = run.input;

    const toolSpec = getToolSpec("gmaps", "legacy-scrape");
    if (toolSpec) {
      await chargeBudget(pool, toolSpec.estimateUnits(input || {}), {
        providerId: "gmaps",
        toolId: "legacy-scrape",
        runId,
      });
    }

    await pool.query(
      `UPDATE runs SET status = 'running', started_at = NOW(), heartbeat_at = NOW() WHERE id = $1`,
      [runId]
    );

    const scraperPayload = {
      city: input?.city || "Columbus, OH",
      keyword: input?.keyword || "med spa",
      radius: input?.radius || 3000,
      areas: input?.areas && input?.areas.length ? input.areas : undefined,
    };

    console.log(`[EXECUTE] Calling scraper endpoint: ${config.gmapsServiceUrl}/scrape`);

    const scraperRes = await fetch(`${config.gmapsServiceUrl.replace(/\/$/, "")}/scrape`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(config.gmapsServiceToken ? { authorization: `Bearer ${config.gmapsServiceToken}` } : {}),
      },
      body: JSON.stringify(scraperPayload),
      signal: AbortSignal.timeout(55000),
    });

    if (!scraperRes.ok) {
      const errText = await scraperRes.text().catch(() => "Unknown scraper error");
      throw new Error(`Scraper returned ${scraperRes.status}: ${errText.slice(0, 300)}`);
    }

    const data = await scraperRes.json();
    const rawResults: any[] = data?.results ?? [];

    const candidates = rawResults.map((place: any) => {
      const raw = {
        sourceId: "gmaps",
        sourceRef: String(place.place_id || stableRef("cr", `${place.name || ""}|${place.formatted_address || ""}|${place.formatted_phone_number || ""}`)),
        payload: { ...place, searchKeyword: input?.keyword || "healthcare" },
      };
      const candidate = mapPlaceToCandidate(raw, input?.keyword || "healthcare");
      return { raw, candidate };
    });

    const dedupedCount = await store.ingestBatch(runId, "gmaps", candidates);

    await pool.query(
      `UPDATE runs SET
         records_raw = $1,
         records_deduped = $2,
         status = 'succeeded',
         finished_at = NOW()
       WHERE id = $3`,
      [rawResults.length, dedupedCount, runId]
    );

    return NextResponse.json({
      ok: true,
      recordsFound: rawResults.length,
      recordsDeduped: dedupedCount,
      status: "succeeded",
    });
  } catch (err: any) {
    if (err instanceof BudgetExceededError) {
      await pool
        .query(`UPDATE runs SET status = 'failed', error = $1, finished_at = NOW() WHERE id = $2`, [
          err.message,
          runId,
        ])
        .catch(() => {});
      return NextResponse.json(
        { error: err.message, code: "budget_exceeded", unit: err.unit, cap: err.cap, remaining: err.remaining },
        { status: 402 }
      );
    }
    console.error("[EXECUTE Error]:", err);
    await pool.query(
      `UPDATE runs SET status = 'failed', error = $1, finished_at = NOW() WHERE id = $2`,
      [err.message, runId]
    );
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}