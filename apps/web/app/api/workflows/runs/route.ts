import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { config, isNeonConfigured } from "@/lib/config";
import { apiError, handleRouteError, readJsonBody } from "@/lib/api";
import {
  createWorkflowRun,
  listWorkflowRuns,
} from "@/lib/workflows/runtime";
import { WorkflowInputError } from "@/lib/workflows/definitions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CreateWorkflowRunSchema = z.object({
  workflowId: z.string().min(1).max(120),
  input: z.record(z.string(), z.unknown()).default({}),
});

export async function GET() {
  try {
    if (!isNeonConfigured()) {
      return NextResponse.json({ runs: [] });
    }
    const runs = await listWorkflowRuns();
    return NextResponse.json({ runs });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!isNeonConfigured()) {
      return apiError(500, "DATABASE_URL is missing. Please configure it in your environment variables.", "config_error");
    }

    const parsed = await readJsonBody(req, CreateWorkflowRunSchema);
    if (!parsed.ok) return parsed.response;

    const callbackBaseUrl = config.publicUrl || req.nextUrl.origin;
    const detail = await createWorkflowRun(parsed.data.workflowId, parsed.data.input, callbackBaseUrl);
    return NextResponse.json(detail, { status: 201 });
  } catch (err) {
    if (err instanceof WorkflowInputError) {
      return apiError(400, err.message, "validation_error");
    }
    return handleRouteError(err, "api.workflows.run_create_failed");
  }
}
