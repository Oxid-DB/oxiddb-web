import { afterEach, describe, expect, it, vi } from "vitest";
import { Transport } from "../../src/transport.js";
import { resolveConfig } from "../../src/config.js";
import {
  OxidCorsError,
  OxidDecodeError,
  OxidHttpError,
  OxidNetworkError,
} from "../../src/errors.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function transport(overrides = {}) {
  return new Transport(resolveConfig({ baseUrl: "http://oxd.test", retries: 2, ...overrides }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("retry policy (sdk-00 §4.4b) — idempotent-only", () => {
  it("retries 5xx on GET up to config.retries, then throws", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ error: "boom", code: "INTERNAL" }, 503));
    await expect(transport().requestJson("GET", "/x")).rejects.toBeInstanceOf(OxidHttpError);
    expect(fetchMock).toHaveBeenCalledTimes(3); // 1 + 2 retries
  });

  it("retries 5xx on PUT and DELETE", async () => {
    const put = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ error: "boom", code: "INTERNAL" }, 500));
    await expect(transport().requestVoid("PUT", "/x", { json: {} })).rejects.toBeInstanceOf(
      OxidHttpError,
    );
    expect(put).toHaveBeenCalledTimes(3);
    put.mockClear();
    await expect(transport().requestVoid("DELETE", "/x")).rejects.toBeInstanceOf(OxidHttpError);
    expect(put).toHaveBeenCalledTimes(3);
  });

  it("does NOT retry POST on 5xx (exactly one attempt)", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ error: "boom", code: "INTERNAL" }, 503));
    await expect(transport().requestJson("POST", "/x", { json: {} })).rejects.toBeInstanceOf(
      OxidHttpError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does NOT retry PATCH on 5xx (general PATCH contract is not idempotent)", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ error: "boom", code: "INTERNAL" }, 500));
    await expect(transport().requestJson("PATCH", "/x", { json: {} })).rejects.toBeInstanceOf(
      OxidHttpError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does NOT retry 4xx", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ error: "bad", code: "BAD_REQUEST" }, 400));
    await expect(transport().requestJson("GET", "/x")).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a network error on GET then succeeds", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      // A cross-origin/unreachable fetch rejects with TypeError; treated as
      // transient on a GET. (Terminal CORS mapping is covered separately.)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    const out = await transport().requestJson<{ ok: boolean }>("GET", "/x");
    expect(out.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does NOT retry POST on a network error", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(transport().requestJson("POST", "/x", { json: {} })).rejects.toBeInstanceOf(
      OxidNetworkError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("timeout + cancellation", () => {
  it("aborts after config.timeout and raises OxidNetworkError", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      const signal = (init as RequestInit)?.signal as AbortSignal | undefined;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      });
    });
    const t = transport({ timeout: 50, retries: 0 });
    await expect(t.requestJson("GET", "/slow")).rejects.toThrowError(/timed out/);
  });

  it("never retries a caller-aborted request", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      const signal = (init as RequestInit)?.signal as AbortSignal | undefined;
      if (signal?.aborted) return Promise.reject(new DOMException("aborted", "AbortError"));
      return Promise.resolve(jsonResponse({}));
    });
    await expect(
      transport().requestJson("GET", "/x", { opts: { signal: controller.signal } }),
    ).rejects.toBeInstanceOf(OxidNetworkError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("CORS error path (browser-only, sdk-04 §6)", () => {
  it("maps a terminal TypeError (no response) to OxidCorsError naming [server.cors] allowed_origins", async () => {
    // POST is not retried, so a single TypeError is terminal -> CORS mapping.
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    let caught: unknown;
    try {
      await transport().requestJson("POST", "/schema", { json: {} });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(OxidCorsError);
    const msg = (caught as Error).message;
    expect(msg).toContain("[server.cors] allowed_origins");
    // Must NOT invent a --cors flag.
    expect(msg).not.toMatch(/--cors/);
    // Names the target URL for actionability.
    expect(msg).toContain("http://oxd.test/schema");
  });

  it("OxidCorsError is an OxidNetworkError (so existing catch (OxidNetworkError) still works)", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(transport().requestJson("POST", "/schema", { json: {} })).rejects.toBeInstanceOf(
      OxidNetworkError,
    );
  });
});

describe("acceptStatuses (the /ready 503 path)", () => {
  it("returns the body for an accepted non-2xx and does not retry", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ status: "not_ready" }, 503));
    const out = await transport().requestJson<{ status: string }>("GET", "/ready", {
      acceptStatuses: [503],
    });
    expect(out.status).toBe("not_ready");
    expect(fetchMock).toHaveBeenCalledTimes(1); // 503 accepted => no retry
  });
});

