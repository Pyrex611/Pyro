import { NextRequest, NextResponse } from "next/server";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { apiError, handleRouteError, isUuid } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    if (!isNeonConfigured()) {
      return apiError(500, "DATABASE_URL is missing", "config_error");
    }
    if (!isUuid(params.id)) {
      return apiError(400, "Stage id must be a valid UUID", "validation_error");
    }

    const pool = getDbPool();
    const res = await pool.query(
      `SELECT target_provider, target_tool, payload, created_at 
       FROM pipeline_stages 
       WHERE id = $1 AND expires_at > NOW()`,
      [params.id]
    );

    if (!res.rows.length) {
      return apiError(404, "Pipeline stage not found or expired", "not_found");
    }

    return NextResponse.json({ stage: res.rows[0] });
  } catch (err) {
    return handleRouteError(err, "api.pipeline.stage_get_failed");
  }
}