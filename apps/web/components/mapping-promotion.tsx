"use client";

import { useEffect, useState } from "react";
import { Icon } from "./icons";
import { Notice, Spinner } from "./ui";

interface DiscoveredField {
  key: string;
  label?: string;
  sampleValue?: unknown;
}

const TARGETS = [
  { value: "name", label: "Practice / lead name" },
  { value: "website", label: "Website" },
  { value: "phone", label: "Phone" },
  { value: "email", label: "Email" },
];

export function MappingPromotion({ sourceId }: { sourceId: string }) {
  const [mappings, setMappings] = useState<Record<string, string>>({});
  const [definitions, setDefinitions] = useState<DiscoveredField[]>([]);
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    fetch(`/api/mappings?sourceId=${encodeURIComponent(sourceId)}`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        setMappings(data.mappings || {});
        setDefinitions(Array.isArray(data.customDefinitions) ? data.customDefinitions : []);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [sourceId]);

  const unmapped = definitions.filter((definition) => !(definition.key in mappings));
  if (!loaded || unmapped.length === 0) return null;

  async function promote(key: string) {
    const target = targets[key] || `custom:${key}`;
    const nextMappings = { ...mappings, [key]: target };
    setBusyKey(key);
    setMessage(null);
    try {
      const res = await fetch("/api/mappings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sourceId, mappings: nextMappings, customDefinitions: definitions }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Mapping update failed");
      setMappings(nextMappings);
      setMessage(`Mapped "${key}" to ${target.replace("custom:", "custom field ")}.`);
    } catch (err: any) {
      setMessage(err.message);
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <section className="card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Icon.layers size={16} className="text-plum" />
          <h2 className="section-title">Auto-discovered raw fields ({unmapped.length})</h2>
        </div>
        <span className="font-mono text-[11px] text-ink-muted">{sourceId}</span>
      </div>
      <p className="text-xs leading-5 text-ink-muted">
        Fields captured from the raw provider payload that are not yet mapped to a named column. Promote a field to
        write it into a canonical column (name, website, phone, email) or keep it as a custom field.
      </p>
      {message && <Notice tone="info" className="items-center">{message}</Notice>}
      <div className="divide-y divide-[var(--border)] text-xs">
        {unmapped.map((definition) => {
          const sample =
            definition.sampleValue === undefined || definition.sampleValue === null
              ? "—"
              : typeof definition.sampleValue === "object"
                ? JSON.stringify(definition.sampleValue).slice(0, 80)
                : String(definition.sampleValue).slice(0, 80);
          return (
            <div key={definition.key} className="flex flex-wrap items-center gap-2 py-2.5 first:pt-0 last:pb-0">
              <div className="min-w-0 flex-1">
                <div className="font-mono text-[11px] font-medium text-ink">{definition.key}</div>
                <div className="truncate text-[11px] text-ink-muted">
                  {definition.label || definition.key} · sample: {sample}
                </div>
              </div>
              <select
                value={targets[definition.key] ?? `custom:${definition.key}`}
                onChange={(e) => setTargets((prev) => ({ ...prev, [definition.key]: e.target.value }))}
                aria-label={`Target for ${definition.key}`}
                className="select !w-auto !min-h-0 py-1.5 text-xs"
              >
                <option value={`custom:${definition.key}`}>Keep as custom field</option>
                {TARGETS.map((target) => (
                  <option key={target.value} value={target.value}>
                    {target.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => promote(definition.key)}
                disabled={busyKey === definition.key}
                className="btn btn-secondary btn-sm"
              >
                {busyKey === definition.key ? <Spinner size={12} /> : <Icon.check size={13} />}
                Promote
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
