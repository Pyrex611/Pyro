"use client";

import { useState, useEffect, useMemo } from "react";
import { useParams, useSearchParams, useRouter } from "next/navigation";
import Link from "next/link";
import { getProviderManifest, type FieldDefinition } from "@/lib/manifest";
import { NPPES_NICHE_PRESETS } from "@/lib/providers/nppes";


export default function DynamicSourcePage() {
  const params = useParams();
  const searchParams = useSearchParams();
  const router = useRouter();

  const sourceId = Array.isArray(params?.sourceId) ? params.sourceId[0] : (params?.sourceId as string);

  const manifest = useMemo(() => {
    return sourceId ? getProviderManifest(sourceId) : undefined;
  }, [sourceId]);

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
        setSourceRuns(data.runs.filter((r: any) => r.source_id?.startsWith(sourceId)));
      }
    } catch {}
  }

  // Pre-fill workflow chaining parameters from URL
  useEffect(() => {
    if (manifest?.tools?.length) {
      const targetToolFromUrl = searchParams.get("tool");
      const initialTool = manifest.tools.find((t) => t.id === targetToolFromUrl) || manifest.tools[0]!;
      setActiveToolId(initialTool.id);

      const defaults: Record<string, any> = {};
      for (const f of initialTool.fields) {
        const urlVal = searchParams.get(f.name);
        defaults[f.name] = urlVal !== null ? urlVal : f.default;
      }
      setFormData(defaults);
    }
  }, [manifest, searchParams]);

  const activeTool = useMemo(() => {
    return manifest?.tools.find((t) => t.id === activeToolId);
  }, [manifest, activeToolId]);

  function handleToolChange(toolId: string) {
    setActiveToolId(toolId);
    const tool = manifest?.tools.find((t) => t.id === toolId);
    if (tool) {
      const defaults: Record<string, any> = {};
      for (const f of tool.fields) defaults[f.name] = f.default;
      setFormData(defaults);
      setError(null);
      setRunResult(null);
    }
  }

  function handleInputChange(field: FieldDefinition, value: any) {
    setFormData((prev) => {
      const next = { ...prev, [field.name]: field.type === "number" ? Number(value) : value };

      // NPPES-specific: picking a niche also sets the Entity Type NPPES actually
      // needs for it (NPI-2 for Dental/Therapeutic clinics, NPI-1 for MedSpas -
      // see NPPES_NICHE_PRESETS). The field stays visible and editable afterward.
      if (sourceId === "nppes" && field.name === "taxonomy_description") {
        const preset = NPPES_NICHE_PRESETS.find((p) => p.value === value);
        if (preset) next.enumeration_type = preset.recommendedEnumerationType;
      }

      return next;
    });
  }

  // Polling hook for background runs
  useEffect(() => {
    if (!runResult?.runId || runResult.status !== "running") return;

    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/runs/${runResult.runId}/sync`, { method: "POST" });
        const data = await res.json().catch(() => null);

        if (data?.status === "succeeded") {
          setRunResult(data);
          setStatus("Crawl completed! Discovered leads ingested into your database.");
          loadSourceHistory();
          clearInterval(interval);
        } else if (data?.status === "failed") {
          setError(data.error || "Run failed.");
          setRunResult(data);
          clearInterval(interval);
        }
      } catch (err) {}
    }, 5000);

    return () => clearInterval(interval);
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
        body: JSON.stringify({
          source: manifest?.id,
          tool: activeTool.id,
          input: formData,
        }),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || `Execution failed with status ${res.status}`);
      }

      setRunResult(data);
      if (data.status === "succeeded") {
        setStatus("Execution completed! Results deduped and stored in database.");
      } else {
        setStatus("Run dispatched. Reconciling records in background...");
      }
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
      <div className="card max-w-lg mx-auto text-center py-12 space-y-4">
        <h2 className="text-xl font-bold">Source Provider Not Found</h2>
        <Link href="/sources" className="btn-primary inline-flex">← Back to Sources Hub</Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">{manifest.name}</h1>
            <span className="badge-teal text-[11px]">{manifest.badge}</span>
          </div>
          <p className="text-sm text-gray-500 mt-1">{manifest.description}</p>
        </div>
        <Link href="/sources" className="btn-outline text-xs">← Back to Sources</Link>
      </div>

      {serverConfigured === false && manifest.missingConfigNotice && (
        <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-center justify-between">
          <span>⚠️ {manifest.missingConfigNotice}</span>
          <Link href="/settings" className="underline font-semibold ml-2">Configure in Settings →</Link>
        </div>
      )}

      {/* Main Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="card space-y-5 lg:col-span-1">
          {manifest.tools.length > 1 && (
            <div>
              <label className="block text-xs font-semibold mb-1 text-gray-500 uppercase tracking-wider">
                Select Tool / Endpoint
              </label>
              <select
                value={activeToolId}
                onChange={(e) => handleToolChange(e.target.value)}
                className="w-full border rounded-md px-3 py-2 text-sm bg-white"
                style={{ borderColor: "var(--border)" }}
              >
                {manifest.tools.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            </div>
          )}

          {activeTool && (
            <div className="p-3 rounded bg-gray-50 border text-xs text-gray-600 leading-relaxed" style={{ borderColor: "var(--border)" }}>
              {activeTool.description}
            </div>
          )}

          {activeTool && (
            <div className="space-y-4">
              {activeTool.fields.map((field) => (
                <div key={field.name}>
                  <label className="block text-xs font-semibold mb-1 text-gray-700">{field.label}</label>
                  {field.type === "select" && field.options ? (
                    <select
                      value={formData[field.name] ?? ""}
                      onChange={(e) => handleInputChange(field, e.target.value)}
                      className="w-full border rounded-md px-3 py-2 text-sm bg-white"
                      style={{ borderColor: "var(--border)" }}
                    >
                      {field.options.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type={field.type === "number" ? "number" : "text"}
                      placeholder={field.placeholder}
                      value={formData[field.name] ?? ""}
                      onChange={(e) => handleInputChange(field, e.target.value)}
                      className="w-full border rounded-md px-3 py-2 text-sm bg-white"
                      style={{ borderColor: "var(--border)" }}
                    />
                  )}
                  {field.helperText && <p className="text-[11px] mt-1 text-gray-400">{field.helperText}</p>}
                </div>
              ))}
            </div>
          )}

          {error && (
            <div className="p-3 rounded bg-red-50 text-red-700 text-xs border border-red-200">
              <b>Error:</b> {error}
            </div>
          )}

          {status && !error && (
            <div className="p-3 rounded bg-brand-subtle text-brand text-xs border border-brand/30 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-brand animate-pulse"></span>
              <span>{status}</span>
            </div>
          )}

          <button
            onClick={handleLaunch}
            disabled={submitting || serverConfigured === false}
            className="btn-primary w-full justify-center disabled:opacity-50"
          >
            {submitting ? "Executing Discovery..." : `Launch ${activeTool?.name || "Discovery"}`}
          </button>
        </div>

        {/* Real-Time Monitor */}
        <div className="card lg:col-span-2 space-y-4">
          <h2 className="text-base font-semibold">Real-Time Execution Monitor</h2>
          {runResult ? (
            <div className="p-5 rounded-lg border bg-[#f7f7f5] space-y-4" style={{ borderColor: "var(--border)" }}>
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-semibold text-sm">Run ID: {runResult.runId}</div>
                  <div className="text-xs text-gray-500 font-mono mt-0.5">
                    Source: {manifest.id} • Tool: {activeTool?.id}
                  </div>
                </div>
                <span className={`capitalize font-semibold text-xs px-2.5 py-1 rounded-full ${
                  runResult.status === "succeeded" ? "bg-brand-subtle text-brand" : "bg-amber-100 text-amber-800 animate-pulse"
                }`}>
                  {runResult.status}
                </span>
              </div>

              {runResult.apifyConsoleUrl && (
                <div className="p-3 bg-white rounded border text-xs flex items-center justify-between" style={{ borderColor: "var(--border)" }}>
                  <span className="text-gray-600">Live crawler logs on Apify:</span>
                  <a href={runResult.apifyConsoleUrl} target="_blank" rel="noreferrer" className="text-brand font-semibold underline text-xs ml-2">
                    Open Apify Console ↗
                  </a>
                </div>
              )}

              {runResult.meta && (runResult.meta.hasMore || runResult.meta.apiCeilingReached) && (
                <div className="p-3 bg-amber-50 rounded border border-amber-200 text-xs text-amber-800">
                  Matches: {runResult.meta.resultCount}. Returned: {runResult.meta.returned}.
                  {runResult.meta.hasMore && " Narrow by ZIP or taxonomy to capture the rest."}
                  {runResult.meta.apiCeilingReached && " This query exceeds the CMS 1,200-record API ceiling; split it into smaller geographic slices."}
                </div>
              )}

              <div className="grid grid-cols-2 gap-4 pt-2">
                <div className="bg-white p-4 rounded border text-center" style={{ borderColor: "var(--border)" }}>
                  <div className="text-xs text-gray-500">Raw Records Found</div>
                  <div className="text-2xl font-bold mt-1">{runResult.recordsFound ?? 0}</div>
                </div>
                <div className="bg-white p-4 rounded border text-center" style={{ borderColor: "var(--border)" }}>
                  <div className="text-xs text-gray-500">Canonical Leads Ingested</div>
                  <div className="text-2xl font-bold mt-1 text-emerald-800">{runResult.recordsDeduped ?? 0}</div>
                </div>
              </div>

              {/* Direct Link to that Run's Leads */}
              {runResult.status === "succeeded" && (
                <div className="pt-2 flex justify-end gap-2">
                  <Link href={`/runs/${runResult.runId}`} className="btn-primary text-xs">
                    Inspect This Run's Leads ({runResult.recordsDeduped ?? 0}) →
                  </Link>
                </div>
              )}
            </div>
          ) : (
            <div className="text-center py-20 text-sm text-gray-400">
              Configure search parameters on the left and click <b>Launch</b>. Discovered practices and doctors will be deduplicated, scored, and stored in your database.
            </div>
          )}
        </div>
      </div>

      {/* Historical Runs for this Source */}
      <div className="card overflow-hidden p-0">
        <div className="p-4 border-b font-semibold text-sm bg-[#f7f7f5]" style={{ borderColor: "var(--border)" }}>
          Run History for {manifest.name} ({sourceRuns.length})
        </div>
        <table className="w-full text-left text-sm border-collapse">
          <thead>
            <tr className="border-b text-xs text-gray-600 bg-white" style={{ borderColor: "var(--border)" }}>
              <th className="py-2.5 px-4">Run ID</th>
              <th className="py-2.5 px-4">Tool</th>
              <th className="py-2.5 px-4">Status</th>
              <th className="py-2.5 px-4">Raw Found</th>
              <th className="py-2.5 px-4">Deduped</th>
              <th className="py-2.5 px-4">Date</th>
              <th className="py-2.5 px-4 text-right">Action</th>
            </tr>
          </thead>
          <tbody>
            {sourceRuns.length === 0 ? (
              <tr><td colSpan={7} className="text-center py-6 text-xs text-gray-400">No runs launched yet for this source.</td></tr>
            ) : (
              sourceRuns.map((r) => (
                <tr key={r.id} className="border-b hover:bg-gray-50/50 cursor-pointer" onClick={() => router.push(`/runs/${r.id}`)}>
                  <td className="py-2.5 px-4 font-mono text-xs font-semibold text-brand">{r.id.slice(0, 8)}...</td>
                  <td className="py-2.5 px-4 text-xs font-medium">{r.source_id.split(":")[1] || r.source_id}</td>
                  <td className="py-2.5 px-4"><span className="badge-teal capitalize">{r.status}</span></td>
                  <td className="py-2.5 px-4">{r.records_raw}</td>
                  <td className="py-2.5 px-4 font-bold text-emerald-800">{r.records_deduped}</td>
                  <td className="py-2.5 px-4 text-xs text-gray-400">{new Date(r.created_at).toLocaleDateString()}</td>
                  <td className="py-2.5 px-4 text-right">
                    <span className="text-xs text-brand font-semibold underline">View Scoped Leads →</span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}