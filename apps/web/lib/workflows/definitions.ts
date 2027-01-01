import type { FieldDefinition } from "../manifest";
import { NPPES_NICHE_PRESETS } from "../providers/nppes";
import { US_STATES } from "../us-states";
import { normalizeDomain } from "@pyro/core/normalize";
import { listSequenceDefinitions } from "../sequences/definitions";

export interface ContextPerson {
  name?: string;
  title?: string;
  linkedinUrl?: string;
  domain?: string;
  email?: string;
  phone?: string;
}

export interface WorkflowContext {
  leadIds: string[];
  domains: string[];
  people: ContextPerson[];
  stepOutputs: Record<string, any>;
}

export type StepInputResolution =
  | { input: Record<string, any> }
  | { inputs: Record<string, any>[] }
  | { skip: string };

export interface WorkflowStepDefinition {
  key: string;
  label: string;
  description?: string;
  type: "nppes" | "apify" | "moltsets" | "treg" | "summary";
  providerId?: string;
  toolId?: string;
  buildInput(runInput: Record<string, any>, context: WorkflowContext): StepInputResolution;
}

export interface WorkflowDefinition {
  id: string;
  kind?: "workflow" | "sequence";
  name: string;
  shortDescription: string;
  description: string;
  category: string;
  estimatedCostNote: string;
  fields: FieldDefinition[];
  steps: WorkflowStepDefinition[];
}

export class WorkflowInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowInputError";
  }
}

const taxonomyOptions = NPPES_NICHE_PRESETS.map((preset) => ({
  label: preset.label,
  value: preset.value,
}));

const localClinicAcquisition: WorkflowDefinition = {
  id: "local-clinic-acquisition",
  name: "Local Clinic Acquisition",
  shortDescription: "NPPES → Apify Google Maps → MoltSets decision-makers → qualification summary.",
  description:
    "Finds verified clinics in the CMS NPPES registry, resolves their local web presence and domains with Apify, then enriches decision-makers by domain with MoltSets.",
  category: "Acquisition",
  estimatedCostNote:
    "Apify Google Maps results + MoltSets records. Spend is recorded in the budget ledger; caps apply only when configured in BUDGET_CAPS.",
  fields: [
    { name: "city", label: "City", type: "text", placeholder: "Columbus", default: "Columbus", required: true },
    { name: "state", label: "State", type: "select", default: "OH", options: US_STATES, required: true },
    { name: "postal_code", label: "ZIP Code (Optional)", type: "text", placeholder: "43215", default: "" },
    {
      name: "taxonomy_description",
      label: "NPPES Niche / Taxonomy",
      type: "select",
      default: "Dental Clinic/Center",
      options: taxonomyOptions,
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
    { name: "nppes_limit", label: "NPPES Max Records (up to 1,200)", type: "number", default: 50 },
    { name: "maps_keyword", label: "Apify Maps Keyword", type: "text", placeholder: "dental clinic", default: "dental clinic", required: true },
    { name: "maps_max_results", label: "Apify Maps Max Places", type: "number", default: 20 },
    { name: "moltsets_limit", label: "MoltSets Max Records", type: "number", default: 20 },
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
      key: "moltsets_people",
      label: "MoltSets decision-maker resolution",
      description: "Find owners and directors for the domains discovered by the Maps step.",
      type: "moltsets",
      providerId: "moltsets",
      toolId: "batch_domains",
      buildInput: (input, context) => {
        const domains = context.domains.slice(0, 100);
        if (domains.length === 0) {
          return { skip: "No clinic domains were found by the local discovery step." };
        }
        return {
          input: {
            domains: domains.join("\n"),
            limit: input.moltsets_limit,
            maxPerCompany: 2,
          },
        };
      },
    },
    {
      key: "summary",
      label: "Qualification summary",
      description: "Count total leads, qualified leads, contact channels, and resolved personnel.",
      type: "summary",
      buildInput: () => ({ input: {} }),
    },
  ],
};

