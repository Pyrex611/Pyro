import { NextResponse } from "next/server";
import { z, ZodError, type ZodTypeAny } from "zod";
import type { Pool } from "pg";
import { BudgetExceededError } from "./budget";
import { logEvent } from "./log";

export interface ApiErrorBody {
  error: string;
  code: string;
  details?: unknown;
}

export function apiError(
  status: number,
  error: string,
  code = "api_error",
  details?: unknown
): NextResponse {
  const body: ApiErrorBody = { error, code };
  if (details !== undefined) body.details = details;
  return NextResponse.json(body, { status });
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export type ParsedBody<T> =
  | { ok: true; data: T }
  | { ok: false; response: NextResponse };

export async function readJsonBody<TSchema extends ZodTypeAny>(
  req: Request,
  schema: TSchema
): Promise<ParsedBody<z.infer<TSchema>>> {
  const raw = await req.json().catch(() => undefined);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: apiError(400, "Invalid request body", "validation_error", parsed.error.issues),
    };
  }
  return { ok: true, data: parsed.data };
}

export function handleRouteError(
  err: unknown,
  event: string,
  fields: Record<string, unknown> = {}
): NextResponse {
  if (err instanceof ZodError) {
    return apiError(400, "Invalid request", "validation_error", err.issues);
  }
  if (err instanceof BudgetExceededError) {
    return apiError(402, err.message, "budget_exceeded", {
      unit: err.unit,
      cap: err.cap,
      remaining: err.remaining,
    });
  }
  const message = err instanceof Error ? err.message : String(err);
  logEvent("error", event, { message, ...fields });
  return apiError(500, message || "Internal server error", "internal_error");
}

export async function writeAudit(
  pool: Pick<Pool, "query">,
  action: string,
  actor = "operator",
  details: Record<string, unknown> = {}
): Promise<void> {
  await pool
    .query(`INSERT INTO audit_log (action, actor, details) VALUES ($1, $2, $3::jsonb)`, [
      action,
      actor,
      JSON.stringify(details),
    ])
    .catch(() => {});
}
