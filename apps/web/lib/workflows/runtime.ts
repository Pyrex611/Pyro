import "server-only";
import type { Pool, PoolClient } from "pg";
import { getDbPool } from "@/lib/db";
import { config } from "@/lib/config";
import { chargeBudget, BudgetExceededError } from "@/lib/budget";
import { getToolSpec } from "@/lib/tool-catalog";
import {
  NeonStore,
  generateDedupeKey,
  type LeadCandidate,
  type RawRecord,
} from "@pyro/core";
import { GENERIC_DOMAINS, normalizeDomain } from "@pyro/core/normalize";
import { searchNppesRegistry } from "@/lib/providers/nppes";
import {
  startApifyToolRun,
  getApifyRunStatus,
  fetchApifyDatasetItems,
  mapApifyDatasetItems,
} from "@/lib/providers/apify";
import { executeMoltsetsTool, executeTregTool, loadExcludedDomains } from "@/lib/provider-dispatch";
import { notifyChange, WORKFLOW_CHANNEL } from "@/lib/realtime";
import {
  getWorkflowDefinition,
  normalizeWorkflowInput,
  WorkflowInputError,
  type ContextPerson,
  type WorkflowContext,
  type WorkflowStepDefinition,
} from "./definitions";

export interface WorkflowRunRow {
  id: string;
  workflow_id: string;
  workflow_name: string;
  input: Record<string, any>;
  context: WorkflowContext;
  status: "queued" | "running" | "waiting" | "succeeded" | "failed" | "canceled";
  error: string | null;
  callback_base_url: string | null;
  created_at: string | Date;
  started_at: string | Date | null;
  finished_at: string | Date | null;
  updated_at: string | Date;
  step_count?: number;
  steps_done?: number;
  current_step_label?: string | null;
}

export interface WorkflowStepRow {
  id: string;
  workflow_run_id: string;
  step_index: number;
  step_key: string;
  step_type: string;
  provider_id: string | null;
  tool_id: string | null;
  label: string;
  description: string | null;
  input: Record<string, any>;
  output: Record<string, any>;
  status: "pending" | "running" | "waiting" | "succeeded" | "failed" | "skipped" | "canceled";
  run_id: string | null;
  apify_run_id: string | null;
  apify_dataset_id: string | null;
  error: string | null;
  started_at: string | Date | null;
  finished_at: string | Date | null;
  updated_at: string | Date;
}

export interface WorkflowRunDetail {
  run: WorkflowRunRow;
  steps: WorkflowStepRow[];
}

type StepExecutionResult =
  | {
      kind: "completed";
      output: Record<string, any>;
      leadIds?: string[];
      domains?: string[];
      people?: ContextPerson[];
      runId?: string;
    }
  | { kind: "waiting" };

const APIFY_WEBHOOK_EVENTS = [
  "ACTOR.RUN.SUCCEEDED",
  "ACTOR.RUN.FAILED",
  "ACTOR.RUN.ABORTED",
  "ACTOR.RUN.TIMED_OUT",
];

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function normalizeContext(raw: unknown): WorkflowContext {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>;
  const people: ContextPerson[] = Array.isArray(value.people)
    ? value.people
        .filter((person: any) => person && typeof person === "object" && typeof person.name === "string" && person.name.trim())
        .map((person: any) => ({
          name: String(person.name).trim(),
          ...(typeof person.title === "string" && person.title.trim() ? { title: person.title.trim() } : {}),
          ...(typeof person.linkedinUrl === "string" && person.linkedinUrl.trim() ? { linkedinUrl: person.linkedinUrl.trim() } : {}),
          ...(typeof person.domain === "string" && person.domain.trim() ? { domain: person.domain.trim() } : {}),
          ...(typeof person.email === "string" && person.email.trim() ? { email: person.email.trim() } : {}),
          ...(typeof person.phone === "string" && person.phone.trim() ? { phone: person.phone.trim() } : {}),
        }))
    : [];
  return {
    leadIds: Array.isArray(value.leadIds) ? value.leadIds.map(String) : [],
    domains: Array.isArray(value.domains) ? value.domains.map(String) : [],
    people,
    stepOutputs:
      value.stepOutputs && typeof value.stepOutputs === "object" && !Array.isArray(value.stepOutputs)
        ? value.stepOutputs
        : {},
  };
}

function personKey(person: ContextPerson): string {
  return `${(person.name || "").toLowerCase()}|${(person.domain || "").toLowerCase()}|${person.linkedinUrl || ""}`;
}

