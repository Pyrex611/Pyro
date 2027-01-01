import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildSuppressionIndex, exportLeadRow } from "./exports";
import {
  buildMidasContactRows,
  isRoleAddressEmail,
  planMidasWebhookEffects,
  verifyMidasWebhookSignature,
} from "./midas";

const lead = (overrides: Record<string, any> = {}) =>
  exportLeadRow({
    id: "11111111-1111-1111-1111-111111111111",
    name: "Glow Aesthetics",
    niche: "MedSpa",
    phone_e164: "+16145550101",
    email: "hello@glow.example.com",
    website: "https://www.glow.example.com",
    domain: "glow.example.com",
    city: "Columbus",
    state: "OH",
    score: 88,
    decision_maker: {
      name: "Sarah Vance",
      title: "Medical Director",
      email: "sarah@glow.example.com",
      phone: null,
      confidence: "HIGH",
    },
    signals: [],
    ...overrides,
  });

const noSuppression = () => buildSuppressionIndex([]);

describe("Midas contact row building", () => {
  it("builds one row per personnel contact with a direct email", () => {
    const result = buildMidasContactRows(
      [lead()],
      [
        {
          id: "p1",
          company_id: lead().id,
          full_name: "Sarah Vance",
          title: "Medical Director",
          direct_email: "Sarah@Glow.example.com",
          direct_phone: "+16145550111",
        },
        {
          id: "p2",
          company_id: lead().id,
          full_name: "James Lee",
          title: "Practice Manager",
          direct_email: "james@glow.example.com",
        },
        { id: "p3", company_id: lead().id, full_name: "No Email", title: "Owner", direct_email: null },
      ],
      noSuppression()
    );
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      email: "sarah@glow.example.com",
      name: "Sarah Vance",
      company: "Glow Aesthetics",
      position: "Medical Director",
      pyro_personnel_id: "p1",
      phone: "+16145550111",
      externalId: lead().id,
      pyro_lead_id: lead().id,
      source: "pyro",
    });
    expect(result.summary.contacts).toBe(2);
  });

  it("falls back to the decision-maker email, then to a person lead email", () => {
    const dm = buildMidasContactRows([lead()], [], noSuppression());
    expect(dm.rows).toHaveLength(1);
    expect(dm.rows[0]?.email).toBe("sarah@glow.example.com");
    expect(dm.rows[0]?.pyro_personnel_id).toBeNull();

    const personLeadEmail = buildMidasContactRows(
      [lead({ decision_maker: {}, email: "owner@glow.example.com" })],
      [],
      noSuppression()
    );
    expect(personLeadEmail.rows[0]?.email).toBe("owner@glow.example.com");
  });

  it("skips role addresses by default and allows them when configured", () => {
    const roleLead = lead({ decision_maker: {}, email: "office@glow.example.com" });
    const skipped = buildMidasContactRows([roleLead], [], noSuppression());
    expect(skipped.rows).toHaveLength(0);
    expect(skipped.skipped[0]).toMatchObject({ reason: "role_address", email: "office@glow.example.com" });

    const allowed = buildMidasContactRows([roleLead], [], noSuppression(), { roleAddressMode: "allow" });
    expect(allowed.rows).toHaveLength(1);
    expect(allowed.rows[0]?.email).toBe("office@glow.example.com");
  });

  it("skips suppressed emails and domains and dedupes by lowercase email", () => {
    const suppression = buildSuppressionIndex([
      { kind: "email", value: "blocked@glow.example.com" },
      { kind: "domain", value: "blocked.example.com" },
    ]);
    const leads = [
      lead({ id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" }),
      lead({
        id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
        decision_maker: { name: "Sarah Vance", title: "Medical Director", email: "SARAH@glow.example.com" },
      }),
      lead({
        id: "cccccccc-cccc-cccc-cccc-cccccccccccc",
        domain: "blocked.example.com",
        website: "https://blocked.example.com",
        decision_maker: { name: "Blocked", email: "someone@blocked.example.com" },
      }),
      lead({
        id: "dddddddd-dddd-dddd-dddd-dddddddddddd",
        decision_maker: { name: "Blocked Person", email: "blocked@glow.example.com" },
      }),
    ];
    const result = buildMidasContactRows(leads, [], suppression);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.email).toBe("sarah@glow.example.com");
    expect(result.skipped.map((s) => s.reason).sort()).toEqual([
      "duplicate_email",
      "suppressed_domain",
      "suppressed_email",
    ]);
  });

  it("reports leads without any email and invalid emails", () => {
    const result = buildMidasContactRows(
      [
        lead({ id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", decision_maker: {}, email: null }),
        lead({
          id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
          decision_maker: { name: "Bad", email: "not-an-email" },
          email: null,
        }),
      ],
      [],
      noSuppression()
    );
    expect(result.rows).toHaveLength(0);
    expect(result.skipped.map((s) => s.reason)).toEqual(["no_email", "invalid_email"]);
    expect(result.summary.no_email).toBe(1);
    expect(result.summary.invalid_email).toBe(1);
  });

  it("classifies role addresses", () => {
    expect(isRoleAddressEmail("info@clinic.com")).toBe(true);
    expect(isRoleAddressEmail("sarah.vance@clinic.com")).toBe(false);
  });
});

function sign(body: string, secret: string, timestamp = 1700000000) {
  const v1 = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${v1}`;
}

describe("Midas webhook signature verification", () => {
  const secret = "whsec_test";
  const body = JSON.stringify({ id: "evt_1", event: "lead.replied", data: {} });

  it("accepts a valid HMAC-SHA256 signature", () => {
    expect(verifyMidasWebhookSignature(body, sign(body, secret), secret)).toBe(true);
  });

  it("rejects tampered bodies, wrong secrets, and malformed headers", () => {
    const header = sign(body, secret);
    expect(verifyMidasWebhookSignature(`${body} `, header, secret)).toBe(false);
    expect(verifyMidasWebhookSignature(body, header, "other_secret")).toBe(false);
    expect(verifyMidasWebhookSignature(body, "garbage", secret)).toBe(false);
    expect(verifyMidasWebhookSignature(body, null, secret)).toBe(false);
    expect(verifyMidasWebhookSignature(body, header, "")).toBe(false);
  });
});

describe("Midas webhook effect planning", () => {
  const leadId = "11111111-1111-1111-1111-111111111111";

  it("records a replied outcome with intent and subject notes", () => {
    const plan = planMidasWebhookEffects(
      "lead.replied",
      { leadEmail: "sarah@glow.example.com", intent: "MEETING_REQUEST", subject: "Re: Hello", repliedAt: "2027-01-01T12:00:00.000Z" },
      leadId
    );
    expect(plan).toMatchObject({
      handled: true,
      outcome: { leadId, stage: "replied", source: "midas", occurredAt: "2027-01-01T12:00:00.000Z" },
    });
    expect(plan.outcome?.notes).toContain("intent:MEETING_REQUEST");
    expect(plan.outcome?.notes).toContain("Re: Hello");
    expect(plan.suppression).toBeUndefined();
  });

  it("does not record a replied outcome when the lead cannot be resolved", () => {
    const plan = planMidasWebhookEffects("lead.replied", { leadEmail: "x@y.com" }, null);
    expect(plan.handled).toBe(false);
    expect(plan.reason).toBe("lead_not_found");
  });

  it("suppresses bounced emails and marks the lead lost", () => {
    const plan = planMidasWebhookEffects(
      "lead.bounced",
      { email: "Sarah@Glow.example.com", bouncedAt: "2027-01-01T12:05:00.000Z" },
      leadId
    );
    expect(plan.suppression).toEqual({ email: "sarah@glow.example.com", reason: "midas:lead.bounced" });
    expect(plan.outcome).toMatchObject({ leadId, stage: "lost", source: "midas" });
  });

  it("suppresses unsubscribed emails without marking the lead lost", () => {
    const plan = planMidasWebhookEffects("lead.unsubscribed", { email: "sarah@glow.example.com", reason: "spam_complaint" }, leadId);
    expect(plan.suppression).toEqual({ email: "sarah@glow.example.com", reason: "midas:spam_complaint" });
    expect(plan.outcome).toBeUndefined();
  });

  it("ignores unrelated events", () => {
    const plan = planMidasWebhookEffects("webhook.test", {}, leadId);
    expect(plan).toEqual({ handled: false, reason: "unhandled_event" });
  });
});
