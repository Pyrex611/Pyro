export const dynamic = "force-dynamic";

import {
  config,
  isNeonConfigured,
  isApifyConfigured,
  isMoltsetsConfigured,
} from "@/lib/config";
import { getDbPool } from "@/lib/db";
import { getBudgetCaps } from "@/lib/budget";
import { getMoltsetsAccountUsage, getMoltsetsBilling } from "@/lib/providers/moltsets";
import { Icon } from "@/components/icons";
import { PageHeader } from "@/components/ui";

function StatusPill({ ok, okLabel, missingLabel }: { ok: boolean; okLabel: string; missingLabel: string }) {
  return (
    <span className={`badge ${ok ? "badge-success" : "badge-neutral"}`}>
      <span className="badge-dot" />
      {ok ? okLabel : missingLabel}
    </span>
  );
}

export default async function SettingsPage() {
  let dbStatus = "Disconnected";
  if (isNeonConfigured()) {
    try {
      const pool = getDbPool();
      await pool.query("SELECT 1");
      dbStatus = "Connected";
    } catch (e: any) {
      dbStatus = `Connection error: ${e.message}`;
    }
  }
  const dbOk = dbStatus === "Connected";
  const apifyOk = isApifyConfigured();
  const moltsetsOk = isMoltsetsConfigured();

  let caps: Record<string, number> = {};
  let capsError: string | null = null;
  try {
    caps = getBudgetCaps();
  } catch (err: any) {
    capsError = err.message;
  }
  const capEntries = Object.entries(caps);

  let moltsetsTelemetry: any = null;
  let moltsetsBilling: any = null;
  if (moltsetsOk) {
    [moltsetsTelemetry, moltsetsBilling] = await Promise.all([
      getMoltsetsAccountUsage(),
      getMoltsetsBilling(),
    ]);
  }

  const runtimeChecks = [
    {
      label: "Webhook secret",
      description: "PYRO_WEBHOOK_SECRET authenticates Apify callbacks",
      ok: Boolean(config.webhookSecret),
    },
    {
      label: "Public URL",
      description: "PYRO_PUBLIC_URL registers completion webhooks with Apify",
      ok: Boolean(config.publicUrl),
    },
    {
      label: "Midas export",
      description: "MIDAS_EXPORT_URL enables direct lead dispatch",
      ok: Boolean(config.midasExportUrl),
    },
    {
      label: "CRM export",
      description: "CRM_EXPORT_URL enables generic CRM dispatch",
      ok: Boolean(config.crmExportUrl),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Environment configuration, provider connections, and budget guard rails. Secrets are never displayed."
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="card space-y-4">
          <div className="flex items-center gap-2">
            <Icon.database size={16} className="text-brand" />
            <h2 className="section-title">Database</h2>
          </div>
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3">
            <div>
              <div className="text-[13px] font-medium text-ink">Neon Serverless Postgres</div>
              <div className="mt-0.5 text-[11px] text-ink-muted">
                {dbOk ? "Connection healthy" : isNeonConfigured() ? dbStatus : "DATABASE_URL is not set"}
              </div>
            </div>
            <StatusPill ok={dbOk} okLabel="Connected" missingLabel="Disconnected" />
          </div>
        </section>

        <section className="card space-y-4">
          <div className="flex items-center gap-2">
            <Icon.settings size={16} className="text-brand" />
            <h2 className="section-title">Runtime guard rails</h2>
          </div>
          <div className="divide-y divide-[var(--border)]">
            {runtimeChecks.map((check) => (
              <div key={check.label} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                <div>
                  <div className="text-[13px] font-medium text-ink">{check.label}</div>
                  <div className="mt-0.5 text-[11px] text-ink-muted">{check.description}</div>
                </div>
                <StatusPill ok={check.ok} okLabel="Configured" missingLabel="Not set" />
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className="card space-y-4">
        <div className="flex items-center gap-2">
          <Icon.plug size={16} className="text-brand" />
          <h2 className="section-title">Provider integrations</h2>
        </div>
        <div className="divide-y divide-[var(--border)]">
          <div className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0">
            <div>
              <div className="text-[13px] font-medium text-ink">Apify Scraping Hub</div>
              <div className="mt-0.5 text-[11px] text-ink-muted">
                Actors for Google Maps, website crawls, SERP leads, ads, and jobs
              </div>
            </div>
            <StatusPill ok={apifyOk} okLabel="APIFY_TOKEN active" missingLabel="Missing APIFY_TOKEN" />
          </div>

          <div className="space-y-3 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[13px] font-medium text-ink">MoltSets Contact API</div>
                <div className="mt-0.5 text-[11px] text-ink-muted">
                  Search, reverse lookups, and contact resolution tools
                </div>
              </div>
              <StatusPill ok={moltsetsOk} okLabel="MOLTSETS_API_KEY active" missingLabel="Missing MOLTSETS_API_KEY" />
            </div>

            {moltsetsTelemetry?.active && (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3 text-xs text-ink-secondary">
                <div className="mb-1 font-medium text-ink">Account telemetry</div>
                <div className="flex flex-wrap gap-x-6 gap-y-1">
                  {moltsetsTelemetry.tokensRemaining != null && (
                    <span>
                      Tokens remaining: <b className="text-ink">{moltsetsTelemetry.tokensRemaining}</b>
                    </span>
                  )}
                  {moltsetsTelemetry.fairUse && (
                    <span>
                      Fair-use 5h records:{" "}
                      <b className="text-ink">
                        {moltsetsTelemetry.fairUse.records_remaining_5h ?? "Unlimited"}
                      </b>
                    </span>
                  )}
                </div>
              </div>
            )}

            {moltsetsBilling?.active && moltsetsBilling.billing && (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3 text-xs text-ink-secondary">
                <div className="mb-1 font-medium text-ink">Billing</div>
                <div className="flex flex-wrap gap-x-6 gap-y-1">
                  <span>
                    Plan: <b className="text-ink">{moltsetsBilling.billing.plan ?? moltsetsBilling.billing.plan_name ?? "—"}</b>
                  </span>
                  <span>
                    Status:{" "}
                    <b className="text-ink">
                      {moltsetsBilling.billing.subscription_status ?? moltsetsBilling.billing.status ?? "—"}
                    </b>
                  </span>
                  {(moltsetsBilling.billing.credits_remaining ?? moltsetsBilling.billing.credit_balance) != null && (
                    <span>
                      Credits:{" "}
                      <b className="text-ink">
                        {moltsetsBilling.billing.credits_remaining ?? moltsetsBilling.billing.credit_balance}
                      </b>
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="card space-y-3">
        <div className="flex items-center gap-2">
          <Icon.shield size={16} className="text-brand" />
          <h2 className="section-title">Budget caps</h2>
        </div>
        {capsError ? (
          <div className="notice notice-danger">
            <Icon.alert size={16} className="mt-0.5 shrink-0" />
            <span>{capsError}</span>
          </div>
        ) : capEntries.length === 0 ? (
          <p className="text-xs leading-5 text-ink-muted">
            No caps configured. Spend is tracked in the ledger without limits. Set <code className="rounded bg-[var(--surface-3)] px-1 py-0.5 font-mono text-[11px]">BUDGET_CAPS</code>{" "}
            (for example <code className="rounded bg-[var(--surface-3)] px-1 py-0.5 font-mono text-[11px]">{'{"apify.items":5000,"moltsets.records":500}'}</code>) to enforce limits.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {capEntries.map(([unit, cap]) => (
              <div
                key={unit}
                className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5"
              >
                <span className="font-mono text-xs text-ink-secondary">{unit}</span>
                <span className="text-[13px] font-semibold text-ink">{cap}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
