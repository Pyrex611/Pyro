import { NextRequest } from "next/server";
import { isNeonConfigured } from "@/lib/config";
import { createRealtimeStream, WORKFLOW_CHANNEL } from "@/lib/realtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!isNeonConfigured()) {
    return new Response(null, { status: 503 });
  }
  return createRealtimeStream(req, WORKFLOW_CHANNEL, (payload) => String(payload.workflowRunId || "") === params.id);
}
