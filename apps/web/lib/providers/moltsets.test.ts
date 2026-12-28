import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeMoltSetsRetryDelayMs,
  describeMoltsetsError,
  isRetryableMoltsetsError,
} from "./moltsets";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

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

describe("MoltSets retry and rate-limit policy", () => {
  it("classifies retryable transient errors vs terminal ones", () => {
    expect(isRetryableMoltsetsError(429, "rate_limited")).toBe(true);
    expect(isRetryableMoltsetsError(429, "fair_use_requests_exceeded")).toBe(true);
    expect(isRetryableMoltsetsError(503, "http_503")).toBe(true);
    expect(isRetryableMoltsetsError(402, "insufficient_tokens")).toBe(false);
    expect(isRetryableMoltsetsError(401, "unauthorized")).toBe(false);
    expect(isRetryableMoltsetsError(429, "fair_use_limit_exceeded")).toBe(false);
  });

  it("honors Retry-After and clamps backoff", () => {
    expect(computeMoltSetsRetryDelayMs(2, 0)).toBe(2000);
    expect(computeMoltSetsRetryDelayMs(120, 0)).toBe(30000);
    expect(computeMoltSetsRetryDelayMs(0.01, 0)).toBe(250);
    const backoff = computeMoltSetsRetryDelayMs(undefined, 0);
    expect(backoff).toBeGreaterThanOrEqual(500);
    expect(backoff).toBeLessThan(600);
  });

  it("retries a rate-limited request and returns the next response", async () => {
    vi.resetModules();
    vi.stubEnv("MOLTSETS_API_KEY", "test-key");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ status: "not_found", results: {}, error: { code: "rate_limited", message: "slow down" } }),
          { status: 429, headers: { "content-type": "application/json", "retry-after": "0.25" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "ok", results: { ok: true } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    const mod = await import("./moltsets");
    const out = await mod.callMoltsetsTool("search_people", {});
    expect(out.status).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry terminal token/auth errors", async () => {
    vi.resetModules();
    vi.stubEnv("MOLTSETS_API_KEY", "test-key");
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({ status: "not_found", results: {}, error: { code: "insufficient_tokens", message: "empty" } }),
        { status: 402, headers: { "content-type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const mod = await import("./moltsets");
    await expect(mod.callMoltsetsTool("search_people", {})).rejects.toThrow(/token balance exhausted/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
