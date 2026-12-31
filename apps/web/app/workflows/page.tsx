"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { FieldDefinition } from "@/lib/manifest";
import { StatusBadge } from "@/components/badge";
import { Icon } from "@/components/icons";
import { EmptyState, Notice, PageHeader, Skeleton, Spinner } from "@/components/ui";

interface WorkflowPublicStep {
  key: string;
  label: string;
  description?: string;
  type: string;
  providerId?: string;
  toolId?: string;
}

interface WorkflowPublic {
  id: string;
  name: string;
  shortDescription: string;
  description: string;
  category: string;
  estimatedCostNote: string;
  fields: FieldDefinition[];
  steps: WorkflowPublicStep[];
}

interface WorkflowRunSummary {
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

export default function WorkflowsPage() {
  const router = useRouter();
  const [workflows, setWorkflows] = useState<WorkflowPublic[]>([]);
  const [runs, setRuns] = useState<WorkflowRunSummary[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [formData, setFormData] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runsLoading, setRunsLoading] = useState(true);
  const [schedules, setSchedules] = useState<any[]>([]);
  const [scheduleName, setScheduleName] = useState("");
  const [scheduleInterval, setScheduleInterval] = useState(1440);
  const [scheduling, setScheduling] = useState(false);
  const [scheduleMessage, setScheduleMessage] = useState<string | null>(null);

  const selected = useMemo(
    () => workflows.find((workflow) => workflow.id === selectedId),
    [workflows, selectedId]
  );

  useEffect(() => {
    loadWorkflows();
    loadRuns();
    loadSchedules();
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

  async function loadWorkflows() {
    try {
      const res = await fetch("/api/workflows");
      const data = await res.json();
      const list: WorkflowPublic[] = data.workflows || [];
      setWorkflows(list);
      if (list.length && !selectedId) setSelectedId(list[0]!.id);
    } catch (err: any) {
      setError(err.message || "Failed to load workflow templates");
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
    } catch {
    } finally {
      setRunsLoading(false);
    }
  }

  async function loadSchedules() {
    try {
      const res = await fetch("/api/schedules");
      if (!res.ok) return;
      const data = await res.json();
      setSchedules(data.schedules || []);
    } catch {}
  }

  async function handleSchedule() {
    if (!selected) return;
    setScheduling(true);
    setScheduleMessage(null);
    try {
      const res = await fetch("/api/schedules", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: scheduleName.trim() || `${selected.name} schedule`,
          workflowId: selected.id,
          input: formData,
          intervalMinutes: Number(scheduleInterval),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Failed to create schedule");
      setScheduleMessage("Schedule created — the cron worker will launch it automatically.");
      setScheduleName("");
      await loadSchedules();
    } catch (err: any) {
      setScheduleMessage(err.message);
    } finally {
      setScheduling(false);
    }
  }

  async function toggleSchedule(schedule: any) {
    await fetch(`/api/schedules/${schedule.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: !schedule.enabled }),
    }).catch(() => {});
    await loadSchedules();
  }

  async function removeSchedule(schedule: any) {
    await fetch(`/api/schedules/${schedule.id}`, { method: "DELETE" }).catch(() => {});
    await loadSchedules();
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
      if (!res.ok) throw new Error(data?.error || `Workflow launch failed (${res.status})`);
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
        title="Workflows"
        description="Predetermined multi-tool pipelines for discovery, web research, decision-maker resolution, and qualification."
        actions={
          <button type="button" onClick={loadRuns} className="btn btn-secondary btn-sm">
            <Icon.refresh size={14} />
            Refresh runs
          </button>
        }
      />

      {error && <Notice tone="danger">{error}</Notice>}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="card space-y-3 p-4">
          <div className="flex items-center justify-between px-1">
            <h2 className="section-title">Templates</h2>
            <span className="text-[11px] text-ink-muted">{workflows.length}</span>
          </div>
          {loading ? (
            <div className="space-y-2">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          ) : (
            <div className="space-y-2">
              {workflows.map((workflow) => {
                const active = workflow.id === selectedId;
                return (
                  <button
                    key={workflow.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(workflow.id);
                      setError(null);
                    }}
                    aria-pressed={active}
                    className={`w-full rounded-xl border p-3 text-left transition-all duration-150 ${
                      active
                        ? "border-brand-border bg-brand-subtle"
                        : "border-[var(--border)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                            workflow.category === "Research"
                              ? "bg-brand-subtle text-brand"
                              : "bg-plum-subtle text-plum"
                          }`}
                        >
                          {workflow.category === "Research" ? <Icon.search size={14} /> : <Icon.target size={14} />}
                        </span>
                        <span className={`truncate text-[13px] font-semibold ${active ? "text-brand" : "text-ink"}`}>
                          {workflow.name}
                        </span>
                      </span>
                      <span className="badge badge-plum">{workflow.category}</span>
                    </div>
                    <p className="mt-1.5 text-[11px] leading-4 text-ink-secondary">{workflow.shortDescription}</p>
                    <div className="mt-2 flex items-center gap-1 text-[11px] text-ink-muted">
                      <Icon.workflow size={12} />
                      {workflow.steps.length} steps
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
                  <span className="badge badge-plum">{selected.category}</span>
                </div>
                <p className="mt-1.5 text-sm leading-6 text-ink-secondary">{selected.description}</p>
              </div>

              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-4">
                <div className="eyebrow mb-3">Pipeline</div>
                <ol className="space-y-3">
                  {selected.steps.map((step, index) => (
                    <li key={step.key} className="flex items-start gap-3">
                      <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-plum-border bg-plum-subtle text-[11px] font-semibold text-plum">
                        {index + 1}
                      </span>
                      <div className="min-w-0">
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
                    </li>
                  ))}
                </ol>
              </div>

              <form onSubmit={handleLaunch} className="space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {selected.fields.map((field) => (
                    <div
                      key={field.name}
                      className={field.type === "select" && field.options && field.options.length > 8 ? "sm:col-span-2" : ""}
                    >
                      <label className="label" htmlFor={`wf-${field.name}`}>
                        {field.label}
                        {field.required && <span className="ml-0.5 text-[var(--danger)]">*</span>}
                      </label>
                      {field.type === "select" && field.options ? (
                        <select
                          id={`wf-${field.name}`}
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
                          id={`wf-${field.name}`}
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
                    {submitting ? "Starting workflow..." : "Run workflow"}
                  </button>
                </div>
              </form>

              <div className="rounded-xl border border-plum-border bg-plum-subtle/60 p-4">
                <div className="eyebrow mb-2">Schedule this template</div>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-[180px] flex-1">
                    <label className="label" htmlFor="schedule-name">
                      Schedule name
                    </label>
                    <input
                      id="schedule-name"
                      type="text"
                      value={scheduleName}
                      onChange={(e) => setScheduleName(e.target.value)}
                      placeholder={`${selected.name} schedule`}
                      className="input"
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor="schedule-interval">
                      Interval
                    </label>
                    <select
                      id="schedule-interval"
                      value={scheduleInterval}
                      onChange={(e) => setScheduleInterval(Number(e.target.value))}
                      className="select"
                    >
                      <option value={60}>Every hour</option>
                      <option value={360}>Every 6 hours</option>
                      <option value={1440}>Daily</option>
                      <option value={10080}>Weekly</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={handleSchedule}
                    disabled={scheduling}
                    className="btn btn-secondary"
                  >
                    {scheduling ? <Spinner size={14} /> : <Icon.clock size={14} />}
                    {scheduling ? "Scheduling..." : "Schedule"}
                  </button>
                </div>
                {scheduleMessage && <p className="mt-2 text-[11px] font-medium text-ink-secondary">{scheduleMessage}</p>}
              </div>
            </>
          ) : (
            <EmptyState
              icon={<Icon.workflow size={18} />}
              title="Select a template"
              description="Choose a workflow template to configure inputs and launch it."
            />
          )}
        </div>
      </div>

      <div className="card overflow-hidden p-0">
        <div className="card-header">
          <h2 className="section-title">Scheduled runs</h2>
          <span className="text-xs text-ink-muted">{schedules.length} schedule(s)</span>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Workflow</th>
                <th>Interval</th>
                <th>Next run</th>
                <th>Last run</th>
                <th>Status</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {schedules.length === 0 ? (
                <tr>
                  <td colSpan={7} className="table-empty">
                    <EmptyState
                      icon={<Icon.clock size={18} />}
                      title="No schedules yet"
                      description="Schedule the selected template above to launch it automatically."
                    />
                  </td>
                </tr>
              ) : (
                schedules.map((schedule) => (
                  <tr key={schedule.id}>
                    <td className="text-xs font-medium text-ink">{schedule.name}</td>
                    <td className="font-mono text-[11px] text-ink-secondary">{schedule.workflow_id}</td>
                    <td className="text-xs text-ink-secondary">{schedule.interval_minutes} min</td>
                    <td className="whitespace-nowrap text-xs text-ink-muted">
                      {new Date(schedule.next_run_at).toLocaleString()}
                    </td>
                    <td className="whitespace-nowrap text-xs text-ink-muted">
                      {schedule.last_run_at ? new Date(schedule.last_run_at).toLocaleString() : "—"}
                    </td>
                    <td>
                      <span className={`badge ${schedule.enabled ? "badge-success" : "badge-neutral"}`}>
                        {schedule.enabled ? "Enabled" : "Paused"}
                      </span>
                    </td>
                    <td className="text-right">
                      <div className="flex justify-end gap-1">
                        <button type="button" onClick={() => toggleSchedule(schedule)} className="btn btn-ghost btn-sm">
                          {schedule.enabled ? "Pause" : "Enable"}
                        </button>
                        <button type="button" onClick={() => removeSchedule(schedule)} className="btn btn-ghost btn-sm text-[var(--danger)]">
                          <Icon.trash size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card overflow-hidden p-0">
        <div className="card-header">
          <h2 className="section-title">Recent workflow runs</h2>
          <span className="text-xs text-ink-muted">{runs.length} run(s)</span>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Run</th>
                <th>Workflow</th>
                <th>Status</th>
                <th>Progress</th>
                <th>Current step</th>
                <th>Created</th>
                <th className="text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {runsLoading ? (
                <tr>
                  <td colSpan={7}>
                    <Skeleton className="h-8 w-full" />
                  </td>
                </tr>
              ) : runs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="table-empty">
                    <EmptyState
                      icon={<Icon.workflow size={18} />}
                      title="No workflow runs yet"
                      description="Configure a template above to start your first end-to-end run."
                    />
                  </td>
                </tr>
              ) : (
                runs.map((run) => (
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
                      <a href={`/workflows/${run.id}`} className="text-xs font-semibold text-brand hover:underline">
                        Inspect →
                      </a>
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
