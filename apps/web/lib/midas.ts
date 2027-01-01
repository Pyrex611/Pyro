import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizeDomain } from "@pyro/core/normalize";
import type { ExportLeadRow, SuppressionIndex } from "./exports";

export type MidasRoleAddressMode = "skip" | "allow";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Mirrors Midas leadIntake.service.ts ROLE_PREFIX so both sides classify role addresses the same way.
const ROLE_PREFIX =
  /^(info|sales|support|admin|administrator|hello|contact|contacts|team|office|billing|hr|jobs|careers|marketing|press|help|enquiries|inquiries|noreply|no-reply|donotreply|postmaster|webmaster|abuse|security|legal|accounts|finance|partnerships|partners)@/i;

export function isRoleAddressEmail(email: string): boolean {
  return ROLE_PREFIX.test(String(email || "").trim().toLowerCase());
}

export const MIDAS_IMPORT_MAPPING = {
  email: "email",
  nameMode: "single",
  nameCol: "name",
  companyCol: "company",
  positionCol: "position",
} as const;

export interface MidasContactRow {
  email: string;
  name: string;
  company: string;
  position: string;
  source: "pyro";
  externalId: string;
  pyro_lead_id: string;
  pyro_personnel_id: string | null;
  domain: string | null;
  phone: string | null;
  city: string | null;
  state: string | null;
  score: number;
  niche: string | null;
  website: string | null;
}

export interface MidasPersonnelRow {
  id?: string | null;
  company_id?: string | null;
  full_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  title?: string | null;
  direct_email?: string | null;
  direct_phone?: string | null;
}

export type MidasSkipReason =
  | "no_email"
  | "invalid_email"
  | "role_address"
  | "suppressed_email"
  | "suppressed_domain"
  | "duplicate_email";

export interface MidasSkippedContact {
  leadId: string;
  name: string | null;
  email: string | null;
  reason: MidasSkipReason;
}

export interface BuildMidasContactsResult {
  rows: MidasContactRow[];
  skipped: MidasSkippedContact[];
  summary: Record<MidasSkipReason, number> & { leads: number; contacts: number };
}

