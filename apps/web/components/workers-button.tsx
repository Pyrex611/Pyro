"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "./icons";
import { Spinner } from "./ui";

export function WorkersButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/cron/tick", { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Worker run failed");
      setMessage(
        `Processed ${data.jobsProcessed ?? 0} job(s), ${data.schedulesProcessed ?? 0} schedule(s), advanced ${
          data.workflowsAdvanced ?? 0
        } workflow(s).`
      );
      router.refresh();
    } catch (err: any) {
      setMessage(err.message || "Worker run failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={run} disabled={busy} className="btn btn-secondary btn-sm">
        {busy ? <Spinner size={13} /> : <Icon.play size={13} />}
        {busy ? "Running workers..." : "Run workers now"}
      </button>
      {message && <span className="text-[11px] text-ink-muted">{message}</span>}
    </div>
  );
}