function mergePeople(base: ContextPerson[], incoming: ContextPerson[]): ContextPerson[] {
  const byKey = new Map<string, ContextPerson>();
  for (const person of [...base, ...incoming]) {
    if (!person.name) continue;
    const key = personKey(person);
    const existing = byKey.get(key) || {};
    const merged: ContextPerson = { name: person.name };
    for (const field of ["title", "linkedinUrl", "domain", "email", "phone"] as const) {
      const value = person[field] || existing[field];
      if (value) merged[field] = value;
    }
    byKey.set(key, merged);
  }
  return Array.from(byKey.values());
}

function mergeContext(
  base: WorkflowContext,
  stepKey: string,
  output: Record<string, any>,
  leadIds: string[] = [],
  domains: string[] = [],
  people: ContextPerson[] = []
): WorkflowContext {
  return {
    leadIds: Array.from(new Set([...base.leadIds, ...leadIds])),
    domains: Array.from(new Set([...base.domains, ...domains])),
    people: mergePeople(base.people, people),
    stepOutputs: { ...base.stepOutputs, [stepKey]: output },
  };
}

function extractPeopleFromCandidates(candidates: LeadCandidate[]): ContextPerson[] {
  const people: ContextPerson[] = [];
  for (const candidate of candidates) {
    const dm = candidate.decisionMaker;
    if (!dm?.name) continue;
    const signal = (type: string): string | undefined => {
      const value = candidate.signals?.find((entry: any) => entry?.type === type)?.value;
      return typeof value === "string" && value.trim() ? value.trim() : undefined;
    };
    const domain =
      (candidate.website ? normalizeDomain(candidate.website) : undefined) || signal("company_domain");
    people.push({
      name: dm.name,
      title: dm.title,
      email: dm.email,
      phone: dm.phone,
      linkedinUrl: signal("linkedin_url"),
      domain,
    });
  }
  return people;
}

async function resolveLeadContext(
  queryable: Pick<PoolClient, "query">,
  candidates: LeadCandidate[]
): Promise<{ leadIds: string[]; domains: string[] }> {
  const keys = Array.from(
    new Set(candidates.map((candidate) => generateDedupeKey(candidate)).filter(Boolean))
  );
  const leadIds: string[] = [];
  const domainSet = new Set<string>();

  if (keys.length) {
    const res = await queryable.query(
      `SELECT id, domain FROM leads WHERE dedupe_key = ANY($1::text[])`,
      [keys]
    );
    for (const row of res.rows) {
      leadIds.push(String(row.id));
      const domain = row.domain ? String(row.domain).toLowerCase() : "";
      if (domain && !GENERIC_DOMAINS.has(domain)) domainSet.add(domain);
    }
  }

  for (const candidate of candidates) {
    if (!candidate.website) continue;
    const domain = normalizeDomain(candidate.website);
    if (domain && !GENERIC_DOMAINS.has(domain)) domainSet.add(domain);
  }

  return { leadIds: Array.from(new Set(leadIds)), domains: Array.from(domainSet) };
}

async function createRunRow(
  client: PoolClient,
  workflowRunId: string,
  sourceId: string,
  input: Record<string, any>,
  status: "queued" | "running"
): Promise<string> {
  const res = await client.query(
    `INSERT INTO runs (source_id, input, status, started_at, workflow_run_id)
     VALUES ($1, $2, $3, CASE WHEN $3 = 'running' THEN NOW() ELSE NULL END, $4)
     RETURNING id`,
    [sourceId, JSON.stringify(input), status, workflowRunId]
  );
  return String(res.rows[0].id);
}

async function markRunFailed(
  client: PoolClient,
  runId: string | null | undefined,
  err: unknown
): Promise<void> {
  if (!runId) return;
  await client
    .query(
      `UPDATE runs SET status = 'failed', error = $1, finished_at = NOW(), heartbeat_at = NOW() WHERE id = $2`,
      [errorMessage(err), runId]
    )
    .catch(() => {});
}

async function failWorkflow(
  client: PoolClient,
  workflowRunId: string,
  stepId: string | null,
  stepRunId: string | null,
  err: unknown
): Promise<void> {
  const message = errorMessage(err);
  if (stepId) {
    await client.query(
      `UPDATE workflow_steps
       SET status = 'failed', error = $1, finished_at = NOW(), updated_at = NOW()
       WHERE id = $2`,
      [message, stepId]
    );
  }
  await markRunFailed(client, stepRunId, err);
  await client.query(
    `UPDATE workflow_runs
     SET status = 'failed', error = $1, finished_at = NOW(), updated_at = NOW()
     WHERE id = $2`,
    [message, workflowRunId]
  );
}

