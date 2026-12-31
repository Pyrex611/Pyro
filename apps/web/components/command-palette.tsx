"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "./icons";

interface PaletteItem {
  type: "page" | "lead" | "run" | "workflow";
  id: string;
  label: string;
  sublabel: string;
  href: string;
}

const PAGES: PaletteItem[] = [
  { type: "page", id: "overview", label: "Overview", sublabel: "Pipeline health & metrics", href: "/overview" },
  { type: "page", id: "sources", label: "Sources", sublabel: "Provider tools & hubs", href: "/sources" },
  { type: "page", id: "workflows", label: "Workflows", sublabel: "Templates & schedules", href: "/workflows" },
  { type: "page", id: "sequences", label: "Sequences", sublabel: "End-to-end chained pipelines", href: "/sequences" },
  { type: "page", id: "runs", label: "Runs", sublabel: "Raw ingestion runs", href: "/runs" },
  { type: "page", id: "leads", label: "Leads", sublabel: "Practices & decision makers", href: "/leads" },
  { type: "page", id: "suppression", label: "Suppression", sublabel: "Compliance block list", href: "/suppression" },
  { type: "page", id: "settings", label: "Settings", sublabel: "Connections, jobs, audit", href: "/settings" },
];

function iconFor(type: PaletteItem["type"]) {
  if (type === "lead") return Icon.target;
  if (type === "run") return Icon.activity;
  if (type === "workflow") return Icon.workflow;
  return Icon.layers;
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PaletteItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const items = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    const pageMatches = trimmed
      ? PAGES.filter((page) => `${page.label} ${page.sublabel}`.toLowerCase().includes(trimmed))
      : PAGES;
    return trimmed ? [...pageMatches, ...results] : pageMatches;
  }, [query, results]);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(0);
    const timer = setTimeout(() => inputRef.current?.focus(), 20);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`);
        const data = await res.json().catch(() => null);
        if (!cancelled) setResults(Array.isArray(data?.results) ? data.results : []);
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 140);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [items.length]);

  function choose(item: PaletteItem | undefined) {
    if (!item) return;
    onClose();
    setQuery("");
    router.push(item.href);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((idx) => (items.length ? (idx + 1) % items.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((idx) => (items.length ? (idx - 1 + items.length) % items.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(items[activeIndex]);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center p-4 pt-[12vh]" onKeyDown={onKeyDown}>
      <div className="modal-backdrop absolute inset-0 bg-black/35 backdrop-blur-sm" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="modal-panel relative w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--border)] bg-surface shadow-[var(--shadow-lg)]"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-4 py-3">
          <Icon.search size={16} className="text-ink-muted" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to a page, practice, run, or workflow..."
            aria-label="Search Pyro"
            className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-[var(--placeholder)]"
          />
          {loading && <span className="text-[11px] text-ink-muted">Searching...</span>}
          <kbd className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
            esc
          </kbd>
        </div>
        <ul role="listbox" aria-label="Results" className="max-h-[52vh] overflow-y-auto p-2">
          {items.length === 0 ? (
            <li className="px-3 py-6 text-center text-xs text-ink-muted">
              {loading ? "Searching..." : "No matches found."}
            </li>
          ) : (
            items.map((item, index) => {
              const ItemIcon = iconFor(item.type);
              const active = index === activeIndex;
              return (
                <li key={`${item.type}:${item.id}`} role="option" aria-selected={active}>
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => choose(item)}
                    className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                      active ? "bg-brand-subtle" : "hover:bg-[var(--surface-2)]"
                    }`}
                  >
                    <span
                      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                        active ? "bg-surface text-brand" : "bg-[var(--surface-3)] text-ink-secondary"
                      }`}
                    >
                      <ItemIcon size={15} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-ink">{item.label}</span>
                      <span className="block truncate text-[11px] text-ink-muted">{item.sublabel}</span>
                    </span>
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                      {item.type}
                    </span>
                  </button>
                </li>
              );
            })
          )}
        </ul>
        <div className="flex items-center gap-3 border-t border-[var(--border)] px-4 py-2 text-[10px] text-ink-muted">
          <span>↑↓ navigate</span>
          <span>↵ open</span>
          <span>esc close</span>
        </div>
      </div>
    </div>
  );
}
