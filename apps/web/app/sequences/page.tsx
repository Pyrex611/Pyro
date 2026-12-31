"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { FieldDefinition } from "@/lib/manifest";
import { StatusBadge } from "@/components/badge";
import { Icon } from "@/components/icons";
import { EmptyState, Notice, PageHeader, Skeleton, Spinner } from "@/components/ui";

interface SequenceStep {
  key: string;
  label: string;
  description?: string;
  type: string;
  providerId?: string;
  toolId?: string;
}

interface SequencePublic {
  id: string;
  kind?: string;
  name: string;
  shortDescription: string;
  description: string;
  category: string;
  estimatedCostNote: string;
  fields: FieldDefinition[];
  steps: SequenceStep[];
}

interface SequenceRunSummary {
  id: string;
  workflow_id: string;
  workflow_name: string;
  status: string;
  created_at: string;
  step_count?: number;
  steps_done?: number;
  current_step_label?: string | null;
  error?: string | null;
}

export default function SequencesPage() {
  const router = useRouter();
  const [sequences, setSequences] = useState<SequencePublic[]>([]);
  const [runs, setRuns] = useState<SequenceRunSummary[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [formData, setFormData] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selected = useMemo(
    () => sequences.find((sequence) => sequence.id === selectedId),
    [sequences, selectedId]
  );
  const sequenceIds = useMemo(() => new Set(sequences.map((sequence) => sequence.id)), [sequences]);
  const sequenceRuns = useMemo(() => runs.filter((run) => sequenceIds.has(run.workflow_id)), [runs, sequenceIds]);

  useEffect(() => {
    loadSequences();
    loadRuns();
    const source = new EventSource("/api/workflows/stream");
    source.addEventListener("update", () => {
      void loadRuns();
    });
    const fallback = setInterval(loadRuns, 30000);
    return () => {
      source.close();
      clearInterval(fallback);
    };
  }, []);

  useEffect(() => {
    if (!selected) return;
    const defaults: Record<string, any> = {};
    for (const field of selected.fields) defaults[field.name] = field.default;
    setFormData(defaults);
  }, [selectedId, selected]);

  async function loadSequences() {
    try {
      const res = await fetch("/api/sequences");
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Failed to load sequences (${res.status})`);
      const list: SequencePublic[] = data.sequences || [];
      setSequences(list);
      if (list.length && !selectedId) setSelectedId(list[0]!.id);
    } catch (err: any) {
      setError(err.message || "Failed to load sequences");
    } finally {
      setLoading(false);
    }
  }

  async function loadRuns() {
    try {
      const res = await fetch("/api/workflows/runs");
      if (!res.ok) return;
      const data = await res.json();
      setRuns(data.runs || []);
    } catch {}
  }

  function handleField(field: FieldDefinition, value: string) {
    setFormData((prev) => ({
      ...prev,
      [field.name]: field.type === "number" ? Number(value) : value,
    }));
  }

  async function handleLaunch(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/workflows/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workflowId: selected.id, input: formData }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Sequence launch failed (${res.status})`);
      router.push(`/workflows/${data.run.id}`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Sequences"
        description="End-to-end chains that link tools and providers: discover clinics, resolve decision makers, then verify their work emails and phones as the final output."
        actions={
          <button type="button" onClick={() => { loadSequences(); loadRuns(); }} className="btn btn-secondary btn-sm">
            <Icon.refresh size={14} />
            Refresh
          </button>
        }
      />

      {error && <Notice tone="danger">{error}</Notice>}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="card space-y-3 p-4">
          <div className="flex items-center justify-between px-1">
            <h2 className="section-title">Chains</h2>
            <span className="text-[11px] text-ink-muted">{sequences.length}</span>
          </div>
          {loading ? (
            <div className="space-y-2">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          ) : (
            <div className="space-y-2">
              {sequences.map((sequence) => {
                const active = sequence.id === selectedId;
                return (
                  <button
                    key={sequence.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(sequence.id);
                      setError(null);
                    }}
                    aria-pressed={active}
                    className={`w-full rounded-xl border p-3 text-left transition-all duration-150 ${
                      active
                        ? "border-plum-border bg-plum-subtle"
                        : "border-[var(--border)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={`text-[13px] font-semibold ${active ? "text-plum" : "text-ink"}`}>
                        {sequence.name}
                      </span>
                      <Icon.chain size={14} className={active ? "text-plum" : "text-ink-muted"} />
                    </div>
                    <p className="mt-1.5 text-[11px] leading-4 text-ink-secondary">{sequence.shortDescription}</p>
                    <div className="mt-2 flex items-center gap-1 text-[11px] text-ink-muted">
                      <Icon.workflow size={12} />
                      {sequence.steps.length} linked steps
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="card space-y-5 lg:col-span-2">
          {selected ? (
            <>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[17px] font-semibold tracking-tight text-ink">{selected.name}</h2>
                  <span className="badge badge-plum">Sequence</span>
                </div>
                <p className="mt-1.5 text-sm leading-6 text-ink-secondary">{selected.description}</p>
              </div>

              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-4">
                <div className="eyebrow mb-3">Chain</div>
                <ol className="space-y-2">
                  {selected.steps.map((step, index) => (
                    <li key={step.key}>
                      <div className="flex items-start gap-3">
                        <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-plum-border bg-plum-subtle text-[11px] font-semibold text-plum">
                          {index + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-ink">
                            {step.label}
                            <span className="rounded bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                              {step.providerId && step.toolId ? `${step.providerId}:${step.toolId}` : step.type}
                            </span>
                          </div>
                          {step.description && (
                            <div className="mt-0.5 text-[11px] leading-4 text-ink-muted">{step.description}</div>
                          )}
                        </div>
                      </div>
                      {index < selected.steps.length - 1 && (
                        <div className="ml-3 mt-1 flex h-3 items-center text-ink-muted" aria-hidden="true">
                          <span className="h-full w-px bg-[var(--border-strong)]" />
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
              </div>

              <form onSubmit={handleLaunch} className="space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {selected.fields.map((field) => (
                    <div key={field.name}>
                      <label className="label" htmlFor={`seq-${field.name}`}>
                        {field.label}
                        {field.required && <span className="ml-0.5 text-[var(--danger)]">*</span>}
                      </label>
                      {field.type === "select" && field.options ? (
                        <select
                          id={`seq-${field.name}`}
                          value={formData[field.name] ?? ""}
                          onChange={(e) => handleField(field, e.target.value)}
                          className="select"
                        >
                          {field.options.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          id={`seq-${field.name}`}
                          type={field.type === "number" ? "number" : "text"}
                          value={formData[field.name] ?? ""}
                          onChange={(e) => handleField(field, e.target.value)}
                          placeholder={field.placeholder}
                          required={field.required}
                          className="input"
                        />
                      )}
                      {field.helperText && <p className="help">{field.helperText}</p>}
                    </div>
                  ))}
                </div>

                <Notice tone="warn">{selected.estimatedCostNote}</Notice>

                <div className="flex items-center justify-end">
                  <button type="submit" disabled={submitting} className="btn btn-primary">
                    {submitting ? <Spinner size={14} /> : <Icon.play size={14} />}
                    {submitting ? "Starting sequence..." : "Run sequence"}
                  </button>
                </div>
              </form>
            </>
          ) : (
            <EmptyState
              icon={<Icon.chain size={18} />}
              title="Select a sequence"
              description="Choose an end-to-end chain to configure inputs and launch it."
            />
          )}
        </div>
      </div>

      <div className="card overflow-hidden p-0">
        <div className="card-header">
          <h2 className="section-title">Recent sequence runs</h2>
          <span className="text-xs text-ink-muted">{sequenceRuns.length} run(s)</span>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Run</th>
                <th>Sequence</th>
                <th>Status</th>
                <th>Progress</th>
                <th>Current step</th>
                <th>Created</th>
                <th className="text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {sequenceRuns.length === 0 ? (
                <tr>
                  <td colSpan={7} className="table-empty">
                    <EmptyState
                      icon={<Icon.chain size={18} />}
                      title="No sequence runs yet"
                      description="Launch a chain above to produce clinics with verified decision-maker contacts."
                    />
                  </td>
                </tr>
              ) : (
                sequenceRuns.map((run) => (
                  <tr key={run.id}>
                    <td className="font-mono text-xs font-semibold text-brand">{run.id.slice(0, 8)}</td>
                    <td className="font-medium text-ink">{run.workflow_name}</td>
                    <td>
                      <StatusBadge status={run.status} />
                    </td>
                    <td className="tabular-nums text-xs text-ink-secondary">
                      {run.steps_done ?? 0} / {run.step_count ?? 0}
                    </td>
                    <td className="text-xs">
                      {run.status === "failed" && run.error ? (
                        <span className="font-medium text-[var(--danger)]" title={run.error}>
                          Failed
                        </span>
                      ) : (
                        run.current_step_label || "—"
                      )}
                    </td>
                    <td className="whitespace-nowrap text-xs text-ink-muted">
                      {new Date(run.created_at).toLocaleString()}
                    </td>
                    <td className="text-right">
                      <Link href={`/workflows/${run.id}`} className="text-xs font-semibold text-brand hover:underline">
                        Inspect →
                      </Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
