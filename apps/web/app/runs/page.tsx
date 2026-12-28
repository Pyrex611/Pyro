"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { StatusBadge } from "@/components/badge";
import { Icon } from "@/components/icons";
import { ConfirmDialog, EmptyState, PageHeader, Skeleton } from "@/components/ui";

export default function RunsPage() {
  const router = useRouter();
  const [runs, setRuns] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [openKebabId, setOpenKebabId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadRuns();
  }, []);

  async function loadRuns() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/runs");
      if (!res.ok) throw new Error(`Failed to load runs (${res.status})`);
      const data = await res.json();
      setRuns(data.runs || []);
    } catch (err: any) {
      setError(err?.message || "Failed to load runs");
    } finally {
      setLoading(false);
    }
  }

  async function confirmDeleteRun() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await fetch(`/api/runs/${deleteTarget}`, { method: "DELETE" });
      setDeleteTarget(null);
      setOpenKebabId(null);
      await loadRuns();
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Runs"
        description="Every source execution with raw record counts, canonical dedupe results, and downloads."
        actions={
          <button type="button" onClick={loadRuns} className="btn btn-secondary btn-sm" disabled={loading}>
            <Icon.refresh size={14} />
            Refresh
          </button>
        }
      />

      {error && (
        <div className="notice notice-danger">
          <Icon.alert size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="card overflow-hidden p-0" onClick={() => setOpenKebabId(null)}>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Run</th>
                <th>Source / tool</th>
                <th>Status</th>
                <th>Raw</th>
                <th>Leads</th>
                <th>Created</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 4 }).map((_, idx) => (
                  <tr key={idx}>
                    <td colSpan={7}>
                      <Skeleton className="h-5 w-full" />
                    </td>
                  </tr>
                ))
              ) : runs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="table-empty">
                    <EmptyState
                      icon={<Icon.activity size={18} />}
                      title="No runs recorded yet"
                      description="Launch a workflow or a source tool to see execution history here."
                      action={
                        <Link href="/sources" className="btn btn-primary btn-sm">
                          Open sources
                        </Link>
                      }
                    />
                  </td>
                </tr>
              ) : (
                runs.map((run) => (
                  <tr
                    key={run.id}
                    onClick={() => router.push(`/runs/${run.id}`)}
                    className="row-clickable"
                  >
                    <td>
                      <span className="font-mono text-xs font-semibold text-brand">{run.id.slice(0, 8)}</span>
                    </td>
                    <td className="font-medium text-ink">{run.source_id}</td>
                    <td>
                      <StatusBadge status={run.status} />
                    </td>
                    <td>{run.records_raw ?? 0}</td>
                    <td className="font-semibold text-ink">{run.records_deduped ?? 0}</td>
                    <td className="whitespace-nowrap text-xs text-ink-muted">
                      {new Date(run.created_at).toLocaleString()}
                    </td>
                    <td className="relative text-right" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => setOpenKebabId(openKebabId === run.id ? null : run.id)}
                        className="btn btn-ghost btn-icon btn-sm"
                        aria-label={`Actions for run ${run.id.slice(0, 8)}`}
                        aria-expanded={openKebabId === run.id}
                      >
                        <span className="text-base leading-none">•••</span>
                      </button>
                      {openKebabId === run.id && (
                        <div className="absolute right-4 top-10 z-30 w-48 overflow-hidden rounded-xl border border-[var(--border)] bg-surface py-1 text-left text-xs shadow-[var(--shadow-lg)]">
                          <Link
                            href={`/runs/${run.id}`}
                            className="flex items-center gap-2 px-3 py-2 font-medium text-ink-secondary hover:bg-[var(--surface-3)]"
                          >
                            <Icon.search size={14} />
                            Inspect run
                          </Link>
                          <a
                            href={`/api/runs/${run.id}/records?format=csv`}
                            className="flex items-center gap-2 px-3 py-2 text-ink-secondary hover:bg-[var(--surface-3)]"
                          >
                            <Icon.download size={14} />
                            Download raw CSV
                          </a>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(run.id)}
                            className="flex w-full items-center gap-2 px-3 py-2 text-left font-medium text-[var(--danger)] hover:bg-[var(--danger-bg)]"
                          >
                            <Icon.trash size={14} />
                            Delete run
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete this run?"
        description="The run and its immutable raw records will be permanently removed. Canonical leads stay in the database."
        confirmLabel="Delete run"
        busy={deleting}
        onConfirm={confirmDeleteRun}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
