const toneMap: Record<string, string> = {
  queued: "badge-neutral",
  pending: "badge-neutral",
  running: "badge-info",
  waiting: "badge-warn",
  succeeded: "badge-success",
  completed: "badge-success",
  failed: "badge-danger",
  canceled: "badge-warn",
  skipped: "badge-neutral",
  qualified: "badge-success",
  exported: "badge-info",
  suppressed: "badge-danger",
  rejected: "badge-neutral",
  new: "badge-neutral",
  won: "badge-success",
  lost: "badge-danger",
  contacted: "badge-info",
  replied: "badge-success",
  meeting_booked: "badge-warn",
  meeting_held: "badge-success",
};

export function StatusBadge({ status, className = "" }: { status: string; className?: string }) {
  const normalized = String(status || "").toLowerCase();
  const tone = toneMap[normalized] ?? "badge-neutral";
  const label = String(status || "").replace(/_/g, " ");
  const live = normalized === "running" || normalized === "queued";
  return (
    <span className={`badge ${tone} capitalize ${className}`}>
      <span className={`badge-dot ${live ? "animate-pulse-soft" : ""}`} />
      {label}
    </span>
  );
}
