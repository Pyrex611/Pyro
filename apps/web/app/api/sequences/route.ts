import { NextResponse } from "next/server";
import { toPublicWorkflowDefinition } from "@/lib/workflows/definitions";
import { listSequenceDefinitions } from "@/lib/sequences/definitions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    sequences: listSequenceDefinitions().map(toPublicWorkflowDefinition),
  });
}
