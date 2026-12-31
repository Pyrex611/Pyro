import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDbPool } from "@/lib/db";
import { isNeonConfigured } from "@/lib/config";
import { apiError, handleRouteError, readJsonBody, writeAudit } from "@/lib/api";
import { EnrichmentError, enrichCompanyById, enrichPersonnelById } from "@/lib/enrichment";
import { enqueueJob } from "@/lib/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const EnrichSchema = z.object({
  entityId: z.string().uuid(),
  entityType: z.enum(["company", "personnel"]),
  tool: z.string().max(64).optional(),
  async: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  try {
    if (!isNeonConfigured()) {
      return apiError(500, "DATABASE_URL is not configured", "config_error");
    }

    const parsed = await readJsonBody(req, EnrichSchema);
    if (!parsed.ok) return parsed.response;
    const { entityId, entityType, tool, async: runAsync } = parsed.data;
    const now = new Date().toISOString();
    const pool = getDbPool();

    if (runAsync) {
      const kind = entityType === "company" ? "enrich_company" : "enrich_personnel";
      const job = await enqueueJob(pool, kind, { entityId, tool });
      await writeAudit(pool, "enrich.queued", "operator", { entityId, entityType, tool, jobId: job.id });
      return NextResponse.json(
        {
          ok: true,
          queued: true,
          jobId: job.id,
          jobStatus: job.status,
          message: "Enrichment queued. It will be processed by the background worker.",
        },
        { status: 202 }
      );
    }

    if (entityType === "company") {
      try {
        const result = await enrichCompanyById(pool, entityId, now);
        await writeAudit(pool, "enrich.completed", "operator", {
          entityId,
          entityType,
          discoveredStaff: result.discoveredStaff,
        });
        return NextResponse.json({
          ok: true,
          entityType: "company",
          entity: result.entity,
          personnel: result.personnel,
          message: result.message,
        });
      } catch (err) {
        if (err instanceof EnrichmentError) return apiError(err.status, err.message, "enrichment_error");
        throw err;
      }
    }

    try {
      const result = await enrichPersonnelById(pool, entityId, tool, now);
      await writeAudit(pool, "enrich.completed", "operator", { entityId, entityType, tool });
      return NextResponse.json({
        ok: true,
        entityType: "personnel",
        entity: result.entity,
        message: result.message,
      });
    } catch (err) {
      if (err instanceof EnrichmentError) return apiError(err.status, err.message, "enrichment_error");
      throw err;
    }
  } catch (err) {
    return handleRouteError(err, "api.enrich.failed");
  }
}
