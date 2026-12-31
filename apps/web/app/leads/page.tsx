"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { toCsvString } from "@/lib/csv";
import { DynamicIsland } from "@/components/dynamic-island";
import { Icon } from "@/components/icons";
import {
  ConfirmDialog,
  EmptyState,
  Notice,
  PageHeader,
  Skeleton,
  Spinner,
} from "@/components/ui";

const OUTCOME_OPTIONS = ["contacted", "replied", "meeting_booked", "meeting_held", "won", "lost"] as const;

function ScorePill({ score }: { score: number }) {
  const tone = score >= 75 ? "badge-success" : score >= 40 ? "badge-warn" : "badge-neutral";
  return <span className={`badge ${tone} tabular-nums`}>{score}/100</span>;
}

function ScoreRing({ score }: { score: number }) {
  const value = Math.max(0, Math.min(100, Math.round(score)));
  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  const dash = (circumference * value) / 100;
  const stroke = value >= 75 ? "var(--success)" : value >= 40 ? "var(--warn)" : "var(--muted)";
  return (
    <svg width="72" height="72" viewBox="0 0 72 72" role="img" aria-label={`Fit score ${value} out of 100`}>
      <circle cx="36" cy="36" r={radius} fill="none" stroke="var(--surface-3)" strokeWidth="7" />
      <circle
        cx="36"
        cy="36"
        r={radius}
        fill="none"
        stroke={stroke}
        strokeWidth="7"
        strokeLinecap="round"
        strokeDasharray={`${dash} ${circumference}`}
        transform="rotate(-90 36 36)"
      />
      <text x="36" y="41" textAnchor="middle" fontSize="16" fontWeight="600" fill="var(--text)">
        {value}
      </text>
    </svg>
  );
}

interface SavedView {
  name: string;
  view: "companies" | "personnel";
  search: string;
  sort: string;
  order: string;
  pageSize: number;
}

