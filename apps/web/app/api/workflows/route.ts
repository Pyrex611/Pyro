import { NextResponse } from "next/server";
import { listWorkflowDefinitions, toPublicWorkflowDefinition } from "@/lib/workflows/definitions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    workflows: listWorkflowDefinitions().map(toPublicWorkflowDefinition),
  });
}
