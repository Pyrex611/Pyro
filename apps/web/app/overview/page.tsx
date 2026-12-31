export const dynamic = "force-dynamic";

import Link from "next/link";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { formatNumber, relativeTime } from "@/lib/format";
import { summarizeOutcomes, type OutcomeSummary } from "@/lib/outcomes";
import { Icon } from "@/components/icons";
import { EmptyState, PageHeader, StatCard } from "@/components/ui";
import { StatusBadge } from "@/components/badge";

interface RecentRun {
  id: string;
  source_id: string;
  status: string;
  records_deduped: number;
  created_at: string;
}

interface RecentWorkflow {
  id: string;
  workflow_name: string;
  status: string;
  steps_done?: number;
  step_count?: number;
  created_at: string;
}

interface SpendDay {
  day: string;
  usd: number;
}

interface SourceQuality {
  source: string;
  leads: number;
  qualified: number;
}

const FUNNEL_STAGES = ["contacted", "replied", "meeting_booked", "meeting_held", "won", "lost"] as const;

export default async function OverviewPage() {
  let totalLeads = 0;
  let qualifiedLeads = 0;
  let activeRuns = 0;
  let activeWorkflows = 0;
  let totalSpendUsd = 0;
  let spendTrend: SpendDay[] = [];
  let sourceQuality: SourceQuality[] = [];
  let recentRuns: RecentRun[] = [];
  let recentWorkflows: RecentWorkflow[] = [];
  let outcomeSummary: OutcomeSummary | null = null;
  let dbError: string | null = null;

  if (isNeonConfigured()) {
    try {
      const pool = getDbPool();
      const [leadRes, qualRes, runRes, spendRes, recentRunsRes, trendRes, qualityRes] = await Promise.all([
        pool.query(`SELECT COUNT(*)::int AS count FROM leads`),
        pool.query(`SELECT COUNT(*)::int AS count FROM leads WHERE score >= 75`),
        pool.query(`SELECT COUNT(*)::int AS count FROM runs WHERE status IN ('queued', 'running')`),
        pool
          .query(
            `SELECT COALESCE(SUM(COALESCE((spend->>'apifyUsd')::numeric, 0) + COALESCE((spend->>'tregUsd')::numeric, 0)), 0)::double precision AS usd FROM runs`
          )
          .catch(() => ({ rows: [{ usd: 0 }] })),
        pool.query(
          `SELECT id, source_id, status, records_deduped, created_at FROM runs ORDER BY created_at DESC LIMIT 5`
        ),
        pool
          .query(
            `SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
                    COALESCE(SUM(COALESCE((r.spend->>'apifyUsd')::numeric, 0) + COALESCE((r.spend->>'tregUsd')::numeric, 0)), 0)::double precision AS usd
             FROM generate_series(CURRENT_DATE - INTERVAL '6 days', CURRENT_DATE, '1 day') d(day)
             LEFT JOIN runs r ON r.created_at >= d.day AND r.created_at < d.day + INTERVAL '1 day'
             GROUP BY d.day ORDER BY d.day ASC`
          )
          .catch(() => ({ rows: [] })),
        pool
          .query(
            `SELECT split_part(ls.source_id, ':', 1) AS source,
                    COUNT(DISTINCT l.id)::int AS leads,
                    COUNT(DISTINCT l.id) FILTER (WHERE l.score >= 75)::int AS qualified
             FROM lead_sources ls
             JOIN leads l ON l.id = ls.lead_id
             GROUP BY 1 ORDER BY leads DESC LIMIT 8`
          )
          .catch(() => ({ rows: [] })),
      ]);
      totalLeads = Number(leadRes.rows[0]?.count ?? 0);
      qualifiedLeads = Number(qualRes.rows[0]?.count ?? 0);
      activeRuns = Number(runRes.rows[0]?.count ?? 0);
      totalSpendUsd = Number(spendRes.rows[0]?.usd ?? 0);
      spendTrend = trendRes.rows.map((row: any) => ({ day: String(row.day), usd: Number(row.usd ?? 0) }));
      sourceQuality = qualityRes.rows.map((row: any) => ({
        source: String(row.source || "unknown"),
        leads: Number(row.leads ?? 0),
        qualified: Number(row.qualified ?? 0),
      }));
      recentRuns = recentRunsRes.rows as RecentRun[];
    } catch (err: any) {
      dbError = err?.message ?? "Database query failed";
    }

    try {
      const pool = getDbPool();
      const wfRes = await pool.query(
        `SELECT COUNT(*)::int AS count FROM workflow_runs WHERE status IN ('queued', 'running', 'waiting')`
      );
      activeWorkflows = Number(wfRes.rows[0]?.count ?? 0);
      const recentWf = await pool.query(
        `SELECT wr.id, wr.workflow_name, wr.status, wr.created_at,
           (SELECT COUNT(*)::int FROM workflow_steps ws WHERE ws.workflow_run_id = wr.id) AS step_count,
           (SELECT COUNT(*)::int FROM workflow_steps ws WHERE ws.workflow_run_id = wr.id AND ws.status IN ('succeeded', 'skipped')) AS steps_done
         FROM workflow_runs wr ORDER BY wr.created_at DESC LIMIT 4`
      );
      recentWorkflows = recentWf.rows as RecentWorkflow[];
    } catch {
      // Older databases may not have the workflow tables migrated yet.
    }

    try {
      const pool = getDbPool();
      const outcomeRes = await pool.query(
        `SELECT DISTINCT ON (lead_id) lead_id, stage, value_usd
         FROM lead_outcomes ORDER BY lead_id, occurred_at DESC, id DESC`
      );
      outcomeSummary = summarizeOutcomes(outcomeRes.rows);
    } catch {
      // lead_outcomes ships in migration 0004.
    }
  }

  const qualifiedPct = totalLeads > 0 ? Math.round((qualifiedLeads / totalLeads) * 100) : 0;
  const costPerQualified = qualifiedLeads > 0 ? totalSpendUsd / qualifiedLeads : 0;
  const spendMax = Math.max(...spendTrend.map((day) => day.usd), 0.01);
  const sourceMax = Math.max(...sourceQuality.map((row) => row.leads), 1);
  const funnelMax = Math.max(1, ...FUNNEL_STAGES.map((stage) => outcomeSummary?.byStage?.[stage] ?? 0));

  const quickActions = [
    {
      href: "/workflows",
      label: "Run a workflow",
      description: "End-to-end NPPES → Apify → MoltSets pipeline",
      icon: <Icon.workflow size={17} />,
    },
    {
      href: "/sources",
      label: "Launch a source",
      description: "Query one provider directly with cost controls",
      icon: <Icon.layers size={17} />,
    },
    {
      href: "/leads",
      label: "Explore leads",
      description: "Review scores, evidence, and enrich contacts",
      icon: <Icon.target size={17} />,
    },
    {
      href: "/suppression",
      label: "Compliance list",
      description: "Blocked emails, domains, and phone numbers",
      icon: <Icon.shield size={17} />,
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Overview"
        description="Pipeline health across discovery, enrichment, and delivery."
        actions={
          <Link href="/workflows" className="btn btn-primary">
            <Icon.play size={14} />
            New workflow run
          </Link>
        }
      />

      {dbError && (
        <div className="notice notice-danger">
          <Icon.alert size={16} className="mt-0.5 shrink-0" />
          <span>Database query failed: {dbError}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Total leads"
          value={formatNumber(totalLeads)}
          hint="Canonical practices & contacts"
          icon={<Icon.target size={17} />}
        />
        <StatCard
          label="Qualified"
          value={formatNumber(qualifiedLeads)}
          hint={`Score ≥ 75 · ${qualifiedPct}% of pipeline`}
          icon={<Icon.sparkles size={17} />}
          tone="accent"
        />
        <StatCard
          label="Active work"
          value={formatNumber(activeRuns + activeWorkflows)}
          hint={`${activeRuns} source run(s) · ${activeWorkflows} workflow(s)`}
          icon={<Icon.activity size={17} />}
          tone="plum"
        />
        <StatCard
          label="Provider spend"
          value={`$${totalSpendUsd.toFixed(2)}`}
          hint={
            qualifiedLeads > 0
              ? `$${costPerQualified.toFixed(2)} per qualified lead`
              : "Apify + Treg spend across runs"
          }
          icon={<Icon.bolt size={17} />}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <section className="lg:col-span-2 card p-0 overflow-hidden">
          <div className="card-header">
            <div className="flex items-center gap-2">
              <Icon.activity size={16} className="text-brand" />
              <h2 className="section-title">Recent runs</h2>
            </div>
            <Link href="/runs" className="text-xs font-medium text-brand hover:underline">
              View all
            </Link>
          </div>
          {recentRuns.length === 0 ? (
            <EmptyState
              icon={<Icon.activity size={18} />}
              title="No runs yet"
              description="Start a workflow or launch a source to populate the pipeline."
              action={
                <Link href="/sources" className="btn btn-primary btn-sm">
                  Open sources
                </Link>
              }
            />
          ) : (
            <ul className="divide-y divide-[var(--border)]">
              {recentRuns.map((run) => (
                <li key={run.id}>
                  <Link
                    href={`/runs/${run.id}`}
                    className="flex items-center justify-between gap-3 px-5 py-3 transition-colors hover:bg-[var(--surface-2)]"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium text-ink">{run.source_id}</div>
                      <div className="mt-0.5 text-[11px] text-ink-muted">
                        {run.records_deduped} canonical lead(s) · {relativeTime(run.created_at)}
                      </div>
                    </div>
                    <StatusBadge status={run.status} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card space-y-3">
          <div className="flex items-center gap-2">
            <Icon.workflow size={16} className="text-plum" />
            <h2 className="section-title">Workflow activity</h2>
          </div>
          {recentWorkflows.length === 0 ? (
            <EmptyState
              icon={<Icon.workflow size={18} />}
              title="No workflow runs"
              description="Predetermined pipelines run discovery, research, and enrichment end to end."
              action={
                <Link href="/workflows" className="btn btn-secondary btn-sm">
                  Choose a template
                </Link>
              }
            />
          ) : (
            <ul className="space-y-2">
              {recentWorkflows.map((wf) => (
                <li key={wf.id}>
                  <Link
                    href={`/workflows/${wf.id}`}
                    className="block rounded-xl border border-[var(--border)] p-3 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13px] font-medium text-ink">{wf.workflow_name}</span>
                      <StatusBadge status={wf.status} />
                    </div>
                    <div className="mt-1 text-[11px] text-ink-muted">
                      {wf.steps_done ?? 0}/{wf.step_count ?? 0} steps · {relativeTime(wf.created_at)}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="card space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Icon.bolt size={16} className="text-brand" />
              <h2 className="section-title">Spend — last 7 days</h2>
            </div>
            <span className="text-[11px] text-ink-muted">${totalSpendUsd.toFixed(2)} total</span>
          </div>
          {spendTrend.length === 0 ? (
            <p className="text-xs text-ink-muted">No spend recorded yet.</p>
          ) : (
            <div className="flex h-32 items-end gap-2">
              {spendTrend.map((day) => (
                <div key={day.day} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                  <div
                    className="w-full rounded-t-md"
                    style={{
                      height: `${Math.max(4, Math.round((day.usd / spendMax) * 96))}px`,
                      backgroundColor: "var(--accent)",
                      opacity: day.usd > 0 ? 0.85 : 0.25,
                    }}
                    title={`${day.day}: $${day.usd.toFixed(4)}`}
                  />
                  <span className="text-[10px] text-ink-muted">{day.day.slice(5)}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="card space-y-3">
          <div className="flex items-center gap-2">
            <Icon.layers size={16} className="text-plum" />
            <h2 className="section-title">Source quality</h2>
          </div>
          {sourceQuality.length === 0 ? (
            <p className="text-xs text-ink-muted">No sourced leads yet.</p>
          ) : (
            <div className="space-y-2.5">
              {sourceQuality.map((row) => {
                const pct = Math.round((row.qualified / Math.max(row.leads, 1)) * 100);
                return (
                  <div key={row.source} className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-mono text-ink-secondary">{row.source}</span>
                      <span className="text-ink-muted">
                        {row.qualified}/{row.leads} qualified · {pct}%
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-3)]">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(2, Math.round((row.leads / sourceMax) * 100))}%`,
                          backgroundColor: "var(--accent-2)",
                        }}
                        title={`${row.source}: ${row.leads} leads, ${row.qualified} qualified`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="card space-y-3">
          <div className="flex items-center gap-2">
            <Icon.bolt size={16} className="text-brand" />
            <h2 className="section-title">Quick actions</h2>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {quickActions.map((action) => (
              <Link
                key={action.href}
                href={action.href}
                className="group flex items-start gap-3 rounded-xl border border-[var(--border)] p-3 transition-all duration-150 hover:border-brand-border hover:bg-brand-subtle/50"
              >
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-3)] text-ink-secondary transition-colors group-hover:bg-surface group-hover:text-brand">
                  {action.icon}
                </span>
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium text-ink">{action.label}</span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-ink-muted">{action.description}</span>
                </span>
              </Link>
            ))}
          </div>
        </section>

        <section className="card space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Icon.target size={16} className="text-plum" />
              <h2 className="section-title">Outcome feedback</h2>
            </div>
            <Link href="/leads" className="text-xs font-medium text-brand hover:underline">
              Lead explorer
            </Link>
          </div>
          {outcomeSummary && outcomeSummary.total > 0 ? (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-xl border border-[var(--border)] p-3">
                  <div className="eyebrow">Reply rate</div>
                  <div className="mt-1 text-xl font-semibold text-ink">{outcomeSummary.replyRate}%</div>
                </div>
                <div className="rounded-xl border border-[var(--border)] p-3">
                  <div className="eyebrow">Meetings</div>
                  <div className="mt-1 text-xl font-semibold text-ink">{outcomeSummary.meetings}</div>
                </div>
                <div className="rounded-xl border border-[var(--border)] p-3">
                  <div className="eyebrow">Won</div>
                  <div className="mt-1 text-xl font-semibold text-plum">{outcomeSummary.won}</div>
                </div>
              </div>
              <div className="space-y-1.5">
                {FUNNEL_STAGES.map((stage) => {
                  const count = outcomeSummary?.byStage?.[stage] ?? 0;
                  return (
                    <div key={stage} className="flex items-center gap-2 text-[11px]">
                      <span className="w-24 shrink-0 capitalize text-ink-muted">{stage.replace(/_/g, " ")}</span>
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-3)]">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${count > 0 ? Math.max(4, Math.round((count / funnelMax) * 100)) : 0}%`,
                            backgroundColor: stage === "won" ? "var(--accent-2)" : "var(--accent)",
                          }}
                        />
                      </div>
                      <span className="w-6 text-right font-medium text-ink-secondary">{count}</span>
                    </div>
                  );
                })}
              </div>
              <div className="text-[11px] text-ink-muted">
                {formatNumber(outcomeSummary.total)} lead(s) with recorded outcomes · $
                {outcomeSummary.pipelineValueUsd.toLocaleString("en-US")} pipeline · $
                {outcomeSummary.wonValueUsd.toLocaleString("en-US")} won
              </div>
            </div>
          ) : (
            <p className="text-xs leading-5 text-ink-muted">
              No outcomes recorded yet. Post events such as contacted, replied, meeting_booked, won, or lost to{" "}
              <code className="rounded bg-[var(--surface-3)] px-1 py-0.5 font-mono text-[11px]">POST /api/outcomes</code>{" "}
              and conversion metrics will appear here.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
