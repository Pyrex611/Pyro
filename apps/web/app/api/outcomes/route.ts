import { NextRequest, NextResponse } from "next/server";
import { isNeonConfigured } from "@/lib/config";
import { getDbPool } from "@/lib/db";
import { normalizeOutcomeInput } from "@/lib/outcomes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: NextRequest) {
  try {
    if (!isNeonConfigured()) return NextResponse.json({ items: [] });
    const leadId = req.nextUrl.searchParams.get("leadId");
    if (leadId && !UUID_RE.test(leadId)) {
      return NextResponse.json({ error: "leadId must be a valid UUID" }, { status: 400 });
    }
    const pool = getDbPool();
    const params: string[] = [];
    let where = "";
    if (leadId) {
      where = "WHERE o.lead_id = $1";
      params.push(leadId);
    }
    const { rows } = await pool.query(
      `SELECT o.id, o.lead_id, o.stage, o.source, o.notes, o.value_usd, o.occurred_at, o.created_at,
              l.name AS lead_name, l.domain AS lead_domain
       FROM lead_outcomes o
       JOIN leads l ON l.id = o.lead_id
       ${where}
       ORDER BY o.occurred_at DESC, o.id DESC
       LIMIT 200`,
      params
    );
    return NextResponse.json({ items: rows });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!isNeonConfigured()) {
      return NextResponse.json({ error: "DATABASE_URL is not configured" }, { status: 500 });
    }
    const parsed = normalizeOutcomeInput(await req.json().catch(() => null));
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }
    const { leadId, stage, source, notes, valueUsd, occurredAt } = parsed.value;
    const pool = getDbPool();
    const lead = await pool.query(`SELECT id FROM leads WHERE id = $1`, [leadId]);
    if (!lead.rows.length) {
      return NextResponse.json({ error: "Lead not found" }, { status: 404 });
    }
    const inserted = await pool.query(
      `INSERT INTO lead_outcomes (lead_id, stage, source, notes, value_usd, occurred_at)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, NOW()))
       RETURNING *`,
      [leadId, stage, source, notes, valueUsd, occurredAt]
    );
    await pool.query(
      `INSERT INTO audit_log (action, actor, details) VALUES ('outcome.recorded', 'operator', $1::jsonb)`,
      [JSON.stringify({ leadId, stage, source, valueUsd })]
    );
    return NextResponse.json({ ok: true, outcome: inserted.rows[0] }, { status: 201 });
  } catch (err: any) {
    console.error("[POST /api/outcomes error]:", err);
    return NextResponse.json({ error: err?.message || "Failed to record outcome" }, { status: 500 });
  }
}
