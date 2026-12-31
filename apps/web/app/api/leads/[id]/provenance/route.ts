import { NextResponse } from "next/server";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { apiError, handleRouteError, isUuid } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    if (!isNeonConfigured()) return apiError(500, "DATABASE_URL is not configured", "config_error");
    if (!isUuid(params.id)) return apiError(400, "Lead id must be a valid UUID", "validation_error");
    const pool = getDbPool();
    const res = await pool.query(
      `SELECT ls.source_id, ls.source_ref, ls.confidence_tier, ls.fields_provided, ls.first_seen_at,
              ls.run_id, r.status AS run_status, r.created_at AS run_created_at
       FROM lead_sources ls
       LEFT JOIN runs r ON r.id = ls.run_id
       WHERE ls.lead_id = $1
       ORDER BY ls.first_seen_at DESC
       LIMIT 50`,
      [params.id]
    );
    return NextResponse.json({ items: res.rows });
  } catch (err) {
    return handleRouteError(err, "api.leads.provenance_failed");
  }
}
