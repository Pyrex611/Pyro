"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "./icons";
import { StatusBanner } from "./status-banner";

const navItems = [
  { href: "/overview", label: "Overview", icon: Icon.grid },
  { href: "/sources", label: "Sources", icon: Icon.layers },
  { href: "/workflows", label: "Workflows", icon: Icon.workflow },
  { href: "/sequences", label: "Sequences", icon: Icon.chain },
  { href: "/runs", label: "Runs", icon: Icon.activity },
  { href: "/leads", label: "Leads", icon: Icon.target },
  { href: "/suppression", label: "Suppression", icon: Icon.shield },
  { href: "/settings", label: "Settings", icon: Icon.settings },
] as const;

interface AppShellProps {
  children: ReactNode;
  dbConfigured: boolean;
  apifyConfigured: boolean;
  moltsetsConfigured: boolean;
  tregConfigured: boolean;
}

function isActive(pathname: string | null, href: string): boolean {
  if (!pathname) return false;
  return pathname === href || (href !== "/overview" && pathname.startsWith(`${href}/`));
}

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link href="/overview" className="flex items-center gap-2.5 rounded-lg focus-visible:outline-none">
      <span className="brand-mark inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] text-white">
        <Icon.bolt size={17} />
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5">
          <span className="text-[15px] font-semibold tracking-tight text-ink">Pyro</span>
          <span className="rounded border border-brand-border bg-brand-subtle px-1 py-px text-[9px] font-semibold uppercase tracking-wider text-brand">
            v1
          </span>
        </span>
        {!compact && <span className="block text-[11px] leading-4 text-ink-muted">PyrexxAI Lead Engine</span>}
      </span>
    </Link>
  );
}

function NavLinks({ pathname, onNavigate }: { pathname: string | null; onNavigate?: () => void }) {
  return (
    <nav className="space-y-0.5" aria-label="Primary">
      {navItems.map((item) => {
        const active = isActive(pathname, item.href);
        const ItemIcon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={`group flex items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[13px] transition-colors duration-150 ${
              active
                ? "bg-brand-subtle font-semibold text-brand"
                : "font-medium text-ink-secondary hover:bg-[var(--surface-3)] hover:text-ink"
            }`}
          >
            <ItemIcon size={17} className={active ? "text-brand" : "text-ink-muted group-hover:text-ink-secondary"} />
            <span>{item.label}</span>
            {active && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-brand" />}
          </Link>
        );
      })}
    </nav>
  );
}

function ProviderStatus({
  dbConfigured,
  apifyConfigured,
  moltsetsConfigured,
  tregConfigured,
}: {
  dbConfigured: boolean;
  apifyConfigured: boolean;
  moltsetsConfigured: boolean;
  tregConfigured: boolean;
}) {
  const rows = [
    { label: "Neon Postgres", ok: dbConfigured },
    { label: "Apify", ok: apifyConfigured },
    { label: "MoltSets", ok: moltsetsConfigured },
    { label: "Treg.to", ok: tregConfigured },
  ];
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3">
      <div className="eyebrow mb-2">Connections</div>
      <div className="space-y-1.5">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center justify-between text-[11px]">
            <span className="text-ink-secondary">{row.label}</span>
            <span className={`flex items-center gap-1.5 font-medium ${row.ok ? "text-brand" : "text-ink-muted"}`}>
              <span
                className={`h-1.5 w-1.5 rounded-full ${row.ok ? "bg-brand" : "bg-[var(--border-strong)]"}`}
              />
              {row.ok ? "Active" : "Not set"}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function AppShell({ children, dbConfigured, apifyConfigured, moltsetsConfigured, tregConfigured }: AppShellProps) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileOpen]);

  return (
    <div className="flex min-h-screen w-full bg-[var(--bg)]">
      <aside className="sticky top-0 z-30 hidden h-screen w-[248px] shrink-0 flex-col justify-between border-r border-[var(--border)] bg-surface p-4 md:flex">
        <div className="space-y-5">
          <div className="px-1 pt-1">
            <Brand />
          </div>
          <NavLinks pathname={pathname} />
        </div>
        <ProviderStatus
          dbConfigured={dbConfigured}
          apifyConfigured={apifyConfigured}
          moltsetsConfigured={moltsetsConfigured}
          tregConfigured={tregConfigured}
        />
      </aside>

      <div className="flex min-h-screen min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-[var(--border)] bg-surface/90 px-4 backdrop-blur-md md:hidden">
          <Brand compact />
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="btn btn-ghost btn-icon"
            aria-label="Open navigation"
            aria-expanded={mobileOpen}
          >
            <Icon.menu size={19} />
          </button>
        </header>

        <StatusBanner dbConfigured={dbConfigured} />

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
          <div key={pathname || "page"} className="page-enter">
            {children}
          </div>
        </main>
      </div>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <div
            className="drawer-backdrop absolute inset-0 bg-black/35 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="drawer-panel absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col justify-between border-r border-[var(--border)] bg-surface p-4 shadow-[var(--shadow-lg)]">
            <div className="space-y-5">
              <div className="flex items-center justify-between px-1 pt-1">
                <Brand />
                <button
                  type="button"
                  onClick={() => setMobileOpen(false)}
                  className="btn btn-ghost btn-icon btn-sm"
                  aria-label="Close navigation"
                >
                  <Icon.x size={17} />
                </button>
              </div>
              <NavLinks pathname={pathname} onNavigate={() => setMobileOpen(false)} />
            </div>
            <ProviderStatus
              dbConfigured={dbConfigured}
              apifyConfigured={apifyConfigured}
              moltsetsConfigured={moltsetsConfigured}
              tregConfigured={tregConfigured}
            />
          </aside>
        </div>
      )}
    </div>
  );
}
