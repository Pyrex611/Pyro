import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDbPool } from "@/lib/db";
import { apiError, handleRouteError, isUuid, readJsonBody } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const pool = getDbPool();
    const { rows } = await pool.query(`SELECT * FROM runs WHERE id = $1`, [params.id]);
    if (!rows.length) {
      return NextResponse.json({ error: "Run not found" }, { status: 404 });
    }
    return NextResponse.json({ run: rows[0] });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    if (!isUuid(params.id)) return apiError(400, "Run id must be a valid UUID", "validation_error");
    const parsed = await readJsonBody(req, z.object({ action: z.literal("cancel") }));
    if (!parsed.ok) return parsed.response;
    const pool = getDbPool();
    await pool.query(
      `UPDATE runs SET status = 'canceled', finished_at = NOW() WHERE id = $1 AND status IN ('queued', 'running')`,
      [params.id]
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleRouteError(err, "api.runs.patch_failed");
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const pool = getDbPool();
    // Cascades automatically to raw_records
    await pool.query(`DELETE FROM runs WHERE id = $1`, [params.id]);
    return NextResponse.json({ ok: true, deletedRunId: params.id });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}