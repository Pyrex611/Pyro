import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { apiError, handleRouteError, readJsonBody } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const StageSchema = z.object({
  targetProvider: z.string().min(1).max(64),
  targetTool: z.string().min(1).max(128),
  payload: z.record(z.string(), z.unknown()),
});

export async function POST(req: NextRequest) {
  try {
    if (!isNeonConfigured()) {
      return apiError(500, "DATABASE_URL is missing", "config_error");
    }
    const parsed = await readJsonBody(req, StageSchema);
    if (!parsed.ok) return parsed.response;
    const { targetProvider, targetTool, payload } = parsed.data;

    const pool = getDbPool();
    const res = await pool.query(
      `INSERT INTO pipeline_stages (target_provider, target_tool, payload)
       VALUES ($1, $2, $3) RETURNING id`,
      [targetProvider, targetTool, JSON.stringify(payload)]
    );

    return NextResponse.json({ stageId: res.rows[0].id }, { status: 201 });
  } catch (err) {
    return handleRouteError(err, "api.pipeline.stage_failed");
  }
}
