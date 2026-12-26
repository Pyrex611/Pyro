import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { config, isNeonConfigured } from "@/lib/config";
import { getDbPool } from "@/lib/db";
import {
  advanceWorkflowRun,
  failWorkflowFromApifyEvent,
} from "@/lib/workflows/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function secretMatches(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  return providedBuf.length === expectedBuf.length && timingSafeEqual(providedBuf, expectedBuf);
}

export async function POST(req: NextRequest) {
  if (!config.webhookSecret) {
    return NextResponse.json(
      { error: "PYRO_WEBHOOK_SECRET is not configured; Apify webhook ingestion is disabled." },
      { status: 503 }
    );
  }
  if (!isNeonConfigured()) {
    return NextResponse.json({ error: "DATABASE_URL is not configured" }, { status: 500 });
  }

  const provided =
    req.nextUrl.searchParams.get("token") ||
    req.headers.get("x-pyro-webhook-secret") ||
    "";
  if (!secretMatches(provided, config.webhookSecret)) {
    return NextResponse.json({ error: "Invalid webhook token" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const eventType = String((body as any).eventType || "");
  const resource = ((body as any).resource && typeof (body as any).resource === "object"
    ? (body as any).resource
    : {}) as Record<string, any>;
  const eventData = ((body as any).eventData && typeof (body as any).eventData === "object"
    ? (body as any).eventData
    : {}) as Record<string, any>;
  const apifyRunId = String(resource.id || eventData.actorRunId || "");
  const resourceStatus = String(resource.status || "");

  if (!apifyRunId) {
    return NextResponse.json({ ok: true, ignored: true, reason: "missing_apify_run_id" });
  }

  const pool = getDbPool();
  const stepRes = await pool.query(
    `SELECT workflow_run_id FROM workflow_steps WHERE apify_run_id = $1 LIMIT 1`,
    [apifyRunId]
  );
  if (!stepRes.rows.length) {
    return NextResponse.json({ ok: true, ignored: true, reason: "no_matching_workflow_step" });
  }
  const workflowRunId = String(stepRes.rows[0].workflow_run_id);

  const failed =
    ["ACTOR.RUN.FAILED", "ACTOR.RUN.ABORTED", "ACTOR.RUN.TIMED_OUT"].includes(eventType) ||
    ["FAILED", "ABORTED", "TIMED-OUT"].includes(resourceStatus);
  if (failed) {
    const message =
      [resource.statusMessage, eventType, resourceStatus].filter(Boolean).join(" / ") ||
      "Apify actor run failed";
    const result = await failWorkflowFromApifyEvent(apifyRunId, eventType, message);
    return NextResponse.json({ ok: true, workflowRunId: result?.workflowRunId ?? workflowRunId, status: "failed" });
  }

  const succeeded = eventType === "ACTOR.RUN.SUCCEEDED" || resourceStatus === "SUCCEEDED";
  if (!succeeded) {
    return NextResponse.json({ ok: true, ignored: true, reason: "unhandled_event", eventType });
  }

  try {
    const detail = await advanceWorkflowRun(workflowRunId);
    return NextResponse.json({
      ok: true,
      workflowRunId,
      status: detail?.run.status ?? "unknown",
    });
  } catch (err: any) {
    console.error("[Apify webhook advance error]:", err);
    return NextResponse.json({ error: err?.message || "Failed to advance workflow" }, { status: 500 });
  }
}
