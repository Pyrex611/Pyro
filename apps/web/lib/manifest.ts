import { NPPES_NICHE_PRESETS } from "@/lib/providers/nppes";
import { US_STATES } from "@/lib/us-states";

export type FieldType = "text" | "number" | "select";

export interface FieldDefinition {
  name: string;
  label: string;
  type: FieldType;
  placeholder?: string;
  default: unknown;
  options?: { label: string; value: string }[];
  helperText?: string;
  required?: boolean;
}

export interface ToolManifest {
  id: string;
  name: string;
  description: string;
  fields: FieldDefinition[];
}

export interface ProviderManifest {
  id: string;
  name: string;
  badge: string;
  description: string;
  missingConfigNotice?: string;
  tools: ToolManifest[];
}

// 1. NPPES FEDERAL MEDICAL REGISTRY ($0.00 FREE PUBLIC API)
export const nppesManifest: ProviderManifest = {
  id: "nppes",
  name: "NPPES Medical Registry (CMS NPI)",
  badge: "Federal Gold Standard ($0.00)",
  description: "Official CMS National Provider Identifier database: 100% verified legal clinic names, official direct phones, physical addresses, and licensed Medical Directors.",
  tools: [
    {
      id: "search_npi",
      name: "Physician & Clinic Taxonomy Search",
      description: "Discover verified medical practices and directors across US cities and states with official CMS taxonomy codes.",
      fields: [
        { name: "city", label: "City", type: "text", placeholder: "Columbus", default: "Columbus" },
        { name: "state", label: "State", type: "select", default: "OH", options: US_STATES },
        {
          name: "taxonomy_description",
          label: "Niche",
          type: "select",
          default: "Dental",
          options: NPPES_NICHE_PRESETS.map((p) => ({ label: p.label, value: p.value })),
          helperText:
            "\"Practice/Clinic\" options return the clinic's real name + its registered decision-maker in one record (Dental, Therapeutic, Physical Therapy & Audiology; NPPES has no clinic-level record type for MedSpas, Chiropractic, Weight Loss, or HRT, so those options search the individual clinician instead and won't show a clinic name attached; that's a gap in what NPPES tracks, not a bug here). Selecting a niche also sets Entity Type below for you - you can still override it.",
        },
        {
          name: "enumeration_type",
          label: "Entity Type",
          type: "select",
          default: "NPI-2",
          options: [
            { label: "Organizations & Clinics Only (NPI-2) - recommended for Dental/Therapeutic", value: "NPI-2" },
            { label: "Individual Doctors Only (NPI-1) - required for MedSpa niches", value: "NPI-1" },
            { label: "All Entities (mixes clinics and individuals)", value: "" },
          ],
        },
        { name: "postal_code", label: "ZIP Code (Optional)", type: "text", placeholder: "43215", default: "" },
        {
          name: "limit",
          label: "Max Records (Up to 1,200)",
          type: "number",
          default: 20,
          helperText: "NPPES returns at most 200 records per request. Pyro pages through up to 1,200 records per query (the CMS API ceiling); narrow by ZIP code or taxonomy when a query hits that cap.",
        },
      ],
    },
  ],
};