async function completeStep(
  client: PoolClient,
  run: WorkflowRunRow,
  step: WorkflowStepRow,
  output: Record<string, any>,
  leadIds: string[] = [],
  domains: string[] = [],
  runId?: string,
  people: ContextPerson[] = []
): Promise<void> {
  await client.query(
    `UPDATE workflow_steps
     SET status = 'succeeded', output = $1::jsonb, run_id = COALESCE($2, run_id),
         error = NULL, finished_at = NOW(), updated_at = NOW()
     WHERE id = $3`,
    [JSON.stringify(output), runId ?? null, step.id]
  );
  const mergedContext = mergeContext(normalizeContext(run.context), step.step_key, output, leadIds, domains, people);
  await client.query(
    `UPDATE workflow_runs SET context = $1::jsonb, updated_at = NOW(), error = NULL WHERE id = $2`,
    [JSON.stringify(mergedContext), run.id]
  );
}

async function skipStep(
  client: PoolClient,
  run: WorkflowRunRow,
  step: WorkflowStepRow,
  reason: string
): Promise<void> {
  const output = { skipped: true, reason };
  await client.query(
    `UPDATE workflow_steps
     SET status = 'skipped', input = '{}'::jsonb, output = $1::jsonb,
         started_at = COALESCE(started_at, NOW()), finished_at = NOW(), updated_at = NOW()
     WHERE id = $2`,
    [JSON.stringify(output), step.id]
  );
  const mergedContext = mergeContext(normalizeContext(run.context), step.step_key, output);
  await client.query(
    `UPDATE workflow_runs SET context = $1::jsonb, updated_at = NOW() WHERE id = $2`,
    [JSON.stringify(mergedContext), run.id]
  );
}

async function updateRunSucceeded(
  client: PoolClient,
  runId: string,
  patch: {
    recordsRaw: number;
    recordsDeduped: number;
    resultMeta?: Record<string, any>;
    spend?: Record<string, any>;
  }
): Promise<void> {
  const hasResultMeta = patch.resultMeta !== undefined;
  const hasSpend = patch.spend !== undefined;
  const sets = [
    `records_raw = $1`,
    `records_deduped = $2`,
    `status = 'succeeded'`,
    `finished_at = NOW()`,
    `heartbeat_at = NOW()`,
  ];
  const values: unknown[] = [patch.recordsRaw, patch.recordsDeduped];
  let idx = 3;
  if (hasResultMeta) {
    sets.push(`result_meta = $${idx++}::jsonb`);
    values.push(JSON.stringify(patch.resultMeta));
  }
  if (hasSpend) {
    sets.push(`spend = $${idx++}::jsonb`);
    values.push(JSON.stringify(patch.spend));
  }
  values.push(runId);
  await client.query(`UPDATE runs SET ${sets.join(", ")} WHERE id = $${idx}`, values);
}

async function executeNppesStep(
  client: PoolClient,
  pool: Pool,
  run: WorkflowRunRow,
  step: WorkflowStepRow,
  stepInput: Record<string, any>
): Promise<StepExecutionResult> {
  const toolId = step.tool_id || "search_npi";
  const spec = getToolSpec("nppes", toolId);
  if (!spec) throw new Error(`Unknown NPPES tool: ${toolId}`);

  const runId = await createRunRow(client, run.id, `nppes:${toolId}`, { ...stepInput, toolId }, "running");
  try {
    await chargeBudget(pool, spec.estimateUnits(stepInput), {
      providerId: "nppes",
      toolId,
      runId,
      workflowRunId: run.id,
      metadata: { workflowId: run.workflow_id, stepKey: step.step_key },
    });

    const result = await searchNppesRegistry(stepInput as any);
    const store = new NeonStore(config.databaseUrl);
    const batch = result.rawRecords.map((raw, i) => ({ raw, candidate: result.candidates[i]! }));
    let dedupedCount = 0;
    try {
      dedupedCount = result.rawRecords.length
        ? await store.ingestBatch(runId, `nppes:${toolId}`, batch)
        : 0;
    } finally {
      await store.close().catch(() => {});
    }

    await updateRunSucceeded(client, runId, {
      recordsRaw: result.rawRecords.length,
      recordsDeduped: dedupedCount,
      resultMeta: result.meta as any,
    });

    const { leadIds, domains } = await resolveLeadContext(client, result.candidates);
    return {
      kind: "completed",
      runId,
      leadIds,
      domains,
      people: extractPeopleFromCandidates(result.candidates),
      output: {
        runId,
        recordsFound: result.rawRecords.length,
        recordsDeduped: dedupedCount,
        resultCount: result.meta.resultCount,
        hasMore: result.meta.hasMore,
        apiCeilingReached: result.meta.apiCeilingReached,
      },
    };
  } catch (err) {
    await markRunFailed(client, runId, err);
    throw err;
  }
}

