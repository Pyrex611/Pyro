import { afterEach, describe, expect, it, vi } from "vitest";
import { BudgetExceededError, chargeBudget } from "./budget";

afterEach(() => {
  delete process.env.BUDGET_CAPS;
});

function fakePool(used = 0) {
  const queries: Array<{ sql: string; params?: any[] }> = [];
  const client = {
    query: vi.fn(async (sql: string, params?: any[]) => {
      queries.push({ sql, params });
      if (/SUM\(amount\)/.test(sql)) return { rows: [{ used }] };
      return { rows: [] };
    }),
    release: vi.fn(),
  };
  return {
    pool: { connect: vi.fn(async () => client) } as any,
    client,
    queries,
  };
}

describe("persistent budget ledger", () => {
  it("tracks spend without blocking when BUDGET_CAPS is unset", async () => {
    delete process.env.BUDGET_CAPS;
    const { pool, client } = fakePool(0);

    const remaining = await chargeBudget(
      pool,
      { "apify.items": 10 },
      { providerId: "apify", toolId: "google-maps", workflowRunId: "wf-1" }
    );

    expect(remaining["apify.items"]).toBe(Number.POSITIVE_INFINITY);
    const insert = client.query.mock.calls.find(([sql]) => /INSERT INTO budget_ledger/.test(String(sql)));
    expect(insert).toBeTruthy();
    expect(insert?.[1]).toContain("apify.items");
    expect(insert?.[1]).toContain(10);
  });

  it("enforces a configured cap per cost unit", async () => {
    process.env.BUDGET_CAPS = '{"apify.items":5}';
    const { pool } = fakePool(3);

    await expect(
      chargeBudget(pool, { "apify.items": 5 }, { providerId: "apify", toolId: "google-maps" })
    ).rejects.toBeInstanceOf(BudgetExceededError);
  });

  it("allows a configured unit while leaving other unconfigured units unlimited", async () => {
    process.env.BUDGET_CAPS = '{"moltsets.records":10}';
    const { pool } = fakePool(0);

    const remaining = await chargeBudget(
      pool,
      { "moltsets.records": 4, "apify.items": 100 },
      { providerId: "apify", toolId: "google-maps" }
    );

    expect(remaining["moltsets.records"]).toBe(6);
    expect(remaining["apify.items"]).toBe(Number.POSITIVE_INFINITY);
  });
});