function cleanEmail(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function cleanText(value: unknown): string {
  return String(value ?? "").trim();
}

function personnelName(p: MidasPersonnelRow): string {
  const full = cleanText(p.full_name);
  if (full) return full;
  return `${cleanText(p.first_name)} ${cleanText(p.last_name)}`.trim();
}

/**
 * Builds one Midas intake row per importable person/contact. Prefers personnel
 * rows with a direct email, falls back to leads.decision_maker.email, then to
 * leads.email (subject to role-address policy). Dedupes by lowercase email and
 * drops Pyro-suppressed emails/domains, reporting every skip with a reason.
 */
export function buildMidasContactRows(
  leads: ExportLeadRow[],
  personnel: MidasPersonnelRow[],
  suppression: SuppressionIndex,
  options: { roleAddressMode?: MidasRoleAddressMode } = {}
): BuildMidasContactsResult {
  const roleAddressMode = options.roleAddressMode === "allow" ? "allow" : "skip";
  const personnelByLead = new Map<string, MidasPersonnelRow[]>();
  for (const row of personnel) {
    const companyId = cleanText(row.company_id);
    if (!companyId) continue;
    const list = personnelByLead.get(companyId) ?? [];
    list.push(row);
    personnelByLead.set(companyId, list);
  }

  const summary: BuildMidasContactsResult["summary"] = {
    leads: leads.length,
    contacts: 0,
    no_email: 0,
    invalid_email: 0,
    role_address: 0,
    suppressed_email: 0,
    suppressed_domain: 0,
    duplicate_email: 0,
  };
  const rows: MidasContactRow[] = [];
  const skipped: MidasSkippedContact[] = [];
  const seenEmails = new Set<string>();

  const skip = (lead: ExportLeadRow, email: string | null, reason: MidasSkipReason) => {
    summary[reason]++;
    skipped.push({ leadId: lead.id, name: lead.name || null, email, reason });
  };

  for (const lead of leads) {
    interface Candidate {
      email: string;
      name: string;
      position: string;
      personnelId: string | null;
      phone: string | null;
    }
    const candidates: Candidate[] = [];
    for (const p of personnelByLead.get(lead.id) ?? []) {
      const email = cleanEmail(p.direct_email);
      if (!email) continue;
      candidates.push({
        email,
        name: personnelName(p) || lead.decisionMaker.name || "",
        position: cleanText(p.title) || lead.decisionMaker.title || "",
        personnelId: cleanText(p.id) || null,
        phone: cleanText(p.direct_phone) || lead.phone,
      });
    }
    if (candidates.length === 0) {
      const dmEmail = cleanEmail(lead.decisionMaker.email);
      if (dmEmail) {
        candidates.push({
          email: dmEmail,
          name: cleanText(lead.decisionMaker.name),
          position: cleanText(lead.decisionMaker.title),
          personnelId: null,
          phone: cleanText(lead.decisionMaker.phone) || lead.phone,
        });
      }
    }
    if (candidates.length === 0) {
      const leadEmail = cleanEmail(lead.email);
      if (leadEmail) {
        candidates.push({
          email: leadEmail,
          name: cleanText(lead.decisionMaker.name),
          position: cleanText(lead.decisionMaker.title),
          personnelId: null,
          phone: lead.phone,
        });
      }
    }
    if (candidates.length === 0) {
      skip(lead, null, "no_email");
      continue;
    }

    const leadDomainRaw = lead.domain || (lead.website ? normalizeDomain(lead.website) : null);
    const leadDomain = leadDomainRaw ? leadDomainRaw.toLowerCase() : null;

    for (const candidate of candidates) {
      if (!EMAIL_RE.test(candidate.email) || /[\r\n]/.test(candidate.email)) {
        skip(lead, candidate.email, "invalid_email");
        continue;
      }
      if (roleAddressMode === "skip" && isRoleAddressEmail(candidate.email)) {
        skip(lead, candidate.email, "role_address");
        continue;
      }
      if (suppression.emails.has(candidate.email)) {
        skip(lead, candidate.email, "suppressed_email");
        continue;
      }
      const emailDomain = candidate.email.split("@")[1] ?? "";
      if (
        (leadDomain && suppression.domains.has(leadDomain)) ||
        (emailDomain && suppression.domains.has(emailDomain))
      ) {
        skip(lead, candidate.email, "suppressed_domain");
        continue;
      }
      if (seenEmails.has(candidate.email)) {
        skip(lead, candidate.email, "duplicate_email");
        continue;
      }
      seenEmails.add(candidate.email);
      rows.push({
        email: candidate.email,
        name: candidate.name,
        company: lead.name || "",
        position: candidate.position,
        source: "pyro",
        externalId: lead.id,
        pyro_lead_id: lead.id,
        pyro_personnel_id: candidate.personnelId,
        domain: leadDomainRaw ?? null,
        phone: candidate.phone ?? null,
        city: lead.city ?? null,
        state: lead.state ?? null,
        score: lead.score,
        niche: lead.niche || null,
        website: lead.website ?? null,
      });
    }
  }

  summary.contacts = rows.length;
  return { rows, skipped, summary };
}

export function parseMidasSignature(header: string | null): { timestamp: number; signature: string } | null {
  if (!header) return null;
  let timestamp: number | null = null;
  let signature: string | null = null;
  for (const part of header.split(",")) {
    const [key, ...rest] = part.trim().split("=");
    const value = rest.join("=");
    if (key === "t") timestamp = Number(value);
    else if (key === "v1") signature = value || null;
  }
  if (!timestamp || !Number.isFinite(timestamp) || !signature) return null;
  return { timestamp, signature };
}

/** Midas signs outbound webhooks as t=<unix_sec>,v1=<hex HMAC-SHA256("<t>.<raw_body>")>. */
export function verifyMidasWebhookSignature(rawBody: string, header: string | null, secret: string): boolean {
  if (!secret) return false;
  const parsed = parseMidasSignature(header);
  if (!parsed) return false;
  const expected = createHmac("sha256", secret).update(`${parsed.timestamp}.${rawBody}`).digest("hex");
  const given = parsed.signature.toLowerCase();
  const expectedBuf = Buffer.from(expected, "utf8");
  const givenBuf = Buffer.from(given, "utf8");
  return expectedBuf.length === givenBuf.length && timingSafeEqual(expectedBuf, givenBuf);
}

export type MidasOutcomeStage = "contacted" | "replied" | "meeting_booked" | "meeting_held" | "won" | "lost";

export interface MidasWebhookPlan {
  handled: boolean;
  reason?: string;
  outcome?: {
    leadId: string;
    stage: MidasOutcomeStage;
    source: "midas";
    notes: string | null;
    occurredAt: string | null;
  };
  suppression?: { email: string; reason: string };
}

function eventEmail(data: Record<string, any>): string | null {
  const email = cleanEmail(data?.email ?? data?.leadEmail);
  return EMAIL_RE.test(email) && !/[\r\n]/.test(email) ? email : null;
}

function normalizeIso(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function planMidasWebhookEffects(
  event: string,
  data: Record<string, any>,
  resolvedLeadId: string | null
): MidasWebhookPlan {
  if (event === "lead.replied") {
    if (!resolvedLeadId) return { handled: false, reason: "lead_not_found" };
    const intent = cleanText(data?.intent);
    const subject = cleanText(data?.subject);
    const notes = [intent ? `intent:${intent}` : "", subject].filter(Boolean).join(" · ").slice(0, 2000) || null;
    return {
      handled: true,
      outcome: {
        leadId: resolvedLeadId,
        stage: "replied",
        source: "midas",
        notes,
        occurredAt: normalizeIso(data?.repliedAt),
      },
    };
  }
  if (event === "lead.bounced") {
    const email = eventEmail(data);
    if (!email) return { handled: false, reason: "missing_email" };
    return {
      handled: true,
      suppression: { email, reason: "midas:lead.bounced" },
      ...(resolvedLeadId
        ? {
            outcome: {
              leadId: resolvedLeadId,
              stage: "lost" as const,
              source: "midas" as const,
              notes: "Midas: cold outreach email bounced",
              occurredAt: normalizeIso(data?.bouncedAt),
            },
          }
        : {}),
    };
  }
  if (event === "lead.unsubscribed") {
    const email = eventEmail(data);
    if (!email) return { handled: false, reason: "missing_email" };
    const reason = cleanText(data?.reason) || "unsubscribed";
    return { handled: true, suppression: { email, reason: `midas:${reason}` } };
  }
  return { handled: false, reason: "unhandled_event" };
}
