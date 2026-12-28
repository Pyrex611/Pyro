import { describe, expect, it } from "vitest";
import { normalizeOutcomeInput, summarizeOutcomes } from "./outcomes";

const LEAD_ID = "11111111-1111-1111-1111-111111111111";

describe("outcome input validation", () => {
  it("accepts and normalizes a valid outcome", () => {
    const parsed = normalizeOutcomeInput({
      leadId: LEAD_ID,
      stage: "meeting_booked",
      source: " midas ",
      notes: "  demo booked ",
      valueUsd: "2500",
      occurredAt: "2026-12-20T10:00:00Z",
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        leadId: LEAD_ID,
        stage: "meeting_booked",
        source: "midas",
        notes: "demo booked",
        valueUsd: 2500,
        occurredAt: "2026-12-20T10:00:00.000Z",
      },
    });
  });

  it("rejects invalid ids, stages, values, and oversized notes", () => {
    expect(normalizeOutcomeInput({ leadId: "nope", stage: "won" })).toMatchObject({ ok: false });
    expect(normalizeOutcomeInput({ leadId: LEAD_ID, stage: "vanished" })).toMatchObject({ ok: false });
    expect(normalizeOutcomeInput({ leadId: LEAD_ID, stage: "won", valueUsd: -5 })).toMatchObject({ ok: false });
    expect(normalizeOutcomeInput({ leadId: LEAD_ID, stage: "won", notes: "x".repeat(2001) })).toMatchObject({ ok: false });
  });
});

describe("outcome summary", () => {
  it("computes per-lead conversion metrics from the latest stage", () => {
    const summary = summarizeOutcomes([
      { lead_id: "a", stage: "replied" },
      { lead_id: "a", stage: "contacted" },
      { lead_id: "b", stage: "won", value_usd: 5000 },
      { lead_id: "c", stage: "lost" },
      { lead_id: "d", stage: "meeting_booked", value_usd: 1500 },
    ]);
    expect(summary.total).toBe(4);
    expect(summary.repliedOrLater).toBe(3);
    expect(summary.meetings).toBe(2);
    expect(summary.won).toBe(1);
    expect(summary.lost).toBe(1);
    expect(summary.replyRate).toBe(75);
    expect(summary.meetingRate).toBe(50);
    expect(summary.pipelineValueUsd).toBe(6500);
    expect(summary.wonValueUsd).toBe(5000);
  });
});
