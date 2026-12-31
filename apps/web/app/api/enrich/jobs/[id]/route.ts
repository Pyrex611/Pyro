import { NextResponse } from "next/server";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { apiError, handleRouteError, isUuid } from "@/lib/api";
import { getJob } from "@/lib/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    if (!isNeonConfigured()) return apiError(500, "DATABASE_URL is not configured", "config_error");
    if (!isUuid(params.id)) return apiError(400, "Job id must be a valid UUID", "validation_error");
    const job = await getJob(getDbPool(), params.id);
    if (!job) return apiError(404, "Job not found", "not_found");
    return NextResponse.json({ job });
  } catch (err) {
    return handleRouteError(err, "api.enrich.job.get_failed");
  }
}
