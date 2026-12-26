import type { Pool, PoolClient } from "pg";

export type BudgetUnits = Record<string, number>;

export interface BudgetContext {
  providerId: string;
  toolId: string;
  runId?: string;
  workflowRunId?: string;
  metadata?: Record<string, unknown>;
}

export class BudgetExceededError extends Error {
  constructor(
    public unit: string,
    public requested: number,
    public remaining: number,
    public cap: number
  ) {
    super(
      cap === 0
        ? `Budget cap for "${unit}" is set to 0; spend denied.`
        : `Budget exceeded for "${unit}": requested ${requested}, remaining ${remaining} of ${cap}.`
    );
    this.name = "BudgetExceededError";
  }
}

export function getBudgetCaps(env: NodeJS.ProcessEnv = process.env): Record<string, number> {
  const raw = (env.BUDGET_CAPS ?? "").trim();
  if (!raw) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("BUDGET_CAPS must be valid JSON, e.g. {\"apify.items\":5000,\"moltsets.records\":500}");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("BUDGET_CAPS must be a JSON object of unit -> numeric cap.");
  }

  const caps: Record<string, number> = {};
  for (const [unit, value] of Object.entries(parsed as Record<string, unknown>)) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) {
      throw new Error(`BUDGET_CAPS["${unit}"] must be a non-negative number.`);
    }
    caps[unit] = n;
  }
  return caps;
}

async function sumSpend(client: PoolClient, unit: string): Promise<number> {
  const res = await client.query(
    `SELECT COALESCE(SUM(amount), 0)::double precision AS used FROM budget_ledger WHERE unit = $1`,
    [unit]
  );
  return Number(res.rows[0]?.used ?? 0);
}

/**
 * Atomically checks every configured cost unit against BUDGET_CAPS and records the spend.
 * A unit without a configured cap is tracked but unlimited. Serializes per unit with an
 * advisory lock, so concurrent serverless requests cannot both pass a cap check and overspend.
 */
export async function chargeBudget(
  pool: Pool,
  units: BudgetUnits,
  context: BudgetContext
): Promise<Record<string, number>> {
  const requested = Object.entries(units)
    .map(([unit, amount]) => [unit, Number(amount)] as const)
    .filter(([, amount]) => Number.isFinite(amount) && amount > 0);

  if (requested.length === 0) return {};

  const caps = getBudgetCaps();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    for (const [unit] of [...requested].sort(([a], [b]) => a.localeCompare(b))) {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('pyro_budget'), hashtext($1))`, [unit]);
    }

    const remainingByUnit: Record<string, number> = {};
    for (const [unit, amount] of requested) {
      const cap = caps[unit];
      if (cap === undefined) {
        remainingByUnit[unit] = Number.POSITIVE_INFINITY;
        continue;
      }
      const used = await sumSpend(client, unit);
      const remaining = Math.max(cap - used, 0);
      if (amount > remaining + 1e-9) {
        throw new BudgetExceededError(unit, amount, remaining, cap);
      }
      remainingByUnit[unit] = remaining - amount;
    }

    for (const [unit, amount] of requested) {
      await client.query(
        `INSERT INTO budget_ledger (unit, amount, provider_id, tool_id, run_id, workflow_run_id, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [
          unit,
          amount,
          context.providerId,
          context.toolId,
          context.runId ?? null,
          context.workflowRunId ?? null,
          JSON.stringify(context.metadata ?? {}),
        ]
      );
    }

    await client.query("COMMIT");
    return remainingByUnit;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
