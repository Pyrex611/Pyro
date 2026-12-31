import { NextRequest, NextResponse } from "next/server";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { chargeBudget, BudgetExceededError } from "@/lib/budget";
import { getToolSpec } from "@/lib/tool-catalog";
import { runLegacyGmapsScrape } from "@/lib/providers/gmaps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300; // legacy scraper runs synchronously (up to ~3 min)

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const runId = params.id;

  if (!isNeonConfigured()) {
    return NextResponse.json({ error: "DATABASE_URL is not configured" }, { status: 500 });
  }

  const pool = getDbPool();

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

    const { recordsFound, recordsDeduped } = await runLegacyGmapsScrape(pool, runId, input || {});

    await pool.query(
      `UPDATE runs SET
         records_raw = $1,
         records_deduped = $2,
         status = 'succeeded',
         finished_at = NOW(),
         heartbeat_at = NOW()
       WHERE id = $3`,
      [recordsFound, recordsDeduped, runId]
    );

    return NextResponse.json({
      ok: true,
      recordsFound,
      recordsDeduped,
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