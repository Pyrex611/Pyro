import { NextRequest, NextResponse } from "next/server";
import { config, isNeonConfigured } from "@/lib/config";
import { getDbPool } from "@/lib/db";
import {
  buildSuppressionIndex,
  dispatchExport,
  exportLeadRow,
  isExportTarget,
  preflightExport,
} from "@/lib/exports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET() {
  try {
    if (!isNeonConfigured()) return NextResponse.json({ exports: [] });
    const pool = getDbPool();
    const { rows } = await pool.query(
      `SELECT id, target, status, item_count, response, error, created_at, completed_at
       FROM exports ORDER BY created_at DESC LIMIT 50`
    );
    return NextResponse.json({ exports: rows });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  let exportId: string | null = null;
  try {
    if (!isNeonConfigured()) {
      return NextResponse.json({ error: "DATABASE_URL is not configured" }, { status: 500 });
    }
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const { target, leadIds } = body as { target?: unknown; leadIds?: unknown };
    if (!isExportTarget(target)) {
      return NextResponse.json({ error: "target must be one of: midas, crm, csv" }, { status: 400 });
    }
    if (!Array.isArray(leadIds) || leadIds.length === 0) {
      return NextResponse.json({ error: "leadIds must be a non-empty array" }, { status: 400 });
    }
    if (leadIds.length > 1000) {
      return NextResponse.json({ error: "leadIds is limited to 1000 leads per export" }, { status: 400 });
    }
    const ids = Array.from(new Set(leadIds.map(String)));
    if (!ids.every((id) => UUID_RE.test(id))) {
      return NextResponse.json({ error: "Every leadId must be a valid UUID" }, { status: 400 });
    }

    const pool = getDbPool();
    const leadsRes = await pool.query(
      `SELECT id, name, niche, phone_e164, email, website, domain, address, city, state, zip, score, status,
              decision_maker, signals
       FROM leads WHERE id = ANY($1::uuid[])`,
      [ids]
    );
    if (!leadsRes.rows.length) {
      return NextResponse.json({ error: "No matching leads found" }, { status: 404 });
    }

    const suppRes = await pool.query(`SELECT kind, value FROM suppression`);
    const suppression = buildSuppressionIndex(suppRes.rows);
    const rows = leadsRes.rows.map(exportLeadRow);
    const { allowed, skipped } = preflightExport(rows, suppression);

    if (!allowed.length) {
      return NextResponse.json(
        { error: "All selected leads are suppressed and cannot be exported.", skipped },
        { status: 422 }
      );
    }

    const created = await pool.query(
      `INSERT INTO exports (target, lead_ids, status, item_count, response)
       VALUES ($1, $2, 'pending', $3, '{}'::jsonb) RETURNING id`,
      [target, allowed.map((lead) => lead.id), allowed.length]
    );
    exportId = String(created.rows[0].id);

    const result = await dispatchExport(target, allowed, {
      exportId: exportId!,
      midasUrl: config.midasExportUrl || undefined,
      midasToken: config.midasExportToken || undefined,
      crmUrl: config.crmExportUrl || undefined,
      crmToken: config.crmExportToken || undefined,
    });

    if (!result.ok) {
      await pool.query(
        `UPDATE exports SET status = 'failed', error = $1, response = $2::jsonb, completed_at = NOW() WHERE id = $3`,
        [result.error ?? "Export failed", JSON.stringify(result.response ?? {}), exportId]
      );
      await pool.query(
        `INSERT INTO audit_log (action, actor, details) VALUES ('export.failed', 'operator', $1::jsonb)`,
        [JSON.stringify({ exportId, target, count: allowed.length, skipped: skipped.length, error: result.error })]
      );
      return NextResponse.json(
        { ok: false, error: result.error ?? "Export failed", exportId, target, skipped },
        { status: 502 }
      );
    }

    await pool.query(
      `UPDATE exports SET status = 'completed', response = $1::jsonb, completed_at = NOW() WHERE id = $2`,
      [JSON.stringify(result.response ?? {}), exportId]
    );
    await pool.query(
      `UPDATE leads
       SET status = CASE WHEN status = 'suppressed' THEN status ELSE 'exported' END,
           exported_at = COALESCE(exported_at, NOW()),
           updated_at = NOW()
       WHERE id = ANY($1::uuid[])`,
      [allowed.map((lead) => lead.id)]
    );
    await pool.query(
      `INSERT INTO audit_log (action, actor, details) VALUES ('export.completed', 'operator', $1::jsonb)`,
      [JSON.stringify({ exportId, target, count: allowed.length, skipped: skipped.length })]
    );

    return NextResponse.json(
      {
        ok: true,
        exportId,
        target,
        count: allowed.length,
        skipped,
        response: result.response,
        ...(result.csv ? { csv: result.csv, filename: result.filename } : {}),
      },
      { status: 201 }
    );
  } catch (err: any) {
    if (exportId) {
      await getDbPool()
        .query(
          `UPDATE exports SET status = 'failed', error = $1, completed_at = NOW() WHERE id = $2 AND status = 'pending'`,
          [err.message, exportId]
        )
        .catch(() => {});
    }
    console.error("[POST /api/exports error]:", err);
    return NextResponse.json({ error: err?.message || "Export failed" }, { status: 500 });
  }
}
