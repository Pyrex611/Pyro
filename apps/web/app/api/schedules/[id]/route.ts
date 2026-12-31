import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { apiError, handleRouteError, isUuid, readJsonBody, writeAudit } from "@/lib/api";
import { deleteSchedule, setScheduleEnabled } from "@/lib/schedules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PatchSchema = z.object({ enabled: z.boolean() });

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    if (!isNeonConfigured()) return apiError(500, "DATABASE_URL is not configured", "config_error");
    if (!isUuid(params.id)) return apiError(400, "Schedule id must be a valid UUID", "validation_error");
    const parsed = await readJsonBody(req, PatchSchema);
    if (!parsed.ok) return parsed.response;
    const pool = getDbPool();
    const schedule = await setScheduleEnabled(pool, params.id, parsed.data.enabled);
    if (!schedule) return apiError(404, "Schedule not found", "not_found");
    await writeAudit(pool, "schedule.updated", "operator", { scheduleId: params.id, enabled: parsed.data.enabled });
    return NextResponse.json({ ok: true, schedule });
  } catch (err) {
    return handleRouteError(err, "api.schedules.update_failed");
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    if (!isNeonConfigured()) return apiError(500, "DATABASE_URL is not configured", "config_error");
    if (!isUuid(params.id)) return apiError(400, "Schedule id must be a valid UUID", "validation_error");
    const pool = getDbPool();
    const deleted = await deleteSchedule(pool, params.id);
    if (!deleted) return apiError(404, "Schedule not found", "not_found");
    await writeAudit(pool, "schedule.deleted", "operator", { scheduleId: params.id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleRouteError(err, "api.schedules.delete_failed");
  }
}