const clinicResearch: WorkflowDefinition = {
  id: "clinic-research",
  name: "Clinic Research & Enrichment",
  shortDescription: "Apify website crawl → MoltSets people search → qualification summary.",
  description:
    "Given one clinic website, crawl its public pages for contact channels and research context, then find decision-makers at that domain with MoltSets.",
  category: "Research",
  estimatedCostNote:
    "Apify website crawler pages + MoltSets records. Spend is recorded in the budget ledger; caps apply only when configured in BUDGET_CAPS.",
  fields: [
    {
      name: "website_url",
      label: "Clinic Website URL",
      type: "text",
      placeholder: "https://glow-aesthetics.com",
      default: "",
      required: true,
    },
    { name: "company_name", label: "Clinic Name (Optional)", type: "text", placeholder: "Glow Aesthetics", default: "" },
    { name: "max_pages", label: "Max Pages to Crawl", type: "number", default: 5 },
    { name: "moltsets_limit", label: "MoltSets Max Records", type: "number", default: 10 },
  ],
  steps: [
    {
      key: "website_crawl",
      label: "Apify website content crawl",
      description: "Crawl public pages and extract emails, phones, and page text.",
      type: "apify",
      providerId: "apify",
      toolId: "website-crawler",
      buildInput: (input) => ({
        input: {
          url: input.website_url,
          companyName: input.company_name || undefined,
          maxCrawlPages: input.max_pages,
        },
      }),
    },
    {
      key: "decision_makers",
      label: "MoltSets people search",
      description: "Find executives and owners associated with the website domain.",
      type: "moltsets",
      providerId: "moltsets",
      toolId: "search_people",
      buildInput: (input) => {
        const domain = normalizeDomain(input.website_url);
        if (!domain) {
          return { skip: `Could not derive a domain from "${input.website_url}".` };
        }
        return {
          input: {
            company_domain: [domain],
            country: "United States",
            seniority_preset: "all_executives",
            limit: input.moltsets_limit,
            maxPerCompany: 2,
          },
        };
      },
    },
    {
      key: "summary",
      label: "Qualification summary",
      description: "Summarize captured contacts, emails, domains, and decision-makers.",
      type: "summary",
      buildInput: () => ({ input: {} }),
    },
  ],
};

const WORKFLOW_DEFINITIONS: WorkflowDefinition[] = [localClinicAcquisition, clinicResearch];

export function getWorkflowDefinition(id: string): WorkflowDefinition | undefined {
  return (
    WORKFLOW_DEFINITIONS.find((def) => def.id === id) ||
    listSequenceDefinitions().find((def) => def.id === id)
  );
}

export function listWorkflowDefinitions(): WorkflowDefinition[] {
  return WORKFLOW_DEFINITIONS;
}

export function listAllWorkflowDefinitions(): WorkflowDefinition[] {
  return [...WORKFLOW_DEFINITIONS, ...listSequenceDefinitions()];
}

export function normalizeWorkflowInput(
  definition: WorkflowDefinition,
  raw: unknown
): Record<string, any> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new WorkflowInputError("Workflow input must be an object.");
  }
  const values = raw as Record<string, unknown>;
  const normalized: Record<string, any> = {};

  for (const field of definition.fields) {
    const rawValue = values[field.name];
    if (field.type === "number") {
      const candidate =
        rawValue === undefined || rawValue === null || rawValue === ""
          ? Number(field.default)
          : Number(rawValue);
      if (!Number.isFinite(candidate)) {
        throw new WorkflowInputError(`Field "${field.label}" must be a number.`);
      }
      normalized[field.name] = candidate;
    } else {
      const value =
        rawValue === undefined || rawValue === null
          ? String(field.default ?? "")
          : String(rawValue).trim();
      if (field.required && !value) {
        throw new WorkflowInputError(`Field "${field.label}" is required.`);
      }
      if (
        field.type === "select" &&
        field.options &&
        value !== "" &&
        !field.options.some((option) => option.value === value)
      ) {
        throw new WorkflowInputError(`Field "${field.label}" has an unsupported option.`);
      }
      normalized[field.name] = value;
    }
  }

  return normalized;
}

export function toPublicWorkflowDefinition(definition: WorkflowDefinition) {
  return {
    id: definition.id,
    kind: definition.kind ?? "workflow",
    name: definition.name,
    shortDescription: definition.shortDescription,
    description: definition.description,
    category: definition.category,
    estimatedCostNote: definition.estimatedCostNote,
    fields: definition.fields,
    steps: definition.steps.map((step) => ({
      key: step.key,
      label: step.label,
      description: step.description,
      type: step.type,
      providerId: step.providerId,
      toolId: step.toolId,
    })),
  };
}
