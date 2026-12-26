import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { config, isNeonConfigured } from "@/lib/config";
import {
  createWorkflowRun,
  listWorkflowRuns,
} from "@/lib/workflows/runtime";
import { WorkflowInputError } from "@/lib/workflows/definitions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CreateWorkflowRunSchema = z.object({
  workflowId: z.string().min(1),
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
      return NextResponse.json(
        { error: "DATABASE_URL is missing. Please configure it in your environment variables." },
        { status: 500 }
      );
    }

    const parsed = CreateWorkflowRunSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid workflow payload", details: parsed.error.issues.map((issue) => issue.message) },
        { status: 400 }
      );
    }

    const callbackBaseUrl = config.publicUrl || req.nextUrl.origin;
    const detail = await createWorkflowRun(parsed.data.workflowId, parsed.data.input, callbackBaseUrl);
    return NextResponse.json(detail, { status: 201 });
  } catch (err: any) {
    if (err instanceof WorkflowInputError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("[POST /api/workflows/runs error]:", err);
    return NextResponse.json({ error: err?.message || "Failed to create workflow run" }, { status: 500 });
  }
}
