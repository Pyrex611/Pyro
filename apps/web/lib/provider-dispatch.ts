import "server-only";
import type { Pool } from "pg";
import type { LeadCandidate, RawRecord } from "@pyro/core";
import {
  searchMoltsetsPeople,
  searchMoltsetsCompanies,
  findDecisionMakersForDomains,
  moltsetsLinkedinToBestEmail,
  moltsetsLinkedinToMobilePhone,
  VALID_SENIORITIES,
  moltsetsLinkedinToBusinessEmail,
  moltsetsLinkedinToBestPersonalEmail,
  moltsetsReverseEmailLookup,
  moltsetsReverseLinkedinLookup,
  moltsetsSearchLinkedinProfile,
  moltsetsSearchBusinessEmailByName,
  moltsetsSearchBusinessProfileByName,
  moltsetsEmailToLinkedin,
} from "./providers/moltsets";
import {
  searchTregMapsPlaces,
  searchTregCompanies,
  searchTregPeople,
  enrichTregPerson,
  findTregWorkEmail,
  findTregPhone,
  findTregDecisionMakerEmail,
} from "./providers/treg";

export async function executeTregTool(toolId: string, input: Record<string, any>) {
  if (toolId === "maps-places") {
    return searchTregMapsPlaces({
      query: String(input.query || input.q || "med spa"),
      country: input.country ? String(input.country) : undefined,
    });
  }
  if (toolId === "companies-search") {
    return searchTregCompanies({
      query: input.query ? String(input.query) : undefined,
      industry: input.industry ? String(input.industry) : undefined,
      keywords: input.keywords ? String(input.keywords) : undefined,
      city: input.city ? String(input.city) : undefined,
      state: input.state ? String(input.state) : undefined,
      country: input.country ? String(input.country) : undefined,
      limit: Number(input.limit || 10),
    });
  }
  if (toolId === "people-search") {
    return searchTregPeople({
      domain: input.domain ? String(input.domain) : undefined,
      title: Array.isArray(input.title)
        ? input.title.map(String)
        : input.title
          ? String(input.title)
          : undefined,
      location: input.location ? String(input.location) : undefined,
      query: input.query ? String(input.query) : undefined,
      country: input.country ? String(input.country) : undefined,
      limit: Number(input.limit || 10),
    });
  }
  if (toolId === "people-enrich") {
    return enrichTregPerson({
      linkedinUrl: input.linkedinUrl ? String(input.linkedinUrl) : input.linkedin_url ? String(input.linkedin_url) : undefined,
      domain: input.domain ? String(input.domain) : undefined,
      fullName: input.fullName ? String(input.fullName) : input.full_name ? String(input.full_name) : undefined,
      email: input.email ? String(input.email) : undefined,
    });
  }
  if (toolId === "email-find") {
    return findTregWorkEmail({
      domain: input.domain ? String(input.domain) : undefined,
      fullName: input.fullName ? String(input.fullName) : input.full_name ? String(input.full_name) : undefined,
      linkedinUrl: input.linkedinUrl ? String(input.linkedinUrl) : input.linkedin_url ? String(input.linkedin_url) : undefined,
    });
  }
  if (toolId === "phone-find") {
    return findTregPhone({
      domain: input.domain ? String(input.domain) : undefined,
      fullName: input.fullName ? String(input.fullName) : input.full_name ? String(input.full_name) : undefined,
      linkedinUrl: input.linkedinUrl ? String(input.linkedinUrl) : input.linkedin_url ? String(input.linkedin_url) : undefined,
      email: input.email ? String(input.email) : undefined,
    });
  }
  if (toolId === "decision-maker-email") {
    return findTregDecisionMakerEmail({
      domain: input.domain ? String(input.domain) : undefined,
      companyName: input.companyName
        ? String(input.companyName)
        : input.company_name
          ? String(input.company_name)
          : undefined,
      categories: Array.isArray(input.categories)
        ? input.categories.map(String)
        : input.categories
          ? String(input.categories)
              .split(/[\n,]/)
              .map((c) => c.trim())
              .filter(Boolean)
          : undefined,
    });
  }
  throw new Error(`No Treg dispatcher registered for tool: ${toolId}`);
}

export async function loadExcludedDomains(pool: Pick<Pool, "query">): Promise<string[]> {
  try {
    const suppRes = await pool.query(`SELECT value FROM suppression WHERE kind = 'domain' LIMIT 100`);
    return suppRes.rows.map((r: any) => String(r.value).trim().toLowerCase()).filter(Boolean);
  } catch {
    return [];
  }
}

