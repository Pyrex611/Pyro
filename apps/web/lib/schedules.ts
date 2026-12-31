import type { Pool } from "pg";
import { config } from "./config";
import { logEvent } from "./log";
import { createWorkflowRun } from "./workflows/runtime";

export interface WorkflowScheduleRow {
  id: string;
  name: string;
  workflow_id: string;
  input: Record<string, any>;
  interval_minutes: number;
  enabled: boolean;
  next_run_at: string;
  last_run_at: string | null;
  last_workflow_run_id: string | null;
  created_at: string;
  updated_at: string;
}

export async function createSchedule(
  pool: Pool,
  input: { name: string; workflowId: string; input: Record<string, unknown>; intervalMinutes: number }
): Promise<WorkflowScheduleRow> {
  const res = await pool.query(
    `INSERT INTO workflow_schedules (name, workflow_id, input, interval_minutes, next_run_at)
     VALUES ($1, $2, $3::jsonb, $4, NOW())
     RETURNING *`,
    [input.name, input.workflowId, JSON.stringify(input.input), input.intervalMinutes]
  );
  return res.rows[0];
}

export async function listSchedules(pool: Pool, limit = 100): Promise<WorkflowScheduleRow[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 200);
  const res = await pool.query(`SELECT * FROM workflow_schedules ORDER BY created_at DESC LIMIT $1`, [safeLimit]);
  return res.rows;
}

export async function setScheduleEnabled(pool: Pool, id: string, enabled: boolean): Promise<WorkflowScheduleRow | null> {
  const res = await pool.query(
    `UPDATE workflow_schedules
     SET enabled = $1, next_run_at = CASE WHEN $1 THEN NOW() ELSE next_run_at END, updated_at = NOW()
     WHERE id = $2
     RETURNING *`,
    [enabled, id]
  );
  return res.rows[0] ?? null;
}

export async function deleteSchedule(pool: Pool, id: string): Promise<boolean> {
  const res = await pool.query(`DELETE FROM workflow_schedules WHERE id = $1`, [id]);
  return (res.rowCount ?? 0) > 0;
}

export async function runDueSchedules(pool: Pool, limit = 5): Promise<Record<string, any>[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 50);
  const due = await pool.query(
    `SELECT * FROM workflow_schedules
     WHERE enabled AND next_run_at <= NOW()
     ORDER BY next_run_at ASC
     LIMIT $1`,
    [safeLimit]
  );
  const results: Record<string, any>[] = [];
  for (const schedule of due.rows as WorkflowScheduleRow[]) {
    try {
      const detail = await createWorkflowRun(
        schedule.workflow_id,
        schedule.input || {},
        config.publicUrl || null
      );
      await pool.query(
        `UPDATE workflow_schedules
         SET last_run_at = NOW(), last_workflow_run_id = $1,
             next_run_at = NOW() + make_interval(mins => $2::int), updated_at = NOW()
         WHERE id = $3`,
        [detail.run.id, schedule.interval_minutes, schedule.id]
      );
      logEvent("info", "schedule.triggered", {
        scheduleId: schedule.id,
        workflowId: schedule.workflow_id,
        workflowRunId: detail.run.id,
      });
      results.push({ scheduleId: schedule.id, workflowRunId: detail.run.id, status: detail.run.status });
    } catch (err: any) {
      const message = err?.message || String(err);
      await pool
        .query(
          `UPDATE workflow_schedules
           SET next_run_at = NOW() + make_interval(mins => $1::int), updated_at = NOW()
           WHERE id = $2`,
          [schedule.interval_minutes, schedule.id]
        )
        .catch(() => {});
      logEvent("error", "schedule.failed", { scheduleId: schedule.id, error: message });
      results.push({ scheduleId: schedule.id, error: message });
    }
  }
  return results;
}
