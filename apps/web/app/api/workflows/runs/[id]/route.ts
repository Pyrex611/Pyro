import { NextRequest, NextResponse } from "next/server";
import { isNeonConfigured } from "@/lib/config";
import { getWorkflowRunDetail } from "@/lib/workflows/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    if (!isNeonConfigured()) {
      return NextResponse.json({ error: "DATABASE_URL is not configured" }, { status: 500 });
    }
    const detail = await getWorkflowRunDetail(params.id);
    if (!detail) {
      return NextResponse.json({ error: "Workflow run not found" }, { status: 404 });
    }
    return NextResponse.json(detail);
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
