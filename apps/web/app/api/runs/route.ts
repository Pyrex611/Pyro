import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDbPool } from "@/lib/db";
import { config, isNeonConfigured } from "@/lib/config";
import { NeonStore, type LeadCandidate, type RawRecord } from "@pyro/core";
import { searchNppesRegistry } from "@/lib/providers/nppes";
import { startApifyToolRun } from "@/lib/providers/apify";
import { executeMoltsetsTool, executeTregTool, loadExcludedDomains } from "@/lib/provider-dispatch";
import { chargeBudget, BudgetExceededError } from "@/lib/budget";
import { getToolSpec } from "@/lib/tool-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const RunPayloadSchema = z.object({
  source: z.string().min(1),
  tool: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
});

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function markRunFailed(pool: ReturnType<typeof getDbPool>, runId: string, err: unknown): Promise<void> {
  await pool
    .query(
      `UPDATE runs SET status = 'failed', error = $1, finished_at = NOW(), heartbeat_at = NOW() WHERE id = $2`,
      [errorMessage(err), runId]
    )
    .catch(() => {});
}

export async function GET() {
  try {
    if (!isNeonConfigured()) {
      return NextResponse.json({ runs: [] });
    }
    const pool = getDbPool();
    const { rows } = await pool.query(`SELECT * FROM runs ORDER BY created_at DESC LIMIT 50`);
    return NextResponse.json({ runs: rows });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!isNeonConfigured()) {
      return NextResponse.json(
        { error: "DATABASE_URL is missing. Please configure it in your environment variables." },
        { status: 500 }
      );
    }

    const json = await req.json().catch(() => null);
    const parsed = RunPayloadSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid run payload", details: parsed.error.issues.map((i) => i.message) },
        { status: 400 }
      );
    }

    const { source: providerId, tool: toolId, input } = parsed.data;
    const toolSpec = getToolSpec(providerId, toolId);
    if (!toolSpec) {
      return NextResponse.json(
        { error: `Unknown provider/tool combination: ${providerId}:${toolId}` },
        { status: 400 }
      );
    }

    const pool = getDbPool();
    const store = new NeonStore(config.databaseUrl);

    // 1. NPPES FEDERAL MEDICAL REGISTRY (free discovery)
    if (providerId === "nppes") {
      const insertRes = await pool.query(
        `INSERT INTO runs (source_id, input, status, started_at)
         VALUES ($1, $2, 'running', NOW()) RETURNING id`,
        [`nppes:${toolId}`, JSON.stringify(input)]
      );
      const runId: string = insertRes.rows[0].id;

      try {
        await chargeBudget(pool, toolSpec.estimateUnits(input), { providerId, toolId, runId });

        const { rawRecords, candidates, meta } = await searchNppesRegistry({
          city: input.city ? String(input.city) : undefined,
          state: input.state ? String(input.state) : undefined,
          postal_code: input.postal_code ? String(input.postal_code) : undefined,
          taxonomy_description: input.taxonomy_description ? String(input.taxonomy_description) : undefined,
          enumeration_type: (input.enumeration_type as any) || "",
          limit: Number(input.limit || 20),
        });

        const batch = rawRecords.map((raw, i) => ({ raw, candidate: candidates[i]! }));
        const dedupedCount = rawRecords.length ? await store.ingestBatch(runId, `nppes:${toolId}`, batch) : 0;

        await pool.query(
          `UPDATE runs
           SET records_raw = $1, records_deduped = $2, result_meta = $3::jsonb,
               status = 'succeeded', finished_at = NOW(), heartbeat_at = NOW()
           WHERE id = $4`,
          [rawRecords.length, dedupedCount, JSON.stringify(meta), runId]
        );

        return NextResponse.json({
          runId,
          status: "succeeded",
          recordsFound: rawRecords.length,
          recordsDeduped: dedupedCount,
          meta,
        });
      } catch (err) {
        await markRunFailed(pool, runId, err);
        throw err;
      }
    }

    // 2. APIFY ASYNC DISPATCH
    if (providerId === "apify") {
      const insertRes = await pool.query(
        `INSERT INTO runs (source_id, input, status)
         VALUES ($1, $2, 'queued') RETURNING id`,
        [`apify:${toolId}`, JSON.stringify({ ...input, toolId })]
      );
      const runId: string = insertRes.rows[0].id;

      try {
        await chargeBudget(pool, toolSpec.estimateUnits(input), { providerId, toolId, runId });
        const { actorId, apifyRunId, defaultDatasetId } = await startApifyToolRun(toolId, input);

        await pool.query(
          `UPDATE runs
           SET status = 'running', started_at = NOW(), heartbeat_at = NOW(), input = $1::jsonb
           WHERE id = $2`,
          [JSON.stringify({ ...input, toolId, actorId, apifyRunId, defaultDatasetId }), runId]
        );

        return NextResponse.json(
          {
            runId,
            apifyRunId,
            status: "running",
            message: "Actor run dispatched to Apify cloud. Reconciling asynchronously.",
            apifyConsoleUrl: `https://console.apify.com/view/runs/${apifyRunId}`,
          },
          { status: 202 }
        );
      } catch (err) {
        await markRunFailed(pool, runId, err);
        throw err;
      }
    }

    // 3. MOLTSETS B2B DISPATCH
    if (providerId === "moltsets") {
      const insertRes = await pool.query(
        `INSERT INTO runs (source_id, input, status, started_at)
         VALUES ($1, $2, 'running', NOW()) RETURNING id`,
        [`moltsets:${toolId}`, JSON.stringify(input)]
      );
      const runId: string = insertRes.rows[0].id;

      try {
        await chargeBudget(pool, toolSpec.estimateUnits(input), { providerId, toolId, runId });
        const excludedDomains = await loadExcludedDomains(pool);
        const { rawRecords, candidates } = await executeMoltsetsTool(toolId, input, { excludedDomains });
        const batch = rawRecords.map((raw, i) => ({ raw, candidate: candidates[i]! }));
        const dedupedCount = rawRecords.length ? await store.ingestBatch(runId, `moltsets:${toolId}`, batch) : 0;

        await pool.query(
          `UPDATE runs
           SET records_raw = $1, records_deduped = $2, status = 'succeeded',
               finished_at = NOW(), heartbeat_at = NOW()
           WHERE id = $3`,
          [rawRecords.length, dedupedCount, runId]
        );

        return NextResponse.json({
          runId,
          status: "succeeded",
          recordsFound: rawRecords.length,
          recordsDeduped: dedupedCount,
        });
      } catch (err) {
        await markRunFailed(pool, runId, err);
        throw err;
      }
    }

    // 4. TREG.TO TOOL GATEWAY (routed pay-per-call discovery & contacts)
    if (providerId === "treg") {
      const insertRes = await pool.query(
        `INSERT INTO runs (source_id, input, status, started_at)
         VALUES ($1, $2, 'running', NOW()) RETURNING id`,
        [`treg:${toolId}`, JSON.stringify({ ...input, toolId })]
      );
      const runId: string = insertRes.rows[0].id;

      try {
        await chargeBudget(pool, toolSpec.estimateUnits(input), { providerId, toolId, runId });
        const { rawRecords, candidates, metadata } = await executeTregTool(toolId, input);
        const batch = rawRecords.map((raw, i) => ({ raw, candidate: candidates[i]! }));
        const dedupedCount = rawRecords.length ? await store.ingestBatch(runId, `treg:${toolId}`, batch) : 0;
        const spend = metadata?.costUsd != null ? { tregUsd: Number(metadata.costUsd) } : {};

        await pool.query(
          `UPDATE runs
           SET records_raw = $1, records_deduped = $2, result_meta = $3::jsonb, spend = $4::jsonb,
               status = 'succeeded', finished_at = NOW(), heartbeat_at = NOW()
           WHERE id = $5`,
          [rawRecords.length, dedupedCount, JSON.stringify(metadata || {}), JSON.stringify(spend), runId]
        );

        return NextResponse.json({
          runId,
          status: "succeeded",
          recordsFound: rawRecords.length,
          recordsDeduped: dedupedCount,
          meta: metadata,
        });
      } catch (err) {
        await markRunFailed(pool, runId, err);
        throw err;
      }
    }

    // 5. SELF-HOSTED GMAPS BASE SHELL (awaits deployment)
    if (providerId === "gmaps") {
      return NextResponse.json(
        { error: "Self-hosted GMaps scraper is currently offline. Please deploy and configure GMAPS_SERVICE_URL to activate." },
        { status: 503 }
      );
    }

    // 5. SYNTHETIC LOCAL MOCK DISPATCH
    if (providerId === "mock") {
      const insertRes = await pool.query(
        `INSERT INTO runs (source_id, input, status, started_at) VALUES ('mock', '{}', 'running', NOW()) RETURNING id`
      );
      const runId: string = insertRes.rows[0].id;

      try {
        const timestamp = Date.now();
        const rawRecords: RawRecord[] = [
          { sourceId: "mock", sourceRef: `m1_${timestamp}`, payload: { name: "Glow Aesthetics" } },
          { sourceId: "mock", sourceRef: `m2_${timestamp}`, payload: { name: "Columbus Skin Lab" } },
        ];
        const candidates: LeadCandidate[] = [
          {
            name: "Glow Aesthetics",
            niche: "med spa",
            phone: "+16145550101",
            website: "https://glowaesthetics.example.com",
            city: "Columbus",
            state: "OH",
            decisionMaker: { name: "Dr. Sarah Vance", title: "Medical Director", confidence: "HIGH" },
            signals: [{ type: "ad_active", value: true }, { type: "rating", value: 4.9 }],
          },
          {
            name: "Columbus Skin Lab",
            niche: "med spa",
            phone: "+16145550102",
            city: "Columbus",
            state: "OH",
            signals: [{ type: "no_website", value: true }],
          },
        ];

        const batch = rawRecords.map((raw, i) => ({ raw, candidate: candidates[i]! }));
        const dedupedCount = await store.ingestBatch(runId, "mock:synthetic", batch);

        await pool.query(
          `UPDATE runs SET records_raw = $1, records_deduped = $2, status = 'succeeded', finished_at = NOW() WHERE id = $3`,
          [rawRecords.length, dedupedCount, runId]
        );

        return NextResponse.json({
          runId,
          status: "succeeded",
          recordsFound: rawRecords.length,
          recordsDeduped: dedupedCount,
        });
      } catch (err) {
        await markRunFailed(pool, runId, err);
        throw err;
      }
    }

    return NextResponse.json(
      { error: `No dispatcher registered for provider: ${providerId}` },
      { status: 400 }
    );
  } catch (err: any) {
    if (err instanceof BudgetExceededError) {
      return NextResponse.json(
        { error: err.message, code: "budget_exceeded", unit: err.unit, cap: err.cap, remaining: err.remaining },
        { status: 402 }
      );
    }
    console.error("[POST /api/runs error]:", err);
    return NextResponse.json({ error: err?.message || "Internal server error" }, { status: 500 });
  }
}