async function executeMoltsetsStep(
  client: PoolClient,
  pool: Pool,
  run: WorkflowRunRow,
  step: WorkflowStepRow,
  stepInput: Record<string, any>
): Promise<StepExecutionResult> {
  const toolId = step.tool_id || "";
  const spec = getToolSpec("moltsets", toolId);
  if (!spec) throw new Error(`Unknown MoltSets tool: ${toolId}`);

  const runId = await createRunRow(client, run.id, `moltsets:${toolId}`, { ...stepInput, toolId }, "running");
  try {
    await chargeBudget(pool, spec.estimateUnits(stepInput), {
      providerId: "moltsets",
      toolId,
      runId,
      workflowRunId: run.id,
      metadata: { workflowId: run.workflow_id, stepKey: step.step_key },
    });

    const excludedDomains = await loadExcludedDomains(pool);
    const { rawRecords, candidates } = await executeMoltsetsTool(toolId, stepInput, { excludedDomains });
    const store = new NeonStore(config.databaseUrl);
    const batch = rawRecords.map((raw, i) => ({ raw, candidate: candidates[i]! }));
    let dedupedCount = 0;
    try {
      dedupedCount = rawRecords.length
        ? await store.ingestBatch(runId, `moltsets:${toolId}`, batch)
        : 0;
    } finally {
      await store.close().catch(() => {});
    }

    await updateRunSucceeded(client, runId, {
      recordsRaw: rawRecords.length,
      recordsDeduped: dedupedCount,
    });

    const { leadIds, domains } = await resolveLeadContext(client, candidates);
    return {
      kind: "completed",
      runId,
      leadIds,
      domains,
      people: extractPeopleFromCandidates(candidates),
      output: {
        runId,
        recordsFound: rawRecords.length,
        recordsDeduped: dedupedCount,
      },
    };
  } catch (err) {
    await markRunFailed(client, runId, err);
    throw err;
  }
}

async function executeTregStep(
  client: PoolClient,
  pool: Pool,
  run: WorkflowRunRow,
  step: WorkflowStepRow,
  stepInputs: Record<string, any>[]
): Promise<StepExecutionResult> {
  const toolId = step.tool_id || "";
  const spec = getToolSpec("treg", toolId);
  if (!spec) throw new Error(`Unknown Treg tool: ${toolId}`);

  const inputs = stepInputs.length ? stepInputs : [{}];
  const storedInput = inputs.length === 1 ? inputs[0]! : { inputs };
  const runId = await createRunRow(client, run.id, `treg:${toolId}`, { ...storedInput, toolId }, "running");

  try {
    const rawRecords: RawRecord[] = [];
    const candidates: LeadCandidate[] = [];
    const calls: Array<Record<string, any>> = [];
    const errors: string[] = [];
    let firstError: unknown;
    let costUsd = 0;

    for (const input of inputs) {
      await chargeBudget(pool, spec.estimateUnits(input), {
        providerId: "treg",
        toolId,
        runId,
        workflowRunId: run.id,
        metadata: { workflowId: run.workflow_id, stepKey: step.step_key },
      });
      try {
        const res = await executeTregTool(toolId, input);
        rawRecords.push(...res.rawRecords);
        candidates.push(...res.candidates);
        const meta = res.metadata || {};
        if (typeof meta.costUsd === "number") costUsd += meta.costUsd;
        calls.push({
          records: res.rawRecords.length,
          servedBy: meta.servedBy ?? null,
          verdict: meta.verdict ?? null,
          emailFound: meta.emailFound ?? null,
        });
      } catch (err) {
        if (err instanceof BudgetExceededError) throw err;
        if (!firstError) firstError = err;
        errors.push(errorMessage(err));
      }
    }

    if (calls.length === 0 && firstError) throw firstError;

    const store = new NeonStore(config.databaseUrl);
    const batch = rawRecords.map((raw, i) => ({ raw, candidate: candidates[i]! }));
    let dedupedCount = 0;
    try {
      dedupedCount = rawRecords.length ? await store.ingestBatch(runId, `treg:${toolId}`, batch) : 0;
    } finally {
      await store.close().catch(() => {});
    }

    await updateRunSucceeded(client, runId, {
      recordsRaw: rawRecords.length,
      recordsDeduped: dedupedCount,
      resultMeta: {
        toolId,
        calls: inputs.length,
        okCalls: calls.length,
        errors: errors.slice(0, 5),
      },
      spend: costUsd > 0 ? { tregUsd: Math.round(costUsd * 1_000_000) / 1_000_000 } : {},
    });

    const { leadIds, domains } = await resolveLeadContext(client, candidates);
    return {
      kind: "completed",
      runId,
      leadIds,
      domains,
      people: extractPeopleFromCandidates(candidates),
      output: {
        runId,
        toolId,
        recordsFound: rawRecords.length,
        recordsDeduped: dedupedCount,
        calls: inputs.length,
        okCalls: calls.length,
        errors: errors.slice(0, 5),
        costUsd: Math.round(costUsd * 1_000_000) / 1_000_000,
      },
    };
  } catch (err) {
    await markRunFailed(client, runId, err);
    throw err;
  }
}

