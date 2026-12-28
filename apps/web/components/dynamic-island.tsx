"use client";

import { Icon } from "./icons";

interface DynamicIslandProps {
  view: "companies" | "personnel";
  onViewChange: (view: "companies" | "personnel") => void;
  companiesCount?: number;
  personnelCount?: number;
  className?: string;
}

export function DynamicIsland({
  view,
  onViewChange,
  companiesCount,
  personnelCount,
  className = "",
}: DynamicIslandProps) {
  const options = [
    {
      id: "companies" as const,
      label: "Practices & Clinics",
      icon: <Icon.building size={15} />,
      count: companiesCount,
    },
    {
      id: "personnel" as const,
      label: "Doctors & Personnel",
      icon: <Icon.user size={15} />,
      count: personnelCount,
    },
  ];

  return (
    <div className={`flex justify-center ${className}`}>
      <div
        role="tablist"
        aria-label="Leads view"
        className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-3)] p-1"
      >
        {options.map((option) => {
          const active = view === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onViewChange(option.id)}
              className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-all duration-150 ${
                active
                  ? "bg-surface text-brand shadow-[var(--shadow-xs)]"
                  : "text-ink-muted hover:text-ink"
              }`}
            >
              {option.icon}
              <span>{option.label}</span>
              {option.count !== undefined && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none ${
                    active ? "bg-brand-subtle text-brand" : "bg-[var(--surface)] text-ink-muted"
                  }`}
                >
                  {option.count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
