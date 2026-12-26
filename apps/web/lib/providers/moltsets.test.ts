import { describe, expect, it } from "vitest";
import { describeMoltsetsError } from "./moltsets";

describe("MoltSets error descriptions", () => {
  it("explains fair-use windows with the server retry hint", () => {
    expect(describeMoltsetsError("fair_use_limit_exceeded", "limit", 1800)).toContain("Retry after 1800s");
    expect(describeMoltsetsError("fair_use_requests_exceeded", "requests", 600)).toContain("request limit");
  });

  it("distinguishes concurrency, phone tokens, and auth failures", () => {
    expect(describeMoltsetsError("search_concurrency_exceeded", "busy", 1)).toContain("concurrency");
    expect(describeMoltsetsError("insufficient_phone_tokens", "empty")).toContain("phone token");
    expect(describeMoltsetsError("unauthorized", "bad key")).toContain("invalid or revoked");
  });
});
