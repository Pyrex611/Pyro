import { NextRequest } from "next/server";
import { isNeonConfigured } from "@/lib/config";
import { createRealtimeStream, RUN_CHANNEL } from "@/lib/realtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!isNeonConfigured()) {
    return new Response(null, { status: 503 });
  }
  return createRealtimeStream(req, RUN_CHANNEL, (payload) => String(payload.runId || "") === params.id);
}
