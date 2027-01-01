import { NextRequest, NextResponse } from "next/server";
import type { Pool } from "pg";
import { z } from "zod";
import { config, isNeonConfigured } from "@/lib/config";
import { apiError, handleRouteError, isUuid, writeAudit } from "@/lib/api";
import { getDbPool } from "@/lib/db";
import { planMidasWebhookEffects, verifyMidasWebhookSignature } from "@/lib/midas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MidasEnvelopeSchema = z.object({
  id: z.string().min(1),
  event: z.string().min(1),
  timestamp: z.number().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

async function resolvePyroLeadId(
  pool: Pick<Pool, "query">,
  data: Record<string, any>
): Promise<string | null> {
  const externalIds = [
    data.externalId,
    data.customAttributes?.externalId,
    data.customAttributes?.pyro?.leadId,
  ]
    .map((value) => (typeof value === "string" ? value.trim() : ""))
    .filter((value) => isUuid(value));
  for (const leadId of externalIds) {
    const res = await pool.query(`SELECT id FROM leads WHERE id = $1`, [leadId]);
    if (res.rows.length) return String(res.rows[0].id);
  }

  const rawEmail = data.leadEmail ?? data.email;
  const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
  if (!email) return null;

  const byLead = await pool.query(
    `SELECT id FROM leads
     WHERE lower(coalesce(email, '')) = $1 OR lower(coalesce(decision_maker->>'email', '')) = $1
     LIMIT 1`,
    [email]
  );
  if (byLead.rows.length) return String(byLead.rows[0].id);

  const byPersonnel = await pool.query(
    `SELECT company_id FROM personnel WHERE lower(coalesce(direct_email, '')) = $1 LIMIT 1`,
    [email]
  );
  if (byPersonnel.rows.length) return String(byPersonnel.rows[0].company_id);
  return null;
}

export async function POST(req: NextRequest) {
  try {
    // Midas generates a per-subscription secret (whsec_...); fall back to the shared webhook secret.
    const secret = config.midasWebhookSecret || config.webhookSecret;
    if (!secret) {
      return apiError(
        503,
        "MIDAS_WEBHOOK_SECRET (or PYRO_WEBHOOK_SECRET) is not configured; Midas webhook ingestion is disabled.",
        "config_error"
      );
    }
    if (!isNeonConfigured()) {
      return apiError(500, "DATABASE_URL is not configured", "config_error");
    }

    const rawBody = await req.text();
    if (!verifyMidasWebhookSignature(rawBody, req.headers.get("x-midas-signature"), secret)) {
      return apiError(401, "Invalid Midas webhook signature", "unauthorized");
    }
    let json: unknown;
    try {
      json = JSON.parse(rawBody);
    } catch {
      return apiError(400, "Invalid JSON body", "validation_error");
    }
    const parsed = MidasEnvelopeSchema.safeParse(json);
    if (!parsed.success) {
      return apiError(400, "Invalid webhook envelope", "validation_error", parsed.error.issues);
    }
    const { id: eventId, event } = parsed.data;
    const data = (parsed.data.data ?? {}) as Record<string, any>;

    const pool = getDbPool();
    const claimed = await pool.query(
      `INSERT INTO processed_webhook_events (provider, event_id, event, payload)
       VALUES ('midas', $1, $2, $3::jsonb)
       ON CONFLICT (provider, event_id) DO NOTHING
       RETURNING id`,
      [eventId, event, JSON.stringify(data)]
    );
    if (!claimed.rows.length) {
      return NextResponse.json({ ok: true, duplicate: true, eventId });
    }

    try {
      const leadId = await resolvePyroLeadId(pool, data);
      const plan = planMidasWebhookEffects(event, data, leadId);
      if (!plan.handled) {
        return NextResponse.json({
          ok: true,
          ignored: true,
          eventId,
          event,
          reason: plan.reason ?? "unhandled_event",
        });
      }
      if (plan.suppression) {
        await pool.query(
          `INSERT INTO suppression (kind, value, reason) VALUES ('email', $1, $2)
           ON CONFLICT (value) DO NOTHING`,
          [plan.suppression.email, plan.suppression.reason]
        );
      }
      if (plan.outcome) {
        await pool.query(
          `INSERT INTO lead_outcomes (lead_id, stage, source, notes, occurred_at)
           VALUES ($1, $2, 'midas', $3, COALESCE($4::timestamptz, NOW()))`,
          [plan.outcome.leadId, plan.outcome.stage, plan.outcome.notes, plan.outcome.occurredAt]
        );
      }
      await writeAudit(pool, "webhook.midas.processed", "midas", {
        event,
        eventId,
        leadId,
        outcome: plan.outcome?.stage ?? null,
        suppressed: plan.suppression?.email ?? null,
      });
      return NextResponse.json({
        ok: true,
        eventId,
        event,
        leadId,
        outcome: plan.outcome?.stage ?? null,
        suppressed: plan.suppression?.email ?? null,
      });
    } catch (err) {
      // Release the claim so a Midas retry can process the event again.
      await pool
        .query(`DELETE FROM processed_webhook_events WHERE provider = 'midas' AND event_id = $1`, [eventId])
        .catch(() => {});
      throw err;
    }
  } catch (err) {
    return handleRouteError(err, "api.webhooks.midas_failed");
  }
}