// 2. APIFY SCRAPING HUB
export const apifyManifest: ProviderManifest = {
  id: "apify",
  name: "Apify Scraping Hub",
  badge: "Cloud Actor Container",
  description: "Managed serverless actors: Facebook Ad Library, LinkedIn Jobs, B2B Lead Enricher, and Google Search.",
  missingConfigNotice: "APIFY_TOKEN is missing. Please add it to your environment variables.",
  tools: [
    {
      id: "facebook-ads",
      name: "Facebook Ads Library Scraper",
      description: "Scrapes active commercial ad campaigns, creatives, impressions, and advertiser links.",
      fields: [
        { name: "query", label: "Search Phrase or Facebook Page URL", type: "text", placeholder: "MedSpa in Ohio", default: "MedSpa in Ohio" },
        { name: "country", label: "Target Country Code", type: "select", default: "ALL", options: [{ label: "All Countries", value: "ALL" }, { label: "United States (US)", value: "US" }] },
        { name: "count", label: "Max Ads to Scrape", type: "number", default: 20 },
      ],
    },
    {
      id: "linkedin-jobs",
      name: "LinkedIn Jobs Hiring Scraper",
      description: "Extracts practices hiring for key roles (Medical Director, Esthetician) with recruiter contacts.",
      fields: [
        { name: "keywords", label: "Job Title or Role", type: "text", placeholder: "Medical Director", default: "Medical Director" },
        { name: "location", label: "Target Location", type: "text", placeholder: "Columbus, OH", default: "Columbus, OH" },
        { name: "limit", label: "Max Jobs to Scrape", type: "number", default: 20 },
      ],
    },
    {
      id: "google-search",
      name: "Google Search Results Scraper",
      description: "Extracts organic search results and filters out national directories (Expedia, TripAdvisor).",
      fields: [
        { name: "queries", label: "Google Search Queries", type: "text", placeholder: "med spas in Columbus OH", default: "med spas in Columbus OH" },
        { name: "countryCode", label: "Country Code", type: "select", default: "us", options: [{ label: "United States (us)", value: "us" }] },
        { name: "maxPagesPerQuery", label: "Max Pages per Query", type: "number", default: 1 },
      ],
    },
    {
      id: "google-maps",
      name: "Google Maps Local Discovery",
      description: "Finds local practices with website, phone, rating, review count, and address. Best first paid step after NPPES for domain and local-presence resolution.",
      fields: [
        { name: "city", label: "City & State", type: "text", placeholder: "Columbus, OH", default: "Columbus, OH" },
        { name: "keyword", label: "Keyword", type: "text", placeholder: "med spa", default: "med spa" },
        { name: "maxResults", label: "Max Places", type: "number", default: 20 },
      ],
    },
    {
      id: "website-crawler",
      name: "Website Content Crawler (Clinic Research)",
      description: "Crawls a clinic's public pages and extracts contact emails, phone numbers, and page text for research and qualification.",
      fields: [
        { name: "url", label: "Website URL", type: "text", placeholder: "https://glow-aesthetics.com", default: "", required: true },
        { name: "companyName", label: "Company Name (Optional)", type: "text", placeholder: "Glow Aesthetics", default: "" },
        { name: "maxCrawlPages", label: "Max Pages", type: "number", default: 5 },
      ],
    },
    {
      id: "serp-leads",
      name: "Google SERP + Lead Enrichment (Cheap)",
      description: "Scrapes Google search results for your niche + area ($1.20/1,000 pages). Optionally visits each business's own site (free, best-effort) to pull a contact email and flag whether they already take online payments - a strong buying-signal filter for prioritizing outreach.",
      fields: [
        {
          name: "queries",
          label: "Search Queries (one per line)",
          type: "text",
          placeholder: "med spas near Columbus OH\ndental clinics Columbus OH\ntherapists Columbus OH",
          default: "med spas near Columbus OH",
          helperText: "One query per line. Google operators work directly in a line (site:, intitle:, \"exact phrase\").",
        },
        {
          name: "countryCode",
          label: "Country Code",
          type: "select",
          default: "US",
          options: [
            { label: "United States (US)", value: "US" },
            { label: "Canada (CA)", value: "CA" },
            { label: "United Kingdom (GB)", value: "GB" },
          ],
        },
        { name: "maxPagesPerQuery", label: "Pages per Query", type: "number", default: 1 },
        {
          name: "enrichEmails",
          label: "Enrich Each Result with a Contact Email?",
          type: "select",
          default: "false",
          options: [
            { label: "No - SERP only (fastest, cheapest)", value: "false" },
            { label: "Yes - free, best-effort site scrape for a contact email", value: "true" },
          ],
        },
        {
          name: "qualifyByPayment",
          label: "Flag Businesses Already Taking Online Payments?",
          type: "select",
          default: "false",
          options: [
            { label: "No", value: "false" },
            { label: "Yes - detects Stripe/Shopify/PayPal etc. (free, requires enrichment above)", value: "true" },
          ],
          helperText: "Only runs when email enrichment is set to Yes - no extra cost or time when it does.",
        },
      ],
    },
  ],
};

