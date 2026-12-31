import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { config, isNeonConfigured } from "@/lib/config";
import { getDbPool } from "@/lib/db";
import { apiError, handleRouteError } from "@/lib/api";
import { logEvent } from "@/lib/log";
import { processDueJobs } from "@/lib/jobs";
import { runDueSchedules } from "@/lib/schedules";
import { advanceWorkflowRun } from "@/lib/workflows/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function secretMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function authorized(req: NextRequest): boolean {
  if (!config.cronSecret) return true;
  const header = req.headers.get("authorization") || "";
  const provided = header.replace(/^Bearer\s+/i, "") || req.nextUrl.searchParams.get("token") || "";
  return secretMatches(provided, config.cronSecret);
}

async function runTick(req: NextRequest) {
  if (!isNeonConfigured()) return apiError(503, "DATABASE_URL is not configured", "config_error");
  if (!authorized(req)) return apiError(401, "Invalid cron secret", "unauthorized");
  const pool = getDbPool();
  const jobs = await processDueJobs(pool, 10);
  const schedules = await runDueSchedules(pool, 10);

  const active = await pool.query(
    `SELECT id FROM workflow_runs WHERE status IN ('queued', 'waiting') ORDER BY updated_at ASC LIMIT 10`
  );
  let workflowsAdvanced = 0;
  const workflowErrors: Array<{ id: string; error: string }> = [];
  for (const row of active.rows) {
    try {
      await advanceWorkflowRun(String(row.id));
      workflowsAdvanced++;
    } catch (err: any) {
      workflowErrors.push({ id: String(row.id), error: err?.message || String(err) });
    }
  }

  logEvent("info", "cron.tick", {
    jobsProcessed: jobs.length,
    schedulesProcessed: schedules.length,
    workflowsAdvanced,
    workflowErrors: workflowErrors.length,
  });
  return NextResponse.json({
    ok: true,
    jobsProcessed: jobs.length,
    jobs,
    schedulesProcessed: schedules.length,
    schedules,
    workflowsAdvanced,
    workflowErrors,
  });
}

export async function GET(req: NextRequest) {
  try {
    return await runTick(req);
  } catch (err) {
    return handleRouteError(err, "api.cron.tick_failed");
  }
}

export async function POST(req: NextRequest) {
  try {
    return await runTick(req);
  } catch (err) {
    return handleRouteError(err, "api.cron.tick_failed");
  }
}
