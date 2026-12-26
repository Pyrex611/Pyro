-- Canonical schema sync. Idempotent so it can run on existing and fresh databases.

-- Field mappings + auto-discovered custom fields
ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS custom_fields JSONB NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS idx_leads_custom_fields ON leads USING gin (custom_fields);

-- Run attribution for provenance
ALTER TABLE lead_sources
  ADD COLUMN IF NOT EXISTS run_id UUID REFERENCES runs(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_lead_sources_run ON lead_sources(run_id);

ALTER TABLE runs
  ADD COLUMN IF NOT EXISTS result_meta JSONB NOT NULL DEFAULT '{}';

-- Contacts resolved per practice (FK targets leads, which are the practice record)
CREATE TABLE IF NOT EXISTS personnel (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  first_name TEXT,
  last_name TEXT,
  title TEXT,
  seniority TEXT,
  direct_email TEXT,
  email_risk_score TEXT,
  direct_phone TEXT,
  linkedin_url TEXT,
  is_primary_decision_maker BOOLEAN NOT NULL DEFAULT FALSE,
  signals JSONB NOT NULL DEFAULT '[]',
  dedupe_key TEXT NOT NULL UNIQUE,
  run_id UUID REFERENCES runs(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE personnel ADD COLUMN IF NOT EXISTS first_name TEXT;
ALTER TABLE personnel ADD COLUMN IF NOT EXISTS last_name TEXT;
ALTER TABLE personnel ADD COLUMN IF NOT EXISTS seniority TEXT;
ALTER TABLE personnel ADD COLUMN IF NOT EXISTS linkedin_url TEXT;
ALTER TABLE personnel ADD COLUMN IF NOT EXISTS signals JSONB NOT NULL DEFAULT '[]';
ALTER TABLE personnel ADD COLUMN IF NOT EXISTS run_id UUID REFERENCES runs(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_personnel_company ON personnel(company_id);
CREATE INDEX IF NOT EXISTS idx_personnel_email ON personnel(direct_email) WHERE direct_email IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_personnel_run ON personnel(run_id);

CREATE TABLE IF NOT EXISTS source_field_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id TEXT NOT NULL UNIQUE,
  mappings JSONB NOT NULL DEFAULT '{}',
  custom_definitions JSONB NOT NULL DEFAULT '[]',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pipeline_stages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target_provider TEXT NOT NULL,
  target_tool TEXT NOT NULL,
  payload JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pipeline_stages_expiry ON pipeline_stages(expires_at);

-- Paid provider spend ledger (units are declared per tool in apps/web/lib/tool-catalog.ts)
CREATE TABLE IF NOT EXISTS budget_ledger (
  id BIGSERIAL PRIMARY KEY,
  unit TEXT NOT NULL,
  amount DOUBLE PRECISION NOT NULL CHECK (amount > 0),
  provider_id TEXT,
  tool_id TEXT,
  run_id UUID REFERENCES runs(id) ON DELETE SET NULL,
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_budget_ledger_unit_created ON budget_ledger(unit, created_at DESC);

-- Suppression API conflicts on (kind, value); the original constraint only covered value.
ALTER TABLE suppression DROP CONSTRAINT IF EXISTS suppression_value_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_suppression_kind_value ON suppression(kind, value);