describe("413 plain-text tolerance", () => {
  it("keeps the raw text body on a non-JSON 413 (body-limit layer)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("length limit exceeded", { status: 413 }),
    );
    let caught: unknown;
    try {
      await transport().requestJson("POST", "/insert/batch", { json: {} });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(OxidHttpError);
    expect((caught as OxidHttpError).status).toBe(413);
    expect((caught as OxidHttpError).code).toBeUndefined();
    expect((caught as OxidHttpError).rawBody).toBe("length limit exceeded");
  });
});

describe("decoding", () => {
  it("throws OxidDecodeError on a non-JSON 200 body", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("not json", { status: 200 }));
    await expect(transport().requestJson("GET", "/x")).rejects.toBeInstanceOf(OxidDecodeError);
  });

  it("throws OxidDecodeError on an empty body where JSON is expected", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 200 }));
    await expect(transport().requestJson("GET", "/x")).rejects.toBeInstanceOf(OxidDecodeError);
  });
});

describe("streaming (ReadableStream + chunkTimeout rearm)", () => {
  it("returns a ReadableStream and streams the bytes through", async () => {
    const payload = new TextEncoder().encode("line1\nline2\n");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(payload, { status: 200, headers: { "content-type": "application/x-ndjson" } }),
    );
    const stream = await transport({ chunkTimeout: 5_000 }).requestStream("GET", "/export");
    expect(stream).toBeInstanceOf(ReadableStream);
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
    const joined = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let off = 0;
    for (const c of chunks) {
      joined.set(c, off);
      off += c.length;
    }
    expect(new TextDecoder().decode(joined)).toBe("line1\nline2\n");
  });

  it("errors the wrapped stream when a chunk stalls past chunkTimeout", async () => {
    // A source that yields one chunk then hangs forever — the rearmed timer fires.
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("first"));
        // never close / never enqueue again
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(source, { status: 200 }) as Response,
    );
    const stream = await transport({ chunkTimeout: 30 }).requestStream("GET", "/export");
    const reader = stream.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe("first");
    // The next read should reject once the between-chunk timer trips.
    await expect(reader.read()).rejects.toBeInstanceOf(OxidNetworkError);
  });
});

describe("upload shaping (string AND Blob)", () => {
  it("importCsv-style raw string sets text/csv and sends the string verbatim", async () => {
    let seenBody: unknown;
    let seenCt: string | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      const i = (init ?? {}) as RequestInit;
      seenBody = i.body;
      seenCt = (i.headers as Record<string, string>)["content-type"];
      return Promise.resolve(jsonResponse({ ok: true }));
    });
    await transport().requestJson("POST", "/import/csv", {
      raw: "a,b\n1,2\n",
      contentType: "text/csv; charset=utf-8",
    });
    expect(seenCt).toMatch(/text\/csv/);
    expect(seenBody).toBe("a,b\n1,2\n");
  });

  it("passes a Blob body through unchanged with its content-type", async () => {
    let seenBody: unknown;
    let seenCt: string | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      const i = (init ?? {}) as RequestInit;
      seenBody = i.body;
      seenCt = (i.headers as Record<string, string>)["content-type"];
      return Promise.resolve(jsonResponse({ ok: true }));
    });
    const blob = new Blob(["<rdf/>"], { type: "text/plain" });
    await transport().requestJson("POST", "/import/owl", {
      raw: blob,
      contentType: "application/rdf+xml",
    });
    expect(seenBody).toBeInstanceOf(Blob);
    expect(seenCt).toBe("application/rdf+xml");
  });
});