async function startApifyStep(
  client: PoolClient,
  pool: Pool,
  run: WorkflowRunRow,
  step: WorkflowStepRow,
  stepInput: Record<string, any>
): Promise<StepExecutionResult> {
  const toolId = step.tool_id || "";
  const spec = getToolSpec("apify", toolId);
  if (!spec) throw new Error(`Unknown Apify tool: ${toolId}`);

  const runId = await createRunRow(client, run.id, `apify:${toolId}`, { ...stepInput, toolId }, "queued");
  try {
    await chargeBudget(pool, spec.estimateUnits(stepInput), {
      providerId: "apify",
      toolId,
      runId,
      workflowRunId: run.id,
      metadata: { workflowId: run.workflow_id, stepKey: step.step_key },
    });

    const callbackBase = (run.callback_base_url || config.publicUrl || "").trim();
    const canRegisterWebhook =
      Boolean(config.webhookSecret) &&
      /^https?:\/\//.test(callbackBase) &&
      !/localhost|127\.0\.0\.1/i.test(callbackBase);

    let webhookOptions: { webhooks: { eventTypes: string[]; requestUrl: string; idempotencyKey: string }[] } | undefined;
    if (canRegisterWebhook) {
      const webhookUrl = new URL("/api/webhooks/apify", callbackBase);
      webhookUrl.searchParams.set("token", config.webhookSecret);
      webhookOptions = {
        webhooks: [
          {
            eventTypes: APIFY_WEBHOOK_EVENTS,
            requestUrl: webhookUrl.toString(),
            idempotencyKey: `pyro-wf-${run.id}-${step.step_key}`,
          },
        ],
      };
    }

    const { actorId, apifyRunId, defaultDatasetId } = await startApifyToolRun(
      toolId,
      stepInput,
      webhookOptions
    );

    await client.query(
      `UPDATE runs
       SET status = 'running', started_at = NOW(), heartbeat_at = NOW(), input = $1::jsonb
       WHERE id = $2`,
      [JSON.stringify({ ...stepInput, toolId, actorId, apifyRunId, defaultDatasetId }), runId]
    );
    await client.query(
      `UPDATE workflow_steps
       SET status = 'waiting', run_id = $1, apify_run_id = $2, apify_dataset_id = $3,
           input = $4::jsonb, updated_at = NOW()
       WHERE id = $5`,
      [runId, apifyRunId, defaultDatasetId, JSON.stringify(stepInput), step.id]
    );

    return { kind: "waiting" };
  } catch (err) {
    await markRunFailed(client, runId, err);
    throw err;
  }
}

async function resumeApifyStep(
  client: PoolClient,
  run: WorkflowRunRow,
  step: WorkflowStepRow
): Promise<
  | { stillWaiting: true }
  | {
      stillWaiting: false;
      output: Record<string, any>;
      leadIds: string[];
      domains: string[];
      people: ContextPerson[];
      runId: string | null;
    }
> {
  if (!step.apify_run_id) {
    throw new Error("Waiting Apify step has no actor run id.");
  }

  const status = await getApifyRunStatus(step.apify_run_id);
  if (status.status === "READY" || status.status === "RUNNING") {
    return { stillWaiting: true };
  }

  if (status.status === "FAILED" || status.status === "ABORTED" || status.status === "TIMED-OUT") {
    const err = new Error(`Apify run ${step.apify_run_id} ended with status ${status.status}`);
    await markRunFailed(client, step.run_id, err);
    throw err;
  }

  const datasetId = step.apify_dataset_id || status.defaultDatasetId;
  const items = await fetchApifyDatasetItems<any>(datasetId);
  const toolId = step.tool_id || "";
  const { rawRecords, candidates } = mapApifyDatasetItems(toolId, items, step.input || {});

  const runId = step.run_id;
  if (!runId) throw new Error("Waiting Apify step has no linked run id.");

  const store = new NeonStore(config.databaseUrl);
  const batch = rawRecords.map((raw, i) => ({ raw, candidate: candidates[i]! }));
  let dedupedCount = 0;
  try {
    dedupedCount = rawRecords.length
      ? await store.ingestBatch(runId, `apify:${toolId}`, batch)
      : 0;
  } finally {
    await store.close().catch(() => {});
  }

  await updateRunSucceeded(client, runId, {
    recordsRaw: rawRecords.length,
    recordsDeduped: dedupedCount,
    spend: status.usageTotalUsd != null ? { apifyUsd: status.usageTotalUsd } : {},
  });

  const { leadIds, domains } = await resolveLeadContext(client, candidates);
  return {
    stillWaiting: false,
    runId,
    leadIds,
    domains,
    people: extractPeopleFromCandidates(candidates),
    output: {
      runId,
      apifyRunId: step.apify_run_id,
      recordsFound: rawRecords.length,
      recordsDeduped: dedupedCount,
      apifyUsd: status.usageTotalUsd ?? null,
    },
  };
}

