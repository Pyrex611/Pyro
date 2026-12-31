import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { apiError, handleRouteError, readJsonBody } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SuppressionSchema = z.object({
  kind: z.enum(["email", "domain", "phone"]),
  value: z.string().trim().min(1).max(320),
  reason: z.string().max(500).optional(),
});

export async function GET(req: NextRequest) {
  try {
    if (!isNeonConfigured()) {
      return NextResponse.json({ items: [], count: 0 });
    }
    const pool = getDbPool();
    const kind = req.nextUrl.searchParams.get("kind");

    let sql = `SELECT id, kind, value, reason, created_at FROM suppression`;
    const params: any[] = [];
    if (kind && (kind === "domain" || kind === "email" || kind === "phone")) {
      sql += ` WHERE kind = $1`;
      params.push(kind);
    }
    sql += ` ORDER BY created_at DESC LIMIT 200`;

    const { rows } = await pool.query(sql, params);
    return NextResponse.json({ items: rows, count: rows.length });
  } catch (err) {
    return handleRouteError(err, "api.suppression.list_failed");
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!isNeonConfigured()) return apiError(500, "DATABASE_URL is not configured", "config_error");
    const parsed = await readJsonBody(req, SuppressionSchema);
    if (!parsed.ok) return parsed.response;
    const { kind, value, reason } = parsed.data;
    const cleanValue = value.toLowerCase();

    await getDbPool().query(
      `INSERT INTO suppression (kind, value, reason)
       VALUES ($1, $2, $3)
       ON CONFLICT (kind, value) DO UPDATE SET reason = EXCLUDED.reason`,
      [kind, cleanValue, reason || "Manually added via suppression manager"]
    );

    return NextResponse.json({ ok: true, value: cleanValue }, { status: 201 });
  } catch (err) {
    return handleRouteError(err, "api.suppression.add_failed");
  }
}

export async function DELETE(req: NextRequest) {
  try {
    if (!isNeonConfigured()) return apiError(500, "DATABASE_URL is not configured", "config_error");
    const id = req.nextUrl.searchParams.get("id");
    if (!id || !/^\d+$/.test(id)) {
      return apiError(400, "id must be a numeric suppression id", "validation_error");
    }

    await getDbPool().query(`DELETE FROM suppression WHERE id = $1`, [id]);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleRouteError(err, "api.suppression.delete_failed");
  }
}
