/**
 * Field discovery: ensures a scraper's raw payload is never silently lossy.
 *
 * Previously, only fields a human had pre-configured in source_field_mappings
 * (`mappings`) made it past raw ingestion into a lead's structured data — every
 * other key in the raw payload was captured in raw_records.payload (so it
 * wasn't gone), but never surfaced anywhere a user could see or use it.
 *
 * This module auto-promotes every raw payload key that ISN'T already consumed
 * by an explicit mapping into the lead's custom_fields JSONB, and records that
 * the field exists (with a sample value) in source_field_mappings.custom_definitions
 * so the mappings UI / API can tell a user "N fields are available but unmapped"
 * without re-running the scrape.
 */

const MAX_VALUE_CHARS = 2000;

/** Collapses an oversized or empty value to undefined (skip), or a JSON-safe, size-capped value to keep. */
export function sanitizeFieldValue(value: unknown): unknown | undefined {
  if (value === null || value === undefined) return undefined;

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    return trimmed.length > MAX_VALUE_CHARS ? trimmed.slice(0, MAX_VALUE_CHARS) + "…" : trimmed;
  }

  if (typeof value === "number" || typeof value === "boolean") return value;

  if (Array.isArray(value)) {
    if (value.length === 0) return undefined;
    const json = JSON.stringify(value);
    return json.length > MAX_VALUE_CHARS ? undefined : value;
  }

  if (typeof value === "object") {
    const json = JSON.stringify(value);
    if (!json || json === "{}") return undefined;
    return json.length > MAX_VALUE_CHARS ? undefined : value;
  }

  return undefined;
}

export interface AutoFieldResult {
  /** Raw keys -> sanitized values, ready to merge into a lead's custom_fields. */
  autoFields: Record<string, unknown>;
  /** Raw keys that were newly captured this way (for registering in custom_definitions). */
  discoveredKeys: string[];
}

/**
 * Given one raw payload and the source's explicit field mappings, returns every
 * field NOT already consumed by a mapping (a named candidate field, or a
 * "custom:" mapping) as an auto-captured custom field.
 *
 * `mappings` keys are raw payload keys; a key present here (whatever its target)
 * is considered already handled upstream and is skipped here to avoid duplication.
 */
export function extractAutoCustomFields(
  payload: Record<string, unknown>,
  mappings: Record<string, string>
): AutoFieldResult {
  const autoFields: Record<string, unknown> = {};
  const discoveredKeys: string[] = [];

  for (const [key, rawValue] of Object.entries(payload)) {
    if (key in mappings) continue;
    const value = sanitizeFieldValue(rawValue);
    if (value === undefined) continue;
    autoFields[key] = value;
    discoveredKeys.push(key);
  }

  return { autoFields, discoveredKeys };
}

/** Turns a raw key like "adCreativeBody" or "page_likes" into a human label: "Ad Creative Body" / "Page Likes". */
export function humanizeFieldKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .trim();
  return spaced
    .split(/\s+/)
    .map((w) => (w.length ? w[0]!.toUpperCase() + w.slice(1) : w))
    .join(" ");
}

export interface CustomFieldDefinition {
  key: string;
  label: string;
  autoDiscovered: boolean;
  firstSeenAt: string;
  sampleValue: unknown;
}

/**
 * Merges newly-discovered keys (with a sample value each) into an existing
 * custom_definitions array, without duplicating keys already registered
 * (manually or from a prior run).
 */
export function mergeDiscoveredDefinitions(
  existing: CustomFieldDefinition[],
  discovered: Map<string, unknown>
): CustomFieldDefinition[] {
  const existingKeys = new Set(existing.map((d) => d.key));
  const additions: CustomFieldDefinition[] = [];

  for (const [key, sampleValue] of discovered) {
    if (existingKeys.has(key)) continue;
    additions.push({
      key,
      label: humanizeFieldKey(key),
      autoDiscovered: true,
      firstSeenAt: new Date().toISOString(),
      sampleValue,
    });
  }

  return additions.length ? [...existing, ...additions] : existing;
}