async function executeSummaryStep(
  client: PoolClient,
  run: WorkflowRunRow
): Promise<StepExecutionResult> {
  const context = normalizeContext(run.context);
  let leadIds = context.leadIds;

  if (leadIds.length === 0) {
    const linked = await client.query(
      `SELECT DISTINCT ls.lead_id
       FROM lead_sources ls
       JOIN runs r ON r.id = ls.run_id
       WHERE r.workflow_run_id = $1`,
      [run.id]
    );
    leadIds = linked.rows.map((row) => String(row.lead_id));
  }

  const metricsRes = await client.query(
    `SELECT
       COUNT(*)::int AS total_leads,
       COUNT(*) FILTER (WHERE score >= 75)::int AS qualified_leads,
       COUNT(*) FILTER (WHERE email IS NOT NULL)::int AS with_email,
       COUNT(*) FILTER (WHERE phone_e164 IS NOT NULL)::int AS with_phone,
       COUNT(*) FILTER (WHERE domain IS NOT NULL)::int AS with_domain,
       COUNT(*) FILTER (WHERE COALESCE(decision_maker->>'name', '') <> '')::int AS with_decision_maker
     FROM leads
     WHERE id = ANY($1::uuid[])`,
    [leadIds]
  );
  const personnelRes = await client.query(
    `SELECT COUNT(*)::int AS personnel_count,
            COUNT(*) FILTER (WHERE direct_email IS NOT NULL)::int AS contacts_with_email,
            COUNT(*) FILTER (WHERE direct_phone IS NOT NULL)::int AS contacts_with_phone
     FROM personnel WHERE company_id = ANY($1::uuid[])`,
    [leadIds]
  );
  const resultsRes = await client.query(
    `SELECT l.id, l.name, l.website, l.domain, l.city, l.state, l.score, l.email, l.phone_e164,
            l.decision_maker,
            COALESCE((
              SELECT jsonb_agg(jsonb_build_object(
                'name', p.full_name,
                'title', p.title,
                'email', p.direct_email,
                'phone', p.direct_phone,
                'linkedin_url', p.linkedin_url
              ) ORDER BY p.is_primary_decision_maker DESC, p.created_at ASC)
              FROM personnel p WHERE p.company_id = l.id
            ), '[]'::jsonb) AS contacts
     FROM leads l
     WHERE l.id = ANY($1::uuid[])
     ORDER BY l.score DESC
     LIMIT 50`,
    [leadIds]
  );

  const metrics = metricsRes.rows[0] || {};
  const personnel = personnelRes.rows[0] || {};
  const output = {
    totalLeads: Number(metrics.total_leads ?? 0),
    qualifiedLeads: Number(metrics.qualified_leads ?? 0),
    withEmail: Number(metrics.with_email ?? 0),
    withPhone: Number(metrics.with_phone ?? 0),
    withDomain: Number(metrics.with_domain ?? 0),
    withDecisionMaker: Number(metrics.with_decision_maker ?? 0),
    personnelCount: Number(personnel.personnel_count ?? 0),
    contactsWithEmail: Number(personnel.contacts_with_email ?? 0),
    contactsWithPhone: Number(personnel.contacts_with_phone ?? 0),
    uniqueDomains: context.domains.length,
    results: resultsRes.rows,
  };

  return { kind: "completed", output, leadIds, domains: [] };
}

async function executeStep(
  client: PoolClient,
  pool: Pool,
  run: WorkflowRunRow,
  step: WorkflowStepRow,
  stepInputs: Record<string, any>[]
): Promise<StepExecutionResult> {
  const stepInput = stepInputs[0] ?? {};
  if (step.step_type === "nppes") return executeNppesStep(client, pool, run, step, stepInput);
  if (step.step_type === "moltsets") return executeMoltsetsStep(client, pool, run, step, stepInput);
  if (step.step_type === "treg") return executeTregStep(client, pool, run, step, stepInputs);
  if (step.step_type === "apify") return startApifyStep(client, pool, run, step, stepInput);
  if (step.step_type === "summary") return executeSummaryStep(client, run);
  throw new Error(`Unknown workflow step type: ${step.step_type}`);
}

