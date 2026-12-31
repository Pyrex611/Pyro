"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams, useRouter } from "next/navigation";
import Link from "next/link";
import { getProviderManifest, type FieldDefinition } from "@/lib/manifest";
import { NPPES_NICHE_PRESETS } from "@/lib/providers/nppes";
import { StatusBadge } from "@/components/badge";
import { Icon } from "@/components/icons";
import { EmptyState, Notice, PageHeader, Spinner } from "@/components/ui";

export default function DynamicSourcePage() {
  const params = useParams();
  const searchParams = useSearchParams();
  const router = useRouter();
  const sourceId = Array.isArray(params?.sourceId) ? params.sourceId[0] : (params?.sourceId as string);

  const manifest = useMemo(() => (sourceId ? getProviderManifest(sourceId) : undefined), [sourceId]);

  const [serverConfigured, setServerConfigured] = useState<boolean | null>(null);
  const [activeToolId, setActiveToolId] = useState<string>("");
  const [formData, setFormData] = useState<Record<string, any>>({});
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<any>(null);
  const [sourceRuns, setSourceRuns] = useState<any[]>([]);

  useEffect(() => {
    fetch("/api/providers")
      .then((res) => res.json())
      .then((data) => {
        if (sourceId && data?.providers?.[sourceId]) {
          setServerConfigured(Boolean(data.providers[sourceId].configured));
        } else {
          setServerConfigured(false);
        }
      })
      .catch(() => setServerConfigured(false));
    loadSourceHistory();
  }, [sourceId]);

  async function loadSourceHistory() {
    try {
      const res = await fetch("/api/runs");
      const data = await res.json();
      if (data?.runs) {
        setSourceRuns(data.runs.filter((r: any) => r.source_id?.startsWith(`${sourceId}:`) || r.source_id === sourceId));
      }
    } catch {}
  }

  // Pre-fill workflow chaining parameters from URL or a staged payload token.
  useEffect(() => {
    if (!manifest?.tools?.length) return;
    let cancelled = false;
    const targetToolFromUrl = searchParams.get("tool");
    const initialTool = manifest.tools.find((t) => t.id === targetToolFromUrl) || manifest.tools[0]!;
    const defaults: Record<string, any> = {};
    for (const field of initialTool.fields) {
      const urlVal = searchParams.get(field.name);
      defaults[field.name] = urlVal !== null ? urlVal : field.default;
    }
    setActiveToolId(initialTool.id);
    setFormData(defaults);

    const stageId = searchParams.get("stageId");
    if (stageId) {
      fetch(`/api/pipelines/stage/${encodeURIComponent(stageId)}`)
        .then((res) => res.json())
        .then((data) => {
          if (cancelled || !data?.stage) return;
          const { target_tool, payload } = data.stage;
          const tool = manifest.tools.find((t) => t.id === target_tool) || initialTool;
          const nextDefaults: Record<string, any> = {};
          for (const field of tool.fields) nextDefaults[field.name] = field.default;
          setActiveToolId(tool.id);
          setFormData({ ...nextDefaults, ...(payload || {}) });
          setStatus("Loaded staged payload from the previous run.");
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [manifest, searchParams]);

  const activeTool = useMemo(
    () => manifest?.tools.find((t) => t.id === activeToolId),
    [manifest, activeToolId]
  );

  function handleToolChange(toolId: string) {
    setActiveToolId(toolId);
    const tool = manifest?.tools.find((t) => t.id === toolId);
    if (tool) {
      const defaults: Record<string, any> = {};
      for (const field of tool.fields) defaults[field.name] = field.default;
      setFormData(defaults);
      setError(null);
      setRunResult(null);
      setStatus(null);
    }
  }

  function handleInputChange(field: FieldDefinition, value: any) {
    setFormData((prev) => {
      const next = { ...prev, [field.name]: field.type === "number" ? Number(value) : value };
      if (sourceId === "nppes" && field.name === "taxonomy_description") {
        const preset = NPPES_NICHE_PRESETS.find((p) => p.value === value);
        if (preset) next.enumeration_type = preset.recommendedEnumerationType;
      }
      return next;
    });
  }

  useEffect(() => {
    if (!runResult?.runId || runResult.status !== "running") return;
    const runId = runResult.runId as string;
    let cancelled = false;
    let settled = false;
    async function syncRun() {
      if (settled) return;
      try {
        const res = await fetch(`/api/runs/${runId}/sync`, { method: "POST" });
        const data = await res.json().catch(() => null);
        if (cancelled || !data) return;
        if (data.status === "succeeded") {
          settled = true;
          setRunResult(data);
          setStatus("Run completed — discovered leads are in your database.");
          loadSourceHistory();
        } else if (data.status === "failed") {
          settled = true;
          setError(data.error || "Run failed.");
          setRunResult(data);
        }
      } catch {}
    }
    const source = new EventSource(`/api/runs/${runId}/stream`);
    source.addEventListener("ready", () => {
      void syncRun();
    });
    source.addEventListener("update", () => {
      void syncRun();
    });
    const fallback = setInterval(() => {
      void syncRun();
    }, 20_000);
    return () => {
      cancelled = true;
      source.close();
      clearInterval(fallback);
    };
  }, [runResult?.runId, runResult?.status]);

  async function handleLaunch() {
    if (!activeTool) return;
    setSubmitting(true);
    setError(null);
    setRunResult(null);
    setStatus(`Dispatching ${manifest?.name} (${activeTool.name})...`);
    try {
      const res = await fetch("/api/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source: manifest?.id, tool: activeTool.id, input: formData }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Execution failed with status ${res.status}`);
      setRunResult(data);
      setStatus(
        data.status === "succeeded"
          ? "Execution completed — results deduplicated and stored."
          : "Run dispatched. Reconciling records in the background..."
      );
      loadSourceHistory();
    } catch (err: any) {
      setError(err.message);
      setStatus(null);
    } finally {
      setSubmitting(false);
    }
  }

  if (!manifest) {
    return (
      <div className="card mx-auto max-w-lg space-y-4 py-12 text-center">
        <h2 className="text-lg font-semibold text-ink">Source provider not found</h2>
        <Link href="/sources" className="btn btn-primary btn-sm inline-flex">
          <Icon.arrowLeft size={14} />
          Back to sources
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Link
          href="/sources"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted hover:text-ink"
        >
          <Icon.arrowLeft size={14} />
          Sources
        </Link>
        <PageHeader
          title={manifest.name}
          description={manifest.description}
          actions={<span className="badge badge-success">{manifest.badge}</span>}
        />
      </div>

      {serverConfigured === false && manifest.missingConfigNotice && (
        <Notice tone="warn" className="items-center">
          <div className="flex items-center justify-between gap-3">
            <span>{manifest.missingConfigNotice}</span>
            <Link href="/settings" className="shrink-0 font-semibold underline underline-offset-2">
              Configure in settings
            </Link>
          </div>
        </Notice>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
        <div className="card space-y-4 lg:col-span-2">
          {manifest.tools.length > 1 && (
            <div>
              <label className="label" htmlFor="tool-select">
                Tool / endpoint
              </label>
              <select
                id="tool-select"
                value={activeToolId}
                onChange={(e) => handleToolChange(e.target.value)}
                className="select"
              >
                {manifest.tools.map((tool) => (
                  <option key={tool.id} value={tool.id}>
                    {tool.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {activeTool && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3 text-xs leading-5 text-ink-secondary">
              {activeTool.description}
            </div>
          )}

          {activeTool && (
            <div className="space-y-3.5">
              {activeTool.fields.map((field) => (
                <div key={field.name}>
                  <label className="label" htmlFor={`field-${field.name}`}>
                    {field.label}
                    {field.required && <span className="ml-0.5 text-[var(--danger)]">*</span>}
                  </label>
                  {field.type === "select" && field.options ? (
                    <select
                      id={`field-${field.name}`}
                      value={formData[field.name] ?? ""}
                      onChange={(e) => handleInputChange(field, e.target.value)}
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
                      id={`field-${field.name}`}
                      type={field.type === "number" ? "number" : "text"}
                      placeholder={field.placeholder}
                      value={formData[field.name] ?? ""}
                      onChange={(e) => handleInputChange(field, e.target.value)}
                      className="input"
                    />
                  )}
                  {field.helperText && <p className="help">{field.helperText}</p>}
                </div>
              ))}
            </div>
          )}

          {error && <Notice tone="danger">{error}</Notice>}

          {status && !error && (
            <Notice tone="info">
              <span className="flex items-center gap-2">
                {submitting || runResult?.status === "running" ? <Spinner size={13} /> : <Icon.checkCircle size={14} />}
                {status}
              </span>
            </Notice>
          )}

          <button
            type="button"
            onClick={handleLaunch}
            disabled={submitting || serverConfigured === false}
            className="btn btn-primary w-full"
          >
            {submitting ? <Spinner size={14} /> : <Icon.play size={14} />}
            {submitting ? "Executing..." : `Launch ${activeTool?.name || "discovery"}`}
          </button>
        </div>

        <div className="card space-y-4 lg:col-span-3">
          <div className="flex items-center gap-2">
            <Icon.activity size={16} className="text-brand" />
            <h2 className="section-title">Execution monitor</h2>
          </div>
          {runResult ? (
            <div className="space-y-4 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="font-mono text-xs font-semibold text-ink">{runResult.runId}</div>
                  <div className="mt-0.5 text-[11px] text-ink-muted">
                    {manifest.id} · {activeTool?.id}
                  </div>
                </div>
                <StatusBadge status={runResult.status} />
              </div>

              {runResult.apifyConsoleUrl && (
                <a
                  href={runResult.apifyConsoleUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-secondary btn-sm w-full sm:w-auto"
                >
                  Open Apify console
                  <Icon.external size={13} />
                </a>
              )}

              {runResult.meta && (runResult.meta.hasMore || runResult.meta.apiCeilingReached) && (
                <Notice tone="warn">
                  Matches: {runResult.meta.resultCount}. Returned: {runResult.meta.returned}.
                  {runResult.meta.hasMore && " Narrow by ZIP or taxonomy to capture the rest."}
                  {runResult.meta.apiCeilingReached &&
                    " This query exceeds the CMS 1,200-record API ceiling; split it into smaller geographic slices."}
                </Notice>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-[var(--border)] bg-surface p-4">
                  <div className="eyebrow">Raw records</div>
                  <div className="mt-1.5 text-2xl font-semibold text-ink">{runResult.recordsFound ?? 0}</div>
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-surface p-4">
                  <div className="eyebrow">Canonical leads</div>
                  <div className="mt-1.5 text-2xl font-semibold text-brand">{runResult.recordsDeduped ?? 0}</div>
                </div>
              </div>

              {runResult.status === "succeeded" && (
                <div className="flex justify-end">
                  <Link href={`/runs/${runResult.runId}`} className="btn btn-primary btn-sm">
                    Inspect run&apos;s leads
                    <Icon.arrowRight size={14} />
                  </Link>
                </div>
              )}
            </div>
          ) : (
            <EmptyState
              icon={<Icon.activity size={18} />}
              title="Ready when you are"
              description="Configure parameters on the left and launch. Discovered records are deduped, scored, and stored with provenance."
            />
          )}
        </div>
      </div>

      <div className="card overflow-hidden p-0">
        <div className="card-header">
          <h2 className="section-title">Run history</h2>
          <span className="text-xs text-ink-muted">{sourceRuns.length} run(s)</span>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Run</th>
                <th>Tool</th>
                <th>Status</th>
                <th>Raw</th>
                <th>Leads</th>
                <th>Date</th>
                <th className="text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {sourceRuns.length === 0 ? (
                <tr>
                  <td colSpan={7} className="table-empty">
                    <EmptyState
                      icon={<Icon.clock size={18} />}
                      title="No runs for this source yet"
                      description="Your first launch will appear here with record counts and a link to its leads."
                    />
                  </td>
                </tr>
              ) : (
                sourceRuns.map((run) => (
                  <tr key={run.id} onClick={() => router.push(`/runs/${run.id}`)} className="row-clickable">
                    <td className="font-mono text-xs font-semibold text-brand">{run.id.slice(0, 8)}</td>
                    <td className="text-xs font-medium text-ink">
                      {run.source_id.split(":")[1] || run.source_id}
                    </td>
                    <td>
                      <StatusBadge status={run.status} />
                    </td>
                    <td>{run.records_raw}</td>
                    <td className="font-semibold text-ink">{run.records_deduped}</td>
                    <td className="whitespace-nowrap text-xs text-ink-muted">
                      {new Date(run.created_at).toLocaleDateString()}
                    </td>
                    <td className="text-right text-xs font-semibold text-brand">View leads →</td>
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
