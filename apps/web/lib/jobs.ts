import type { Pool } from "pg";
import { enrichCompanyById, enrichPersonnelById } from "./enrichment";
import { logEvent } from "./log";

export const JOB_KINDS = ["enrich_company", "enrich_personnel"] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export function isJobKind(value: unknown): value is JobKind {
  return typeof value === "string" && (JOB_KINDS as readonly string[]).includes(value);
}

export interface BackgroundJobRow {
  id: string;
  kind: string;
  payload: Record<string, any>;
  status: "queued" | "running" | "succeeded" | "failed";
  attempts: number;
  max_attempts: number;
  result: Record<string, any>;
  error: string | null;
  run_after: string;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

export async function enqueueJob(
  pool: Pool,
  kind: JobKind,
  payload: Record<string, unknown>
): Promise<Pick<BackgroundJobRow, "id" | "status" | "created_at">> {
  const res = await pool.query(
    `INSERT INTO background_jobs (kind, payload) VALUES ($1, $2::jsonb)
     RETURNING id, status, created_at`,
    [kind, JSON.stringify(payload)]
  );
  return res.rows[0];
}

async function runJob(pool: Pool, job: BackgroundJobRow): Promise<Record<string, unknown>> {
  const payload = job.payload || {};
  const entityId = String(payload.entityId || "");
  if (job.kind === "enrich_company") {
    const result = await enrichCompanyById(pool, entityId);
    return { message: result.message, discoveredStaff: result.discoveredStaff };
  }
  if (job.kind === "enrich_personnel") {
    const result = await enrichPersonnelById(pool, entityId, payload.tool ? String(payload.tool) : undefined);
    return { message: result.message };
  }
  throw new Error(`Unknown job kind: ${job.kind}`);
}

export async function processJob(pool: Pool, jobId: string): Promise<Record<string, any> | null> {
  const claim = await pool.query(
    `UPDATE background_jobs
     SET status = 'running', attempts = attempts + 1, started_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND status = 'queued'
     RETURNING *`,
    [jobId]
  );
  if (!claim.rows.length) return null;
  const job = claim.rows[0] as BackgroundJobRow;

  try {
    const result = await runJob(pool, job);
    const done = await pool.query(
      `UPDATE background_jobs
       SET status = 'succeeded', result = $1::jsonb, error = NULL, finished_at = NOW(), updated_at = NOW()
       WHERE id = $2
       RETURNING id, kind, status, result, finished_at`,
      [JSON.stringify(result || {}), job.id]
    );
    logEvent("info", "job.succeeded", { jobId: job.id, kind: job.kind, attempts: job.attempts });
    return done.rows[0];
  } catch (err: any) {
    const attempts = Number(job.attempts || 0);
    const maxAttempts = Number(job.max_attempts || 3);
    const message = err?.message || String(err);
    if (attempts < maxAttempts) {
      const backoffMinutes = Math.min(2 ** attempts, 30);
      await pool.query(
        `UPDATE background_jobs
         SET status = 'queued', error = $1, run_after = NOW() + make_interval(mins => $2::int), updated_at = NOW()
         WHERE id = $3`,
        [message, backoffMinutes, job.id]
      );
      logEvent("warn", "job.retry", { jobId: job.id, kind: job.kind, attempts, error: message });
      return { id: job.id, kind: job.kind, status: "queued", error: message };
    }
    await pool.query(
      `UPDATE background_jobs
       SET status = 'failed', error = $1, finished_at = NOW(), updated_at = NOW()
       WHERE id = $2`,
      [message, job.id]
    );
    logEvent("error", "job.failed", { jobId: job.id, kind: job.kind, attempts, error: message });
    return { id: job.id, kind: job.kind, status: "failed", error: message };
  }
}

export async function processDueJobs(pool: Pool, limit = 5): Promise<Record<string, any>[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 50);
  const due = await pool.query(
    `SELECT id FROM background_jobs
     WHERE status = 'queued' AND run_after <= NOW()
     ORDER BY created_at ASC
     LIMIT $1`,
    [safeLimit]
  );
  const results: Record<string, any>[] = [];
  for (const row of due.rows) {
    const result = await processJob(pool, String(row.id));
    if (result) results.push(result);
  }
  return results;
}

export async function getJob(pool: Pool, id: string): Promise<BackgroundJobRow | null> {
  const res = await pool.query(`SELECT * FROM background_jobs WHERE id = $1`, [id]);
  return (res.rows[0] as BackgroundJobRow | undefined) ?? null;
}

export async function listJobs(pool: Pool, limit = 50): Promise<BackgroundJobRow[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 200);
  const res = await pool.query(`SELECT * FROM background_jobs ORDER BY created_at DESC LIMIT $1`, [safeLimit]);
  return res.rows as BackgroundJobRow[];
}
