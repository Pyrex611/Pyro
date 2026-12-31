import pg from "pg";
const { Pool } = pg;
import { generateDedupeKey } from "./dedupe";
import { calculateLeadScore } from "./scoring";
import { normalizeDomain, normalizePhone } from "./normalize";
import { extractAutoCustomFields, mergeDiscoveredDefinitions, type CustomFieldDefinition } from "./field-discovery";
import { collectProvidedFields, sourceConfidenceTier } from "./provenance";
import type { LeadCandidate, RawRecord } from "./types";

export class NeonStore {
  private pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, ssl: { rejectUnauthorized: false } });
  }

  async createRun(sourceId: string, input: unknown): Promise<string> {
    const res = await this.pool.query(
      `INSERT INTO runs (source_id, input, status, created_at)
       VALUES ($1, $2, 'queued', NOW()) RETURNING id`,
      [sourceId, JSON.stringify(input)]
    );
    return res.rows[0].id;
  }

  async updateRunStatus(
    runId: string,
    patch: {
      status?: "queued" | "running" | "normalizing" | "deduping" | "succeeded" | "failed" | "canceled";
      recordsRaw?: number;
      recordsDeduped?: number;
      error?: string | null;
    }
  ): Promise<void> {
    const sets: string[] = [];
    const vals: unknown[] = [runId];
    let i = 2;

    if (patch.status) {
      sets.push(`status = $${i++}`);
      vals.push(patch.status);
      if (patch.status === "running") sets.push(`started_at = NOW()`);
      if (patch.status === "succeeded" || patch.status === "failed" || patch.status === "canceled") {
        sets.push(`finished_at = NOW()`);
      }
    }
    if (patch.recordsRaw !== undefined) {
      sets.push(`records_raw = $${i++}`);
      vals.push(patch.recordsRaw);
    }
    if (patch.recordsDeduped !== undefined) {
      sets.push(`records_deduped = $${i++}`);
      vals.push(patch.recordsDeduped);
    }
    if (patch.error !== undefined) {
      sets.push(`error = $${i++}`);
      vals.push(patch.error);
    }
    sets.push(`heartbeat_at = NOW()`);

    await this.pool.query(`UPDATE runs SET ${sets.join(", ")} WHERE id = $1`, vals);
  }

  /**
   * SET-BASED BULK INGESTION CTE (Atomic Single-Trip with Intra-Batch + Cross-Source Deduplication)
   * Resolves records to existing canonical leads by any strong identifier (domain, phone, NPI),
   * not only by the record's preferred dedupe key, so NPPES + Apify + MoltSets sightings merge.
   */
  async ingestBatch(
    runId: string,
    sourceId: string,
    candidates: { raw: RawRecord; candidate: LeadCandidate }[]
  ): Promise<number> {
    if (!candidates.length) return 0;
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      // 1. Fetch dynamic source field mappings
      let savedMappings: Record<string, string> = {};
      try {
        const mapRes = await client.query(
          `SELECT mappings FROM source_field_mappings WHERE source_id = $1`,
          [sourceId]
        );
        if (mapRes.rows.length) savedMappings = mapRes.rows[0].mappings || {};
      } catch {}

      // 2. Prepare structured JSON array with strict lexical type narrowing
      const discoveredKeySamples = new Map<string, unknown>();
      const confidenceTier = sourceConfidenceTier(sourceId);

      const preparedBatch = candidates.map(({ raw, candidate }) => {
        const customFields: Record<string, any> = {};
        const payload = raw.payload as Record<string, any>;

        // Auto-capture every raw field not already handled by an explicit mapping below,
        // so nothing in the scraper's response is silently dropped. Explicit "custom:"
        // mappings (applied next) take precedence over an auto-captured value for the
        // same key.
        const { autoFields, discoveredKeys } = extractAutoCustomFields(payload, savedMappings);
        Object.assign(customFields, autoFields);
        for (const key of discoveredKeys) {
          if (!discoveredKeySamples.has(key)) discoveredKeySamples.set(key, autoFields[key]);
        }

        for (const [rawKey, targetField] of Object.entries(savedMappings)) {
          if (payload[rawKey] !== undefined) {
            if (targetField.startsWith("custom:")) {
              customFields[targetField.replace("custom:", "")] = payload[rawKey];
            } else if (targetField === "name" && !candidate.name) {
              candidate.name = String(payload[rawKey]);
            } else if (targetField === "website" && !candidate.website) {
              candidate.website = String(payload[rawKey]);
            } else if (targetField === "phone" && !candidate.phone) {
              candidate.phone = String(payload[rawKey]);
            } else if (targetField === "email" && !candidate.email) {
              candidate.email = String(payload[rawKey]);
            }
          }
        }

        const domain = candidate.website ? normalizeDomain(candidate.website) : null;
        const phone = candidate.phone ? normalizePhone(candidate.phone) : null;
        const dedupeKey = generateDedupeKey(candidate);
        const { score, reasons } = calculateLeadScore(candidate);

        const dm = candidate.decisionMaker;
        const rawDmName = dm && typeof dm.name === "string" ? dm.name.trim() : "";
        const hasValidDm = rawDmName.length >= 3;
        const dmName = hasValidDm ? rawDmName : null;
        const dmTitle = dm?.title && typeof dm.title === "string" ? dm.title.trim() : "Decision Maker";
        const dmEmail = dm?.email && typeof dm.email === "string" && dm.email.includes("@") ? dm.email.toLowerCase().trim() : null;
        const dmPhone = dm?.phone && typeof dm.phone === "string" ? dm.phone.trim() : null;

        const signalValue = (type: string): string | null => {
          const raw = candidate.signals?.find((s) => s.type === type)?.value;
          return typeof raw === "string" && raw.trim() ? raw.trim() : null;
        };
        const dmRiskScore = signalValue("email_risk_score")?.toUpperCase() ?? null;

        return {
          sourceId,
          sourceRef: raw.sourceRef,
          rawPayload: raw.payload,
          name: candidate.name.trim(),
          niche: candidate.niche || "Healthcare",
          phone,
          email: candidate.email?.trim() || null,
          website: candidate.website || null,
          domain,
          address: candidate.address || null,
          city: candidate.city || null,
          state: candidate.state || null,
          zip: candidate.zip || null,
          lat: candidate.lat ?? null,
          lng: candidate.lng ?? null,
          signals: candidate.signals || [],
          score,
          scoreReasons: reasons,
          dedupeKey,
          customFields,
          npi: candidate.npi?.trim() || null,
          decisionMaker: hasValidDm
            ? {
                name: dmName,
                title: dmTitle,
                email: dmEmail,
                phone: dmPhone ? normalizePhone(dmPhone) ?? dmPhone : null,
                confidence: dm?.confidence ?? "LOW",
              }
            : null,
          hasDm: hasValidDm,
          dmName,
          dmTitle,
          dmEmail,
          dmPhone: dmPhone ? normalizePhone(dmPhone) ?? dmPhone : null,
          dmLinkedin: signalValue("linkedin_url"),
          dmSeniority: signalValue("seniority"),
          dmRiskScore,
          fieldsProvided: collectProvidedFields(candidate),
          confidenceTier,
        };
      });

      // 3. EXECUTE SET-BASED CTE WITH IDENTITY RESOLUTION + INTRA-BATCH DEDUPLICATION
      const bulkSql = `
        WITH raw_input AS (
          SELECT * FROM jsonb_to_recordset($1::jsonb) AS (
            "sourceId" TEXT, "sourceRef" TEXT, "rawPayload" JSONB,
            "name" TEXT, "niche" TEXT, "phone" TEXT, "email" TEXT, "website" TEXT,
            "domain" TEXT, "address" TEXT, "city" TEXT, "state" TEXT, "zip" TEXT,
            "lat" DOUBLE PRECISION, "lng" DOUBLE PRECISION,
            "signals" JSONB, "score" INT, "scoreReasons" JSONB, "dedupeKey" TEXT, "customFields" JSONB,
            "npi" TEXT, "decisionMaker" JSONB,
            "hasDm" BOOLEAN, "dmName" TEXT, "dmTitle" TEXT, "dmEmail" TEXT, "dmPhone" TEXT,
            "dmLinkedin" TEXT, "dmSeniority" TEXT, "dmRiskScore" TEXT,
            "fieldsProvided" JSONB, "confidenceTier" TEXT
          )
        ),
        -- Step 0: Resolve each record to an existing canonical lead by any strong identifier
        identity_resolved AS (
          SELECT ri.*,
            COALESCE(
              (SELECT l.dedupe_key
               FROM leads l
               WHERE (ri."domain" IS NOT NULL AND l.domain = ri."domain")
                  OR (ri."phone" IS NOT NULL AND l.phone_e164 = ri."phone")
                  OR (ri."npi" IS NOT NULL AND l.npi = ri."npi")
               ORDER BY
                 (l.domain = ri."domain") DESC NULLS LAST,
                 (l.phone_e164 = ri."phone") DESC NULLS LAST,
                 (l.npi = ri."npi") DESC NULLS LAST,
                 l.created_at ASC
               LIMIT 1),
              ri."dedupeKey"
            ) AS resolved_key
          FROM raw_input ri
        ),
        -- Step A: Deduplicate raw records by (sourceId, sourceRef)
        distinct_raw AS (
          SELECT * FROM (
            SELECT *,
                   ROW_NUMBER() OVER (
                     PARTITION BY "sourceId", "sourceRef" 
                     ORDER BY 1
                   ) as rn
            FROM raw_input
          ) sub
          WHERE rn = 1
        ),
        inserted_raw AS (
          INSERT INTO raw_records (run_id, source_id, source_ref, payload)
          SELECT $2, "sourceId", "sourceRef", "rawPayload" FROM distinct_raw
          ON CONFLICT (run_id, source_id, source_ref) DO NOTHING
        ),
        -- Step B: Intra-Batch Deduplication for Leads (Prevents ON CONFLICT DO UPDATE twice in same query)
        distinct_leads AS (
          SELECT * FROM (
            SELECT *,
                   ROW_NUMBER() OVER (
                     PARTITION BY "resolved_key" 
                     ORDER BY ("phone" IS NOT NULL) DESC, ("email" IS NOT NULL) DESC, "score" DESC
                   ) as rn
            FROM identity_resolved
          ) sub
          WHERE rn = 1
        ),
        upserted_leads AS (
          INSERT INTO leads (
            name, niche, phone_e164, email, website, domain, address, city, state, zip, lat, lng,
            signals, score, score_reasons, dedupe_key, custom_fields, npi, decision_maker, updated_at
          )
          SELECT 
            "name", "niche", "phone", "email", "website", "domain", "address", "city", "state", "zip", "lat", "lng",
            "signals", "score", "scoreReasons", "resolved_key", "customFields", "npi",
            COALESCE("decisionMaker", '{}'::jsonb), NOW()
          FROM distinct_leads
          ON CONFLICT (dedupe_key) DO UPDATE SET
            phone_e164 = COALESCE(leads.phone_e164, EXCLUDED.phone_e164),
            email = COALESCE(leads.email, EXCLUDED.email),
            website = COALESCE(leads.website, EXCLUDED.website),
            domain = COALESCE(leads.domain, EXCLUDED.domain),
            address = COALESCE(leads.address, EXCLUDED.address),
            city = COALESCE(leads.city, EXCLUDED.city),
            state = COALESCE(leads.state, EXCLUDED.state),
            zip = COALESCE(leads.zip, EXCLUDED.zip),
            lat = COALESCE(leads.lat, EXCLUDED.lat),
            lng = COALESCE(leads.lng, EXCLUDED.lng),
            npi = COALESCE(leads.npi, EXCLUDED.npi),
            decision_maker = CASE
              WHEN COALESCE(leads.decision_maker->>'name', '') = '' THEN COALESCE(EXCLUDED.decision_maker, leads.decision_maker)
              WHEN EXCLUDED.decision_maker->>'confidence' = 'HIGH' AND COALESCE(leads.decision_maker->>'confidence', 'LOW') <> 'HIGH' THEN EXCLUDED.decision_maker
              WHEN EXCLUDED.decision_maker->>'confidence' = 'MEDIUM' AND COALESCE(leads.decision_maker->>'confidence', 'LOW') = 'LOW' THEN EXCLUDED.decision_maker
              ELSE leads.decision_maker
            END,
            signals = COALESCE((
              SELECT jsonb_agg(deduped.value)
              FROM (
                SELECT DISTINCT e.value AS value
                FROM jsonb_array_elements(leads.signals || EXCLUDED.signals) AS e(value)
              ) deduped
            ), '[]'::jsonb),
            custom_fields = leads.custom_fields || EXCLUDED.custom_fields,
            score = GREATEST(leads.score, EXCLUDED.score),
            score_reasons = CASE WHEN EXCLUDED.score > leads.score THEN EXCLUDED.score_reasons ELSE leads.score_reasons END,
            updated_at = NOW()
          RETURNING id, dedupe_key
        ),
        -- Step C: Deduplicate lead_sources by (lead_id, sourceId, sourceRef) with field-level provenance
        distinct_lead_sources AS (
          SELECT * FROM (
            SELECT ul.id as lead_id, ir."sourceId", ir."sourceRef", ir."confidenceTier", ir."fieldsProvided",
                   ROW_NUMBER() OVER (
                     PARTITION BY ul.id, ir."sourceId", ir."sourceRef" 
                     ORDER BY jsonb_array_length(ir."fieldsProvided") DESC,
                              CASE ir."confidenceTier" WHEN 'HIGH' THEN 3 WHEN 'MEDIUM' THEN 2 ELSE 1 END DESC
                   ) as rn
            FROM identity_resolved ir
            JOIN upserted_leads ul ON ir."resolved_key" = ul.dedupe_key
          ) sub
          WHERE rn = 1
        ),
        linked_sources AS (
          INSERT INTO lead_sources (lead_id, source_id, source_ref, confidence_tier, fields_provided, run_id)
          SELECT lead_id, "sourceId", "sourceRef", COALESCE("confidenceTier", 'LOW'), COALESCE("fieldsProvided", '[]'::jsonb), $2
          FROM distinct_lead_sources
          ON CONFLICT (lead_id, source_id, source_ref) DO UPDATE SET
            run_id = EXCLUDED.run_id,
            confidence_tier = CASE
              WHEN EXCLUDED.confidence_tier = 'HIGH' THEN 'HIGH'
              WHEN EXCLUDED.confidence_tier = 'MEDIUM' AND lead_sources.confidence_tier = 'LOW' THEN 'MEDIUM'
              ELSE lead_sources.confidence_tier
            END,
            fields_provided = COALESCE((
              SELECT jsonb_agg(DISTINCT value)
              FROM jsonb_array_elements_text(lead_sources.fields_provided || EXCLUDED.fields_provided) AS value
            ), '[]'::jsonb)
        ),
        -- Step D: Personnel resolution — keyed by company-scoped normalized name so a
        -- later contact-resolution hit (email/phone) updates the existing roster entry
        -- instead of inserting a duplicate person with an email-based key.
        normalized_personnel AS (
          SELECT
            ul.id AS company_id,
            ri."dmName" AS full_name,
            COALESCE(ri."dmTitle", 'Decision Maker') AS title,
            ri."dmEmail" AS direct_email,
            ri."dmPhone" AS direct_phone,
            ri."dmLinkedin" AS linkedin_url,
            ri."dmSeniority" AS seniority,
            ri."dmRiskScore" AS email_risk_score,
            LOWER(REGEXP_REPLACE(ri."dmName", '[^a-z0-9]', '', 'g')) AS name_norm
          FROM identity_resolved ri
          JOIN upserted_leads ul ON ri."resolved_key" = ul.dedupe_key
          WHERE ri."hasDm" = TRUE AND ri."dmName" IS NOT NULL AND length(trim(ri."dmName")) >= 3
        ),
        distinct_personnel AS (
          SELECT * FROM (
            SELECT np.*, ROW_NUMBER() OVER (
              PARTITION BY np.company_id, np.name_norm
              ORDER BY (np.direct_email IS NOT NULL) DESC
            ) AS rn
            FROM normalized_personnel np
          ) sub
          WHERE rn = 1
        ),
        updated_personnel AS (
          UPDATE personnel p
          SET direct_email = COALESCE(p.direct_email, x.direct_email),
              direct_phone = COALESCE(p.direct_phone, x.direct_phone),
              linkedin_url = COALESCE(p.linkedin_url, x.linkedin_url),
              seniority = COALESCE(p.seniority, x.seniority),
              email_risk_score = COALESCE(p.email_risk_score, x.email_risk_score),
              run_id = COALESCE($2, p.run_id),
              updated_at = NOW()
          FROM distinct_personnel x
          WHERE p.company_id = x.company_id
            AND LOWER(REGEXP_REPLACE(p.full_name, '[^a-z0-9]', '', 'g')) = x.name_norm
          RETURNING p.company_id,
                    LOWER(REGEXP_REPLACE(p.full_name, '[^a-z0-9]', '', 'g')) AS name_norm
        )
        INSERT INTO personnel (
          company_id, full_name, title, direct_email, direct_phone, linkedin_url, seniority,
          email_risk_score, dedupe_key, is_primary_decision_maker, run_id
        )
        SELECT
          company_id, full_name, title, direct_email, direct_phone, linkedin_url, seniority,
          email_risk_score, 'pn:' || company_id || ':' || name_norm, TRUE, $2
        FROM distinct_personnel dp
        WHERE NOT EXISTS (
          SELECT 1 FROM updated_personnel up
          WHERE up.company_id = dp.company_id AND up.name_norm = dp.name_norm
        )
        ON CONFLICT (dedupe_key) DO UPDATE SET
          direct_email = COALESCE(personnel.direct_email, EXCLUDED.direct_email),
          direct_phone = COALESCE(personnel.direct_phone, EXCLUDED.direct_phone),
          linkedin_url = COALESCE(personnel.linkedin_url, EXCLUDED.linkedin_url),
          seniority = COALESCE(personnel.seniority, EXCLUDED.seniority),
          email_risk_score = COALESCE(personnel.email_risk_score, EXCLUDED.email_risk_score),
          run_id = COALESCE(EXCLUDED.run_id, personnel.run_id),
          updated_at = NOW();
      `;

      await client.query(bulkSql, [JSON.stringify(preparedBatch), runId]);

      // 4. Register any newly-seen raw fields so a user (or the refresh endpoint) can
      // discover and promote them without re-running the scrape.
      if (discoveredKeySamples.size > 0) {
        const existingDefsRes = await client.query(
          `SELECT custom_definitions FROM source_field_mappings WHERE source_id = $1`,
          [sourceId]
        );
        const existingDefs: CustomFieldDefinition[] = existingDefsRes.rows[0]?.custom_definitions || [];
        const merged = mergeDiscoveredDefinitions(existingDefs, discoveredKeySamples);

        if (merged !== existingDefs) {
          await client.query(
            `INSERT INTO source_field_mappings (source_id, mappings, custom_definitions, updated_at)
             VALUES ($1, '{}'::jsonb, $2::jsonb, NOW())
             ON CONFLICT (source_id) DO UPDATE SET
               custom_definitions = $2::jsonb,
               updated_at = NOW()`,
            [sourceId, JSON.stringify(merged)]
          );
        }
      }

      await client.query("COMMIT");

      return candidates.length;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
