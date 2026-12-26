"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";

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

function statusClass(status: string): string {
  if (status === "succeeded") return "bg-emerald-50 text-emerald-700 border-emerald-200";
  if (status === "failed") return "bg-red-50 text-red-700 border-red-200";
  if (status === "waiting") return "bg-amber-50 text-amber-800 border-amber-200";
  if (status === "running") return "bg-blue-50 text-blue-700 border-blue-200";
  if (status === "skipped") return "bg-gray-100 text-gray-600 border-gray-200";
  return "bg-gray-100 text-gray-600 border-gray-200";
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
  runId: "Linked run",
  apifyRunId: "Apify run",
};

function OutputGrid({ output }: { output: Record<string, any> }) {
  if (!output || Object.keys(output).length === 0) return null;
  if (output.skipped) {
    return (
      <div className="text-xs text-gray-500 italic">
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
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
      {entries.map(([key, value]) => (
        <div key={key} className="rounded-md bg-white border px-3 py-2" style={{ borderColor: "var(--border)" }}>
          <div className="text-[10px] uppercase tracking-wider text-gray-400 break-words">
            {OUTPUT_LABELS[key] || key}
          </div>
          <div className="text-sm font-semibold mt-0.5">
            {typeof value === "boolean" ? (value ? "Yes" : "No") : String(value)}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function WorkflowRunPage() {
  const params = useParams();
  const runId = Array.isArray(params?.id) ? params.id[0]! : String(params?.id || "");
  const [detail, setDetail] = useState<WorkflowRunDetail | null>(null);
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

  useEffect(() => {
    load();
  }, [load]);

  const active = detail ? ["queued", "running", "waiting"].includes(detail.run.status) : false;

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      void advance();
    }, 4000);
    return () => clearInterval(timer);
  }, [active, advance]);

  if (loading) {
    return <div className="text-sm text-gray-400 py-16 text-center">Loading workflow run...</div>;
  }

  if (!detail) {
    return (
      <div className="card max-w-lg mx-auto text-center py-12 space-y-4">
        <h2 className="text-xl font-bold">Workflow Run Not Found</h2>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Link href="/workflows" className="btn-primary inline-flex">← Back to Workflows</Link>
      </div>
    );
  }

  const { run, steps } = detail;
  const leadCount = run.context?.leadIds?.length ?? 0;
  const domainCount = run.context?.domains?.length ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Link href="/workflows" className="text-xs text-gray-500 hover:underline">← Workflows</Link>
          </div>
          <h1 className="text-2xl font-bold tracking-tight mt-1">{run.workflow_name}</h1>
          <div className="text-xs text-gray-400 font-mono mt-1">Run {run.id}</div>
        </div>
        <div className="flex items-center gap-2">
          <span className={`text-xs px-2.5 py-1 rounded-full border capitalize font-semibold ${statusClass(run.status)}`}>
            {run.status}
          </span>
          <button onClick={load} className="btn-outline text-xs">Refresh</button>
          {active && (
            <button onClick={advance} disabled={advancing} className="btn-primary text-xs disabled:opacity-50">
              {advancing ? "Advancing..." : "Advance now"}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>
      )}
      {run.error && (
        <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
          <span className="font-semibold">Workflow failed:</span> {run.error}
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="card">
          <div className="text-xs font-semibold uppercase tracking-wider text-gray-400">Progress</div>
          <div className="text-2xl font-bold mt-2">{run.steps_done ?? 0} / {run.step_count ?? steps.length}</div>
          <div className="text-xs text-gray-500 mt-1">{run.current_step_label || (active ? "Working..." : "Complete")}</div>
        </div>
        <div className="card">
          <div className="text-xs font-semibold uppercase tracking-wider text-gray-400">Leads Touched</div>
          <div className="text-2xl font-bold mt-2">{leadCount}</div>
          <div className="text-xs text-gray-500 mt-1">Canonical lead records</div>
        </div>
        <div className="card">
          <div className="text-xs font-semibold uppercase tracking-wider text-gray-400">Domains Found</div>
          <div className="text-2xl font-bold mt-2">{domainCount}</div>
          <div className="text-xs text-gray-500 mt-1">Unique clinic domains</div>
        </div>
        <div className="card">
          <div className="text-xs font-semibold uppercase tracking-wider text-gray-400">Started</div>
          <div className="text-sm font-semibold mt-2">
            {run.started_at ? new Date(run.started_at).toLocaleString() : "Not started"}
          </div>
          <div className="text-xs text-gray-500 mt-1">
            {run.finished_at ? `Finished ${new Date(run.finished_at).toLocaleString()}` : "In progress"}
          </div>
        </div>
      </div>

      <div className="card space-y-2">
        <h2 className="text-sm font-semibold">Workflow Input</h2>
        <div className="flex flex-wrap gap-2">
          {Object.entries(run.input || {}).map(([key, value]) => (
            <span key={key} className="text-xs rounded-full bg-[#f7f7f5] border px-2.5 py-1 text-gray-600" style={{ borderColor: "var(--border)" }}>
              <span className="text-gray-400">{key}:</span> {String(value ?? "—")}
            </span>
          ))}
        </div>
      </div>

      <div className="space-y-3">
        <h2 className="text-sm font-semibold">Steps</h2>
        {steps.map((step) => (
          <div key={step.id} className="card space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <span className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${statusClass(step.status)}`}>
                  {step.step_index + 1}
                </span>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold">{step.label}</h3>
                    <span className={`text-[11px] px-2 py-0.5 rounded-full border capitalize ${statusClass(step.status)}`}>
                      {step.status}
                    </span>
                    <span className="text-[11px] font-mono text-gray-400">
                      {step.provider_id && step.tool_id ? `${step.provider_id}:${step.tool_id}` : step.step_type}
                    </span>
                  </div>
                  {step.description && <p className="text-xs text-gray-500 mt-1">{step.description}</p>}
                </div>
              </div>
              <div className="flex items-center gap-3 text-xs">
                {step.run_id && (
                  <Link href={`/runs/${step.run_id}`} className="text-[var(--accent)] font-semibold hover:underline">
                    Inspect run →
                  </Link>
                )}
                {step.apify_run_id && (
                  <a
                    href={`https://console.apify.com/view/runs/${step.apify_run_id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[var(--accent)] font-semibold hover:underline"
                  >
                    Apify console ↗
                  </a>
                )}
              </div>
            </div>

            {step.error && (
              <div className="p-3 rounded bg-red-50 border border-red-200 text-xs text-red-700">
                {step.error}
              </div>
            )}

            <OutputGrid output={step.output || {}} />

            <div className="flex flex-wrap gap-4 text-[11px] text-gray-400">
              {step.started_at && <span>Started {new Date(step.started_at).toLocaleString()}</span>}
              {step.finished_at && <span>Finished {new Date(step.finished_at).toLocaleString()}</span>}
              {step.apify_run_id && <span className="font-mono">Apify run {step.apify_run_id}</span>}
            </div>
          </div>
        ))}
      </div>

      <div className="text-xs text-gray-400">
        Active workflows advance automatically when an Apify webhook arrives; this screen also advances waiting steps every few seconds while open.
      </div>
    </div>
  );
}
