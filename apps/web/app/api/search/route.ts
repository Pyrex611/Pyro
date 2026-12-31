import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { handleRouteError } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const QuerySchema = z.object({ q: z.string().trim().min(1).max(120) });

export interface SearchResult {
  type: "lead" | "run" | "workflow";
  id: string;
  label: string;
  sublabel: string;
  href: string;
}

export async function GET(req: NextRequest) {
  try {
    const parsed = QuerySchema.safeParse({ q: req.nextUrl.searchParams.get("q") ?? "" });
    if (!parsed.success) return NextResponse.json({ results: [] });
    if (!isNeonConfigured()) return NextResponse.json({ results: [] });

    const query = parsed.data.q;
    const like = `%${query.replace(/[%_\\]/g, "")}%`;
    const exactLike = `%${query.replace(/[%_\\]/g, "")}%`;
    const pool = getDbPool();

    const [leadRes, runRes, workflowRes] = await Promise.all([
      pool
        .query(
          `SELECT id, name, domain, city, state
           FROM leads
           WHERE name ILIKE $1 OR domain ILIKE $1 OR city ILIKE $1
           ORDER BY score DESC, created_at DESC
           LIMIT 6`,
          [like]
        )
        .catch(() => ({ rows: [] })),
      pool
        .query(
          `SELECT id, source_id, status
           FROM runs
           WHERE source_id ILIKE $1 OR id::text ILIKE $2
           ORDER BY created_at DESC
           LIMIT 4`,
          [like, exactLike]
        )
        .catch(() => ({ rows: [] })),
      pool
        .query(
          `SELECT id, workflow_name, status
           FROM workflow_runs
           WHERE workflow_name ILIKE $1 OR id::text ILIKE $2
           ORDER BY created_at DESC
           LIMIT 4`,
          [like, exactLike]
        )
        .catch(() => ({ rows: [] })),
    ]);

    const results: SearchResult[] = [
      ...leadRes.rows.map((row: any) => ({
        type: "lead" as const,
        id: String(row.id),
        label: String(row.name),
        sublabel: [row.domain, row.city, row.state].filter(Boolean).join(" · ") || "Practice",
        href: "/leads",
      })),
      ...runRes.rows.map((row: any) => ({
        type: "run" as const,
        id: String(row.id),
        label: String(row.source_id),
        sublabel: `${row.status} · run ${String(row.id).slice(0, 8)}`,
        href: `/runs/${row.id}`,
      })),
      ...workflowRes.rows.map((row: any) => ({
        type: "workflow" as const,
        id: String(row.id),
        label: String(row.workflow_name),
        sublabel: `${row.status} · ${String(row.id).slice(0, 8)}`,
        href: `/workflows/${row.id}`,
      })),
    ];

    return NextResponse.json({ results });
  } catch (err) {
    return handleRouteError(err, "api.search.failed");
  }
}