export default function LeadsPage() {
  const [view, setView] = useState<"companies" | "personnel">("companies");
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [selectedItem, setSelectedItem] = useState<any | null>(null);
  const [companyPersonnel, setCompanyPersonnel] = useState<any[]>([]);

  const [enriching, setEnriching] = useState(false);
  const [enrichMessage, setEnrichMessage] = useState<string | null>(null);
  const [enrichError, setEnrichError] = useState<string | null>(null);

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [sort, setSort] = useState<"score" | "name" | "created_at" | "status">("score");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [savedViews, setSavedViews] = useState<SavedView[]>([]);
  const [selectedSavedView, setSelectedSavedView] = useState("");
  const [savedViewName, setSavedViewName] = useState("");
  const [provenance, setProvenance] = useState<any[]>([]);
  const [provenanceLoading, setProvenanceLoading] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [queueingEnrich, setQueueingEnrich] = useState(false);
  const [actionMessage, setActionMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);

  const [outcomeStage, setOutcomeStage] = useState<string>("contacted");
  const [recordingOutcome, setRecordingOutcome] = useState(false);
  const [outcomeMessage, setOutcomeMessage] = useState<string | null>(null);

  useEffect(() => {
    loadData();
  }, [view, page, pageSize, sort, order]);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem("pyro.leads.savedViews");
      if (raw) setSavedViews(JSON.parse(raw));
    } catch {}
  }, []);

  useEffect(() => {
    if (!selectedItem || view !== "companies") {
      setProvenance([]);
      return;
    }
    let cancelled = false;
    setProvenanceLoading(true);
    fetch(`/api/leads/${selectedItem.id}/provenance`)
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled) setProvenance(data.items || []);
      })
      .catch(() => {
        if (!cancelled) setProvenance([]);
      })
      .finally(() => {
        if (!cancelled) setProvenanceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedItem?.id, view]);

  useEffect(() => {
    if (!selectedItem) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedItem(null);
    };
    window.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [selectedItem]);

  useEffect(() => {
    let cancelled = false;
    if (selectedItem && view === "companies") {
      fetch(`/api/leads?view=personnel&companyId=${encodeURIComponent(selectedItem.id)}&pageSize=100`)
        .then((res) => res.json())
        .then((data) => {
          if (!cancelled) setCompanyPersonnel(data.items || []);
        })
        .catch(() => {
          if (!cancelled) setCompanyPersonnel([]);
        });
    } else {
      setCompanyPersonnel([]);
    }
    return () => {
      cancelled = true;
    };
  }, [selectedItem?.id, view]);

  async function loadData() {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        view,
        page: String(page),
        pageSize: String(pageSize),
        sort,
        order,
      });
      if (search.trim()) params.set("search", search.trim());

      const res = await fetch(`/api/leads?${params.toString()}`);
      if (!res.ok) throw new Error(`Failed to load leads (${res.status})`);
      const data = await res.json();
      setItems(data.items ?? []);
      setTotal(data.pagination?.total ?? 0);
      setTotalPages(data.pagination?.totalPages ?? 1);
    } catch (err: any) {
      setActionMessage({ tone: "danger", text: err?.message || "Failed to load leads" });
    } finally {
      setLoading(false);
    }
  }

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (page === 1) void loadData();
    else setPage(1);
  }

  async function handleEnrichEntity() {
    if (!selectedItem) return;
    setEnriching(true);
    setEnrichMessage(null);
    setEnrichError(null);
    try {
      const res = await fetch("/api/enrich", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entityId: selectedItem.id,
          entityType: view === "companies" ? "company" : "personnel",
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Enrichment failed");
      setEnrichMessage(data.message || "Enrichment completed.");
      if (data.entity) setSelectedItem(data.entity);
      if (data.personnel) setCompanyPersonnel(data.personnel);
      await loadData();
    } catch (err: any) {
      setEnrichError(err.message);
    } finally {
      setEnriching(false);
    }
  }

  async function handleRecordOutcome() {
    if (!selectedItem || view !== "companies") return;
    setRecordingOutcome(true);
    setOutcomeMessage(null);
    try {
      const res = await fetch("/api/outcomes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ leadId: selectedItem.id, stage: outcomeStage, source: "operator" }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Failed to record outcome");
      setOutcomeMessage(`Recorded "${outcomeStage.replace(/_/g, " ")}".`);
      await loadData();
    } catch (err: any) {
      setOutcomeMessage(`Error: ${err.message}`);
    } finally {
      setRecordingOutcome(false);
    }
  }

  function persistSavedViews(next: SavedView[]) {
    setSavedViews(next);
    try {
      window.localStorage.setItem("pyro.leads.savedViews", JSON.stringify(next));
    } catch {}
  }

  function applySavedView(name: string) {
    setSelectedSavedView(name);
    const saved = savedViews.find((entry) => entry.name === name);
    if (!saved) return;
    setView(saved.view);
    setSearch(saved.search);
    setSort(saved.sort as any);
    setOrder(saved.order as any);
    setPageSize(saved.pageSize);
    setPage(1);
    setSelectedIds(new Set());
    setSelectedItem(null);
  }

  function saveCurrentView() {
    const name = savedViewName.trim();
    if (!name) return;
    const next = [
      ...savedViews.filter((entry) => entry.name !== name),
      { name, view, search, sort, order, pageSize },
    ];
    persistSavedViews(next);
    setSelectedSavedView(name);
    setSavedViewName("");
  }

  function deleteSavedView() {
    if (!selectedSavedView) return;
    persistSavedViews(savedViews.filter((entry) => entry.name !== selectedSavedView));
    setSelectedSavedView("");
  }

  function handleViewToggle(newView: "companies" | "personnel") {
    if (newView === view) return;
    setView(newView);
    setPage(1);
    setSelectedIds(new Set());
    setSelectedItem(null);
    setEnrichMessage(null);
    setEnrichError(null);
    setActionMessage(null);
  }

  function toggleSelectAll() {
    if (selectedIds.size === items.length) setSelectedIds(new Set());
    else setSelectedIds(new Set(items.map((item) => item.id)));
  }

  function toggleRow(id: string, e: React.MouseEvent) {
    e.stopPropagation();
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  }

  async function queueEnrichSelected() {
    if (!selectedIds.size) return;
    setQueueingEnrich(true);
    setActionMessage(null);
    try {
      const res = await fetch("/api/enrich/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entityType: view === "companies" ? "company" : "personnel",
          entityIds: Array.from(selectedIds),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Failed to queue enrichment");
      setActionMessage({
        tone: "success",
        text: `Queued ${data.queued} enrichment job(s). Background workers will process them durably.`,
      });
      setSelectedIds(new Set());
    } catch (err: any) {
      setActionMessage({ tone: "danger", text: err.message });
    } finally {
      setQueueingEnrich(false);
    }
  }

  async function handleDeleteSelected() {
    const count = selectedIds.size;
    if (!count) return;
    setDeleting(true);
    try {
      const res = await fetch("/api/leads", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: Array.from(selectedIds), view }),
      });
      if (!res.ok) throw new Error("Delete failed");
      setSelectedIds(new Set());
      setShowDeleteConfirm(false);
      await loadData();
    } catch (err: any) {
      setActionMessage({ tone: "danger", text: err.message });
    } finally {
      setDeleting(false);
    }
  }

  async function exportSelectedCsv() {
    const toExport = items.filter((item) => selectedIds.has(item.id));
    if (!toExport.length) return;
    const csv = toCsvString(toExport);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `pyro_${view}_p${page}_${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function sendSelectedToMidas() {
    if (!selectedIds.size) return;
    setExporting(true);
    setActionMessage(null);
    try {
      const res = await fetch("/api/exports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ target: "midas", leadIds: Array.from(selectedIds) }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Export failed (${res.status})`);
      setActionMessage({
        tone: "success",
        text: `Exported ${data.count} lead(s) to Midas${data.skipped?.length ? ` · ${data.skipped.length} suppressed skipped` : ""}.`,
      });
      setSelectedIds(new Set());
      await loadData();
    } catch (err: any) {
      setActionMessage({ tone: "danger", text: err.message });
    } finally {
      setExporting(false);
    }
  }

  const startRecord = (page - 1) * pageSize + 1;
  const endRecord = Math.min(page * pageSize, total);

  const isCompanyEnriched = Boolean(selectedItem?.custom_fields?.last_enriched_at);
  const enrichmentTool = selectedItem?.custom_fields?.enrichment_tool || "Apify / MoltSets";
  const lastEnrichedDate = selectedItem?.custom_fields?.last_enriched_at
    ? new Date(selectedItem.custom_fields.last_enriched_at).toLocaleDateString()
    : null;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Leads"
        description="Canonical practices and their verified decision-maker roster, deduplicated across sources."
      />

      <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-2">
        <div className="input-icon-wrap flex-1 min-w-[220px] max-w-sm">
          <Icon.search size={15} />
          <input
            type="text"
            placeholder={
              view === "companies"
                ? "Search practice, city, domain..."
                : "Search name, title, email..."
            }
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="input"
            aria-label="Search leads"
          />
        </div>
        <button type="submit" className="btn btn-secondary btn-sm">
          Search
        </button>
        {search && (
          <button
            type="button"
            onClick={() => {
              setSearch("");
              if (page === 1) void loadData();
              else setPage(1);
            }}
            className="btn btn-ghost btn-sm"
          >
            Clear
          </button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <label htmlFor="page-size" className="text-xs text-ink-muted">
            Rows
          </label>
          <select
            id="page-size"
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
            className="select !w-auto !min-h-0 py-1.5 text-xs"
          >
            <option value={25}>25</option>
            <option value={50}>50</option>
            <option value={100}>100</option>
          </select>
        </div>
      </form>

      <div className="flex flex-wrap items-center gap-2" aria-label="Sort and saved views">
        <label htmlFor="leads-sort" className="text-xs text-ink-muted">
          Sort
        </label>
        <select
          id="leads-sort"
          value={sort}
          onChange={(e) => {
            setSort(e.target.value as typeof sort);
            setPage(1);
          }}
          className="select !w-auto !min-h-0 py-1.5 text-xs"
        >
          <option value="score">Score</option>
          <option value="name">Name</option>
          <option value="created_at">Newest</option>
          <option value="status">Status</option>
        </select>
        <button
          type="button"
          onClick={() => {
            setOrder((prev) => (prev === "desc" ? "asc" : "desc"));
            setPage(1);
          }}
          className="btn btn-secondary btn-sm"
          aria-label={`Sort ${order === "desc" ? "descending" : "ascending"}`}
        >
          {order === "desc" ? "↓ Desc" : "↑ Asc"}
        </button>
        <span className="hidden h-4 w-px bg-[var(--border)] sm:block" />
        <select
          value={selectedSavedView}
          onChange={(e) => applySavedView(e.target.value)}
          aria-label="Saved views"
          className="select !w-auto !min-h-0 py-1.5 text-xs"
        >
          <option value="">Saved views...</option>
          {savedViews.map((entry) => (
            <option key={entry.name} value={entry.name}>
              {entry.name}
            </option>
          ))}
        </select>
        {selectedSavedView && (
          <button type="button" onClick={deleteSavedView} className="btn btn-ghost btn-sm text-[var(--danger)]">
            Delete view
          </button>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <input
            type="text"
            value={savedViewName}
            onChange={(e) => setSavedViewName(e.target.value)}
            placeholder="Save view as..."
            aria-label="Saved view name"
            className="input !min-h-0 !w-36 py-1.5 text-xs"
          />
          <button type="button" onClick={saveCurrentView} disabled={!savedViewName.trim()} className="btn btn-secondary btn-sm">
            Save view
          </button>
        </div>
      </div>

      <DynamicIsland
        view={view}
        onViewChange={handleViewToggle}
        companiesCount={view === "companies" ? total : undefined}
        personnelCount={view === "personnel" ? total : undefined}
      />

      {actionMessage && (
        <Notice tone={actionMessage.tone} className="items-center">
          <div className="flex items-center justify-between gap-3">
            <span>{actionMessage.text}</span>
            <button type="button" onClick={() => setActionMessage(null)} className="opacity-70 hover:opacity-100">
              <Icon.x size={14} />
            </button>
          </div>
        </Notice>
      )}

      {view === "companies" && (
        <div className="card overflow-hidden p-0">
          <div className="table-wrap">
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
                  <th className="hidden xl:table-cell">Phone</th>
                  <th>Domain</th>
                  <th>Decision maker</th>
                  <th className="hidden lg:table-cell">Staff</th>
                  <th>Location</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  Array.from({ length: 5 }).map((_, idx) => (
                    <tr key={idx}>
                      <td colSpan={8}>
                        <Skeleton className="h-5 w-full" />
                      </td>
                    </tr>
                  ))
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="table-empty">
                      <EmptyState
                        icon={<Icon.target size={18} />}
                        title="No practices found"
                        description="Run a discovery workflow or adjust your search filters."
                      />
                    </td>
                  </tr>
                ) : (
                  items.map((company) => {
                    const isSelected = selectedIds.has(company.id);
                    return (
                      <tr
                        key={company.id}
                        onClick={() => {
                          setSelectedItem(company);
                          setEnrichMessage(null);
                          setEnrichError(null);
                          setOutcomeMessage(null);
                        }}
                        className={`row-clickable ${isSelected ? "row-selected" : ""}`}
                      >
                        <td onClick={(e) => toggleRow(company.id, e)}>
                          <input
                            type="checkbox"
                            aria-label={`Select ${company.name}`}
                            checked={isSelected}
                            onChange={() => {}}
                            className="cursor-pointer"
                          />
                        </td>
                        <td>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-ink">{company.name}</span>
                            {company.custom_fields?.last_enriched_at && (
                              <span className="badge badge-success !px-1.5 !py-0 !text-[10px]">Enriched</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <ScorePill score={Number(company.score ?? 0)} />
                        </td>
                        <td className="hidden font-mono text-xs xl:table-cell">
                          {company.phone_e164 || "—"}
                        </td>
                        <td>
                          {company.website ? (
                            <a
                              href={company.website}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"
                            >
                              {company.domain || "Visit"}
                              <Icon.external size={12} />
                            </a>
                          ) : (
                            <span className="badge badge-warn">No website</span>
                          )}
                        </td>
                        <td className="text-xs">
                          {company.decision_maker?.name ? (
                            <div>
                              <div className="font-medium text-ink">{company.decision_maker.name}</div>
                              <div className="text-ink-muted">
                                {company.decision_maker.title || "Decision maker"}
                              </div>
                            </div>
                          ) : company.decision_maker?.title ? (
                            <div>
                              <div className="font-medium text-ink-secondary">{company.decision_maker.title}</div>
                              <div className="text-[11px] text-ink-muted">Title on record</div>
                            </div>
                          ) : (
                            <span className="text-ink-muted">Unresolved</span>
                          )}
                        </td>
                        <td className="hidden lg:table-cell">
                          <span className="badge badge-neutral">{company.staff_count ?? 0} staff</span>
                        </td>
                        <td className="whitespace-nowrap text-xs">
                          {company.city && company.state ? `${company.city}, ${company.state}` : "—"}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {view === "personnel" && (
        <div className="card overflow-hidden p-0">
          <div className="table-wrap">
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
                  <th>Doctor / individual</th>
                  <th>Title & role</th>
                  <th>Direct email</th>
                  <th className="hidden xl:table-cell">Direct phone</th>
                  <th>Practice</th>
                  <th>LinkedIn</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  Array.from({ length: 5 }).map((_, idx) => (
                    <tr key={idx}>
                      <td colSpan={7}>
                        <Skeleton className="h-5 w-full" />
                      </td>
                    </tr>
                  ))
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="table-empty">
                      <EmptyState
                        icon={<Icon.user size={18} />}
                        title="No personnel yet"
                        description="Enrich a practice to resolve real named staff and their contact channels."
                      />
                    </td>
                  </tr>
                ) : (
                  items.map((person) => {
                    const isSelected = selectedIds.has(person.id);
                    return (
                      <tr
                        key={person.id}
                        onClick={() => {
                          setSelectedItem(person);
                          setEnrichMessage(null);
                          setEnrichError(null);
                        }}
                        className={`row-clickable ${isSelected ? "row-selected" : ""}`}
                      >
                        <td onClick={(e) => toggleRow(person.id, e)}>
                          <input
                            type="checkbox"
                            aria-label={`Select ${person.full_name}`}
                            checked={isSelected}
                            onChange={() => {}}
                            className="cursor-pointer"
                          />
                        </td>
                        <td>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-ink">{person.full_name}</span>
                            {person.is_primary_decision_maker && (
                              <span className="badge badge-success !px-1.5 !py-0 !text-[10px]">Primary</span>
                            )}
                          </div>
                        </td>
                        <td className="text-xs font-medium">{person.title || "—"}</td>
                        <td className="font-mono text-xs">
                          {person.direct_email ? (
                            <span className="inline-flex items-center gap-1.5">
                              <span className="text-ink">{person.direct_email}</span>
                              {person.email_risk_score && (
                                <span className="badge badge-success !px-1 !py-0 !text-[10px]">
                                  {person.email_risk_score}
                                </span>
                              )}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="hidden font-mono text-xs xl:table-cell">{person.direct_phone || "—"}</td>
                        <td className="text-xs font-medium text-ink-secondary">
                          {person.company_name || person.company_domain || "—"}
                        </td>
                        <td className="text-xs">
                          {person.linkedin_url ? (
                            <a
                              href={person.linkedin_url}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
                            >
                              Profile
                              <Icon.external size={12} />
                            </a>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-surface px-4 py-3 text-xs text-ink-muted">
        <div>
          Showing <b className="text-ink">{total > 0 ? startRecord : 0}</b>–<b className="text-ink">{endRecord}</b> of{" "}
          <b className="text-ink">{total}</b> {view}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(p - 1, 1))}
            disabled={page <= 1 || loading}
            className="btn btn-secondary btn-sm"
          >
            <Icon.chevronLeft size={14} />
            Previous
          </button>
          <span className="px-2 font-medium text-ink-secondary">
            Page {page} of {totalPages || 1}
          </span>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(p + 1, totalPages))}
            disabled={page >= totalPages || loading}
            className="btn btn-secondary btn-sm"
          >
            Next
            <Icon.chevronRight size={14} />
          </button>
        </div>
      </div>

      {selectedIds.size > 0 && (
        <div className="floating-bar fixed bottom-5 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-2 rounded-2xl border border-[var(--border)] bg-surface px-3 py-2.5 shadow-[var(--shadow-lg)]">
          <span className="px-1 text-xs font-semibold text-brand">{selectedIds.size} selected</span>
          <span className="hidden h-4 w-px bg-[var(--border)] sm:block" />
          <button
            type="button"
            onClick={queueEnrichSelected}
            disabled={queueingEnrich}
            className="btn btn-secondary btn-sm"
          >
            {queueingEnrich ? <Spinner size={13} /> : <Icon.sparkles size={14} />}
            {queueingEnrich ? "Queueing..." : "Enrich"}
          </button>
          <button type="button" onClick={exportSelectedCsv} className="btn btn-secondary btn-sm">
            <Icon.download size={14} />
            CSV
          </button>
          {view === "companies" && (
            <button
              type="button"
              onClick={sendSelectedToMidas}
              disabled={exporting}
              className="btn btn-primary btn-sm"
            >
              {exporting ? <Spinner size={13} /> : <Icon.send size={14} />}
              {exporting ? "Exporting..." : "Send to Midas"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowDeleteConfirm(true)}
            disabled={deleting}
            className="btn btn-danger btn-sm"
          >
            <Icon.trash size={14} />
            Delete
          </button>
          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            className="btn btn-ghost btn-sm"
          >
            Clear
          </button>
        </div>
      )}

      {selectedItem && (
        <div
          className="drawer-backdrop fixed inset-0 z-50 flex justify-end bg-black/30 backdrop-blur-sm"
          onClick={() => setSelectedItem(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Lead details"
            className="drawer-panel flex h-full w-full max-w-lg flex-col overflow-y-auto border-l border-[var(--border)] bg-surface shadow-[var(--shadow-lg)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-[var(--border)] bg-surface/95 px-6 py-4 backdrop-blur">
              <div className="min-w-0">
                <h2 className="truncate text-[17px] font-semibold tracking-tight text-ink">
                  {selectedItem.name || selectedItem.full_name}
                </h2>
                <div className="mt-0.5 font-mono text-[11px] text-ink-muted">ID {selectedItem.id}</div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedItem(null)}
                className="btn btn-ghost btn-icon btn-sm"
                aria-label="Close details"
              >
                <Icon.x size={17} />
              </button>
            </div>

            <div className="space-y-5 p-6">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="eyebrow">Enrichment ledger</span>
                  <span className={`badge ${isCompanyEnriched ? "badge-success" : "badge-neutral"}`}>
                    <span className="badge-dot" />
                    {isCompanyEnriched ? "Enriched" : "Never enriched"}
                  </span>
                </div>
                {isCompanyEnriched ? (
                  <div className="mt-2 space-y-1 text-xs text-ink-secondary">
                    <div>
                      Last enriched <b className="text-ink">{lastEnrichedDate}</b>
                    </div>
                    <div>
                      Tool{" "}
                      <span className="rounded bg-surface px-1.5 py-0.5 font-mono text-[11px]">{enrichmentTool}</span>
                    </div>
                  </div>
                ) : (
                  <p className="mt-2 text-xs leading-5 text-ink-muted">
                    Run live website crawling and decision-maker resolution for this record.
                  </p>
                )}
                <button
                  type="button"
                  onClick={handleEnrichEntity}
                  disabled={enriching}
                  className="btn btn-primary btn-sm mt-3 w-full"
                >
                  {enriching ? <Spinner size={14} /> : <Icon.sparkles size={14} />}
                  {enriching
                    ? "Crawling & resolving..."
                    : isCompanyEnriched
                      ? "Re-enrich & refresh"
                      : view === "companies"
                        ? "Enrich practice & find DM"
                        : "Resolve contact channels"}
                </button>
                {enrichMessage && (
                  <Notice tone="success" className="mt-3">
                    {enrichMessage}
                  </Notice>
                )}
                {enrichError && (
                  <Notice tone="danger" className="mt-3">
                    {enrichError}
                  </Notice>
                )}
              </div>

              {view === "companies" && (
                <>
                  <section className="card space-y-3">
                    <div className="flex items-center gap-4">
                      <ScoreRing score={Number(selectedItem.score ?? 0)} />
                      <div>
                        <span className="eyebrow">Commercial fit score</span>
                        <div className="mt-1 text-sm font-medium text-ink">
                          {Number(selectedItem.score ?? 0) >= 75
                            ? "Qualified"
                            : Number(selectedItem.score ?? 0) >= 40
                              ? "Warm"
                              : "Low fit"}
                        </div>
                      </div>
                    </div>
                    <ul className="space-y-1.5 text-xs text-ink-secondary">
                      {selectedItem.score_reasons?.map((reason: string, idx: number) => (
                        <li key={idx} className="flex items-start gap-2">
                          <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-brand" />
                          <span>{reason}</span>
                        </li>
                      ))}
                    </ul>
                  </section>

                  <section className="card space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="section-title">Personnel roster ({companyPersonnel.length})</h3>
                    </div>
                    {companyPersonnel.length === 0 ? (
                      <p className="text-xs leading-5 text-ink-muted">
                        No staff attached yet. Enrich the practice to crawl its site and resolve named contacts.
                      </p>
                    ) : (
                      <div className="divide-y divide-[var(--border)] text-xs">
                        {companyPersonnel.map((staff) => (
                          <div key={staff.id} className="space-y-1 py-2.5 first:pt-0 last:pb-0">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-medium text-ink">{staff.full_name}</span>
                              <span className="badge badge-neutral">{staff.title || "Staff"}</span>
                            </div>
                            {staff.direct_email && (
                              <div className="font-mono text-[11px] text-ink-secondary">{staff.direct_email}</div>
                            )}
                            {staff.direct_phone && (
                              <div className="font-mono text-[11px] text-ink-muted">{staff.direct_phone}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="card space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="section-title">Provenance timeline</h3>
                      <Icon.database size={14} className="text-ink-muted" />
                    </div>
                    {provenanceLoading ? (
                      <Skeleton className="h-12 w-full" />
                    ) : provenance.length === 0 ? (
                      <p className="text-xs text-ink-muted">No source sightings recorded for this lead yet.</p>
                    ) : (
                      <ol className="relative space-y-3 border-l border-[var(--border)] pl-4 text-xs">
                        {provenance.map((entry: any, idx: number) => (
                          <li key={`${entry.source_id}-${entry.source_ref}-${idx}`} className="relative">
                            <span className="absolute -left-[1.32rem] top-1.5 h-2 w-2 rounded-full border-2 border-surface bg-brand" />
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-[11px] font-medium text-ink">{entry.source_id}</span>
                              <span
                                className={`badge !px-1.5 !py-0 !text-[10px] ${
                                  entry.confidence_tier === "HIGH"
                                    ? "badge-success"
                                    : entry.confidence_tier === "MEDIUM"
                                      ? "badge-info"
                                      : "badge-neutral"
                                }`}
                              >
                                {entry.confidence_tier}
                              </span>
                              {entry.run_id && (
                                <Link
                                  href={`/runs/${entry.run_id}`}
                                  onClick={(e) => e.stopPropagation()}
                                  className="text-[11px] font-medium text-brand hover:underline"
                                >
                                  run {String(entry.run_id).slice(0, 8)}
                                </Link>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap gap-1">
                              {(entry.fields_provided || []).map((field: string) => (
                                <span
                                  key={field}
                                  className="rounded bg-[var(--surface-3)] px-1.5 py-0.5 text-[10px] text-ink-secondary"
                                >
                                  {field}
                                </span>
                              ))}
                            </div>
                            <div className="mt-1 text-[10px] text-ink-muted">
                              {new Date(entry.first_seen_at).toLocaleString()}
                            </div>
                          </li>
                        ))}
                      </ol>
                    )}
                  </section>

                  <section className="card space-y-2">
                    <h3 className="section-title">Contact channels</h3>
                    <div className="divide-y divide-[var(--border)] text-xs">
                      <div className="flex items-center justify-between gap-3 py-2">
                        <span className="flex items-center gap-2 text-ink-muted">
                          <Icon.globe size={14} /> Website
                        </span>
                        <span className="font-medium text-ink">{selectedItem.website || "—"}</span>
                      </div>
                      <div className="flex items-center justify-between gap-3 py-2">
                        <span className="flex items-center gap-2 text-ink-muted">
                          <Icon.phone size={14} /> General phone
                        </span>
                        <span className="font-mono font-medium text-ink">{selectedItem.phone_e164 || "—"}</span>
                      </div>
                      <div className="flex items-center justify-between gap-3 py-2">
                        <span className="flex items-center gap-2 text-ink-muted">
                          <Icon.mapPin size={14} /> Location
                        </span>
                        <span className="font-medium text-ink">
                          {selectedItem.city ? `${selectedItem.city}, ${selectedItem.state}` : "—"}
                        </span>
                      </div>
                    </div>
                  </section>

                  <section className="card space-y-3">
                    <h3 className="section-title">Record outcome</h3>
                    <p className="text-xs leading-5 text-ink-muted">
                      Feed Midas results back to track conversion and source quality.
                    </p>
                    <div className="flex items-center gap-2">
                      <select
                        value={outcomeStage}
                        onChange={(e) => setOutcomeStage(e.target.value)}
                        className="select"
                        aria-label="Outcome stage"
                      >
                        {OUTCOME_OPTIONS.map((stage) => (
                          <option key={stage} value={stage}>
                            {stage.replace(/_/g, " ")}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={handleRecordOutcome}
                        disabled={recordingOutcome}
                        className="btn btn-secondary btn-sm shrink-0"
                      >
                        {recordingOutcome ? <Spinner size={13} /> : <Icon.check size={14} />}
                        Record
                      </button>
                    </div>
                    {outcomeMessage && (
                      <div
                        className={`text-[11px] font-medium ${
                          outcomeMessage.startsWith("Error") ? "text-[var(--danger)]" : "text-brand"
                        }`}
                      >
                        {outcomeMessage}
                      </div>
                    )}
                  </section>
                </>
              )}

              {view === "personnel" && (
                <>
                  <section className="card space-y-2">
                    <div className="eyebrow">Contact dossier</div>
                    <div className="text-base font-semibold text-ink">{selectedItem.full_name}</div>
                    <div className="text-xs text-ink-muted">{selectedItem.title || "—"}</div>
                  </section>

                  <section className="card space-y-2">
                    <h3 className="section-title">Direct channels</h3>
                    <div className="divide-y divide-[var(--border)] text-xs">
                      <div className="flex items-center justify-between gap-3 py-2">
                        <span className="flex items-center gap-2 text-ink-muted">
                          <Icon.mail size={14} /> Direct email
                        </span>
                        <span className="font-mono font-medium text-ink">
                          {selectedItem.direct_email || "—"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3 py-2">
                        <span className="text-ink-muted">Deliverability</span>
                        <span className="badge badge-success">{selectedItem.email_risk_score || "Unverified"}</span>
                      </div>
                      <div className="flex items-center justify-between gap-3 py-2">
                        <span className="flex items-center gap-2 text-ink-muted">
                          <Icon.phone size={14} /> Direct cell
                        </span>
                        <span className="font-mono font-medium text-ink">
                          {selectedItem.direct_phone || "—"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3 py-2">
                        <span className="text-ink-muted">LinkedIn</span>
                        {selectedItem.linkedin_url ? (
                          <a
                            href={selectedItem.linkedin_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-semibold text-brand hover:underline"
                          >
                            Open profile
                            <Icon.external size={12} />
                          </a>
                        ) : (
                          "—"
                        )}
                      </div>
                    </div>
                  </section>

                  <section className="card space-y-2">
                    <h3 className="section-title">Practice affiliation</h3>
                    <div className="text-sm font-medium text-ink">{selectedItem.company_name || "—"}</div>
                    <div className="font-mono text-xs text-ink-muted">{selectedItem.company_domain || "—"}</div>
                  </section>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={showDeleteConfirm}
        title={`Delete ${selectedIds.size} ${view}?`}
        description="This permanently removes the selected records and their attached personnel. This cannot be undone."
        confirmLabel="Permanently delete"
        busy={deleting}
        onConfirm={handleDeleteSelected}
        onCancel={() => setShowDeleteConfirm(false)}
      />
    </div>
  );
}
