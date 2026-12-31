# Pyro — PyrexxAI Lead Engine

Platform-first healthcare lead acquisition for Midas and PyrexxAI. Pyro discovers clinics
(NPPES, Apify, MoltSets, Treg.to), normalizes and deduplicates them into canonical leads, resolves
decision-makers with field-level provenance, scores commercial fit, and exports auditable
lead batches for outreach.

## Quick start

```bash
npm install
cp .env.example apps/web/.env.local   # fill in DATABASE_URL and provider keys
npm run migrate                       # applies migrations/*.sql in order
npm run dev                           # http://localhost:3000
```

Useful commands:

```bash
npm test             # vitest unit + contract suite
npm run typecheck    # tsc --noEmit
npm run build        # production build (Next.js)
npm run lint         # ESLint (TypeScript + Prettier-compatible config)
npm run migrate      # idempotent ordered SQL migrations
npm run seed         # optional local seed
```

## Layout

| Path | Purpose |
| --- | --- |
| `apps/web` | Next.js 14 dashboard and API routes (App Router) |
| `apps/web/app` | Screens: Overview, Sources, Workflows, Runs, Leads, Suppression, Settings |
| `apps/web/components` | Design system: app shell, icons, modals, badges, notices, tables |
| `apps/web/lib/providers` | NPPES, Apify, MoltSets, and Treg.to clients with guard rails |
| `apps/web/lib/workflows` | Workflow definitions and durable resumable runtime |
| `apps/web/lib/sequences` | End-to-end chained sequences built on the workflow runtime |
| `apps/web/lib` | Budget ledger, exports, outcomes, field mappings, tool catalog |
| `packages/core` | Domain types, dedupe, scoring, `NeonStore` ingestion, provenance, field discovery |
| `packages/sources/gmaps` | Legacy self-hosted Google Maps adapter (optional) |
| `migrations` | Ordered, idempotent PostgreSQL schema migrations |
| `scripts` | Migration runner, seed, and legacy maintenance scripts |
| `docs/PHASE0.md` | Security checklist for the legacy scraper deployment |

## Architecture

```
Workflow / Source UI
        │
        ▼
Workflow runtime (durable step state + PostgreSQL advisory locks, or direct run API)
        │
        ▼
Provider adapters (typed tool catalog — unknown provider/tool fails closed)
  NPPES (federal registry) │ Apify actors │ MoltSets (contacts) │ Treg.to (routed discovery + verified contacts) │ legacy GMaps
        │
        ▼
raw_records (immutable) ──► NeonStore.ingestBatch (single CTE transaction)
        │                         ├─ identity resolution by domain / phone / NPI
        │                         ├─ intra-batch + cross-source dedupe
        │                         ├─ lead_sources provenance (fields_provided, confidence)
        │                         ├─ company-scoped personnel keys
        │                         └─ auto-discovered custom_fields
        ▼
leads (scored 0–100) ──► suppression preflight ──► exports (CSV / Midas / CRM)
        │
        ▼
lead_outcomes (contacted → replied → meetings → won/lost) for feedback reporting
```

### Provider roles

- **NPPES** — identity backbone. NPI-2 organizations carry real clinic names and registered
  officials (stored as unverified contacts); NPI-1 individuals are clinician seeds, never
  invented credentials or clinic names. Handles 200/page pagination up to the CMS 1,200 window
  and flags truncation.
- **Apify** — web discovery and research. Actor runs pass `maxItems` (and optional
  `maxTotalChargeUsd` via `APIFY_MAX_CHARGE_USD_PER_RUN`), use header auth, retryable reads,
  deterministic source refs, and dataset pagination.
- **Treg.to** — pay-per-call tool gateway. Routed tools surface Google Maps places,
  company/people search, profile enrichment, verified work emails, phones, and
  Anymail Finder decision-maker emails through one `TREG_TOKEN`; per-call cost is capped by
  `TREG_ROUTE_MAX_COST_USD` and every call records `treg.calls` in the budget ledger.
- **MoltSets** — contact resolution. Honors `Retry-After` / rate limits with bounded retries,
  terminal errors fail fast, requests are limited by `MOLTSETS_MAX_CONCURRENCY` (default 3).
- **Legacy GMaps** — optional fallback shell; only active when `GMAPS_SERVICE_URL` is set.

### Interface and productivity

- Command palette (`⌘K` / `Ctrl+K`) jumps to pages, leads, runs, and workflows via `/api/search`.
- Leads supports server-side sorting (`score`, `name`, `created_at`, `status`), saved views in
  local storage, a score ring, a field-level provenance timeline, bulk background enrichment, and
  job queueing.
- Run detail surfaces auto-discovered raw fields with one-click promotion into named columns or
  custom fields.