async function runAdvanceLoop(client: PoolClient, pool: Pool, runId: string): Promise<void> {
  for (let iteration = 0; iteration < 50; iteration++) {
    const runRes = await client.query(`SELECT * FROM workflow_runs WHERE id = $1`, [runId]);
    if (!runRes.rows.length) throw new Error("Workflow run not found");
    const run = runRes.rows[0] as WorkflowRunRow;

    if (run.status === "succeeded" || run.status === "failed" || run.status === "canceled") {
      return;
    }

    const stepsRes = await client.query(
      `SELECT * FROM workflow_steps WHERE workflow_run_id = $1 ORDER BY step_index ASC`,
      [runId]
    );
    const steps = stepsRes.rows as WorkflowStepRow[];
    const step = steps.find((candidate) =>
      candidate.status === "pending" || candidate.status === "running" || candidate.status === "waiting"
    );

    if (!step) {
      await client.query(
        `UPDATE workflow_runs
         SET status = 'succeeded', error = NULL, finished_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [runId]
      );
      return;
    }

    if (step.status === "waiting") {
      try {
        const resumed = await resumeApifyStep(client, run, step);
        if (resumed.stillWaiting) {
          await client.query(
            `UPDATE workflow_runs SET status = 'waiting', updated_at = NOW() WHERE id = $1`,
            [runId]
          );
          return;
        }
        await completeStep(
          client,
          run,
          step,
          resumed.output,
          resumed.leadIds,
          resumed.domains,
          resumed.runId ?? undefined,
          resumed.people
        );
        continue;
      } catch (err) {
        await failWorkflow(client, runId, step.id, step.run_id, err);
        return;
      }
    }

    if (step.status === "running") {
      await failWorkflow(
        client,
        runId,
        step.id,
        step.run_id,
        new Error("Step was interrupted before completion. Start a new workflow run.")
      );
      return;
    }

    const definition = getWorkflowDefinition(run.workflow_id);
    const stepDefinition: WorkflowStepDefinition | undefined =
      definition?.steps.find((candidate) => candidate.key === step.step_key) ||
      definition?.steps[step.step_index];

    if (!definition || !stepDefinition) {
      await failWorkflow(
        client,
        runId,
        step.id,
        step.run_id,
        new Error(`Workflow definition missing for step "${step.step_key}".`)
      );
      return;
    }

    let resolution;
    try {
      resolution = stepDefinition.buildInput(run.input || {}, normalizeContext(run.context));
    } catch (err) {
      await failWorkflow(client, runId, step.id, step.run_id, err);
      return;
    }

    if ("skip" in resolution) {
      await skipStep(client, run, step, resolution.skip);
      continue;
    }

    const stepInputs = "inputs" in resolution ? resolution.inputs : [resolution.input];
    const storedInput = "inputs" in resolution ? { inputs: resolution.inputs } : resolution.input;
    await client.query(
      `UPDATE workflow_steps
       SET input = $1::jsonb, status = 'running', started_at = COALESCE(started_at, NOW()),
           error = NULL, updated_at = NOW()
       WHERE id = $2`,
      [JSON.stringify(storedInput), step.id]
    );
    await client.query(
      `UPDATE workflow_runs
       SET status = 'running', started_at = COALESCE(started_at, NOW()), updated_at = NOW()
       WHERE id = $1`,
      [runId]
    );

    try {
      const result = await executeStep(client, pool, run, step, stepInputs);
      if (result.kind === "waiting") {
        await client.query(
          `UPDATE workflow_runs SET status = 'waiting', updated_at = NOW() WHERE id = $1`,
          [runId]
        );
        return;
      }
      await completeStep(client, run, step, result.output, result.leadIds, result.domains, result.runId, result.people);
    } catch (err) {
      await failWorkflow(client, runId, step.id, step.run_id, err);
      return;
    }
  }

  await failWorkflow(
    client,
    runId,
    null,
    null,
    new Error("Workflow exceeded the maximum step advancement limit.")
  );
}

export async function getWorkflowRunDetail(runId: string): Promise<WorkflowRunDetail | null> {
  const pool = getDbPool();
  const runRes = await pool.query(
    `SELECT wr.*,
       (SELECT COUNT(*)::int FROM workflow_steps ws WHERE ws.workflow_run_id = wr.id) AS step_count,
       (SELECT COUNT(*)::int FROM workflow_steps ws WHERE ws.workflow_run_id = wr.id AND ws.status IN ('succeeded', 'skipped')) AS steps_done,
       (SELECT ws.label FROM workflow_steps ws
        WHERE ws.workflow_run_id = wr.id AND ws.status IN ('waiting', 'running', 'pending')
        ORDER BY ws.step_index ASC LIMIT 1) AS current_step_label
     FROM workflow_runs wr
     WHERE wr.id = $1`,
    [runId]
  );
  if (!runRes.rows.length) return null;

  const stepsRes = await pool.query(
    `SELECT * FROM workflow_steps WHERE workflow_run_id = $1 ORDER BY step_index ASC`,
    [runId]
  );
  const run = runRes.rows[0] as WorkflowRunRow;
  run.context = normalizeContext(run.context);
  return { run, steps: stepsRes.rows as WorkflowStepRow[] };
}

export async function listWorkflowRuns(limit = 50): Promise<WorkflowRunRow[]> {
  const pool = getDbPool();
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 200);
  const res = await pool.query(
    `SELECT wr.*,
       (SELECT COUNT(*)::int FROM workflow_steps ws WHERE ws.workflow_run_id = wr.id) AS step_count,
       (SELECT COUNT(*)::int FROM workflow_steps ws WHERE ws.workflow_run_id = wr.id AND ws.status IN ('succeeded', 'skipped')) AS steps_done,
       (SELECT ws.label FROM workflow_steps ws
        WHERE ws.workflow_run_id = wr.id AND ws.status IN ('waiting', 'running', 'pending')
        ORDER BY ws.step_index ASC LIMIT 1) AS current_step_label
     FROM workflow_runs wr
     ORDER BY wr.created_at DESC
     LIMIT $1`,
    [safeLimit]
  );
  return res.rows.map((row) => ({
    ...(row as WorkflowRunRow),
    context: normalizeContext(row.context),
  }));
}

export async function createWorkflowRun(
  workflowId: string,
  rawInput: unknown,
  callbackBaseUrl: string | null
): Promise<WorkflowRunDetail> {
  const definition = getWorkflowDefinition(workflowId);
  if (!definition) {
    throw new WorkflowInputError(`Unknown workflow: ${workflowId}`);
  }
  const input = normalizeWorkflowInput(definition, rawInput);
  const pool = getDbPool();
  const client = await pool.connect();

  let runId: string;
  try {
    await client.query("BEGIN");
    const runRes = await client.query(
      `INSERT INTO workflow_runs (workflow_id, workflow_name, input, context, status, callback_base_url)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, 'queued', $5)
       RETURNING id`,
      [
        definition.id,
        definition.name,
        JSON.stringify(input),
        JSON.stringify({ leadIds: [], domains: [], people: [], stepOutputs: {} }),
        callbackBaseUrl,
      ]
    );
    runId = String(runRes.rows[0].id);

    for (let index = 0; index < definition.steps.length; index++) {
      const step = definition.steps[index]!;
      await client.query(
        `INSERT INTO workflow_steps
           (workflow_run_id, step_index, step_key, step_type, provider_id, tool_id, label, description, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')`,
        [
          runId,
          index,
          step.key,
          step.type,
          step.providerId ?? null,
          step.toolId ?? null,
          step.label,
          step.description ?? null,
        ]
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  const detail = await advanceWorkflowRun(runId);
  if (!detail) throw new Error("Workflow run was created but could not be loaded.");
  return detail;
}

export async function advanceWorkflowRun(runId: string): Promise<WorkflowRunDetail | null> {
  const pool = getDbPool();
  const client = await pool.connect();

  try {
    await client.query(`SELECT pg_advisory_lock(hashtext('pyro_workflow'), hashtext($1::text))`, [runId]);
    const exists = await client.query(`SELECT id FROM workflow_runs WHERE id = $1`, [runId]);
    if (!exists.rows.length) return null;
    await runAdvanceLoop(client, pool, runId);
  } finally {
    await client
      .query(`SELECT pg_advisory_unlock(hashtext('pyro_workflow'), hashtext($1::text))`, [runId])
      .catch(() => {});
    client.release();
  }

  const detail = await getWorkflowRunDetail(runId);
  await notifyChange(pool, WORKFLOW_CHANNEL, {
    workflowRunId: runId,
    status: detail?.run.status ?? "unknown",
  });
  return detail;
}

export async function failWorkflowFromApifyEvent(
  apifyRunId: string,
  eventType: string,
  message: string
): Promise<{ workflowRunId: string; status: string } | null> {
  const pool = getDbPool();
  const stepRes = await pool.query(
    `SELECT id, workflow_run_id, run_id FROM workflow_steps WHERE apify_run_id = $1 LIMIT 1`,
    [apifyRunId]
  );
  if (!stepRes.rows.length) return null;
  const step = stepRes.rows[0];

  const err = new Error(message || `Apify webhook reported ${eventType}`);
  await pool.query(
    `UPDATE workflow_steps SET status = 'failed', error = $1, finished_at = NOW(), updated_at = NOW() WHERE id = $2`,
    [err.message, step.id]
  );
  if (step.run_id) {
    await pool.query(
      `UPDATE runs SET status = 'failed', error = $1, finished_at = NOW(), heartbeat_at = NOW() WHERE id = $2`,
      [err.message, step.run_id]
    );
  }
  await pool.query(
    `UPDATE workflow_runs SET status = 'failed', error = $1, finished_at = NOW(), updated_at = NOW() WHERE id = $2`,
    [err.message, step.workflow_run_id]
  );
  const workflowRunId = String(step.workflow_run_id);
  await notifyChange(pool, WORKFLOW_CHANNEL, { workflowRunId, status: "failed" });
  return { workflowRunId, status: "failed" };
}
