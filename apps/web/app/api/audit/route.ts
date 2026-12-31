import { NextResponse } from "next/server";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { handleRouteError } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    if (!isNeonConfigured()) return NextResponse.json({ items: [] });
    const res = await getDbPool()
      .query(`SELECT id, action, actor, details, created_at FROM audit_log ORDER BY created_at DESC LIMIT 100`)
      .catch(() => ({ rows: [] }));
    return NextResponse.json({ items: res.rows });
  } catch (err) {
    return handleRouteError(err, "api.audit.list_failed");
  }
}
