import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { apiError, handleRouteError, readJsonBody } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MappingSchema = z.object({
  sourceId: z.string().min(1).max(120),
  mappings: z.record(z.string(), z.string()),
  customDefinitions: z.array(z.unknown()).optional(),
});

export async function GET(req: NextRequest) {
  try {
    if (!isNeonConfigured()) {
      return NextResponse.json({ mappings: {} });
    }
    const sourceId = req.nextUrl.searchParams.get("sourceId");
    if (!sourceId) {
      return apiError(400, "sourceId is required", "validation_error");
    }

    const pool = getDbPool();
    const { rows } = await pool.query(
      `SELECT mappings, custom_definitions FROM source_field_mappings WHERE source_id = $1`,
      [sourceId]
    );

    return NextResponse.json({
      sourceId,
      mappings: rows[0]?.mappings || {},
      customDefinitions: rows[0]?.custom_definitions || [],
    });
  } catch (err) {
    return handleRouteError(err, "api.mappings.get_failed");
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!isNeonConfigured()) {
      return apiError(500, "DATABASE_URL is not configured", "config_error");
    }
    const parsed = await readJsonBody(req, MappingSchema);
    if (!parsed.ok) return parsed.response;
    const { sourceId, mappings, customDefinitions } = parsed.data;
    const pool = getDbPool();

    await pool.query(
      `INSERT INTO source_field_mappings (source_id, mappings, custom_definitions, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (source_id) DO UPDATE SET
         mappings = EXCLUDED.mappings,
         custom_definitions = EXCLUDED.custom_definitions,
         updated_at = NOW()`,
      [sourceId, JSON.stringify(mappings), JSON.stringify(customDefinitions || [])]
    );

    return NextResponse.json({ ok: true, sourceId });
  } catch (err) {
    return handleRouteError(err, "api.mappings.save_failed");
  }
}
