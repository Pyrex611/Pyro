import { describe, expect, it } from "vitest";
import { z } from "zod";
import { apiError, handleRouteError, isUuid, readJsonBody } from "./api";
import { BudgetExceededError } from "./budget";
import { isJobKind } from "./jobs";

describe("API validation envelope", () => {
  it("returns a 400 envelope with zod issue details for invalid bodies", async () => {
    const schema = z.object({ entityId: z.string().uuid() });
    const res = await readJsonBody(
      new Request("http://localhost/api/test", { method: "POST", body: JSON.stringify({ entityId: "nope" }) }),
      schema
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.response.status).toBe(400);
      const body = await res.response.json();
      expect(body.code).toBe("validation_error");
      expect(Array.isArray(body.details)).toBe(true);
    }
  });

  it("accepts valid json bodies and maps domain errors into the shared envelope", async () => {
    const schema = z.object({ count: z.number().int() });
    const res = await readJsonBody(
      new Request("http://localhost/api/test", { method: "POST", body: JSON.stringify({ count: 3 }) }),
      schema
    );
    expect(res.ok).toBe(true);

    const budget = handleRouteError(new BudgetExceededError("treg.calls", 5, 2, 10), "test.budget");
    expect(budget.status).toBe(402);
    const body = await budget.json();
    expect(body.code).toBe("budget_exceeded");
    expect(body.details.unit).toBe("treg.calls");

    const error = apiError(404, "missing", "not_found");
    expect(error.status).toBe(404);
    expect((await error.json()).code).toBe("not_found");
  });

  it("validates UUIDs and job kinds", () => {
    expect(isUuid("00000000-0000-4000-8000-000000000000")).toBe(true);
    expect(isUuid("not-a-uuid")).toBe(false);
    expect(isJobKind("enrich_company")).toBe(true);
    expect(isJobKind("something_else")).toBe(false);
  });
});