export async function executeMoltsetsTool(
  toolId: string,
  input: Record<string, any>,
  options: { excludedDomains?: string[] } = {}
): Promise<{ rawRecords: RawRecord[]; candidates: LeadCandidate[]; metadata?: any }> {
  const excludedDomains = options.excludedDomains ?? [];

  if (toolId === "search_people") {
    let seniority: string[] | undefined;
    if (input.seniority_preset === "all_executives") {
      seniority = ["Owner", "C Suite", "Partner", "VP", "Head", "Director"];
    } else if (input.seniority_preset === "owners_only") {
      seniority = ["Owner", "Partner"];
    } else if (input.seniority_preset === "c_suite_only") {
      seniority = ["C Suite"];
    } else if (input.seniority_preset === "any") {
      seniority = [...VALID_SENIORITIES];
    } else if (Array.isArray(input.seniority)) {
      seniority = input.seniority.map(String);
    }

    return searchMoltsetsPeople({
      query: input.query ? String(input.query) : undefined,
      title: input.title ? String(input.title) : undefined,
      company_domain: input.company_domain,
      country: input.country ? String(input.country) : "United States",
      state: input.state ? String(input.state) : undefined,
      seniority,
      industry: input.industry ? String(input.industry) : undefined,
      employee_range: input.employee_range ? String(input.employee_range) : undefined,
      limit: Number(input.limit || 20),
      maxPerCompany: Number(input.maxPerCompany || 2),
      exclude_company_domain: excludedDomains,
    });
  }

  if (toolId === "batch_domains") {
    const domainList = String(input.domains || "")
      .split(/[\n,]/)
      .map((d) => d.trim().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, ""))
      .filter(Boolean);

    return findDecisionMakersForDomains(domainList, {
      title: input.title ? String(input.title) : undefined,
      limit: Number(input.limit || 25),
      maxPerCompany: Number(input.maxPerCompany || 2),
      excludedDomains,
    });
  }

  if (toolId === "search_companies") {
    return searchMoltsetsCompanies({
      query: input.query ? String(input.query) : "med spa",
      industry: input.industry ? String(input.industry) : undefined,
      limit: Number(input.limit || 10),
      offset: input.offset ? Number(input.offset) : undefined,
    });
  }

  if (toolId === "linkedin_to_best_email") {
    return moltsetsLinkedinToBestEmail(String(input.linkedin_url || ""));
  }
  if (toolId === "linkedin_to_business_email") {
    return moltsetsLinkedinToBusinessEmail(String(input.linkedin_url || ""));
  }
  if (toolId === "linkedin_to_mobile_phone") {
    return moltsetsLinkedinToMobilePhone(String(input.linkedin_url || ""));
  }
  if (toolId === "linkedin_to_best_personal_email_usa") {
    return moltsetsLinkedinToBestPersonalEmail(String(input.linkedin_url || ""));
  }
  if (toolId === "reverse_email_lookup") {
    return moltsetsReverseEmailLookup(String(input.email || ""));
  }
  if (toolId === "reverse_linkedin_lookup") {
    return moltsetsReverseLinkedinLookup(
      String(input.linkedin_url || ""),
      String(input.includeExperience) === "true"
    );
  }
  if (toolId === "email_to_linkedin") {
    return moltsetsEmailToLinkedin(String(input.email || ""));
  }
  if (
    toolId === "search_linkedin_profile" ||
    toolId === "search_business_email_by_name" ||
    toolId === "search_business_profile_by_name"
  ) {
    const nameAndCompany = {
      fullName: input.fullName ? String(input.fullName) : undefined,
      companyDomain: String(input.companyDomain || "")
        .replace(/^https?:\/\//, "")
        .replace(/^www\./, "")
        .replace(/\/.*$/, ""),
    };
    if (toolId === "search_linkedin_profile") return moltsetsSearchLinkedinProfile(nameAndCompany);
    if (toolId === "search_business_email_by_name") return moltsetsSearchBusinessEmailByName(nameAndCompany);
    return moltsetsSearchBusinessProfileByName(nameAndCompany, String(input.includeExperience) === "true");
  }

  throw new Error(`No MoltSets dispatcher registered for tool: ${toolId}`);
}
