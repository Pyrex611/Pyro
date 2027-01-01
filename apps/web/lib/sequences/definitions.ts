import type { FieldDefinition } from "../manifest";
import type { WorkflowContext, WorkflowDefinition } from "../workflows/definitions";
import { NPPES_NICHE_PRESETS } from "../providers/nppes";
import { US_STATES } from "../us-states";
import { normalizeDomain } from "@pyro/core/normalize";

function splitList(value: unknown): string[] {
  return String(value ?? "")
    .split(/[\r\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function domainList(value: unknown): string[] {
  const domains = splitList(value)
    .map((item) => normalizeDomain(item) || "")
    .filter(Boolean);
  return Array.from(new Set(domains));
}

function personInputs(
  context: WorkflowContext,
  limit: number,
  includeEmail = false
): Record<string, any>[] {
  const seen = new Set<string>();
  const inputs: Record<string, any>[] = [];
  for (const person of context.people || []) {
    if (inputs.length >= limit) break;
    if (!person.name) continue;
    if (!person.domain && !person.linkedinUrl && !(includeEmail && person.email)) continue;
    const key = `${person.name.toLowerCase()}|${person.domain || ""}|${person.linkedinUrl || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const input: Record<string, any> = { fullName: person.name };
    if (person.domain) input.domain = person.domain;
    if (person.linkedinUrl) input.linkedinUrl = person.linkedinUrl;
    if (includeEmail && person.email) input.email = person.email;
    inputs.push(input);
  }
  return inputs;
}

const titleOptions = [
  { label: "Owners, Medical Directors & Practice Managers", value: "Owner, Medical Director, Practice Manager" },
  { label: "Owners & Founders only", value: "Owner, Founder" },
  { label: "C-Suite & Directors", value: "CEO, COO, CFO, Medical Director, Director" },
  { label: "Any senior decision maker", value: "Owner, Founder, CEO, Medical Director, Practice Manager, Director" },
];

const phoneField: FieldDefinition = {
  name: "resolve_phone",
  label: "Resolve Direct Phone Numbers?",
  type: "select",
  default: "no",
  options: [
    { label: "No — emails only (cheaper)", value: "no" },
    { label: "Yes — also find direct/mobile phones", value: "yes" },
  ],
};

const clinicToVerifiedContact: WorkflowDefinition = {
  id: "sequence-clinic-to-verified-contact",
  kind: "sequence",
  name: "Clinic → Verified Decision-Maker Contact",
  shortDescription: "Treg Maps clinics → Treg decision makers → Treg verified work emails (optional phones).",
  description:
    "Sources local clinics with Google Maps places, finds owners and directors at each clinic domain, then resolves verified on-domain work emails and (optionally) direct phones for the people discovered.",
  category: "Sequence",
  estimatedCostNote:
    "Each Treg call is charged per call/success within the per-call ceiling (TREG_ROUTE_MAX_COST_USD). Spend is tracked as treg.calls and USD in the budget ledger.",
  fields: [
    { name: "keyword", label: "Clinic Keyword", type: "text", placeholder: "med spa", default: "med spa", required: true },
    { name: "location", label: "Location (City, State)", type: "text", placeholder: "Columbus, OH", default: "Columbus, OH", required: true },
    {
      name: "country",
      label: "Country",
      type: "select",
      default: "us",
      options: [
        { label: "United States (us)", value: "us" },
        { label: "Canada (ca)", value: "ca" },
        { label: "United Kingdom (gb)", value: "gb" },
      ],
    },
    {
      name: "title",
      label: "Decision-Maker Roles",
      type: "select",
      default: "Owner, Medical Director, Practice Manager",
      options: titleOptions,
    },
    { name: "max_clinics", label: "Max Clinics to Search for People", type: "number", default: 10 },
    { name: "max_people_per_clinic", label: "Max People per Clinic", type: "number", default: 2 },
    { name: "max_contacts", label: "Max Contacts to Resolve", type: "number", default: 8 },
    phoneField,
  ],
  steps: [
    {
      key: "clinics",
      label: "Treg Google Maps clinic discovery",
      description: "Find clinics with website, phone, address, ratings, and reviews.",
      type: "treg",
      providerId: "treg",
      toolId: "maps-places",
      buildInput: (input) => ({
        input: {
          query: `${input.keyword} in ${input.location}`,
          country: input.country,
        },
      }),
    },
    {
      key: "decision_makers",
      label: "Treg decision-maker search",
      description: "Find clinic owners, medical directors, and managers at each discovered domain.",
      type: "treg",
      providerId: "treg",
      toolId: "people-search",
      buildInput: (input, context) => {
        const domains = context.domains.slice(0, Math.max(Number(input.max_clinics || 10), 1));
        if (!domains.length) {
          return { skip: "No clinic websites or domains were discovered in the previous step." };
        }
        return {
          inputs: domains.map((domain) => ({
            domain,
            title: String(input.title || ""),
            limit: Math.max(Number(input.max_people_per_clinic || 2), 1),
          })),
        };
      },
    },
    {
      key: "work_emails",
      label: "Treg verified work-email resolution",
      description: "Find and verify on-domain work emails for each decision maker.",
      type: "treg",
      providerId: "treg",
      toolId: "email-find",
      buildInput: (input, context) => {
        const inputs = personInputs(context, Math.max(Number(input.max_contacts || 8), 1));
        if (!inputs.length) {
          return { skip: "No named decision makers with a domain or LinkedIn profile were found." };
        }
        return { inputs };
      },
    },
    {
      key: "phones",
      label: "Treg direct phone resolution (optional)",
      description: "Resolve direct or mobile phone numbers for the same people.",
      type: "treg",
      providerId: "treg",
      toolId: "phone-find",
      buildInput: (input, context) => {
        if (String(input.resolve_phone) !== "yes") {
          return { skip: "Phone resolution is disabled for this run." };
        }
        const inputs = personInputs(context, Math.max(Number(input.max_contacts || 8), 1), true);
        if (!inputs.length) {
          return { skip: "No contacts eligible for phone resolution." };
        }
        return { inputs };
      },
    },
    {
      key: "summary",
      label: "Resolved contacts output",
      description: "Final output: clinics, decision makers, verified emails and phones.",
      type: "summary",
      buildInput: () => ({ input: {} }),
    },
  ],
};

const nppesToVerifiedContact: WorkflowDefinition = {
  id: "sequence-nppes-to-verified-contact",
  kind: "sequence",
  name: "NPPES Registry → Maps → Verified Contact",
  shortDescription: "NPPES clinics → Apify Maps domains → Treg decision makers → Treg verified work emails.",
  description:
    "Starts from the federal NPPES registry for legal clinic names and officials, resolves local websites/domains with Apify Google Maps, then chains Treg people search, verified work emails, and optional phones.",
  category: "Sequence",
  estimatedCostNote:
    "Apify Maps results + Treg per-call/success fees. Spend is recorded in the budget ledger; caps apply only when configured in BUDGET_CAPS.",
  fields: [
    { name: "city", label: "City", type: "text", placeholder: "Columbus", default: "Columbus", required: true },
    { name: "state", label: "State", type: "select", default: "OH", options: US_STATES, required: true },
    { name: "postal_code", label: "ZIP Code (Optional)", type: "text", placeholder: "43215", default: "" },
    {
      name: "taxonomy_description",
      label: "NPPES Niche / Taxonomy",
      type: "select",
      default: "Dental Clinic/Center",
      options: NPPES_NICHE_PRESETS.map((preset) => ({ label: preset.label, value: preset.value })),
    },
    {
      name: "enumeration_type",
      label: "NPPES Entity Type",
      type: "select",
      default: "NPI-2",
      options: [
        { label: "Organizations & Clinics (NPI-2)", value: "NPI-2" },
        { label: "Individual Clinicians (NPI-1)", value: "NPI-1" },
        { label: "All Entities", value: "" },
      ],
    },
    { name: "nppes_limit", label: "NPPES Max Records", type: "number", default: 50 },
    { name: "maps_keyword", label: "Apify Maps Keyword", type: "text", placeholder: "dental clinic", default: "dental clinic", required: true },
    { name: "maps_max_results", label: "Apify Maps Max Places", type: "number", default: 20 },
    { name: "title", label: "Decision-Maker Roles", type: "select", default: "Owner, Medical Director, Practice Manager", options: titleOptions },
    { name: "max_clinics", label: "Max Clinics to Search for People", type: "number", default: 10 },
    { name: "max_people_per_clinic", label: "Max People per Clinic", type: "number", default: 2 },
    { name: "max_contacts", label: "Max Contacts to Resolve", type: "number", default: 8 },
    phoneField,
  ],
  steps: [
    {
      key: "nppes_discovery",
      label: "NPPES registry discovery",
      description: "Pull verified organization/practice records from the CMS NPI Registry.",
      type: "nppes",
      providerId: "nppes",
      toolId: "search_npi",
      buildInput: (input) => ({
        input: {
          city: input.city,
          state: input.state,
          postal_code: input.postal_code || undefined,
          taxonomy_description: input.taxonomy_description,
          enumeration_type: input.enumeration_type,
          limit: input.nppes_limit,
        },
      }),
    },
    {
      key: "maps_discovery",
      label: "Apify Google Maps local discovery",
      description: "Resolve local presence, website domains, phones, ratings, and reviews.",
      type: "apify",
      providerId: "apify",
      toolId: "google-maps",
      buildInput: (input) => ({
        input: {
          city: input.state ? `${input.city}, ${input.state}` : input.city,
          keyword: input.maps_keyword,
          maxResults: input.maps_max_results,
        },
      }),
    },
    {
      key: "decision_makers",
      label: "Treg decision-maker search",
      description: "Find owners, directors, and managers at each discovered domain.",
      type: "treg",
      providerId: "treg",
      toolId: "people-search",
      buildInput: (input, context) => {
        const domains = context.domains.slice(0, Math.max(Number(input.max_clinics || 10), 1));
        if (!domains.length) {
          return { skip: "No clinic websites or domains were discovered in the previous step." };
        }
        return {
          inputs: domains.map((domain) => ({
            domain,
            title: String(input.title || ""),
            limit: Math.max(Number(input.max_people_per_clinic || 2), 1),
          })),
        };
      },
    },
    {
      key: "work_emails",
      label: "Treg verified work-email resolution",
      description: "Find and verify on-domain work emails for each decision maker.",
      type: "treg",
      providerId: "treg",
      toolId: "email-find",
      buildInput: (input, context) => {
        const inputs = personInputs(context, Math.max(Number(input.max_contacts || 8), 1));
        if (!inputs.length) return { skip: "No named decision makers with a domain or LinkedIn profile were found." };
        return { inputs };
      },
    },
    {
      key: "phones",
      label: "Treg direct phone resolution (optional)",
      description: "Resolve direct or mobile phone numbers for the same people.",
      type: "treg",
      providerId: "treg",
      toolId: "phone-find",
      buildInput: (input, context) => {
        if (String(input.resolve_phone) !== "yes") return { skip: "Phone resolution is disabled for this run." };
        const inputs = personInputs(context, Math.max(Number(input.max_contacts || 8), 1), true);
        if (!inputs.length) return { skip: "No contacts eligible for phone resolution." };
        return { inputs };
      },
    },
    {
      key: "summary",
      label: "Resolved contacts output",
      description: "Final output: clinics, decision makers, verified emails and phones.",
      type: "summary",
      buildInput: () => ({ input: {} }),
    },
  ],
};

const companyToDecisionMakerEmail: WorkflowDefinition = {
  id: "sequence-company-to-decision-maker-email",
  kind: "sequence",
  name: "Company Sourcing → Decision-Maker Verified Email",
  shortDescription: "Treg company search → Anymail Finder decision-maker email → qualification summary.",
  description:
    "Sources clinics by industry, keyword, or location, then resolves a verified decision-maker email (CEO/owner first) at each company domain through Anymail Finder.",
  category: "Sequence",
  estimatedCostNote:
    "Treg company search + Anymail Finder decision-maker email (charged only on a valid find). Spend is recorded as treg.calls.",
  fields: [
    { name: "query", label: "Clinic Description / Query", type: "text", placeholder: "med spas in Ohio", default: "med spas in Ohio", required: true },
    { name: "industry", label: "Industry (Optional)", type: "text", placeholder: "Health, Wellness and Fitness", default: "" },
    { name: "city", label: "City (Optional)", type: "text", placeholder: "Columbus", default: "" },
    { name: "state", label: "State (Optional)", type: "text", placeholder: "Ohio", default: "" },
    { name: "country", label: "Country", type: "text", placeholder: "US", default: "US" },
    { name: "limit", label: "Max Companies", type: "number", default: 10 },
    {
      name: "categories",
      label: "Decision-Maker Role Order",
      type: "select",
      default: "ceo,operations,finance",
      options: [
        { label: "CEO / Owner / Founder first", value: "ceo,operations,finance" },
        { label: "Operations / Administration first", value: "operations,ceo,finance" },
        { label: "Finance first", value: "finance,operations,ceo" },
      ],
    },
    { name: "max_contacts", label: "Max Companies to Resolve Emails For", type: "number", default: 8 },
  ],
  steps: [
    {
      key: "companies",
      label: "Treg company sourcing",
      description: "Source clinics matching the description, industry, and location.",
      type: "treg",
      providerId: "treg",
      toolId: "companies-search",
      buildInput: (input) => ({
        input: {
          query: input.query,
          industry: input.industry || undefined,
          city: input.city || undefined,
          state: input.state || undefined,
          country: input.country || "US",
          limit: input.limit,
        },
      }),
    },
    {
      key: "decision_maker_emails",
      label: "Anymail Finder decision-maker verified email",
      description: "Resolve a verified decision-maker email at each company domain.",
      type: "treg",
      providerId: "treg",
      toolId: "decision-maker-email",
      buildInput: (input, context) => {
        const domains = context.domains.slice(0, Math.max(Number(input.max_contacts || 8), 1));
        if (!domains.length) return { skip: "No company domains were discovered in the previous step." };
        const categories = splitList(input.categories);
        return { inputs: domains.map((domain) => ({ domain, categories })) };
      },
    },
    {
      key: "summary",
      label: "Resolved contacts output",
      description: "Final output: sourced companies with verified decision-maker emails.",
      type: "summary",
      buildInput: () => ({ input: {} }),
    },
  ],
};

const domainsToVerifiedContacts: WorkflowDefinition = {
  id: "sequence-domains-to-verified-contacts",
  kind: "sequence",
  name: "Domains → Decision Makers → Verified Contacts",
  shortDescription: "Paste clinic domains → Treg people search → verified work emails + optional phones.",
  description:
    "Skip discovery: provide a list of clinic domains and chain Treg people search into verified work-email and optional phone resolution for every named decision maker found.",
  category: "Sequence",
  estimatedCostNote:
    "Treg people search + email find (+ optional phone find). Each call is capped by TREG_ROUTE_MAX_COST_USD and tracked as treg.calls.",
  fields: [
    {
      name: "domains",
      label: "Clinic Domains (one per line or comma-separated)",
      type: "text",
      placeholder: "glowaesthetics.com\nbuckeyeskin.com",
      default: "",
      required: true,
    },
    { name: "title", label: "Decision-Maker Roles", type: "select", default: "Owner, Medical Director, Practice Manager", options: titleOptions },
    { name: "max_people_per_company", label: "Max People per Company", type: "number", default: 2 },
    { name: "max_contacts", label: "Max Contacts to Resolve", type: "number", default: 8 },
    phoneField,
  ],
  steps: [
    {
      key: "decision_makers",
      label: "Treg decision-maker search",
      description: "Find owners and directors at each submitted domain.",
      type: "treg",
      providerId: "treg",
      toolId: "people-search",
      buildInput: (input) => {
        const domains = domainList(input.domains);
        if (!domains.length) return { skip: "No valid domains were provided." };
        return {
          inputs: domains.map((domain) => ({
            domain,
            title: String(input.title || ""),
            limit: Math.max(Number(input.max_people_per_company || 2), 1),
          })),
        };
      },
    },
    {
      key: "work_emails",
      label: "Treg verified work-email resolution",
      description: "Find and verify on-domain work emails for each decision maker.",
      type: "treg",
      providerId: "treg",
      toolId: "email-find",
      buildInput: (input, context) => {
        const inputs = personInputs(context, Math.max(Number(input.max_contacts || 8), 1));
        if (!inputs.length) return { skip: "No named decision makers with a domain or LinkedIn profile were found." };
        return { inputs };
      },
    },
    {
      key: "phones",
      label: "Treg direct phone resolution (optional)",
      description: "Resolve direct or mobile phone numbers for the same people.",
      type: "treg",
      providerId: "treg",
      toolId: "phone-find",
      buildInput: (input, context) => {
        if (String(input.resolve_phone) !== "yes") return { skip: "Phone resolution is disabled for this run." };
        const inputs = personInputs(context, Math.max(Number(input.max_contacts || 8), 1), true);
        if (!inputs.length) return { skip: "No contacts eligible for phone resolution." };
        return { inputs };
      },
    },
    {
      key: "summary",
      label: "Resolved contacts output",
      description: "Final output: decision makers with verified emails and phones.",
      type: "summary",
      buildInput: () => ({ input: {} }),
    },
  ],
};

const SEQUENCE_DEFINITIONS: WorkflowDefinition[] = [
  clinicToVerifiedContact,
  nppesToVerifiedContact,
  companyToDecisionMakerEmail,
  domainsToVerifiedContacts,
];

export function listSequenceDefinitions(): WorkflowDefinition[] {
  return SEQUENCE_DEFINITIONS;
}

export function getSequenceDefinition(id: string): WorkflowDefinition | undefined {
  return SEQUENCE_DEFINITIONS.find((definition) => definition.id === id);
}
