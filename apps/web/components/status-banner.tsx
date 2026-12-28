import Link from "next/link";
import { Icon } from "./icons";

export function StatusBanner({ dbConfigured }: { dbConfigured: boolean }) {
  if (dbConfigured) return null;

  return (
    <div className="px-4 pt-4 sm:px-6 lg:px-8">
      <div className="notice notice-warn items-center">
        <span className="mt-0 shrink-0">
          <Icon.alert size={16} />
        </span>
        <span className="flex-1">
          <b>DATABASE_URL</b> is not configured. Data will not persist until your Neon connection string is added to{" "}
          <code className="rounded bg-black/5 px-1 py-0.5 font-mono text-[11px]">apps/web/.env.local</code>.
        </span>
        <Link href="/settings" className="shrink-0 font-semibold underline underline-offset-2">
          Open settings
        </Link>
      </div>
    </div>
  );
}