// 3. MOLTSETS CONTACT API
export const moltsetsManifest: ProviderManifest = {
  id: "moltsets",
  name: "MoltSets Contact API",
  badge: "B2B Identity Container",
  description: "B2B search & identity resolution: Decision-maker discovery, batch domain lookup, and deliverability-graded emails.",
  missingConfigNotice: "MOLTSETS_API_KEY is missing. Please add it to your environment variables.",
  tools: [
    {
      id: "search_people",
      name: "Decision-Maker & Doctor Search (search_people)",
      description: "Search clinic owners and directors across job titles, states, and industries with deliverability-graded emails.",
      fields: [
        { name: "title", label: "Job Title", type: "text", placeholder: "Medical Director, Owner, Physician", default: "Medical Director" },
        {
          name: "seniority_preset",
          label: "Seniority Filter",
          type: "select",
          default: "all_executives",
          options: [
            { label: "All Executives (Owner, C-Suite, VP, Partner, Director)", value: "all_executives" },
            { label: "Owners & Partners Only", value: "owners_only" },
            { label: "Any Seniority", value: "any" },
          ],
        },
        { name: "country", label: "Country", type: "text", placeholder: "United States", default: "United States" },
        { name: "state", label: "State (Optional)", type: "text", placeholder: "Ohio, Texas, California", default: "" },
        {
          name: "maxPerCompany",
          label: "Max Contacts Per Practice",
          type: "select",
          default: "2",
          options: [
            { label: "Max 1 per company", value: "1" },
            { label: "Max 2 per company (Recommended)", value: "2" },
            { label: "Unlimited", value: "99" },
          ],
        },
        { name: "limit", label: "Result Count (Max 100)", type: "number", default: 20 },
      ],
    },
    {
      id: "search_companies",
      name: "Company Search (search_companies)",
      description: "Search for clinics/practices directly by name or keyword, independent of a known decision-maker.",
      fields: [
        { name: "query", label: "Company Name or Keyword", type: "text", placeholder: "med spa, dental clinic, therapy practice", default: "med spa" },
        { name: "limit", label: "Result Count (Max 25)", type: "number", default: 10 },
      ],
    },
    {
      id: "batch_domains",
      name: "Batch Decision-Makers Across Companies",
      description: "Paste up to 100 clinic domains. Fetches senior executives across all companies in a single request.",
      fields: [
        { name: "domains", label: "Company Domains", type: "text", placeholder: "glowaesthetics.com, buckeyeskin.com", default: "" },
        { name: "title", label: "Job Title Filter (Optional)", type: "text", placeholder: "Medical Director, Owner", default: "" },
        { name: "limit", label: "Result Limit (Max 25)", type: "number", default: 25 },
      ],
    },
    {
      id: "linkedin_to_best_email",
      name: "LinkedIn to Best Business Email",
      description: "Resolves deliverability-graded business email (Grade A-D) from a direct LinkedIn profile URL.",
      fields: [
        { name: "linkedin_url", label: "LinkedIn Profile URL", type: "text", placeholder: "https://linkedin.com/in/username", default: "" },
      ],
    },
    {
      id: "linkedin_to_business_email",
      name: "LinkedIn to Business Email (Work Only)",
      description: "Same as 'LinkedIn to Best Email' but never falls back to a personal inbox - only returns a corporate work address.",
      fields: [
        { name: "linkedin_url", label: "LinkedIn Profile URL", type: "text", placeholder: "https://linkedin.com/in/username", default: "" },
      ],
    },
    {
      id: "linkedin_to_mobile_phone",
      name: "LinkedIn to Mobile Phone",
      description: "Resolves a carrier-verified mobile phone number for a LinkedIn profile. Uses phone tokens (separate from record tokens).",
      fields: [
        { name: "linkedin_url", label: "LinkedIn Profile URL", type: "text", placeholder: "https://linkedin.com/in/username", default: "" },
      ],
    },
    {
      id: "linkedin_to_best_personal_email_usa",
      name: "LinkedIn to Best Personal Email (US-only)",
      description: "Highest-confidence personal email (Gmail/iCloud etc.) for a LinkedIn profile - the best choice for a contact who may have left their employer.",
      fields: [
        { name: "linkedin_url", label: "LinkedIn Profile URL", type: "text", placeholder: "https://linkedin.com/in/username", default: "" },
      ],
    },
    {
      id: "reverse_email_lookup",
      name: "Reverse Email Lookup",
      description: "Turns a bare email (e.g. one your SERP or website scraper found) into a full profile: name, title, seniority, company, and LinkedIn URL.",
      fields: [
        { name: "email", label: "Email Address", type: "text", placeholder: "contact@clinic.com", default: "" },
      ],
    },
    {
      id: "reverse_linkedin_lookup",
      name: "Reverse LinkedIn Lookup (Most Complete)",
      description: "MoltSets' richest single-call enrichment: name, title, seniority, business + personal email, and full company firmographics (industry, headcount, revenue) from one LinkedIn URL.",
      fields: [
        { name: "linkedin_url", label: "LinkedIn Profile URL", type: "text", placeholder: "https://linkedin.com/in/username", default: "" },
        {
          name: "includeExperience",
          label: "Include Full Job History?",
          type: "select",
          default: "false",
          options: [{ label: "No", value: "false" }, { label: "Yes", value: "true" }],
        },
      ],
    },
    {
      id: "email_to_linkedin",
      name: "Email to LinkedIn",
      description: "Resolves a bare email to its highest-confidence LinkedIn profile URL.",
      fields: [
        { name: "email", label: "Email Address", type: "text", placeholder: "contact@clinic.com", default: "" },
      ],
    },
    {
      id: "search_linkedin_profile",
      name: "Find LinkedIn Profile by Name + Domain",
      description: "The NPPES chain: have a decision-maker's name from NPPES and the clinic's website domain? Find their LinkedIn URL directly.",
      fields: [
        { name: "fullName", label: "Full Name", type: "text", placeholder: "Dr. Sarah Vance", default: "" },
        { name: "companyDomain", label: "Company Domain", type: "text", placeholder: "glowaesthetics.com", default: "" },
      ],
    },
    {
      id: "search_business_email_by_name",
      name: "Find Business Email by Name + Domain",
      description: "Same chain as above, but goes straight to a work email - no LinkedIn URL needed first.",
      fields: [
        { name: "fullName", label: "Full Name", type: "text", placeholder: "Dr. Sarah Vance", default: "" },
        { name: "companyDomain", label: "Company Domain", type: "text", placeholder: "glowaesthetics.com", default: "" },
      ],
    },
    {
      id: "search_business_profile_by_name",
      name: "Find Full Business Profile by Name + Domain",
      description: "Same chain, returning the full enriched profile (title, firmographics, emails) rather than just an email.",
      fields: [
        { name: "fullName", label: "Full Name", type: "text", placeholder: "Dr. Sarah Vance", default: "" },
        { name: "companyDomain", label: "Company Domain", type: "text", placeholder: "glowaesthetics.com", default: "" },
        {
          name: "includeExperience",
          label: "Include Full Job History?",
          type: "select",
          default: "false",
          options: [{ label: "No", value: "false" }, { label: "Yes", value: "true" }],
        },
      ],
    },
  ],
};