- Workflows can be scheduled, paused, deleted, and duplicated from run detail.
- Appearance: dark theme and compact/comfortable table density via the token layer; Inter is
  self-hosted through `next/font`, with an app icon and Open Graph image matching the brand mark.

### Sequences (chaining)

`/sequences` exposes end-to-end chains defined in `apps/web/lib/sequences/definitions.ts`
and executed by the same durable workflow runtime. A chain links tools across providers and
feeds each step's discoveries forward: discovered clinic domains fan out into decision-maker
searches, discovered people fan out into verified work-email (and optional phone) lookups, and
the summary step renders the resolved contacts as the final output. Shipped chains:

- **Clinic → Verified Decision-Maker Contact** — Treg Maps → Treg people search → Treg verified email → optional phone
- **NPPES Registry → Maps → Verified Contact** — NPPES → Apify Maps → Treg decision makers → Treg verified email → optional phone
- **Company Sourcing → Decision-Maker Verified Email** — Treg company search → Anymail Finder decision-maker email
- **Domains → Decision Makers → Verified Contacts** — paste domains → Treg people search → verified email → optional phone

### Real-time updates

Workflow and run state changes emit PostgreSQL `NOTIFY` events (`pyro_workflow`, `pyro_run`).
Server-Sent Events routes (`/api/workflows/stream`, `/api/workflows/runs/[id]/stream`,
`/api/runs/[id]/stream`) push those events to the UI, replacing 3–5s polling. The Apify webhook
and Apify sync route emit updates on completion, and screens keep a low-frequency polling
fallback for environments where streaming is unavailable.

### Background jobs, schedules, and observability

Long enrichments can be queued as durable jobs (`POST /api/enrich/jobs`, stored in
`background_jobs`) with bounded retries and exponential backoff. `workflow_schedules` stores
interval-based workflow runs. Both are processed by `GET/POST /api/cron/tick`, which also
advances active workflows; `apps/web/vercel.json` schedules the tick every 5 minutes and the
endpoint requires `Authorization: Bearer $CRON_SECRET` when `CRON_SECRET` is set. Settings
shows recent jobs, can trigger a worker pass manually, and renders the audit log. Overview
reports provider spend, cost per qualified lead, a 7-day spend trend, outcome funnel, and
source-quality breakdown.

### Durable workflows

Definitions live in `apps/web/lib/workflows/definitions.ts`; run state lives in
`workflow_runs` / `workflow_steps`. Apify steps register completion webhooks when
`PYRO_PUBLIC_URL` is public HTTPS and `PYRO_WEBHOOK_SECRET` is set; otherwise runs stay
durable and advance while an operator has the workflow screen open or calls the advance API.

### Budgets

Spend is always recorded in `budget_ledger` (per unit: `apify.items`, `moltsets.records`,
`moltsets.phone_tokens`, `treg.calls`, `gmaps.runs`). Units are **unlimited until a cap is set** in
`BUDGET_CAPS`; once set, charges are serialized per unit with advisory locks and rejected
with HTTP 402 when exceeded.

### Exports and outcomes

`POST /api/exports` validates targets (`midas`, `crm`, `csv`), runs suppression preflight
across practice and decision-maker emails, domains, and phones, transitions the export row
`pending → completed/failed`, dispatches real payloads, marks leads `exported`, and writes an
`audit_log` entry. Missing export endpoints fail closed instead of pretending to succeed.

`POST /api/outcomes` records `contacted | replied | meeting_booked | meeting_held | won | lost`
events per lead with optional value; Overview summarizes reply/meeting rates and pipeline value.

## Environment

All variables live in `apps/web/.env.local` for local development and in Vercel project
settings in production. Never commit secrets.

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Neon PostgreSQL connection string |
| `APIFY_TOKEN` | For Apify | Apify API token (sent as Bearer header) |
| `MOLTSETS_API_KEY` | For MoltSets | MoltSets API key |
| `TREG_TOKEN` | For Treg | Treg API token (`X-Treg-Token`) |
| `PYRO_WEBHOOK_SECRET` | For webhooks | Authenticates Apify webhook callbacks |
| `PYRO_PUBLIC_URL` | For webhooks | Public HTTPS base URL used to register Apify webhooks |
| `BUDGET_CAPS` | No | JSON caps per unit; unset = unlimited with spend tracking |
| `APIFY_MAX_CHARGE_USD_PER_RUN` | No | Extra per-run USD ceiling passed to Apify |
| `MOLTSETS_MAX_CONCURRENCY` | No | Max in-flight MoltSets requests (default 3) |
| `TREG_ROUTE_MAX_COST_USD` | No | Per-call Treg ceiling (default 0.05 USD) |
| `CRON_SECRET` | For cron | Bearer secret for `/api/cron/tick` (unset = open locally) |
| `MIDAS_EXPORT_URL` / `MIDAS_EXPORT_TOKEN` | For Midas export | Real lead dispatch endpoint + bearer token |
| `CRM_EXPORT_URL` / `CRM_EXPORT_TOKEN` | For CRM export | Generic CRM dispatch endpoint + token |
| `GMAPS_SERVICE_URL` / `GMAPS_SERVICE_TOKEN` | No | Optional legacy self-hosted scraper |

