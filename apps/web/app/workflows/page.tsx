"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { FieldDefinition } from "@/lib/manifest";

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

function statusClass(status: string): string {
  if (status === "succeeded") return "bg-emerald-50 text-emerald-700 border-emerald-200";
  if (status === "failed") return "bg-red-50 text-red-700 border-red-200";
  if (status === "waiting") return "bg-amber-50 text-amber-800 border-amber-200";
  if (status === "running") return "bg-blue-50 text-blue-700 border-blue-200";
  return "bg-gray-100 text-gray-600 border-gray-200";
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

  const selected = useMemo(
    () => workflows.find((workflow) => workflow.id === selectedId),
    [workflows, selectedId]
  );

  useEffect(() => {
    loadWorkflows();
    loadRuns();
    const timer = setInterval(loadRuns, 5000);
    return () => clearInterval(timer);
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
      if (!res.ok) {
        throw new Error(data?.error || `Workflow launch failed (${res.status})`);
      }
      router.push(`/workflows/${data.run.id}`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Workflows</h1>
          <p className="text-sm text-gray-500 mt-1">
            Predetermined multi-tool pipelines: discovery, web research, decision-maker enrichment, and qualification.
          </p>
        </div>
        <button onClick={loadRuns} className="btn-outline text-xs">
          Refresh runs
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="card space-y-3">
          <h2 className="text-sm font-semibold">Workflow Templates</h2>
          {loading ? (
            <div className="text-sm text-gray-400 py-8 text-center">Loading templates...</div>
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
                    className={`w-full text-left p-3 rounded-lg border transition-colors ${
                      active ? "border-[var(--accent)] bg-[var(--accent-bg)]" : "hover:bg-gray-50"
                    }`}
                    style={!active ? { borderColor: "var(--border)" } : undefined}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{workflow.name}</span>
                      <span className="text-[10px] uppercase tracking-wider text-gray-500">{workflow.category}</span>
                    </div>
                    <p className="text-xs text-gray-600 mt-1 leading-relaxed">{workflow.shortDescription}</p>
                    <div className="text-[11px] text-gray-400 mt-2">{workflow.steps.length} steps</div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="card lg:col-span-2 space-y-5">
          {selected ? (
            <>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-semibold">{selected.name}</h2>
                  <span className="badge-teal text-[11px]">{selected.category}</span>
                </div>
                <p className="text-sm text-gray-600 mt-2 leading-relaxed">{selected.description}</p>
              </div>

              <div className="p-3 rounded-lg bg-[#f7f7f5] border text-xs text-gray-600" style={{ borderColor: "var(--border)" }}>
                <div className="font-semibold text-gray-800 mb-2">Pipeline</div>
                <ol className="space-y-2">
                  {selected.steps.map((step, index) => (
                    <li key={step.key} className="flex items-start gap-2">
                      <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white border text-[10px] font-semibold" style={{ borderColor: "var(--border)" }}>
                        {index + 1}
                      </span>
                      <div>
                        <div className="font-medium text-gray-800">
                          {step.label}
                          <span className="ml-2 text-[10px] font-mono text-gray-400">
                            {step.providerId && step.toolId ? `${step.providerId}:${step.toolId}` : step.type}
                          </span>
                        </div>
                        {step.description && <div className="text-[11px] text-gray-500 mt-0.5">{step.description}</div>}
                      </div>
                    </li>
                  ))}
                </ol>
              </div>

              <form onSubmit={handleLaunch} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {selected.fields.map((field) => (
                    <div key={field.name} className={field.type === "select" && field.options && field.options.length > 8 ? "sm:col-span-2" : ""}>
                      <label className="block text-xs font-semibold mb-1 text-gray-700">
                        {field.label}
                        {field.required && <span className="text-red-500 ml-0.5">*</span>}
                      </label>
                      {field.type === "select" && field.options ? (
                        <select
                          value={formData[field.name] ?? ""}
                          onChange={(e) => handleField(field, e.target.value)}
                          className="w-full border rounded-md px-3 py-2 text-sm bg-white"
                          style={{ borderColor: "var(--border)" }}
                        >
                          {field.options.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type={field.type === "number" ? "number" : "text"}
                          value={formData[field.name] ?? ""}
                          onChange={(e) => handleField(field, e.target.value)}
                          placeholder={field.placeholder}
                          required={field.required}
                          className="w-full border rounded-md px-3 py-2 text-sm bg-white"
                          style={{ borderColor: "var(--border)" }}
                        />
                      )}
                      {field.helperText && (
                        <p className="text-[11px] text-gray-400 mt-1 leading-relaxed">{field.helperText}</p>
                      )}
                    </div>
                  ))}
                </div>

                <div className="p-3 rounded bg-amber-50 border border-amber-200 text-xs text-amber-800">
                  {selected.estimatedCostNote}
                </div>

                <div className="flex items-center justify-end">
                  <button type="submit" disabled={submitting} className="btn-primary disabled:opacity-50">
                    {submitting ? "Starting workflow..." : "Run workflow"}
                  </button>
                </div>
              </form>
            </>
          ) : (
            <div className="py-16 text-center text-sm text-gray-400">Select a workflow template to configure it.</div>
          )}
        </div>
      </div>

      <div className="card overflow-hidden p-0">
        <div className="p-4 border-b bg-[#f7f7f5] flex items-center justify-between" style={{ borderColor: "var(--border)" }}>
          <h2 className="text-sm font-semibold">Recent Workflow Runs</h2>
          <span className="text-xs text-gray-400">{runs.length} run(s)</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm border-collapse">
            <thead>
              <tr className="border-b bg-white text-xs font-semibold text-gray-600" style={{ borderColor: "var(--border)" }}>
                <th className="py-3 px-4">Run</th>
                <th className="py-3 px-4">Workflow</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Progress</th>
                <th className="py-3 px-4">Current Step</th>
                <th className="py-3 px-4">Created</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {runs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="text-center py-10 text-gray-400">
                    No workflow runs yet. Configure a template above to start one.
                  </td>
                </tr>
              ) : (
                runs.map((run) => (
                  <tr key={run.id} className="border-b hover:bg-gray-50/50" style={{ borderColor: "var(--border)" }}>
                    <td className="py-3 px-4 font-mono text-xs text-[var(--accent)]">{run.id.slice(0, 8)}...</td>
                    <td className="py-3 px-4 font-medium">{run.workflow_name}</td>
                    <td className="py-3 px-4">
                      <span className={`text-xs px-2 py-0.5 rounded-full border capitalize ${statusClass(run.status)}`}>
                        {run.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-xs text-gray-600">
                      {run.steps_done ?? 0} / {run.step_count ?? 0}
                    </td>
                    <td className="py-3 px-4 text-xs text-gray-600">
                      {run.status === "failed" && run.error ? (
                        <span className="text-red-600" title={run.error}>Failed</span>
                      ) : (
                        run.current_step_label || "—"
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-gray-400">
                      {new Date(run.created_at).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <Link href={`/workflows/${run.id}`} className="text-xs font-semibold text-[var(--accent)] hover:underline">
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
