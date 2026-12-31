-- Data hygiene: remove an off-domain email that was promoted before strict
-- domain-match enforcement (Merion Village Dental -> hvesha@digitaldesignsdl.com).

-- Drop the duplicate personnel row created from the email-find result; the
-- richer people-search row (Chief Clinical Officer) remains.
DELETE FROM personnel p
USING leads l
WHERE p.company_id = l.id
  AND lower(l.name) = 'merion village dental'
  AND lower(p.full_name) = 'harvey vesha'
  AND lower(coalesce(p.direct_email, '')) = 'hvesha@digitaldesignsdl.com'
  AND p.title = 'Decision Maker';

-- Clear any remaining personnel addresses matching the bad value.
UPDATE personnel
SET direct_email = NULL,
    email_risk_score = NULL,
    updated_at = NOW()
WHERE lower(coalesce(direct_email, '')) = 'hvesha@digitaldesignsdl.com';

-- Clear the bad email from the lead and restore the verified staff title.
UPDATE leads
SET email = NULL,
    decision_maker = jsonb_set(
      jsonb_set(
        jsonb_set(decision_maker, '{email}', 'null'::jsonb),
        '{confidence}', '"MEDIUM"'::jsonb
      ),
      '{title}', '"Chief Clinical Officer"'::jsonb
    ),
    signals = COALESCE((
      SELECT jsonb_agg(s)
      FROM jsonb_array_elements(signals) AS s
      WHERE NOT (
        lower(coalesce(s->>'value', '')) = 'hvesha@digitaldesignsdl.com'
        OR s->>'type' IN ('email_verdict', 'email_domain_match', 'verified_email', 'unverified_email', 'off_domain_email_rejected')
      )
    ), '[]'::jsonb),
    custom_fields = CASE
      WHEN custom_fields ? 'output'
        THEN jsonb_set(custom_fields, '{output,email}', 'null'::jsonb)
      ELSE custom_fields
    END,
    updated_at = NOW()
WHERE lower(name) = 'merion village dental'
  AND (
    lower(coalesce(email, '')) = 'hvesha@digitaldesignsdl.com'
    OR lower(coalesce(decision_maker->>'email', '')) = 'hvesha@digitaldesignsdl.com'
  );

-- Remove the misleading provenance sighting from the rejected email-find step.
DELETE FROM lead_sources ls
USING leads l
WHERE ls.lead_id = l.id
  AND lower(l.name) = 'merion village dental'
  AND ls.source_id = 'treg:email-find';
