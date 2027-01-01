import { normalizeDomain, normalizePhone } from "@pyro/core/normalize";
import { toCsvString } from "./csv";
import {
  buildMidasContactRows,
  MIDAS_IMPORT_MAPPING,
  type MidasContactRow,
  type MidasRoleAddressMode,
} from "./midas";

export const EXPORT_TARGETS = ["midas", "crm", "csv"] as const;
export type ExportTarget = (typeof EXPORT_TARGETS)[number];

export function isExportTarget(value: unknown): value is ExportTarget {
  return typeof value === "string" && (EXPORT_TARGETS as readonly string[]).includes(value);
}

export interface SuppressionIndex {
  emails: Set<string>;
  domains: Set<string>;
  phones: Set<string>;
}

export function buildSuppressionIndex(rows: Array<{ kind: string; value: string }>): SuppressionIndex {
  const index: SuppressionIndex = { emails: new Set(), domains: new Set(), phones: new Set() };
  for (const row of rows) {
    const value = String(row.value || "").trim();
    if (!value) continue;
    if (row.kind === "email") index.emails.add(value.toLowerCase());
    else if (row.kind === "domain") {
      const domain = normalizeDomain(value);
      if (domain) index.domains.add(domain);
    } else if (row.kind === "phone") {
      const phone = normalizePhone(value);
      index.phones.add(phone || value);
    }
  }
  return index;
}

export interface ExportLeadRow {
  id: string;
  name: string;
  niche: string;
  phone: string | null;
  email: string | null;
  website: string | null;
  domain: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  score: number;
  status: string;
  decisionMaker: {
    name: string | null;
    title: string | null;
    email: string | null;
    phone: string | null;
    confidence: string | null;
  };
  signals: unknown[];
}

export function exportLeadRow(lead: Record<string, any>): ExportLeadRow {
  const dm = lead.decision_maker && typeof lead.decision_maker === "object" ? lead.decision_maker : {};
  return {
    id: String(lead.id),
    name: String(lead.name || ""),
    niche: String(lead.niche || ""),
    phone: lead.phone_e164 ?? lead.phone ?? null,
    email: lead.email ?? null,
    website: lead.website ?? null,
    domain: lead.domain ?? null,
    address: lead.address ?? null,
    city: lead.city ?? null,
    state: lead.state ?? null,
    zip: lead.zip ?? null,
    score: Number(lead.score ?? 0),
    status: String(lead.status || "new"),
    decisionMaker: {
      name: dm.name ?? null,
      title: dm.title ?? null,
      email: dm.email ?? null,
      phone: dm.phone ?? null,
      confidence: dm.confidence ?? null,
    },
    signals: Array.isArray(lead.signals) ? lead.signals : [],
  };
}

/** Returns a human-readable reason when any channel of the lead is suppressed. */
export function findSuppressionMatch(lead: ExportLeadRow, index: SuppressionIndex): string | null {
  const emails = [lead.email, lead.decisionMaker.email].filter(Boolean) as string[];
  for (const email of emails) {
    if (index.emails.has(email.trim().toLowerCase())) return `email:${email.trim().toLowerCase()}`;
  }
  const domain = lead.domain || (lead.website ? normalizeDomain(lead.website) : null);
  if (domain && index.domains.has(domain.toLowerCase())) return `domain:${domain.toLowerCase()}`;
  const phones = [lead.phone, lead.decisionMaker.phone].filter(Boolean) as string[];
  for (const phone of phones) {
    const normalized = normalizePhone(phone) || phone;
    if (index.phones.has(normalized)) return `phone:${normalized}`;
  }
  return null;
}

export function preflightExport(
  leads: ExportLeadRow[],
  index: SuppressionIndex
): { allowed: ExportLeadRow[]; skipped: Array<{ id: string; name: string; reason: string }> } {
  const allowed: ExportLeadRow[] = [];
  const skipped: Array<{ id: string; name: string; reason: string }> = [];
  for (const lead of leads) {
    const reason = findSuppressionMatch(lead, index);
    if (reason) skipped.push({ id: lead.id, name: lead.name, reason });
    else allowed.push(lead);
  }
  return { allowed, skipped };
}

export interface ExportDispatchContext {
  exportId: string;
  midasUrl?: string;
  midasToken?: string;
  midasCampaignId?: string;
  midasRoleAddressMode?: MidasRoleAddressMode;
  midasRows?: MidasContactRow[];
  crmUrl?: string;
  crmToken?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface ExportDispatchResult {
  ok: boolean;
  status: "completed" | "failed";
  response: Record<string, unknown>;
  error?: string;
  csv?: string;
  filename?: string;
}

export async function dispatchExport(
  target: ExportTarget,
  leads: ExportLeadRow[],
  context: ExportDispatchContext
): Promise<ExportDispatchResult> {
  const sentAt = new Date().toISOString();

  if (target === "csv") {
    const filename = `pyro_export_${context.exportId.slice(0, 8)}_${sentAt.slice(0, 10)}.csv`;
    return {
      ok: true,
      status: "completed",
      response: { format: "csv", count: leads.length, filename },
      csv: toCsvString(leads as any),
      filename,
    };
  }

  const url = target === "midas" ? context.midasUrl : context.crmUrl;
  const token = target === "midas" ? context.midasToken : context.crmToken;
  if (!url) {
    return {
      ok: false,
      status: "failed",
      response: {},
      error: target === "midas" ? "MIDAS_EXPORT_URL is not configured." : "CRM_EXPORT_URL is not configured.",
    };
  }
  if (target === "midas" && !token) {
    return {
      ok: false,
      status: "failed",
      response: {},
      error: "MIDAS_EXPORT_TOKEN is not configured.",
    };
  }

  const roleAddressMode = context.midasRoleAddressMode ?? "skip";
  const midasRows =
    target === "midas"
      ? (context.midasRows ??
        buildMidasContactRows(leads, [], buildSuppressionIndex([]), { roleAddressMode }).rows)
      : undefined;
  const payload =
    target === "midas"
      ? {
          source: "pyro",
          exportId: context.exportId,
          sentAt,
          ...(context.midasCampaignId ? { campaignId: context.midasCampaignId } : {}),
          roleAddressMode,
          rows: midasRows,
          mapping: MIDAS_IMPORT_MAPPING,
        }
      : { source: "pyro", exportId: context.exportId, sentAt, leads };

  const fetchImpl = context.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-pyro-export-id": context.exportId,
        ...(target === "midas" ? { "idempotency-key": `pyro-export-${context.exportId}` } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(context.timeoutMs ?? (target === "midas" ? 45_000 : 20_000)),
    });
    const text = await res.text().catch(() => "");
    let body: Record<string, unknown> = {};
    if (text) {
      try {
        const parsed = JSON.parse(text);
        body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : { value: parsed };
      } catch {
        body = { text: text.slice(0, 500) };
      }
    }
    if (!res.ok) {
      return {
        ok: false,
        status: "failed",
        response: body,
        error: `${target} export endpoint returned HTTP ${res.status}`,
      };
    }
    return { ok: true, status: "completed", response: { statusCode: res.status, ...body } };
  } catch (err: any) {
    return {
      ok: false,
      status: "failed",
      response: {},
      error: err?.name === "TimeoutError" || err?.name === "AbortError"
        ? `${target} export request timed out.`
        : `${target} export failed: ${err?.message ?? "network error"}`,
    };
  }
}
