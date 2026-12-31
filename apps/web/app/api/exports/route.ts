import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { config, isNeonConfigured } from "@/lib/config";
import { getDbPool } from "@/lib/db";
import { apiError, handleRouteError, readJsonBody } from "@/lib/api";
import {
  buildSuppressionIndex,
  dispatchExport,
  EXPORT_TARGETS,
  exportLeadRow,
  preflightExport,
} from "@/lib/exports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ExportSchema = z.object({
  target: z.enum(EXPORT_TARGETS),
  leadIds: z.array(z.string().uuid()).min(1).max(1000),
});

export async function GET() {
  try {
    if (!isNeonConfigured()) return NextResponse.json({ exports: [] });
    const pool = getDbPool();
    const { rows } = await pool.query(
      `SELECT id, target, status, item_count, response, error, created_at, completed_at
       FROM exports ORDER BY created_at DESC LIMIT 50`
    );
    return NextResponse.json({ exports: rows });
  } catch (err) {
    return handleRouteError(err, "api.exports.list_failed");
  }
}

export async function POST(req: NextRequest) {
  let exportId: string | null = null;
  try {
    if (!isNeonConfigured()) {
      return apiError(500, "DATABASE_URL is not configured", "config_error");
    }
    const parsed = await readJsonBody(req, ExportSchema);
    if (!parsed.ok) return parsed.response;
    const { target } = parsed.data;
    const ids = Array.from(new Set(parsed.data.leadIds));

    const pool = getDbPool();
    const leadsRes = await pool.query(
      `SELECT id, name, niche, phone_e164, email, website, domain, address, city, state, zip, score, status,
              decision_maker, signals
       FROM leads WHERE id = ANY($1::uuid[])`,
      [ids]
    );
    if (!leadsRes.rows.length) {
      return apiError(404, "No matching leads found", "not_found");
    }

    const suppRes = await pool.query(`SELECT kind, value FROM suppression`);
    const suppression = buildSuppressionIndex(suppRes.rows);
    const rows = leadsRes.rows.map(exportLeadRow);
    const { allowed, skipped } = preflightExport(rows, suppression);

    if (!allowed.length) {
      return apiError(422, "All selected leads are suppressed and cannot be exported.", "all_suppressed", {
        skipped,
      });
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
        {
          ok: false,
          error: result.error ?? "Export failed",
          code: "dispatch_failed",
          exportId,
          target,
          skipped,
        },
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
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (exportId) {
      await getDbPool()
        .query(
          `UPDATE exports SET status = 'failed', error = $1, completed_at = NOW() WHERE id = $2 AND status = 'pending'`,
          [message, exportId]
        )
        .catch(() => {});
    }
    return handleRouteError(err, "api.exports.create_failed", { exportId });
  }
}
