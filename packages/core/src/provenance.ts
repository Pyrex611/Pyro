import type { LeadCandidate } from "./types";

export type ConfidenceTier = "HIGH" | "MEDIUM" | "LOW";

export function sourceConfidenceTier(sourceId: string): ConfidenceTier {
  const id = sourceId.toLowerCase();
  if (id.startsWith("nppes")) return "HIGH";
  if (id.startsWith("treg:people") || id.startsWith("treg:email") || id.startsWith("treg:phone") || id.startsWith("treg:decision")) {
    return "HIGH";
  }
  if (id.startsWith("treg") || id.startsWith("moltsets") || id.startsWith("apify") || id.startsWith("gmaps")) return "MEDIUM";
  return "LOW";
}

export function collectProvidedFields(candidate: Partial<LeadCandidate>): string[] {
  const fields: string[] = [];
  if (candidate.name?.trim()) fields.push("name");
  if (candidate.niche?.trim()) fields.push("niche");
  if (candidate.phone?.trim()) fields.push("phone");
  if (candidate.email?.trim()) fields.push("email");
  if (candidate.website?.trim()) fields.push("website");
  if (candidate.address?.trim()) fields.push("address");
  if (candidate.city?.trim()) fields.push("city");
  if (candidate.state?.trim()) fields.push("state");
  if (candidate.zip?.trim()) fields.push("zip");
  if (candidate.npi?.trim()) fields.push("npi");
  const dm = candidate.decisionMaker;
  if (dm && (dm.name?.trim() || dm.email?.trim() || dm.phone?.trim())) fields.push("decision_maker");
  if (candidate.signals?.length) fields.push("signals");
  return fields;
}