// 4b. TREG.TO TOOL GATEWAY (pay-per-call routed provider + catalog tools)
export const tregManifest: ProviderManifest = {
  id: "treg",
  name: "Treg.to Tool Gateway",
  badge: "Pay-per-call catalog",
  description:
    "One token across verified lead-discovery and contact providers: Google Maps places, company and people search, profile enrichment, verified work emails, phones, and decision-maker emails.",
  missingConfigNotice: "TREG_TOKEN is missing. Add it to your environment variables to enable Treg tools.",
  tools: [
    {
      id: "maps-places",
      name: "Google Maps Clinic Discovery (treg.google.serp.maps)",
      description:
        "Find local clinics by keyword and location. Routed across providers and returns places with website, phone, address, rating, and reviews.",
      fields: [
        {
          name: "query",
          label: "Search Query",
          type: "text",
          placeholder: "med spa in Columbus, OH",
          default: "med spa in Columbus, OH",
          required: true,
        },
        {
          name: "country",
          label: "Country Code",
          type: "select",
          default: "us",
          options: [
            { label: "United States (us)", value: "us" },
            { label: "Canada (ca)", value: "ca" },
            { label: "United Kingdom (gb)", value: "gb" },
          ],
        },
      ],
    },
    {
      id: "companies-search",
      name: "Company Sourcing (treg.companies.search)",
      description:
        "Source clinics and practices by industry, keywords, location, or a free-text description. Routed across 26 providers.",
      fields: [
        { name: "query", label: "Description / Free-text Query", type: "text", placeholder: "med spas in Ohio", default: "med spas in Ohio" },
        { name: "industry", label: "Industry", type: "text", placeholder: "Health, Wellness and Fitness", default: "" },
        { name: "keywords", label: "Keywords", type: "text", placeholder: "med spa, aesthetics", default: "" },
        { name: "city", label: "City", type: "text", placeholder: "Columbus", default: "" },
        { name: "state", label: "State", type: "text", placeholder: "Ohio", default: "" },
        { name: "country", label: "Country", type: "text", placeholder: "US", default: "US" },
        { name: "limit", label: "Max Companies", type: "number", default: 10 },
      ],
    },
    {
      id: "people-search",
      name: "Decision-Maker Search (treg.people.search)",
      description:
        "Find owners, directors, and executives at a clinic domain or by title and location. Returns names, titles, LinkedIn profiles, and emails when surfaced.",
      fields: [
        { name: "domain", label: "Company Domain (Optional)", type: "text", placeholder: "glowaesthetics.com", default: "" },
        { name: "title", label: "Job Title(s)", type: "text", placeholder: "Owner, Medical Director", default: "Owner, Medical Director" },
        { name: "location", label: "Location (Optional)", type: "text", placeholder: "Columbus, Ohio", default: "" },
        { name: "query", label: "Free-text Description (Optional)", type: "text", placeholder: "clinic owners in Ohio", default: "" },
        { name: "limit", label: "Max People", type: "number", default: 10 },
      ],
    },
    {
      id: "people-enrich",
      name: "Profile Enrichment (treg.people.enrich)",
      description:
        "Enrich a person from LinkedIn URL, email, or name + domain into a full profile: title, company, location, LinkedIn, and contacts.",
      fields: [
        { name: "linkedinUrl", label: "LinkedIn URL (Optional)", type: "text", placeholder: "https://www.linkedin.com/in/username", default: "" },
        { name: "domain", label: "Company Domain", type: "text", placeholder: "glowaesthetics.com", default: "" },
        { name: "fullName", label: "Full Name", type: "text", placeholder: "Dr. Sarah Vance", default: "" },
        { name: "email", label: "Email (Optional)", type: "text", placeholder: "sarah@glowaesthetics.com", default: "" },
      ],
    },
    {
      id: "email-find",
      name: "Verified Work Email (treg.people.email.find)",
      description:
        "Find a person's work email and verify it. Pro route returns only valid addresses; domain-match is enforced in strict mode.",
      fields: [
        { name: "domain", label: "Company Domain", type: "text", placeholder: "glowaesthetics.com", default: "" },
        { name: "fullName", label: "Full Name", type: "text", placeholder: "Dr. Sarah Vance", default: "" },
        { name: "linkedinUrl", label: "LinkedIn URL (Optional)", type: "text", placeholder: "https://www.linkedin.com/in/username", default: "" },
      ],
    },
    {
      id: "phone-find",
      name: "Phone Number Finder (treg.people.phone.find)",
      description:
        "Resolve a direct or mobile phone number from a LinkedIn URL, email, or name + domain. Pro route checks the number against the person's name.",
      fields: [
        { name: "domain", label: "Company Domain", type: "text", placeholder: "glowaesthetics.com", default: "" },
        { name: "fullName", label: "Full Name", type: "text", placeholder: "Dr. Sarah Vance", default: "" },
        { name: "linkedinUrl", label: "LinkedIn URL (Optional)", type: "text", placeholder: "https://www.linkedin.com/in/username", default: "" },
        { name: "email", label: "Email (Optional)", type: "text", placeholder: "sarah@glowaesthetics.com", default: "" },
      ],
    },
    {
      id: "decision-maker-email",
      name: "Decision-Maker Verified Email (Anymail Finder)",
      description:
        "Find a verified decision-maker email by role category at a clinic domain or company name. Only charged when a valid address is found.",
      fields: [
        { name: "domain", label: "Company Domain", type: "text", placeholder: "glowaesthetics.com", default: "" },
        { name: "companyName", label: "Company Name (if no domain)", type: "text", placeholder: "Glow Aesthetics", default: "" },
        {
          name: "categories",
          label: "Decision-Maker Categories (ordered)",
          type: "select",
          default: "ceo,operations,finance",
          options: [
            { label: "CEO / Owner / Founder first", value: "ceo,operations,finance" },
            { label: "Operations / Administration first", value: "operations,ceo,finance" },
            { label: "Finance first", value: "finance,operations,ceo" },
            { label: "Sales / Marketing first", value: "sales,marketing,ceo" },
          ],
        },
      ],
    },
  ],
};

