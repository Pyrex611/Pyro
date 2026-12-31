import type { Pool } from "pg";
import { calculateLeadScore } from "@pyro/core";
import {
  searchMoltsetsPeople,
  moltsetsLinkedinToBestEmail,
  moltsetsLinkedinToMobilePhone,
} from "./providers/moltsets";
import { runApifyWebsiteContentCrawler } from "./providers/apify";
import { chargeBudget } from "./budget";

export class EnrichmentError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
    this.name = "EnrichmentError";
  }
}

const PLACEHOLDER_PERSON = /^(clinic contact|medical staff|unknown|decision maker|staff|contact|n\/a)$/i;

function signalValue(signals: any[] | undefined, type: string): string | null {
  const value = signals?.find((s) => s?.type === type)?.value;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isRealPersonName(name: string | undefined, companyName: unknown): boolean {
  const trimmed = (name || "").trim();
  if (trimmed.length < 3 || PLACEHOLDER_PERSON.test(trimmed)) return false;
  return (
    trimmed.toLowerCase().replace(/[^a-z0-9]/g, "") !==
    String(companyName || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
  );
}

export async function enrichCompanyById(
  pool: Pool,
  companyId: string,
  now = new Date().toISOString()
): Promise<{ entity: any; personnel: any[]; message: string; discoveredStaff: number }> {
  const companyRes = await pool.query(
    `SELECT id, name, domain, website, phone_e164, email, city, state, signals, custom_fields, decision_maker, score
     FROM leads WHERE id = $1`,
    [companyId]
  );
  if (!companyRes.rows.length) throw new EnrichmentError("Company not found", 404);

  const company = companyRes.rows[0];
  const domain =
    company.domain ||
    (company.website ? company.website.replace(/^https?:\/\//, "").replace(/\/.*$/, "") : null);

  if (!domain && !company.website) {
    throw new EnrichmentError(
      "This practice has no website or domain yet. Discover one first (e.g. via NPPES/Google Maps) before enriching.",
      422
    );
  }

  let discoveredStaff: any[] = [];
  let toolUsed = "moltsets:search_people";
  let enrichedEmail: string | undefined;
  let enrichedPhone: string | undefined;

  if (domain) {
    await chargeBudget(pool, { "moltsets.records": 10 }, {
      providerId: "moltsets",
      toolId: "enrich_company_people",
      metadata: { entityId: company.id, domain },
    });
    const moltsetsRes = await searchMoltsetsPeople({
      company_domain: [domain],
      seniority: ["Owner", "C Suite", "Partner", "VP", "Head", "Director"],
      limit: 10,
    });
    discoveredStaff = moltsetsRes.candidates;
  }

  if (discoveredStaff.length === 0 && company.website) {
    toolUsed = "apify:website-crawler";
    await chargeBudget(pool, { "apify.items": 5 }, {
      providerId: "apify",
      toolId: "website-crawler",
      metadata: { entityId: company.id, website: company.website },
    });
    const crawlerRes = await runApifyWebsiteContentCrawler({ url: company.website, companyName: company.name });
    discoveredStaff = crawlerRes.candidates;
    enrichedEmail = crawlerRes.candidates.find((c) => c.email)?.email;
    enrichedPhone = crawlerRes.candidates.find((c) => c.phone)?.phone;
  }

  let attachedCount = 0;
  for (const staff of discoveredStaff) {
    const dm = staff.decisionMaker;
    if (!dm || !isRealPersonName(dm.name, company.name)) continue;
    const dedupeKey = dm.email
      ? `em:${company.id}:${dm.email.toLowerCase().trim()}`
      : `pn:${company.id}:${dm.name.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
    const riskScore = signalValue(staff.signals, "email_risk_score")?.toUpperCase() || null;

    await pool.query(
      `INSERT INTO personnel (company_id, full_name, title, direct_email, direct_phone, linkedin_url, seniority, email_risk_score, is_primary_decision_maker, dedupe_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, $9)
       ON CONFLICT (dedupe_key) DO UPDATE SET
         direct_email = COALESCE(personnel.direct_email, EXCLUDED.direct_email),
         direct_phone = COALESCE(personnel.direct_phone, EXCLUDED.direct_phone),
         linkedin_url = COALESCE(personnel.linkedin_url, EXCLUDED.linkedin_url),
         seniority = COALESCE(personnel.seniority, EXCLUDED.seniority),
         email_risk_score = COALESCE(personnel.email_risk_score, EXCLUDED.email_risk_score),
         updated_at = NOW()`,
      [
        company.id,
        dm.name.trim(),
        dm.title || "Decision Maker",
        dm.email || null,
        dm.phone || null,
        signalValue(staff.signals, "linkedin_url"),
        signalValue(staff.signals, "seniority"),
        riskScore,
        dedupeKey,
      ]
    );
    attachedCount++;
  }

  const primaryDm = discoveredStaff.find((s) => isRealPersonName(s.decisionMaker?.name, company.name))?.decisionMaker;
  const resolvedEmail = company.email || primaryDm?.email || enrichedEmail || undefined;
  const resolvedPhone = company.phone_e164 || enrichedPhone || primaryDm?.phone || undefined;
  const { score, reasons } = calculateLeadScore({
    name: company.name,
    phone: resolvedPhone,
    email: resolvedEmail,
    website: company.website,
    decisionMaker: primaryDm || company.decision_maker,
    signals: company.signals,
  });

  const updatedCompanyRes = await pool.query(
    `UPDATE leads SET
       decision_maker = CASE WHEN $1::jsonb != '{}'::jsonb THEN $1::jsonb ELSE leads.decision_maker END,
       email = COALESCE(leads.email, $2),
       phone_e164 = COALESCE(leads.phone_e164, $7),
       custom_fields = leads.custom_fields || $3::jsonb,
       score = GREATEST(leads.score, $4),
       score_reasons = CASE WHEN $4 > leads.score THEN $5::jsonb ELSE leads.score_reasons END,
       updated_at = NOW()
     WHERE id = $6
     RETURNING *`,
    [
      JSON.stringify(primaryDm || {}),
      resolvedEmail || null,
      JSON.stringify({
        last_enriched_at: now,
        enrichment_tool: toolUsed,
        enrichment_status: "enriched",
        discovered_staff_count: attachedCount,
      }),
      score,
      JSON.stringify(reasons),
      company.id,
      resolvedPhone || null,
    ]
  );

  const personnelRes = await pool.query(
    `SELECT id, full_name, title, direct_email, direct_phone, email_risk_score, is_primary_decision_maker
     FROM personnel WHERE company_id = $1`,
    [company.id]
  );

  return {
    entity: updatedCompanyRes.rows[0],
    personnel: personnelRes.rows,
    discoveredStaff: attachedCount,
    message: `Successfully enriched practice! Discovered and linked ${attachedCount} personnel.`,
  };
}

export async function enrichPersonnelById(
  pool: Pool,
  personId: string,
  tool?: string,
  now = new Date().toISOString()
): Promise<{ entity: any; message: string }> {
  const personRes = await pool.query(`SELECT * FROM personnel WHERE id = $1`, [personId]);
  if (!personRes.rows.length) throw new EnrichmentError("Personnel record not found", 404);

  const person = personRes.rows[0];
  let resolvedEmail = person.direct_email;
  let resolvedPhone = person.direct_phone;
  let riskScore = person.email_risk_score;
  let toolUsed = "moltsets:profile_lookup";

  if (person.linkedin_url) {
    toolUsed = "moltsets:linkedin_to_best_email";
    await chargeBudget(pool, { "moltsets.records": 1 }, {
      providerId: "moltsets",
      toolId: "linkedin_to_best_email",
      metadata: { entityId: person.id, linkedin_url: person.linkedin_url },
    });
    const liRes = await moltsetsLinkedinToBestEmail(person.linkedin_url);
    if (liRes.candidates[0]?.decisionMaker?.email) {
      resolvedEmail = liRes.candidates[0].decisionMaker.email;
      riskScore = liRes.candidates[0].signals?.find((s: any) => s.type === "email_risk_score")?.value;
    }

    if (tool === "mobile" || !resolvedPhone) {
      await chargeBudget(pool, { "moltsets.phone_tokens": 1 }, {
        providerId: "moltsets",
        toolId: "linkedin_to_mobile_phone",
        metadata: { entityId: person.id, linkedin_url: person.linkedin_url },
      });
      const mobRes = await moltsetsLinkedinToMobilePhone(person.linkedin_url);
      if (mobRes.candidates[0]?.decisionMaker?.phone) {
        resolvedPhone = mobRes.candidates[0].decisionMaker.phone;
      }
    }
  }

  const updatedPersonRes = await pool.query(
    `UPDATE personnel SET
       direct_email = COALESCE($1, direct_email),
       direct_phone = COALESCE($2, direct_phone),
       email_risk_score = COALESCE($3, email_risk_score),
       signals = personnel.signals || $4::jsonb,
       updated_at = NOW()
     WHERE id = $5
     RETURNING *`,
    [
      resolvedEmail,
      resolvedPhone,
      riskScore,
      JSON.stringify([
        { type: "last_enriched_at", value: now },
        { type: "enrichment_tool", value: toolUsed },
      ]),
      person.id,
    ]
  );

  return {
    entity: updatedPersonRes.rows[0],
    message: "Successfully resolved contact channels for this person!",
  };
}