## API surface

| Method & path | Purpose |
| --- | --- |
| `GET /api/providers` | Configured status for each provider |
| `GET /api/runs`, `POST /api/runs` | List runs / dispatch source tools directly |
| `GET/PATCH/DELETE /api/runs/[id]` | Run detail, cancel flag, delete |
| `POST /api/runs/[id]/sync` | Reconcile an Apify run (polling fallback) |
| `POST /api/runs/[id]/refresh` | Re-parse stored raw records with current mappers |
| `GET /api/runs/[id]/records?format=csv\|jsonl` | Raw record export |
| `GET /api/leads?view=companies\|personnel` | Paginated canonical leads / staff; filters: `search`, `runId`, `companyId` |
| `POST /api/enrich` | Live enrichment for a company or person |
| `POST /api/exports` | Suppression-preflighted export to Midas, CRM, or CSV |
| `GET/POST /api/outcomes` | Outcome feedback per lead |
| `GET/POST /api/suppression` | Compliance list |
| `GET /api/workflows`, `GET/POST /api/workflows/runs` | Templates / launch workflow |
| `GET /api/workflows/runs/[id]`, `POST .../advance` | Workflow state / continue |
| `POST /api/webhooks/apify` | Apify completion webhook ingestion |
| `GET /api/sequences` | List end-to-end sequence templates |
| `GET /api/workflows/stream`, `GET /api/workflows/runs/[id]/stream`, `GET /api/runs/[id]/stream` | SSE streams backed by Postgres NOTIFY |
| `GET/POST /api/enrich/jobs`, `GET /api/enrich/jobs/[id]` | Durable background enrichment jobs |
| `GET/POST /api/schedules`, `PATCH/DELETE /api/schedules/[id]` | Interval workflow schedules |
| `GET/POST /api/cron/tick` | Worker tick: due jobs, schedules, and active workflow advancement |
| `GET /api/audit` | Recent audit log entries |
| `GET /api/search?q=` | Command-palette search across leads, runs, and workflow runs |
| `GET /api/leads/[id]/provenance` | Field-level source sightings and linked runs for a lead |

## CI

`.github/workflows/ci.yml` runs lint, typecheck, tests, and a production build on push/PR, plus
an idempotent migration replay against a throwaway PostgreSQL 16 service.

## Conventions

- Migrations are idempotent and run in filename order (`npm run migrate`, and automatically on
  production Vercel builds); never edit an applied migration — add a new numbered file.
- Unknown provider/tool combinations fail closed via `apps/web/lib/tool-catalog.ts`.
- CSV header (`apps/web/lib/csv.ts`) is a contract; new fields belong in JSON/JSONL/Postgres.
- Every non-trivial change leaves a test (`npm test`) and keeps `npm run typecheck` and
  `npm run build` green.

## Auth note

Authentication is intentionally not integrated yet (explicit product decision for this
phase). Do not expose a deployment publicly without adding authentication/authorization in
front of the dashboard and API routes.

## Deployment checklist

1. Set all required environment variables in Vercel, including `TREG_TOKEN`,
   `TREG_ROUTE_MAX_COST_USD`, and `CRON_SECRET`. Environment changes only apply to new
   deployments — push a commit or click Redeploy after editing variables.
2. Migrations: production Vercel builds run `scripts/vercel-build.mjs`, which applies
   `scripts/migrate.mjs` when `VERCEL_ENV=production` and `DATABASE_URL` is available, then
   builds `apps/web`. Migration `0005` adds `background_jobs` and `workflow_schedules`.
   You can still run `npm run migrate` manually against any database; it is idempotent.
3. Set `PYRO_PUBLIC_URL` + `PYRO_WEBHOOK_SECRET` for durable Apify workflow callbacks.
4. Set export endpoints/tokens to enable real dispatch.
5. Confirm the cron job `/api/cron/tick` is registered in Vercel (from `apps/web/vercel.json`,
   every 5 minutes) so background jobs, schedules, and waiting workflows advance without an
   open dashboard. If the Vercel plan rejects sub-daily cron, relax the expression there and
   use the Settings → "Run workers now" button or an external scheduler instead.
6. Verify `/overview` and `/settings` show connected providers, `Treg.to` as active, and
   accurate budget/job/audit state; `GET /api/health` should report `healthy`.
7. Complete `docs/PHASE0.md` items for the legacy scraper/key rotation.
