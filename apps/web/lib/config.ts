export const config = {
  databaseUrl: (process.env.DATABASE_URL ?? "").trim(),
  apifyToken: (process.env.APIFY_TOKEN ?? "").trim(),
  moltsetsApiKey: (process.env.MOLTSETS_API_KEY ?? "").trim(),
  tregToken: (process.env.TREG_TOKEN ?? "").trim(),
  tregRouteMaxCostUsd: (() => {
    const n = Number.parseFloat((process.env.TREG_ROUTE_MAX_COST_USD ?? "").trim());
    return Number.isFinite(n) && n > 0 ? n : 0.05;
  })(),
  gmapsServiceUrl: (
    process.env.GMAPS_SERVICE_URL || "https://gmaps-scraper-87643659933.us-central1.run.app"
  ).trim(),
  gmapsServiceToken: (process.env.GMAPS_SERVICE_TOKEN ?? "").trim(),
  webhookSecret: (process.env.PYRO_WEBHOOK_SECRET ?? "").trim(),
  apifyMaxChargeUsd: (() => {
    const n = Number.parseFloat((process.env.APIFY_MAX_CHARGE_USD_PER_RUN ?? "").trim());
    return Number.isFinite(n) && n > 0 ? n : undefined;
  })(),
  midasExportUrl: (
    process.env.MIDAS_EXPORT_URL || "https://midas.pyrexxai.com/api/integrations/pyro/import"
  ).trim(),
  midasExportToken: (process.env.MIDAS_EXPORT_TOKEN ?? process.env.MIDAS_API_KEY ?? "").trim(),
  midasWebhookSecret: (process.env.MIDAS_WEBHOOK_SECRET ?? "").trim(),
  midasCampaignId: (process.env.MIDAS_CAMPAIGN_ID ?? "").trim(),
  midasRoleAddressMode: (process.env.MIDAS_ROLE_ADDRESS_MODE ?? "").trim().toLowerCase() === "allow"
    ? ("allow" as const)
    : ("skip" as const),
  crmExportUrl: (process.env.CRM_EXPORT_URL ?? "").trim(),
  crmExportToken: (process.env.CRM_EXPORT_TOKEN ?? "").trim(),
  publicUrl: (
    process.env.PYRO_PUBLIC_URL ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "")
  )
    .trim()
    .replace(/\/$/, ""),
  cronSecret: (process.env.CRON_SECRET ?? "").trim(),
};

export const isNeonConfigured = () => config.databaseUrl.length > 0;
export const isApifyConfigured = () => config.apifyToken.length > 0;
export const isMoltsetsConfigured = () => config.moltsetsApiKey.length > 0;
export const isTregConfigured = () => config.tregToken.length > 0;
export const isGmapsConfigured = () => config.gmapsServiceUrl.length > 0;