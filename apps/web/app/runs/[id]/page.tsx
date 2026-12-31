"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DynamicIsland } from "@/components/dynamic-island";
import { MappingPromotion } from "@/components/mapping-promotion";
import { StatusBadge } from "@/components/badge";
import { Icon } from "@/components/icons";
import { toCsvString } from "@/lib/csv";
import {
  ConfirmDialog,
  EmptyState,
  Notice,
  PageHeader,
  Skeleton,
  Spinner,
  StatCard,
} from "@/components/ui";

interface PageProps {
  params: { id: string };
}

export default function RunDetailPage({ params }: PageProps) {
  const { id } = params;
  const router = useRouter();
  const [run, setRun] = useState<any>(null);
  const [items, setItems] = useState<any[]>([]);
  const [view, setView] = useState<"companies" | "personnel">("companies");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMsg, setRefreshMsg] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [staging, setStaging] = useState(false);

  async function loadData() {
    try {
      const runRes = await fetch(`/api/runs/${id}`);
      const runData = await runRes.json();
      setRun(runData.run);
      const leadsRes = await fetch(`/api/leads?runId=${id}&view=${view}&pageSize=100`);
      const leadsData = await leadsRes.json();
      setItems(leadsData.items ?? []);
      setSelectedIds(new Set());
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, [id, view]);

  useEffect(() => {
    if (run?.status !== "running" && run?.status !== "queued") return;
    const source = new EventSource(`/api/runs/${id}/stream`);
    source.addEventListener("update", () => {
      void loadData();
    });
    const fallback = setInterval(loadData, 20_000);
    return () => {
      source.close();
      clearInterval(fallback);
    };
  }, [id, run?.status, view]);

  function toggleSelectAll() {
    if (selectedIds.size === items.length) setSelectedIds(new Set());
    else setSelectedIds(new Set(items.map((item) => item.id)));
  }

  function toggleRow(rowId: string, e: React.MouseEvent) {
    e.stopPropagation();
    const next = new Set(selectedIds);
    if (next.has(rowId)) next.delete(rowId);
    else next.add(rowId);
    setSelectedIds(next);
  }

  async function confirmDelete() {
    setDeleting(true);
    try {
      const res = await fetch("/api/leads", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: Array.from(selectedIds), view }),
      });
      if (res.ok) {
        setSelectedIds(new Set());
        setShowDeleteModal(false);
        await loadData();
      }
    } finally {
      setDeleting(false);
    }
  }

  async function handleFeedToMoltsets() {
    setStaging(true);
    setActionMessage(null);
    try {
      const targetItems = selectedIds.size > 0 ? items.filter((item) => selectedIds.has(item.id)) : items;
      const domains = targetItems.map((lead) => lead.domain || lead.company_domain).filter(Boolean);
      if (!domains.length) {
        setActionMessage({ tone: "danger", text: "No website domains available to feed into MoltSets." });
        return;
      }
      const res = await fetch("/api/pipelines/stage", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetProvider: "moltsets",
          targetTool: "batch_domains",
          payload: { domains: domains.join(",") },
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.stageId) throw new Error(data?.error || "Failed to stage pipeline payload");
      router.push(`/sources/moltsets?tool=batch_domains&stageId=${data.stageId}`);
    } catch (err: any) {
      setActionMessage({ tone: "danger", text: err.message });
    } finally {
      setStaging(false);
    }
  }

  async function exportSelectedCsv() {
    const toExport = selectedIds.size > 0 ? items.filter((item) => selectedIds.has(item.id)) : items;
    if (!toExport.length) return;
    const csv = toCsvString(toExport);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `pyro_run_${id.slice(0, 8)}_${view}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function handleRefresh() {
    setRefreshing(true);
    setRefreshMsg(null);
    try {
      const res = await fetch(`/api/runs/${id}/refresh`, { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        setRefreshMsg(data.message || "Re-parsed raw records.");
        await loadData();
      } else {
        setActionMessage({ tone: "danger", text: data?.error || "Refresh failed" });
      }
    } finally {
      setRefreshing(false);
    }
  }

  if (loading && !run) {
    return (
      <div className="space-y-5">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <Skeleton key={idx} className="h-24 w-full" />
          ))}
        </div>
        <Skeleton className="h-56 w-full" />
      </div>
    );
  }

  if (!run) {
    return (
      <div className="card mx-auto max-w-lg space-y-3 py-12 text-center">
        <h2 className="text-lg font-semibold text-ink">Run not found</h2>
        <Link href="/runs" className="btn btn-secondary btn-sm inline-flex">
          <Icon.arrowLeft size={14} />
          Back to runs
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Link
          href="/runs"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted hover:text-ink"
        >
          <Icon.arrowLeft size={14} />
          Runs
        </Link>
        <PageHeader
          title={`Run ${run.id.slice(0, 8)}`}
          description={`Source: ${run.source_id}`}
          actions={
            <>
              <button
                type="button"
                onClick={handleRefresh}
                disabled={refreshing}
                className="btn btn-secondary btn-sm"
                title="Re-evaluates saved raw records using the latest mappers and scoring engine"
              >
                {refreshing ? <Spinner size={13} /> : <Icon.refresh size={14} />}
                {refreshing ? "Re-parsing..." : "Re-parse"}
              </button>
              {items.length > 0 && (
                <button
                  type="button"
                  onClick={handleFeedToMoltsets}
                  disabled={staging}
                  className="btn btn-primary btn-sm"
                >
                  {staging ? <Spinner size={13} /> : <Icon.bolt size={14} />}
                  {staging ? "Staging..." : "Feed to MoltSets"}
                </button>
              )}
              <a href={`/api/runs/${run.id}/records?format=csv`} className="btn btn-secondary btn-sm">
                <Icon.download size={14} />
                Export CSV
              </a>
            </>
          }
        />
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={run.status} />
        </div>
      </div>

      {refreshMsg && <Notice tone="success">✓ {refreshMsg}</Notice>}
      {actionMessage && <Notice tone={actionMessage.tone}>{actionMessage.text}</Notice>}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Raw items scraped" value={run.records_raw ?? 0} icon={<Icon.layers size={17} />} />
        <StatCard
          label="Canonical leads"
          value={run.records_deduped ?? 0}
          icon={<Icon.target size={17} />}
          tone="accent"
        />
        <StatCard
          label="Started"
          value={
            <span className="text-sm font-semibold">
              {run.started_at ? new Date(run.started_at).toLocaleTimeString() : "—"}
            </span>
          }
          icon={<Icon.clock size={17} />}
        />
        <StatCard
          label="Finished"
          value={
            <span className="text-sm font-semibold">
              {run.finished_at ? new Date(run.finished_at).toLocaleTimeString() : "—"}
            </span>
          }
          icon={<Icon.checkCircle size={17} />}
        />
      </div>

      <DynamicIsland
        view={view}
        onViewChange={(next) => setView(next)}
        companiesCount={view === "companies" ? items.length : undefined}
        personnelCount={view === "personnel" ? items.length : undefined}
      />

      <div className="card overflow-hidden p-0">
        <div className="card-header">
          <h2 className="section-title">
            {view === "companies" ? "Practices discovered" : "Personnel discovered"} ({items.length})
          </h2>
          <span className="font-mono text-[11px] text-ink-muted">Run {run.id.slice(0, 8)}</span>
        </div>

        <div className="table-wrap">
          {view === "companies" ? (
            <table className="table">
              <thead>
                <tr>
                  <th className="w-10">
                    <input
                      type="checkbox"
                      aria-label="Select all practices"
                      checked={items.length > 0 && selectedIds.size === items.length}
                      onChange={toggleSelectAll}
                      className="cursor-pointer"
                    />
                  </th>
                  <th>Practice</th>
                  <th>Score</th>
                  <th>Phone</th>
                  <th>Domain</th>
                  <th>Decision maker</th>
                </tr>
              </thead>
              <tbody>
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="table-empty">
                      <EmptyState
                        icon={<Icon.target size={18} />}
                        title="No practices attributed to this run"
                        description="Records ingested from this run will appear here automatically."
                      />
                    </td>
                  </tr>
                ) : (
                  items.map((lead) => {
                    const isSelected = selectedIds.has(lead.id);
                    return (
                      <tr key={lead.id} className={isSelected ? "row-selected" : ""}>
                        <td onClick={(e) => toggleRow(lead.id, e)}>
                          <input
                            type="checkbox"
                            aria-label={`Select ${lead.name}`}
                            checked={isSelected}
                            onChange={() => {}}
                            className="cursor-pointer"
                          />
                        </td>
                        <td className="font-medium text-ink">{lead.name}</td>
                        <td>
                          <span
                            className={`badge ${
                              lead.score >= 75 ? "badge-success" : lead.score >= 40 ? "badge-warn" : "badge-neutral"
                            } tabular-nums`}
                          >
                            {lead.score}/100
                          </span>
                        </td>
                        <td className="font-mono text-xs">{lead.phone_e164 || "—"}</td>
                        <td className="font-mono text-xs">{lead.domain || "—"}</td>
                        <td className="text-xs">
                          {lead.decision_maker?.name ? (
                            <div>
                              <div className="font-medium text-ink">{lead.decision_maker.name}</div>
                              <div className="text-ink-muted">{lead.decision_maker.title}</div>
                            </div>
                          ) : (
                            <span className="text-ink-muted">Unresolved</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th className="w-10">
                    <input
                      type="checkbox"
                      aria-label="Select all personnel"
                      checked={items.length > 0 && selectedIds.size === items.length}
                      onChange={toggleSelectAll}
                      className="cursor-pointer"
                    />
                  </th>
                  <th>Individual</th>
                  <th>Title</th>
                  <th>Direct email</th>
                  <th>Direct phone</th>
                  <th>Practice</th>
                </tr>
              </thead>
              <tbody>
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="table-empty">
                      <EmptyState
                        icon={<Icon.user size={18} />}
                        title="No personnel attributed to this run"
                        description="Named decision-makers resolved from this run will appear here."
                      />
                    </td>
                  </tr>
                ) : (
                  items.map((person) => {
                    const isSelected = selectedIds.has(person.id);
                    return (
                      <tr key={person.id} className={isSelected ? "row-selected" : ""}>
                        <td onClick={(e) => toggleRow(person.id, e)}>
                          <input
                            type="checkbox"
                            aria-label={`Select ${person.full_name}`}
                            checked={isSelected}
                            onChange={() => {}}
                            className="cursor-pointer"
                          />
                        </td>
                        <td className="font-medium text-ink">{person.full_name}</td>
                        <td className="text-xs font-medium">{person.title || "—"}</td>
                        <td className="font-mono text-xs">{person.direct_email || "—"}</td>
                        <td className="font-mono text-xs">{person.direct_phone || "—"}</td>
                        <td className="text-xs font-medium text-ink-secondary">
                          {person.company_name || person.company_domain || "—"}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {run?.source_id && <MappingPromotion sourceId={run.source_id} />}

      {selectedIds.size > 0 && (
        <div className="floating-bar fixed bottom-5 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-2 rounded-2xl border border-[var(--border)] bg-surface px-3 py-2.5 shadow-[var(--shadow-lg)]">
          <span className="px-1 text-xs font-semibold text-brand">{selectedIds.size} selected</span>
          <span className="hidden h-4 w-px bg-[var(--border)] sm:block" />
          <button type="button" onClick={exportSelectedCsv} className="btn btn-primary btn-sm">
            <Icon.download size={14} />
            CSV
          </button>
          {view === "companies" && (
            <button
              type="button"
              onClick={handleFeedToMoltsets}
              disabled={staging}
              className="btn btn-secondary btn-sm"
            >
              <Icon.bolt size={14} />
              {staging ? "Staging..." : "Feed selected"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowDeleteModal(true)}
            className="btn btn-danger btn-sm"
          >
            <Icon.trash size={14} />
            Delete
          </button>
          <button type="button" onClick={() => setSelectedIds(new Set())} className="btn btn-ghost btn-sm">
            Clear
          </button>
        </div>
      )}

      <ConfirmDialog
        open={showDeleteModal}
        title="Confirm deletion"
        description={
          <>
            Permanently delete <b>{selectedIds.size}</b> selected {view} from this run? This action cannot be undone.
          </>
        }
        confirmLabel="Permanently delete"
        busy={deleting}
        onConfirm={confirmDelete}
        onCancel={() => setShowDeleteModal(false)}
      />
    </div>
  );
}