// 5. SELF-HOSTED GMAPS SCRAPER (Cloud Run service)
export const gmapsManifest: ProviderManifest = {
  id: "gmaps",
  name: "Google Maps Scraper (Self-Hosted)",
  badge: "Live Cloud Run scraper",
  description:
    "Self-hosted Google Maps scraper with website enrichment. Runs synchronously; larger radii may take 1–3 minutes to return results.",
  missingConfigNotice: "GMAPS_SERVICE_URL is not configured. Set the scraper URL to enable this source.",
  tools: [
    {
      id: "legacy-scrape",
      name: "Geographic Discovery & Website Enrichment",
      description: "Discovers local clinic practices and crawls websites for emails and socials.",
      fields: [
        { name: "city", label: "City & State", type: "text", placeholder: "Columbus, OH", default: "Columbus, OH" },
        { name: "keyword", label: "Keyword", type: "text", placeholder: "med spa", default: "med spa" },
        { name: "radius", label: "Radius (Meters)", type: "number", default: 3000 },
      ],
    },
  ],
};

// 5. SYNTHETIC TEST PROVIDER
export const mockManifest: ProviderManifest = {
  id: "mock",
  name: "Synthetic Test Generator",
  badge: "Local Testing Tool",
  description: "Generates realistic, pre-scored healthcare leads for pipeline validation without using API credits.",
  tools: [
    {
      id: "synthetic-medspa",
      name: "Synthetic MedSpa Discovery",
      description: "Creates verified Columbus MedSpa leads with ratings, ad signals, and owner details.",
      fields: [{ name: "count", label: "Number of Leads", type: "number", default: 3 }],
    },
  ],
};

const manifestsMap: Record<string, ProviderManifest> = {
  [nppesManifest.id]: nppesManifest,
  [apifyManifest.id]: apifyManifest,
  [moltsetsManifest.id]: moltsetsManifest,
  [tregManifest.id]: tregManifest,
  [gmapsManifest.id]: gmapsManifest,
  [mockManifest.id]: mockManifest,
};

export function getProviderManifest(id: string): ProviderManifest | undefined {
  return manifestsMap[id];
}

export function getAllProviderManifests(): ProviderManifest[] {
  return Object.values(manifestsMap);
}