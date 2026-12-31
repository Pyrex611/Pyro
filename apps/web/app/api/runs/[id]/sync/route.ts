import { NextRequest, NextResponse } from "next/server";
import { getDbPool } from "@/lib/db";
import { notifyChange, RUN_CHANNEL } from "@/lib/realtime";
import { config, isNeonConfigured } from "@/lib/config";
import { NeonStore } from "@pyro/core";
import {
  getApifyRunStatus,
  fetchApifyDatasetItems,
  mapApifyDatasetItems,
} from "@/lib/providers/apify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    if (!isNeonConfigured()) {
      return NextResponse.json({ error: "DATABASE_URL is not configured" }, { status: 500 });
    }

    const runId = params.id;
    const pool = getDbPool();

    const runRes = await pool.query(`SELECT * FROM runs WHERE id = $1`, [runId]);
    if (!runRes.rows.length) {
      return NextResponse.json({ error: "Run not found" }, { status: 404 });
    }

    const run = runRes.rows[0];
    const input = run.input || {};
    const apifyRunId = input.apifyRunId;
    const datasetId = input.defaultDatasetId;
    const rawToolId = input.toolId || String(run.source_id || "").split(":")[1] || "google-maps";
    const toolId = rawToolId === "gmaps" ? "google-maps" : rawToolId;

    if (!apifyRunId || !datasetId) {
      return NextResponse.json({
        runId,
        status: run.status,
        message: "This run is not tied to an external Apify run.",
      });
    }

    if (run.status === "succeeded") {
      return NextResponse.json({
        runId,
        status: "succeeded",
        recordsFound: run.records_raw,
        recordsDeduped: run.records_deduped,
        message: "Run already synced.",
      });
    }

    if (run.status === "canceled") {
      return NextResponse.json({ runId, status: "canceled" });
    }

    const apifyInfo = await getApifyRunStatus(apifyRunId);
    console.log(`[SYNC] Apify Run ${apifyRunId} Status: ${apifyInfo.status}`);

    if (apifyInfo.status === "RUNNING" || apifyInfo.status === "READY") {
      await pool.query(`UPDATE runs SET heartbeat_at = NOW() WHERE id = $1`, [runId]).catch(() => {});
      return NextResponse.json({
        runId,
        apifyRunId,
        status: "running",
        message: "Actor is still actively crawling data on Apify cloud...",
        apifyConsoleUrl: `https://console.apify.com/view/runs/${apifyRunId}`,
      });
    }

    if (apifyInfo.status === "FAILED" || apifyInfo.status === "ABORTED" || apifyInfo.status === "TIMED-OUT") {
      await pool.query(
        `UPDATE runs SET status = 'failed', error = $1, finished_at = NOW() WHERE id = $2`,
        [`Apify run terminated with status: ${apifyInfo.status}`, runId]
      );
      await notifyChange(pool, RUN_CHANNEL, { runId, status: "failed" });
      return NextResponse.json({
        runId,
        status: "failed",
        error: `Apify run terminated with status: ${apifyInfo.status}`,
      });
    }

    const items = await fetchApifyDatasetItems(datasetId);
    console.log(`[SYNC] Fetched ${items.length} items from Apify dataset ${datasetId}`);

    const { rawRecords, candidates } = mapApifyDatasetItems(toolId, items, input);

    const store = new NeonStore(config.databaseUrl);
    const batch = rawRecords.map((raw, i) => ({ raw, candidate: candidates[i]! }));
    const dedupedCount = rawRecords.length ? await store.ingestBatch(runId, `apify:${toolId}`, batch) : 0;

    await pool.query(
      `UPDATE runs
       SET records_raw = $1, records_deduped = $2, status = 'succeeded',
           spend = $3::jsonb, finished_at = NOW(), heartbeat_at = NOW()
       WHERE id = $4`,
      [
        rawRecords.length,
        dedupedCount,
        JSON.stringify(apifyInfo.usageTotalUsd != null ? { apifyUsd: apifyInfo.usageTotalUsd } : {}),
        runId,
      ]
    );

    await notifyChange(pool, RUN_CHANNEL, { runId, status: "succeeded" });

    return NextResponse.json({
      runId,
      status: "succeeded",
      recordsFound: rawRecords.length,
      recordsDeduped: dedupedCount,
      apifyConsoleUrl: `https://console.apify.com/view/runs/${apifyRunId}`,
    });
  } catch (err: any) {
    console.error("[SYNC Error]:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
