# Setup & Deployment

Follow these steps for a fresh checkout. Commands work in Windows CMD/PowerShell or a Unix
shell unless noted.

## 1. Prerequisites

- Node.js 20+ and npm
- A PostgreSQL database (Neon serverless Postgres is the supported target)
- Optional provider keys: Apify (`APIFY_TOKEN`), MoltSets (`MOLTSETS_API_KEY`), Treg (`TREG_TOKEN`)
- Optional export endpoints: Midas or CRM webhook/API URLs

## 2. Install

```bash
npm install
```

## 3. Configure environment

Copy the template and fill in values:

```bash
cp .env.example apps/web/.env.local
```

Minimum for the app to persist data:

```env
DATABASE_URL=postgresql://USER:PASSWORD@HOST/DATABASE?sslmode=require
```

Provider and integration variables (all optional depending on which features you use):

```env
APIFY_TOKEN=
MOLTSETS_API_KEY=
TREG_TOKEN=
CRON_SECRET=
PYRO_WEBHOOK_SECRET=
PYRO_PUBLIC_URL=
BUDGET_CAPS={}
APIFY_MAX_CHARGE_USD_PER_RUN=
MOLTSETS_MAX_CONCURRENCY=
MIDAS_EXPORT_URL=
MIDAS_EXPORT_TOKEN=
CRM_EXPORT_URL=
CRM_EXPORT_TOKEN=
GMAPS_SERVICE_URL=
GMAPS_SERVICE_TOKEN=
```

Notes:

- `BUDGET_CAPS` left empty means spend is tracked but unlimited. Set JSON caps only when
  you want enforcement, e.g. `{"apify.items":5000,"moltsets.records":500}`.
- `PYRO_PUBLIC_URL` must be a public HTTPS origin for Apify to call back into workflows.
  Localhost skips webhook registration; workflows still advance from the workflow screen.
- Secrets belong in `apps/web/.env.local` locally and in Vercel project settings in
  production. Never commit them.

## 4. Run migrations

```bash
npm run migrate
```

The runner applies `migrations/*.sql` in order, records applied files in
`schema_migrations`, and is safe to re-run.

Tables created across migrations:

- `runs`, `raw_records`, `leads`, `lead_sources`, `suppression`, `exports`, `audit_log`
- `personnel`, `source_field_mappings`, `pipeline_stages`, `budget_ledger`
- `workflow_runs`, `workflow_steps`
- `lead_outcomes` and export audit columns (0004)

## 5. Run locally

```bash
npm run dev
```

Open http://localhost:3000. Check `/settings` to confirm the database and provider
connections show the expected status. `/overview` shows pipeline metrics and recent runs.

Validation commands:

```bash
npm test
npm run typecheck
npm run build
```

## 6. Smoke test the pipeline

1. Open **Sources** → **NPPES Medical Registry**, run a small search (e.g. Columbus, OH,
   Dental Clinic/Center, limit 10). Free, no provider key required.
2. Open **Runs** → the new run to inspect ingested leads and provenance counts.
3. Open **Leads** to search, score, and enrich a practice (enrichment needs `MOLTSETS_API_KEY`
   and/or `APIFY_TOKEN`).
4. Open **Workflows** to launch an end-to-end template.

## 7. Webhooks for durable workflows

1. Deploy the app to a public HTTPS URL (e.g. Vercel) or expose it via a tunnel.
2. Set `PYRO_PUBLIC_URL=https://your-deployment` and a long random `PYRO_WEBHOOK_SECRET`.
3. Workflow Apify steps register ad-hoc webhooks for SUCCEEDED/FAILED/ABORTED/TIMED_OUT.
4. Verify by launching **Clinic Research & Enrichment** and watching `/workflows/[id]`
   advance without keeping the page open.

Without webhooks, workflows remain durable: opening the workflow screen (or POSTing to
`/api/workflows/runs/[id]/advance`) continues waiting steps.

## 8. Enable exports and outcomes

- Set `MIDAS_EXPORT_URL` (+ optional `MIDAS_EXPORT_TOKEN`) to enable "Send to Midas" from the
  Leads screen and `POST /api/exports`. Without it, export requests fail closed.
- Set `CRM_EXPORT_URL` (+ optional `CRM_EXPORT_TOKEN`) for a generic CRM endpoint.
- CSV export works without any endpoint configuration.
- Outcomes are posted to `POST /api/outcomes` with `{ leadId, stage, notes?, valueUsd? }`;
  stages: `contacted`, `replied`, `meeting_booked`, `meeting_held`, `won`, `lost`.

## 9. Production deployment (Vercel)

1. Import the repository into Vercel.
2. Add the environment variables from Section 3 to the project.
3. Ensure the build command runs the web workspace build (`npm run build`) and output is
   `apps/web/.next` (Vercel may need root directory `apps/web` or the repository build
   script; this repo's root `npm run build` builds `apps/web`).
4. Run `npm run migrate` against the production database before first use (locally with the
   production `DATABASE_URL`, or via a one-off job).
5. Verify `/settings` and `/overview`.

## 10. Legacy scraper (optional)

`packages/sources/gmaps` and `scripts/mock-scraper.mjs` remain for the optional self-hosted
Google Maps shell. It is only active when `GMAPS_SERVICE_URL` is configured. Before exposing
that scraper publicly, complete the checklist in `docs/PHASE0.md` (key rotation, quota caps,
invoker lock-down).

## 11. Troubleshooting

- **`DATABASE_URL is missing`**: create `apps/web/.env.local` (not just `.env.example`).
- **Migrations fail on an old database**: inspect the failing numbered file; migrations are
  idempotent, so fix the cause and re-run `npm run migrate`.
- **429 / concurrency errors from MoltSets**: lower `MOLTSETS_MAX_CONCURRENCY` (default 3);
  the client already honors `Retry-After` and retries transient limits.
- **Workflow stuck in waiting**: confirm `PYRO_WEBHOOK_SECRET` and `PYRO_PUBLIC_URL` are set,
  or open the workflow screen / call the advance endpoint to continue, then check the Apify
  console link on the step.
- **Export returns 502/503**: configure the target endpoint/token or use CSV export.
