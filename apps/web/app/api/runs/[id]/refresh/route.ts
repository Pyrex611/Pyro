import { NextRequest, NextResponse } from "next/server";
import { getDbPool } from "@/lib/db";
import { config, isNeonConfigured } from "@/lib/config";
import { NeonStore } from "@pyro/core";
import { mapApifyDatasetItems } from "@/lib/providers/apify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    if (!isNeonConfigured()) {
      return NextResponse.json({ error: "DATABASE_URL is not configured" }, { status: 500 });
    }

    const runId = params.id;
    const pool = getDbPool();

    // 1. Fetch Run details
    const runRes = await pool.query(`SELECT * FROM runs WHERE id = $1`, [runId]);
    if (!runRes.rows.length) {
      return NextResponse.json({ error: "Run not found" }, { status: 404 });
    }

    const run = runRes.rows[0];
    const sourceId = run.source_id || "";
    if (!sourceId.startsWith("apify:")) {
      return NextResponse.json(
        { error: "Raw re-parse is currently supported for Apify runs only." },
        { status: 400 }
      );
    }
    const rawToolId = sourceId.split(":")[1] || "google-maps";
    const toolId = rawToolId === "gmaps" ? "google-maps" : rawToolId;

    // 2. Fetch raw records already stored in Neon for this run
    const rawRes = await pool.query(
      `SELECT source_id, source_ref, payload FROM raw_records WHERE run_id = $1`,
      [runId]
    );

    if (!rawRes.rows.length) {
      return NextResponse.json({ error: "No raw records found on file for this run to re-parse." }, { status: 400 });
    }

    const items = rawRes.rows.map((r: any) => r.payload);
    const mapped = mapApifyDatasetItems(toolId, items, run.input || {});
    const candidates = mapped.candidates;

    // 4. Re-ingest into Neon with fresh deduplication and scoring
    const store = new NeonStore(config.databaseUrl);
    const batch = rawRes.rows.map((r: any, i: number) => ({
      raw: { sourceId: r.source_id, sourceRef: r.source_ref, payload: r.payload },
      candidate: candidates[i]!,
    }));

    const dedupedCount = await store.ingestBatch(runId, sourceId, batch);

    // 5. Update Run counters
    await pool.query(
      `UPDATE runs SET records_deduped = $1, status = 'succeeded', finished_at = NOW() WHERE id = $2`,
      [dedupedCount, runId]
    );

    // 6. Report which raw fields are now available but not yet mapped to a named
    // column, so re-parsing old (already-paid-for) raw data is visibly useful on
    // its own, without re-running the scrape.
    let unmappedFields: { key: string; label: string; sampleValue: unknown }[] = [];
    try {
      const mapRes = await pool.query(
        `SELECT mappings, custom_definitions FROM source_field_mappings WHERE source_id = $1`,
        [sourceId]
      );
      const mappings: Record<string, string> = mapRes.rows[0]?.mappings || {};
      const customDefinitions: { key: string; label: string; sampleValue: unknown }[] =
        mapRes.rows[0]?.custom_definitions || [];
      unmappedFields = customDefinitions.filter((d) => !(d.key in mappings));
    } catch {}

    return NextResponse.json({
      ok: true,
      message: `Successfully re-parsed ${items.length} raw records into ${dedupedCount} canonical leads with updated scores!`,
      recordsRaw: items.length,
      recordsDeduped: dedupedCount,
      unmappedFieldsAvailable: unmappedFields.length,
      unmappedFields,
    });
  } catch (err: any) {
    console.error("[REFRESH Error]:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}