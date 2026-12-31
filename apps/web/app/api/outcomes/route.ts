import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isNeonConfigured } from "@/lib/config";
import { getDbPool } from "@/lib/db";
import { apiError, handleRouteError, isUuid, readJsonBody, writeAudit } from "@/lib/api";
import { OUTCOME_STAGES } from "@/lib/outcomes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OutcomeSchema = z.object({
  leadId: z.string().uuid(),
  stage: z.enum(OUTCOME_STAGES),
  source: z.string().max(100).optional(),
  notes: z.string().max(2000).optional().nullable(),
  valueUsd: z.number().nonnegative().optional().nullable(),
  occurredAt: z
    .string()
    .optional()
    .nullable()
    .refine((value) => !value || !Number.isNaN(new Date(value).getTime()), {
      message: "occurredAt must be a valid ISO date",
    }),
});

export async function GET(req: NextRequest) {
  try {
    if (!isNeonConfigured()) return NextResponse.json({ items: [] });
    const leadId = req.nextUrl.searchParams.get("leadId");
    if (leadId && !isUuid(leadId)) {
      return apiError(400, "leadId must be a valid UUID", "validation_error");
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
  } catch (err) {
    return handleRouteError(err, "api.outcomes.list_failed");
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!isNeonConfigured()) {
      return apiError(500, "DATABASE_URL is not configured", "config_error");
    }
    const parsed = await readJsonBody(req, OutcomeSchema);
    if (!parsed.ok) return parsed.response;
    const { leadId, stage } = parsed.data;
    const source = (parsed.data.source ?? "manual").trim() || "manual";
    const notes = parsed.data.notes ? String(parsed.data.notes).trim() : null;
    const valueUsd = parsed.data.valueUsd ?? null;
    const occurredAt = parsed.data.occurredAt ? new Date(parsed.data.occurredAt).toISOString() : null;

    const pool = getDbPool();
    const lead = await pool.query(`SELECT id FROM leads WHERE id = $1`, [leadId]);
    if (!lead.rows.length) {
      return apiError(404, "Lead not found", "not_found");
    }
    const inserted = await pool.query(
      `INSERT INTO lead_outcomes (lead_id, stage, source, notes, value_usd, occurred_at)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, NOW()))
       RETURNING *`,
      [leadId, stage, source, notes, valueUsd, occurredAt]
    );
    await writeAudit(pool, "outcome.recorded", "operator", { leadId, stage, source, valueUsd });
    return NextResponse.json({ ok: true, outcome: inserted.rows[0] }, { status: 201 });
  } catch (err) {
    return handleRouteError(err, "api.outcomes.record_failed");
  }
}
