"use client";

import { useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/icons";
import { ConfirmDialog, EmptyState, Modal, Notice, PageHeader, Skeleton, Spinner } from "@/components/ui";

interface SuppressionItem {
  id: string;
  kind: "domain" | "email" | "phone";
  value: string;
  reason?: string;
  created_at: string;
}

const KINDS = [
  { id: "all", label: "All" },
  { id: "domain", label: "Domains" },
  { id: "email", label: "Emails" },
  { id: "phone", label: "Phones" },
] as const;

export default function SuppressionPage() {
  const [items, setItems] = useState<SuppressionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterKind, setFilterKind] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);

  const [showModal, setShowModal] = useState(false);
  const [newKind, setNewKind] = useState<"domain" | "email" | "phone">("domain");
  const [newValue, setNewValue] = useState("");
  const [newReason, setNewReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    loadSuppression();
  }, [filterKind]);

  async function loadSuppression() {
    setLoading(true);
    setError(null);
    try {
      const url = filterKind === "all" ? "/api/suppression" : `/api/suppression?kind=${filterKind}`;
      const res = await fetch(url);
      const data = await res.json();
      setItems(data.items || []);
    } catch (err: any) {
      setError(err?.message || "Failed to load suppression list");
    } finally {
      setLoading(false);
    }
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!newValue.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/suppression", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: newKind, value: newValue, reason: newReason }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Failed to add suppression entry");
      setNewValue("");
      setNewReason("");
      setShowModal(false);
      await loadSuppression();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await fetch(`/api/suppression?id=${deleteTarget}`, { method: "DELETE" });
      setDeleteTarget(null);
      await loadSuppression();
    } finally {
      setDeleting(false);
    }
  }

  const filtered = useMemo(() => {
    if (!search) return items;
    const q = search.toLowerCase();
    return items.filter(
      (item) => item.value.toLowerCase().includes(q) || (item.reason && item.reason.toLowerCase().includes(q))
    );
  }, [items, search]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Suppression"
        description="Global compliance list. Blocked emails, domains, and phones are excluded from MoltSets enrichment and every export."
        actions={
          <button type="button" onClick={() => setShowModal(true)} className="btn btn-primary btn-sm">
            <Icon.plus size={14} />
            Add entry
          </button>
        }
      />

      {error && <Notice tone="danger">{error}</Notice>}

      <div className="flex flex-wrap items-center gap-3">
        <div className="input-icon-wrap w-full sm:w-72">
          <Icon.search size={15} />
          <input
            type="text"
            placeholder="Search value or reason..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="input"
            aria-label="Search suppression list"
          />
        </div>
        <div className="inline-flex rounded-[10px] border border-[var(--border)] bg-surface p-0.5">
          {KINDS.map((kind) => (
            <button
              key={kind.id}
              type="button"
              onClick={() => setFilterKind(kind.id)}
              aria-pressed={filterKind === kind.id}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                filterKind === kind.id
                  ? "bg-brand-subtle font-semibold text-brand"
                  : "text-ink-muted hover:text-ink"
              }`}
            >
              {kind.label}
            </button>
          ))}
        </div>
        <span className="ml-auto text-xs text-ink-muted">{filtered.length} entries</span>
      </div>

      <div className="card overflow-hidden p-0">
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Kind</th>
                <th>Blocked value</th>
                <th>Reason</th>
                <th>Added</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 3 }).map((_, idx) => (
                  <tr key={idx}>
                    <td colSpan={5}>
                      <Skeleton className="h-5 w-full" />
                    </td>
                  </tr>
                ))
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="table-empty">
                    <EmptyState
                      icon={<Icon.shield size={18} />}
                      title="Nothing suppressed"
                      description="Add a domain, email, or phone number to stop it from being enriched or exported."
                    />
                  </td>
                </tr>
              ) : (
                filtered.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <span className="badge badge-neutral font-mono uppercase">{item.kind}</span>
                    </td>
                    <td className="font-mono text-xs font-medium text-ink">{item.value}</td>
                    <td className="text-xs">{item.reason || "—"}</td>
                    <td className="whitespace-nowrap text-xs text-ink-muted">
                      {new Date(item.created_at).toLocaleDateString()}
                    </td>
                    <td className="text-right">
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(item.id)}
                        className="text-xs font-semibold text-[var(--danger)] hover:underline"
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Modal
        open={showModal}
        onClose={() => setShowModal(false)}
        title="Add suppression entry"
        description="Suppression is checked during enrichment and before every export."
      >
        <form onSubmit={handleAdd} className="space-y-4">
          <div>
            <label className="label" htmlFor="supp-kind">Type</label>
            <select
              id="supp-kind"
              value={newKind}
              onChange={(e) => setNewKind(e.target.value as "domain" | "email" | "phone")}
              className="select"
            >
              <option value="domain">Domain — e.g. acme.com</option>
              <option value="email">Email — e.g. optout@example.com</option>
              <option value="phone">Phone — E.164 or local format</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="supp-value">Value</label>
            <input
              id="supp-value"
              type="text"
              placeholder={
                newKind === "domain"
                  ? "acme.com"
                  : newKind === "email"
                    ? "doctor@clinic.com"
                    : "+16145550100"
              }
              value={newValue}
              onChange={(e) => setNewValue(e.target.value)}
              required
              className="input"
            />
          </div>
          <div>
            <label className="label" htmlFor="supp-reason">Reason / reference</label>
            <input
              id="supp-reason"
              type="text"
              placeholder="Existing customer, do not contact..."
              value={newReason}
              onChange={(e) => setNewReason(e.target.value)}
              className="input"
            />
          </div>
          <div className="flex items-center justify-end gap-2 pt-1">
            <button type="button" onClick={() => setShowModal(false)} className="btn btn-secondary btn-sm">
              Cancel
            </button>
            <button type="submit" disabled={submitting} className="btn btn-primary btn-sm">
              {submitting ? <Spinner size={14} /> : null}
              {submitting ? "Saving..." : "Add entry"}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Remove suppression entry?"
        description="This value will be allowed in enrichment and exports again."
        confirmLabel="Remove entry"
        busy={deleting}
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
