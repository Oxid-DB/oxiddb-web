import { afterEach, describe, expect, it, vi } from "vitest";
import { Transport } from "../../src/transport.js";
import { resolveConfig } from "../../src/config.js";
import { OxidHttpError } from "../../src/errors.js";

/** A 429 response with an optional integer `Retry-After` header and JSON body. */
function rateLimited(retryAfter?: number, body?: string): Response {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (retryAfter !== undefined) headers["retry-after"] = String(retryAfter);
  const payload =
    body ?? JSON.stringify({ error: "too many attempts; retry in 1s", code: "TOO_MANY_REQUESTS" });
  return new Response(payload, { status: 429, headers });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function transport(overrides = {}) {
  return new Transport(resolveConfig({ baseUrl: "http://oxd.test", ...overrides }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("429 rate-limit honoring (mirrors the Go SDK)", () => {
  it("(a) honors Retry-After: 0 twice then succeeds — 3 attempts", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(rateLimited(0))
      .mockResolvedValueOnce(rateLimited(0))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    const out = await transport().requestJson<{ ok: boolean }>("GET", "/x");
    expect(out.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("(b) retries a 429 on POST (all methods), then succeeds — 2 attempts", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(rateLimited(0))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    const out = await transport().requestJson<{ ok: boolean }>("POST", "/schema", { json: {} });
    expect(out.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("(c) rateLimitRetries: 0 surfaces the 429 immediately with retryAfterSeconds from the header", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(rateLimited(2));
    let caught: unknown;
    try {
      await transport({ rateLimitRetries: 0 }).requestJson("GET", "/x");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(OxidHttpError);
    expect((caught as OxidHttpError).status).toBe(429);
    expect((caught as OxidHttpError).retryAfterSeconds).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(1); // budget 0 => single attempt
  });

  it("(d) falls back to the body's 'retry in Ns' hint when no Retry-After header", async () => {
    const body = JSON.stringify({ error: "too many attempts; retry in 3s", code: "TOO_MANY_REQUESTS" });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(body, { status: 429, headers: { "content-type": "application/json" } }),
      );
    let caught: unknown;
    try {
      await transport({ rateLimitRetries: 0 }).requestJson("GET", "/x");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(OxidHttpError);
    expect((caught as OxidHttpError).status).toBe(429);
    expect((caught as OxidHttpError).retryAfterSeconds).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("exhausts the rate-limit budget then throws a 429 carrying retryAfterSeconds", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(rateLimited(0));
    let caught: unknown;
    try {
      await transport({ rateLimitRetries: 2 }).requestJson("GET", "/x");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(OxidHttpError);
    expect((caught as OxidHttpError).status).toBe(429);
    expect((caught as OxidHttpError).retryAfterSeconds).toBe(0);
    // 1 initial + 2 retries = 3 attempts, all 429.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("stops waiting and surfaces the 429 when the caller aborts mid-backoff", async () => {
    // Retry-After: 30 would otherwise block; the caller's abort short-circuits it.
    const controller = new AbortController();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(rateLimited(30));
    const p = transport({ rateLimitRetries: 4 }).requestJson("GET", "/x", {
      opts: { signal: controller.signal },
    });
    // Abort while the transport is sleeping out the Retry-After.
    setTimeout(() => controller.abort(), 5);
    let caught: unknown;
    try {
      await p;
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(OxidHttpError);
    expect((caught as OxidHttpError).status).toBe(429);
    // Only the first attempt ran; the wait was cut short before a replay.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
