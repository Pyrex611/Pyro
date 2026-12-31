import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { apiError, handleRouteError, readJsonBody, writeAudit } from "@/lib/api";
import { createSchedule, listSchedules } from "@/lib/schedules";
import { getWorkflowDefinition, normalizeWorkflowInput, WorkflowInputError } from "@/lib/workflows/definitions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ScheduleSchema = z.object({
  name: z.string().min(1).max(120),
  workflowId: z.string().min(1).max(120),
  input: z.record(z.string(), z.unknown()).default({}),
  intervalMinutes: z.number().int().min(1).max(60 * 24 * 30),
});

export async function GET() {
  try {
    if (!isNeonConfigured()) return NextResponse.json({ schedules: [] });
    const schedules = await listSchedules(getDbPool()).catch(() => []);
    return NextResponse.json({ schedules });
  } catch (err) {
    return handleRouteError(err, "api.schedules.list_failed");
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!isNeonConfigured()) return apiError(500, "DATABASE_URL is not configured", "config_error");
    const parsed = await readJsonBody(req, ScheduleSchema);
    if (!parsed.ok) return parsed.response;
    const { name, workflowId, input, intervalMinutes } = parsed.data;

    const definition = getWorkflowDefinition(workflowId);
    if (!definition) return apiError(400, `Unknown workflow: ${workflowId}`, "unknown_workflow");

    let normalizedInput: Record<string, any>;
    try {
      normalizedInput = normalizeWorkflowInput(definition, input);
    } catch (err) {
      if (err instanceof WorkflowInputError) return apiError(400, err.message, "validation_error");
      throw err;
    }

    const pool = getDbPool();
    const schedule = await createSchedule(pool, {
      name,
      workflowId,
      input: normalizedInput,
      intervalMinutes,
    });
    await writeAudit(pool, "schedule.created", "operator", {
      scheduleId: schedule.id,
      workflowId,
      intervalMinutes,
    });
    return NextResponse.json({ ok: true, schedule }, { status: 201 });
  } catch (err) {
    return handleRouteError(err, "api.schedules.create_failed");
  }
}
