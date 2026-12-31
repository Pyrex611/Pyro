"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { StatusBadge } from "@/components/badge";
import { Icon } from "@/components/icons";
import { EmptyState, Notice, ProgressBar, Skeleton, Spinner, StatCard } from "@/components/ui";

interface WorkflowRunDetail {
  run: {
    id: string;
    workflow_id: string;
    workflow_name: string;
    input: Record<string, any>;
    context: { leadIds?: string[]; domains?: string[]; stepOutputs?: Record<string, any> };
    status: string;
    error: string | null;
    created_at: string;
    started_at: string | null;
    finished_at: string | null;
    step_count?: number;
    steps_done?: number;
    current_step_label?: string | null;
  };
  steps: Array<{
    id: string;
    step_index: number;
    step_key: string;
    step_type: string;
    provider_id: string | null;
    tool_id: string | null;
    label: string;
    description: string | null;
    input: Record<string, any>;
    output: Record<string, any>;
    status: string;
    run_id: string | null;
    apify_run_id: string | null;
    apify_dataset_id: string | null;
    error: string | null;
    started_at: string | null;
    finished_at: string | null;
  }>;
}

const OUTPUT_LABELS: Record<string, string> = {
  recordsFound: "Records found",
  recordsDeduped: "Canonical leads",
  resultCount: "Total registry matches",
  apifyUsd: "Apify spend (USD)",
  totalLeads: "Total leads",
  qualifiedLeads: "Qualified (score ≥ 75)",
  withEmail: "With email",
  withPhone: "With phone",
  withDomain: "With domain",
  withDecisionMaker: "With decision-maker",
  personnelCount: "Personnel records",
  uniqueDomains: "Unique domains",
  contactsWithEmail: "Contacts with email",
  contactsWithPhone: "Contacts with phone",
  calls: "API calls",
  okCalls: "Successful calls",
  costUsd: "Provider spend (USD)",
  emailFound: "Email found",
  runId: "Linked run",
  apifyRunId: "Apify run",
};

interface ResultContact {
  name?: string;
  title?: string;
  email?: string;
  phone?: string;
  linkedin_url?: string;
}

interface ResultRow {
  id: string;
  name: string;
  website?: string | null;
  domain?: string | null;
  city?: string | null;
  state?: string | null;
  score?: number | null;
  email?: string | null;
  phone_e164?: string | null;
  contacts?: ResultContact[];
}

