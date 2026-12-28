-- Auditable export dispatch + outcome feedback loop. Idempotent.

ALTER TABLE exports ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
ALTER TABLE exports ADD COLUMN IF NOT EXISTS error TEXT;
ALTER TABLE exports ADD COLUMN IF NOT EXISTS item_count INT NOT NULL DEFAULT 0;
ALTER TABLE exports ADD COLUMN IF NOT EXISTS actor TEXT NOT NULL DEFAULT 'operator';
CREATE INDEX IF NOT EXISTS idx_exports_created ON exports(created_at DESC);

ALTER TABLE leads ADD COLUMN IF NOT EXISTS exported_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_leads_status_score ON leads(status, score DESC);

CREATE TABLE IF NOT EXISTS lead_outcomes (
  id BIGSERIAL PRIMARY KEY,
  lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('contacted', 'replied', 'meeting_booked', 'meeting_held', 'won', 'lost')),
  source TEXT NOT NULL DEFAULT 'manual',
  notes TEXT,
  value_usd DOUBLE PRECISION CHECK (value_usd IS NULL OR value_usd >= 0),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_lead_outcomes_lead ON lead_outcomes(lead_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_lead_outcomes_stage ON lead_outcomes(stage, occurred_at DESC);
