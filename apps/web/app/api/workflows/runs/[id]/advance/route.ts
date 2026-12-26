import { NextRequest, NextResponse } from "next/server";
import { isNeonConfigured } from "@/lib/config";
import { advanceWorkflowRun } from "@/lib/workflows/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    if (!isNeonConfigured()) {
      return NextResponse.json({ error: "DATABASE_URL is not configured" }, { status: 500 });
    }
    const detail = await advanceWorkflowRun(params.id);
    if (!detail) {
      return NextResponse.json({ error: "Workflow run not found" }, { status: 404 });
    }
    return NextResponse.json(detail);
  } catch (err: any) {
    console.error("[POST /api/workflows/runs/advance error]:", err);
    return NextResponse.json({ error: err?.message || "Failed to advance workflow" }, { status: 500 });
  }
}
