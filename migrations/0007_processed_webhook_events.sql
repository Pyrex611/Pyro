-- Idempotency ledger for inbound webhooks (Midas outcome loop). Idempotent.

CREATE TABLE IF NOT EXISTS processed_webhook_events (
  id BIGSERIAL PRIMARY KEY,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event TEXT,
  payload JSONB NOT NULL DEFAULT '{}',
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, event_id)
);

CREATE INDEX IF NOT EXISTS idx_processed_webhook_events_provider
  ON processed_webhook_events(provider, processed_at DESC);
