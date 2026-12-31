export const dynamic = "force-dynamic";

import Link from "next/link";
import { isApifyConfigured, isGmapsConfigured, isMoltsetsConfigured, isTregConfigured } from "@/lib/config";
import { Icon } from "@/components/icons";
import { PageHeader } from "@/components/ui";

interface ProviderCard {
  id: string;
  name: string;
  badge: string;
  description: string;
  tools: string[];
  icon: keyof typeof Icon;
  configured: boolean;
}

export default function SourcesPage() {
  const providers: ProviderCard[] = [
    {
      id: "nppes",
      name: "NPPES Medical Registry",
      badge: "CMS NPI · Free",
      description:
        "Official federal registry: verified legal clinic names, direct phones, addresses, taxonomies, and registered officials.",
      tools: ["Clinic & Taxonomy Search"],
      icon: "database",
      configured: true,
    },
    {
      id: "apify",
      name: "Apify Scraping Hub",
      badge: "Cloud actors",
      description:
        "Managed serverless scrapers for Google Maps, Google SERP, website research, Facebook Ad Library, and LinkedIn jobs.",
      tools: ["Google Maps", "Website Crawler", "SERP + Enrichment", "Ads Library", "LinkedIn Jobs"],
      icon: "plug",
      configured: isApifyConfigured(),
    },
    {
      id: "moltsets",
      name: "MoltSets Contact API",
      badge: "B2B identity",
      description:
        "Decision-maker discovery, reverse lookups, and deliverability-graded emails resolved from domains or profiles.",
      tools: ["People & Company Search", "Batch Domains", "Email & LinkedIn Lookups", "Mobile Phone"],
      icon: "target",
      configured: isMoltsetsConfigured(),
    },
    {
      id: "treg",
      name: "Treg.to Tool Gateway",
      badge: "Pay-per-call catalog",
      description:
        "One token for clinic discovery, company and people search, profile enrichment, verified work emails, phones, and decision-maker emails.",
      tools: ["Maps Places", "Company Search", "People Search", "Enrichment", "Verified Email", "Phone", "DM Email"],
      icon: "sparkles",
      configured: isTregConfigured(),
    },
    {
      id: "gmaps",
      name: "Google Maps Scraper (Self-Hosted)",
      badge: "Cloud Run scraper",
      description: "Self-hosted Google Maps discovery with website enrichment; runs synchronously (1–3 min per scrape).",
      tools: ["Geographic Discovery + Site Enrichment"],
      icon: "globe",
      configured: isGmapsConfigured(),
    },
    {
      id: "mock",
      name: "Synthetic Test Generator",
      badge: "Local tool",
      description: "Generates deterministic sample leads so the pipeline can be validated without API credits.",
      tools: ["Synthetic MedSpa Discovery"],
      icon: "sparkles",
      configured: true,
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Sources"
        description="Provider hubs for discovery, web research, and contact resolution. Each tool runs with explicit inputs and cost accounting."
      />

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {providers.map((provider) => {
          const ProviderIcon = Icon[provider.icon];
          return (
            <Link
              key={provider.id}
              href={`/sources/${provider.id}`}
              className="card card-interactive group flex h-full flex-col justify-between no-underline"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-subtle text-brand">
                    <ProviderIcon size={19} />
                  </span>
                  <span
                    className={`badge ${provider.configured ? "badge-success" : "badge-neutral"}`}
                  >
                    <span className="badge-dot" />
                    {provider.configured ? "Ready" : "Not configured"}
                  </span>
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[15px] font-semibold tracking-tight text-ink">{provider.name}</h2>
                  </div>
                  <div className="mt-0.5 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                    {provider.badge}
                  </div>
                </div>
                <p className="text-xs leading-5 text-ink-secondary">{provider.description}</p>
                <div className="flex flex-wrap gap-1.5">
                  {provider.tools.map((tool) => (
                    <span
                      key={tool}
                      className="rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 text-[11px] font-medium text-ink-secondary"
                    >
                      {tool}
                    </span>
                  ))}
                </div>
              </div>
              <div className="mt-5 flex items-center justify-between border-t border-[var(--border)] pt-3">
                <span className="font-mono text-[11px] text-ink-muted">{provider.id}</span>
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-brand">
                  Open hub
                  <Icon.arrowRight size={14} className="transition-transform duration-150 group-hover:translate-x-0.5" />
                </span>
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