function ResultsTable({ results }: { results: ResultRow[] }) {
  if (!results.length) return null;
  return (
    <div className="overflow-hidden rounded-lg border border-[var(--border)]">
      <div className="border-b border-[var(--border)] bg-[var(--surface-2)] px-3 py-2">
        <div className="eyebrow">Final output — resolved contacts</div>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Clinic / company</th>
              <th>Location</th>
              <th>Decision maker</th>
              <th>Verified email</th>
              <th>Phone</th>
            </tr>
          </thead>
          <tbody>
            {results.map((row) => {
              const contacts = row.contacts && row.contacts.length ? row.contacts : [];
              return (
                <tr key={row.id}>
                  <td className="text-xs font-medium text-ink">
                    {row.website ? (
                      <a href={row.website} target="_blank" rel="noreferrer" className="text-brand hover:underline">
                        {row.name}
                      </a>
                    ) : (
                      row.name
                    )}
                    {row.domain && <div className="font-mono text-[10px] text-ink-muted">{row.domain}</div>}
                  </td>
                  <td className="whitespace-nowrap text-xs text-ink-secondary">
                    {row.city && row.state ? `${row.city}, ${row.state}` : "—"}
                  </td>
                  <td className="text-xs">
                    {contacts.length ? (
                      <div className="space-y-1">
                        {contacts.slice(0, 3).map((contact, idx) => (
                          <div key={idx}>
                            <span className="font-medium text-ink">{contact.name || "—"}</span>
                            {contact.title && <span className="text-ink-muted"> · {contact.title}</span>}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <span className="text-ink-muted">Unresolved</span>
                    )}
                  </td>
                  <td className="font-mono text-[11px] text-ink-secondary">
                    {contacts.find((c) => c.email)?.email || row.email || "—"}
                  </td>
                  <td className="font-mono text-[11px] text-ink-secondary">
                    {contacts.find((c) => c.phone)?.phone || row.phone_e164 || "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function OutputGrid({ output }: { output: Record<string, any> }) {
  if (!output || Object.keys(output).length === 0) return null;
  if (output.skipped) {
    return (
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-xs italic text-ink-muted">
        Skipped: {String(output.reason || "not applicable")}
      </div>
    );
  }
  const entries = Object.entries(output).filter(([key, value]) => {
    if (value === null || value === undefined || value === "") return false;
    if (key === "runId" || key === "apifyRunId") return false;
    return typeof value !== "object";
  });
  if (!entries.length) return null;

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {entries.map(([key, value]) => (
        <div key={key} className="rounded-lg border border-[var(--border)] bg-surface px-3 py-2">
          <div className="eyebrow break-words !text-[10px]">{OUTPUT_LABELS[key] || key}</div>
          <div className="mt-0.5 text-sm font-semibold text-ink">
            {typeof value === "boolean" ? (value ? "Yes" : "No") : String(value)}
          </div>
        </div>
      ))}
    </div>
  );
}

function stepStatusClasses(status: string): string {
  if (status === "succeeded") return "border-[var(--success-border)] bg-[var(--success-bg)] text-[var(--success)]";
  if (status === "failed") return "border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger)]";
  if (status === "running") return "border-[var(--info-border)] bg-[var(--info-bg)] text-[var(--info)]";
  if (status === "waiting") return "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn)]";
  return "border-[var(--border)] bg-[var(--surface-3)] text-ink-muted";
}

export default function WorkflowRunPage() {
  const params = useParams();
  const router = useRouter();
  const runId = Array.isArray(params?.id) ? params.id[0]! : String(params?.id || "");
  const [detail, setDetail] = useState<WorkflowRunDetail | null>(null);
  const [duplicating, setDuplicating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [advancing, setAdvancing] = useState(false);
  const busyRef = useRef(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/workflows/runs/${runId}`);
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Failed to load workflow run (${res.status})`);
      setDetail(data);
      setError(null);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [runId]);

  const advance = useCallback(async () => {
    if (!runId || busyRef.current) return;
    busyRef.current = true;
    setAdvancing(true);
    try {
      const res = await fetch(`/api/workflows/runs/${runId}/advance`, { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Failed to advance workflow (${res.status})`);
      setDetail(data);
      setError(null);
    } catch (err: any) {
      setError(err.message);
    } finally {
      busyRef.current = false;
      setAdvancing(false);
    }
  }, [runId]);

  async function duplicateRun() {
    if (!detail) return;
    setDuplicating(true);
    setError(null);
    try {
      const res = await fetch("/api/workflows/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workflowId: detail.run.workflow_id, input: detail.run.input || {} }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Could not duplicate run (${res.status})`);
      router.push(`/workflows/${data.run.id}`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setDuplicating(false);
    }
  }

  useEffect(() => {
    load();
  }, [load]);

  const active = detail ? ["queued", "running", "waiting"].includes(detail.run.status) : false;

  useEffect(() => {
    if (!active) return;
    const source = new EventSource(`/api/workflows/runs/${runId}/stream`);
    source.addEventListener("ready", () => {
      void advance();
    });
    source.addEventListener("update", () => {
      void advance();
    });
    // Fallback for environments without LISTEN/NOTIFY (e.g. pooled connections).
    const fallback = setInterval(() => {
      void advance();
    }, 20_000);
    return () => {
      source.close();
      clearInterval(fallback);
    };
  }, [active, advance, runId]);

  if (loading) {
    return (
      <div className="space-y-5">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <Skeleton key={idx} className="h-24 w-full" />
          ))}
        </div>
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="card mx-auto max-w-lg space-y-4 py-12 text-center">
        <h2 className="text-lg font-semibold text-ink">Workflow run not found</h2>
        {error && <p className="text-sm text-[var(--danger)]">{error}</p>}
        <Link href="/workflows" className="btn btn-primary btn-sm inline-flex">
          <Icon.arrowLeft size={14} />
          Back to workflows
        </Link>
      </div>
    );
  }

  const { run, steps } = detail;
  const leadCount = run.context?.leadIds?.length ?? 0;
  const domainCount = run.context?.domains?.length ?? 0;
  const totalSteps = run.step_count ?? steps.length;
  const doneSteps = run.steps_done ?? 0;

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Link
          href="/workflows"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted hover:text-ink"
        >
          <Icon.arrowLeft size={14} />
          Workflows
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="page-title">{run.workflow_name}</h1>
            <div className="mt-1 font-mono text-[11px] text-ink-muted">Run {run.id}</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={run.status} />
            <button type="button" onClick={load} className="btn btn-secondary btn-sm">
              <Icon.refresh size={14} />
              Refresh
            </button>
            <button type="button" onClick={duplicateRun} disabled={duplicating} className="btn btn-secondary btn-sm">
              {duplicating ? <Spinner size={13} /> : <Icon.copy size={14} />}
              {duplicating ? "Starting..." : "Run again"}
            </button>
            {active && (
              <button type="button" onClick={advance} disabled={advancing} className="btn btn-primary btn-sm">
                {advancing ? <Spinner size={13} /> : <Icon.play size={13} />}
                {advancing ? "Advancing..." : "Advance now"}
              </button>
            )}
          </div>
        </div>
      </div>

      {error && <Notice tone="danger">{error}</Notice>}
      {run.error && (
        <Notice tone="danger">
          <b>Workflow failed:</b> {run.error}
        </Notice>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          label="Progress"
          value={`${doneSteps} / ${totalSteps}`}
          hint={run.current_step_label || (active ? "Working..." : "Complete")}
          icon={<Icon.workflow size={17} />}
          tone="accent"
        />
        <StatCard label="Leads touched" value={leadCount} hint="Canonical lead records" icon={<Icon.target size={17} />} />
        <StatCard label="Domains found" value={domainCount} hint="Unique clinic domains" icon={<Icon.globe size={17} />} />
        <StatCard
          label="Started"
          value={
            <span className="text-sm font-semibold">
              {run.started_at ? new Date(run.started_at).toLocaleString() : "Not started"}
            </span>
          }
          hint={run.finished_at ? `Finished ${new Date(run.finished_at).toLocaleString()}` : "In progress"}
          icon={<Icon.clock size={17} />}
        />
      </div>

      <div className="card space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="section-title">Overall progress</h2>
          <span className="text-xs text-ink-muted">
            {totalSteps > 0 ? Math.min(100, Math.round((doneSteps / totalSteps) * 100)) : 0}%
          </span>
        </div>
        <ProgressBar value={doneSteps} total={totalSteps} />
        <div className="flex flex-wrap gap-2 pt-1">
          {Object.entries(run.input || {}).map(([key, value]) => (
            <span
              key={key}
              className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1 text-xs text-ink-secondary"
            >
              <span className="text-ink-muted">{key}:</span> {String(value ?? "—")}
            </span>
          ))}
        </div>
      </div>

      <div className="space-y-3">
        <h2 className="section-title">Steps</h2>
        {steps.length === 0 ? (
          <div className="card">
            <EmptyState icon={<Icon.workflow size={18} />} title="No steps recorded" />
          </div>
        ) : (
          steps.map((step) => (
            <div key={step.id} className="card space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span
                    className={`mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${stepStatusClasses(
                      step.status
                    )}`}
                  >
                    {step.status === "succeeded" ? (
                      <Icon.check size={14} />
                    ) : step.status === "failed" ? (
                      <Icon.x size={14} />
                    ) : (
                      step.step_index + 1
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-ink">{step.label}</h3>
                      <StatusBadge status={step.status} />
                      <span className="rounded bg-[var(--surface-3)] px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                        {step.provider_id && step.tool_id ? `${step.provider_id}:${step.tool_id}` : step.step_type}
                      </span>
                    </div>
                    {step.description && <p className="mt-1 text-xs text-ink-muted">{step.description}</p>}
                  </div>
                </div>
                <div className="flex items-center gap-3 text-xs">
                  {step.run_id && (
                    <Link href={`/runs/${step.run_id}`} className="font-semibold text-brand hover:underline">
                      Inspect run →
                    </Link>
                  )}
                  {step.apify_run_id && (
                    <a
                      href={`https://console.apify.com/view/runs/${step.apify_run_id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-brand hover:underline"
                    >
                      Apify console
                      <Icon.external size={12} />
                    </a>
                  )}
                </div>
              </div>

              {step.error && <Notice tone="danger">{step.error}</Notice>}

              <OutputGrid output={step.output || {}} />
              {Array.isArray(step.output?.results) && step.output.results.length > 0 && (
                <ResultsTable results={step.output.results as ResultRow[]} />
              )}

              <div className="flex flex-wrap gap-4 text-[11px] text-ink-muted">
                {step.started_at && <span>Started {new Date(step.started_at).toLocaleString()}</span>}
                {step.finished_at && <span>Finished {new Date(step.finished_at).toLocaleString()}</span>}
                {step.apify_run_id && <span className="font-mono">Apify run {step.apify_run_id}</span>}
              </div>
            </div>
          ))
        )}
      </div>

      <p className="text-xs leading-5 text-ink-muted">
        Active workflows advance automatically when an Apify webhook arrives; this screen also advances waiting steps
        every few seconds while open.
      </p>
    </div>
  );
}
