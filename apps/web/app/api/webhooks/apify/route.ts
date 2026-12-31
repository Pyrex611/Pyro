import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { config, isNeonConfigured } from "@/lib/config";
import { apiError, handleRouteError, readJsonBody } from "@/lib/api";
import { getDbPool } from "@/lib/db";
import {
  advanceWorkflowRun,
  failWorkflowFromApifyEvent,
} from "@/lib/workflows/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const WebhookSchema = z
  .object({
    eventType: z.string().optional(),
    resource: z.record(z.string(), z.unknown()).optional(),
    eventData: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

function secretMatches(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  return providedBuf.length === expectedBuf.length && timingSafeEqual(providedBuf, expectedBuf);
}

export async function POST(req: NextRequest) {
  if (!config.webhookSecret) {
    return apiError(503, "PYRO_WEBHOOK_SECRET is not configured; Apify webhook ingestion is disabled.", "config_error");
  }
  if (!isNeonConfigured()) {
    return apiError(500, "DATABASE_URL is not configured", "config_error");
  }

  const provided =
    req.nextUrl.searchParams.get("token") ||
    req.headers.get("x-pyro-webhook-secret") ||
    "";
  if (!secretMatches(provided, config.webhookSecret)) {
    return apiError(401, "Invalid webhook token", "unauthorized");
  }

  const parsed = await readJsonBody(req, WebhookSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const eventType = String(body.eventType || "");
  const resource = (body.resource || {}) as Record<string, any>;
  const eventData = (body.eventData || {}) as Record<string, any>;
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
  } catch (err) {
    return handleRouteError(err, "api.webhooks.apify_failed");
  }
}
