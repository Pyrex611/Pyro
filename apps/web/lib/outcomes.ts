export const OUTCOME_STAGES = [
  "contacted",
  "replied",
  "meeting_booked",
  "meeting_held",
  "won",
  "lost",
] as const;
export type OutcomeStage = (typeof OUTCOME_STAGES)[number];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isOutcomeStage(value: unknown): value is OutcomeStage {
  return typeof value === "string" && (OUTCOME_STAGES as readonly string[]).includes(value);
}

export interface NormalizedOutcomeInput {
  leadId: string;
  stage: OutcomeStage;
  source: string;
  notes: string | null;
  valueUsd: number | null;
  occurredAt: string | null;
}

export type OutcomeValidation =
  | { ok: true; value: NormalizedOutcomeInput }
  | { ok: false; error: string };

export function normalizeOutcomeInput(raw: unknown): OutcomeValidation {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Outcome payload must be an object." };
  }
  const body = raw as Record<string, unknown>;
  const leadId = String(body.leadId ?? "").trim();
  if (!UUID_RE.test(leadId)) return { ok: false, error: "leadId must be a valid UUID." };
  if (!isOutcomeStage(body.stage)) {
    return { ok: false, error: `stage must be one of: ${OUTCOME_STAGES.join(", ")}.` };
  }
  let valueUsd: number | null = null;
  if (body.valueUsd !== undefined && body.valueUsd !== null && body.valueUsd !== "") {
    const n = Number(body.valueUsd);
    if (!Number.isFinite(n) || n < 0) return { ok: false, error: "valueUsd must be a non-negative number." };
    valueUsd = n;
  }
  let occurredAt: string | null = null;
  if (body.occurredAt !== undefined && body.occurredAt !== null && body.occurredAt !== "") {
    const parsed = new Date(String(body.occurredAt));
    if (Number.isNaN(parsed.getTime())) return { ok: false, error: "occurredAt must be a valid ISO date." };
    occurredAt = parsed.toISOString();
  }
  const notesRaw = body.notes === undefined || body.notes === null ? "" : String(body.notes).trim();
  if (notesRaw.length > 2000) return { ok: false, error: "notes must be 2000 characters or fewer." };
  const sourceRaw = body.source === undefined || body.source === null ? "manual" : String(body.source).trim();
  if (sourceRaw.length > 100) return { ok: false, error: "source must be 100 characters or fewer." };

  return {
    ok: true,
    value: {
      leadId,
      stage: body.stage,
      source: sourceRaw || "manual",
      notes: notesRaw || null,
      valueUsd,
      occurredAt,
    },
  };
}

export interface OutcomeSummary {
  total: number;
  byStage: Record<string, number>;
  repliedOrLater: number;
  meetings: number;
  won: number;
  lost: number;
  replyRate: number;
  meetingRate: number;
  pipelineValueUsd: number;
  wonValueUsd: number;
}

export function summarizeOutcomes(
  rows: Array<{ stage: string; value_usd?: number | null; lead_id?: string | null }>
): OutcomeSummary {
  const byStage: Record<string, number> = {};
  let repliedOrLater = 0;
  let meetings = 0;
  let won = 0;
  let lost = 0;
  let pipelineValueUsd = 0;
  let wonValueUsd = 0;
  const positiveStages = new Set(["replied", "meeting_booked", "meeting_held", "won"]);
  const meetingStages = new Set(["meeting_booked", "meeting_held", "won"]);

  // Input is newest-first; keep the latest outcome per lead so rates are per lead, not per event.
  const latestByLead = new Map<string, { stage: string; value_usd?: number | null }>();
  rows.forEach((row, idx) => {
    const key = row.lead_id ? String(row.lead_id) : "__row_" + idx;
    if (!latestByLead.has(key)) latestByLead.set(key, row);
  });

  for (const row of latestByLead.values()) {
    const stage = String(row.stage || "");
    if (!stage) continue;
    byStage[stage] = (byStage[stage] ?? 0) + 1;
    const value = Number(row.value_usd ?? 0);
    if (Number.isFinite(value) && value > 0) {
      pipelineValueUsd += value;
      if (stage === "won") wonValueUsd += value;
    }
    if (positiveStages.has(stage)) repliedOrLater++;
    if (meetingStages.has(stage)) meetings++;
    if (stage === "won") won++;
    if (stage === "lost") lost++;
  }

  const total = latestByLead.size;
  return {
    total,
    byStage,
    repliedOrLater,
    meetings,
    won,
    lost,
    replyRate: total > 0 ? Math.round((repliedOrLater / total) * 1000) / 10 : 0,
    meetingRate: total > 0 ? Math.round((meetings / total) * 1000) / 10 : 0,
    pipelineValueUsd: Math.round(pipelineValueUsd * 100) / 100,
    wonValueUsd: Math.round(wonValueUsd * 100) / 100,
  };
}
