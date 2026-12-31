import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { apiError, handleRouteError, readJsonBody, writeAudit } from "@/lib/api";
import { enqueueJob, listJobs } from "@/lib/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EnqueueSchema = z.object({
  entityType: z.enum(["company", "personnel"]),
  entityIds: z.array(z.string().uuid()).min(1).max(100),
  tool: z.string().max(64).optional(),
});

export async function GET() {
  try {
    if (!isNeonConfigured()) return NextResponse.json({ jobs: [] });
    const pool = getDbPool();
    const jobs = await listJobs(pool, 50).catch(() => []);
    return NextResponse.json({ jobs });
  } catch (err) {
    return handleRouteError(err, "api.enrich.jobs.list_failed");
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!isNeonConfigured()) return apiError(500, "DATABASE_URL is not configured", "config_error");
    const parsed = await readJsonBody(req, EnqueueSchema);
    if (!parsed.ok) return parsed.response;
    const { entityType, entityIds, tool } = parsed.data;
    const kind = entityType === "company" ? "enrich_company" : "enrich_personnel";
    const pool = getDbPool();
    const jobs = [];
    for (const entityId of entityIds) {
      jobs.push(await enqueueJob(pool, kind, { entityId, tool }));
    }
    await writeAudit(pool, "enrich.queued_batch", "operator", {
      entityType,
      count: jobs.length,
      tool,
      jobIds: jobs.map((job) => job.id),
    });
    return NextResponse.json(
      {
        ok: true,
        queued: jobs.length,
        jobs,
        message: `Queued ${jobs.length} enrichment job(s). Background workers process them durably.`,
      },
      { status: 202 }
    );
  } catch (err) {
    return handleRouteError(err, "api.enrich.jobs.enqueue_failed");
  }
}
