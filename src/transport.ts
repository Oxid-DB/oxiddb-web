import type { OxidConfig, RequestOpts } from "./config.js";
import {
  OxidCorsError,
  OxidDecodeError,
  OxidHttpError,
  OxidNetworkError,
  type OxidErrorBody,
} from "./errors.js";

export type HttpMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Methods safe to retry on transient failure (sdk-00 §4.4b). POST is excluded;
 * PATCH is also excluded (not auto-retried) even though `PATCH /collections/{name}`
 * happens to be idempotent — the general PATCH contract is not.
 */
const IDEMPOTENT: ReadonlySet<HttpMethod> = new Set(["GET", "HEAD", "PUT", "DELETE"]);

/** How a request body is encoded. */
interface SendBody {
  /** JSON value — `JSON.stringify`'d with `Content-Type: application/json`. */
  json?: unknown;
  /**
   * Raw body — sent verbatim, bypassing JSON encode: a `string` (CSV / OWL /
   * NDJSON), a browser `Blob`/`File` (a `<input type=file>` file is a `Blob`),
   * or bytes (`Uint8Array`, e.g. an `.oxdb-bundle` for `POST /admin/import`).
   */
  raw?: string | Blob | Uint8Array;
  /** Content-Type for a `raw` body. Defaults to `text/plain; charset=utf-8`. */
  contentType?: string;
}

interface SendArgs extends SendBody {
  opts?: RequestOpts;
  /** Streaming response: suspend the overall timeout, apply `chunkTimeout` per read. */
  stream?: boolean;
  /**
   * Non-2xx statuses to treat as a successful, parseable response rather than
   * an error — and never retry. Used by `ready()`, where a `503` carries the
   * not-ready JSON body (`/ready` returns 503 until the DB is classified,
   * `lib.rs:184`), not a transient failure.
   */
  acceptStatuses?: readonly number[];
}

/**
 * Transport: one `fetch` wrapper shared by every endpoint method. Owns auth,
 * timeout, retry (idempotent-only), error parsing (incl. the browser-only
 * {@link OxidCorsError}), and the streaming-timeout swap. The endpoint methods on
 * `OxidWebClient` are thin callers of this. Pure browser runtime: no Node
 * built-ins (`Readable`, `child_process`, `process.env`).
 */
export class Transport {
  constructor(private readonly config: OxidConfig) {}

  /** Issue a request and decode the JSON body into `T`. */
  async requestJson<T>(method: HttpMethod, path: string, args: SendArgs = {}): Promise<T> {
    const res = await this.execute(method, path, args);
    const text = await res.text();
    if (text.length === 0) {
      // A 200 with an empty body where JSON was expected is a contract break.
      throw new OxidDecodeError(`expected JSON body from ${method} ${path}, got empty response`, text);
    }
    try {
      return JSON.parse(text) as T;
    } catch (e) {
      throw new OxidDecodeError(
        `failed to parse JSON from ${method} ${path}: ${(e as Error).message}`,
        text,
        e,
      );
    }
  }

  /** Issue a request and return the raw text body (used by `/metrics`). */
  async requestText(method: HttpMethod, path: string, args: SendArgs = {}): Promise<string> {
    const res = await this.execute(method, path, args);
    return res.text();
  }

  /** Issue a request and discard the body — used by 204 / fire-and-forget endpoints. */
  async requestVoid(method: HttpMethod, path: string, args: SendArgs = {}): Promise<void> {
    const res = await this.execute(method, path, args);
    // Drain/close the body so the connection can be reused.
    await res.body?.cancel().catch(() => undefined);
  }

  /**
   * Issue a request and return its body as a browser `ReadableStream<Uint8Array>`
   * (used by the two export endpoints). The overall timeout is suspended; a
   * per-read `chunkTimeout` is applied instead (sdk-00 §4.4c), rearmed on every
   * chunk so a slow-but-progressing consumer never trips it.
   */
  async requestStream(
    method: HttpMethod,
    path: string,
    args: SendArgs = {},
  ): Promise<ReadableStream<Uint8Array>> {
    const res = await this.execute(method, path, { ...args, stream: true });
    if (!res.body) {
      throw new OxidDecodeError(`expected a streaming body from ${method} ${path}, got none`, "");
    }
    return withChunkTimeout(res.body, this.config.chunkTimeout);
  }

  // --- internals -----------------------------------------------------------

  /**
   * Perform the request with retry, timeout, and error mapping. Returns a 2xx
   * `Response`; throws {@link OxidHttpError} on a non-2xx, {@link OxidCorsError}
   * on a CORS/pre-flight reject, and {@link OxidNetworkError} on any other
   * transport failure.
   *
   * Two independent retry budgets apply (mirroring the Go SDK's `do` loop):
   *  - transient failures (5xx + network) — retried on idempotent methods only;
   *  - a `429` (the per-IP rate limiter) — retried on ALL methods (incl. POST)
   *    after honoring `Retry-After`, because a rate-limited request is rejected
   *    before the handler runs, so it never executed and is safe to replay.
   */
  private async execute(method: HttpMethod, path: string, args: SendArgs): Promise<Response> {
    const url = this.config.baseUrl + path;
    const init = this.buildInit(method, args);
    // Transient retries are idempotent-only; the 429 budget is separate and
    // applies to every method. Attempt is unbounded by construction but bounded
    // in practice by the two decrementing budgets below.
    const transientMax = IDEMPOTENT.has(method) ? this.config.retries : 0;
    let transientLeft = transientMax;
    let rlLeft = this.config.rateLimitRetries;
    const start = Date.now();

    let attempt = 0;
    for (;;) {
      attempt++;
      let res: Response | undefined;
      let errorClass: string | undefined;
      try {
        res = await this.sendOnce(url, init, args);
      } catch (e) {
        errorClass = (e as Error).name;
        // A caller-driven abort is terminal — never retry it.
        if (args.opts?.signal?.aborted) {
          this.emit(method, url, undefined, start, attempt, errorClass);
          throw e;
        }
        if (transientLeft > 0) {
          transientLeft--;
          await sleep(backoffMs(transientMax - transientLeft));
          continue;
        }
        this.emit(method, url, undefined, start, attempt, errorClass);
        throw e;
      }

      const accepted = res.ok || (args.acceptStatuses?.includes(res.status) ?? false);
      if (accepted) {
        this.emit(method, url, res.status, start, attempt, undefined);
        return res;
      }

      // 429: honor Retry-After and retry (all methods — pre-handler rejection).
      if (res.status === 429) {
        const text = await res.text().catch(() => "");
        const waitMs = parseRetryAfterMs(res.headers.get("retry-after"), text);
        if (rlLeft > 0) {
          rlLeft--;
          // Race the wait against the caller's signal; if the caller aborts
          // mid-wait, fall through and surface the 429 rather than spin.
          const aborted = await abortableSleep(waitMs, args.opts?.signal);
          if (!aborted) continue;
        }
        const err = new OxidHttpError(429, text, parseErrorBody(text), Math.round(waitMs / 1000));
        this.emit(method, url, res.status, start, attempt, err.name);
        throw err;
      }

      // Retry transient 5xx on idempotent methods.
      if (res.status >= 500 && transientLeft > 0) {
        await res.body?.cancel().catch(() => undefined);
        transientLeft--;
        await sleep(backoffMs(transientMax - transientLeft));
        continue;
      }

      const err = await toHttpError(res);
      this.emit(method, url, res.status, start, attempt, err.name);
      throw err;
    }
  }

  /** A single fetch attempt, with timeout + signal composition and error wrapping. */
  private async sendOnce(url: string, init: RequestInit, args: SendArgs): Promise<Response> {
    const controller = new AbortController();
    const composed = composeSignal(controller.signal, args.opts?.signal);

    // Streaming endpoints suspend the overall timeout (sdk-00 §4.4c).
    const budget = args.stream ? undefined : (args.opts?.timeout ?? this.config.timeout);
    let timedOut = false;
    const timer =
      budget !== undefined
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, budget)
        : undefined;

    try {
      return await fetch(url, { ...init, signal: composed });
    } catch (e) {
      if (timedOut) {
        throw new OxidNetworkError(`request to ${url} timed out after ${budget}ms`, e);
      }
      if (args.opts?.signal?.aborted) {
        throw new OxidNetworkError(`request to ${url} aborted by caller`, e);
      }
      // In a browser, `fetch` rejects with a bare `TypeError` and NO response
      // for both a pre-flight/CORS reject and a plain unreachable host — the two
      // are indistinguishable from JS. Surface the actionable CORS-aware error
      // instead of leaking `TypeError: Failed to fetch`.
      if (isFetchTypeError(e)) {
        throw new OxidCorsError(url, currentOrigin(), e);
      }
      throw new OxidNetworkError(`network error contacting ${url}: ${(e as Error).message}`, e);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Build the fetch `RequestInit` — headers, body encoding, auth. */
  private buildInit(method: HttpMethod, args: SendArgs): RequestInit {
    // NB: do NOT send a `User-Agent` header. Browsers treat it as a forbidden /
    // non-CORS-safelisted request header: setting it forces a CORS preflight
    // whose `Access-Control-Request-Headers: user-agent` the server rejects
    // (it allows only `authorization,content-type`), so Firefox/WebKit block the
    // request outright (Chromium silently drops it). The browser sets its own
    // User-Agent; `config.userAgent` is retained for parity/telemetry only.
    const headers: Record<string, string> = {
      accept: "application/json",
      ...args.opts?.headers,
    };
    if (this.config.auth) {
      // Composed last so a caller can never override it from opts.headers,
      // and never logged (see `emit`).
      headers["authorization"] = `Bearer ${this.config.auth}`;
    }

    let body: BodyInit | undefined;
    if (args.json !== undefined) {
      body = JSON.stringify(args.json);
      headers["content-type"] = "application/json";
    } else if (args.raw !== undefined) {
      // A `Uint8Array` is a valid fetch body in every supported browser; the
      // DOM lib's `BodyInit` only spells `ArrayBufferView<ArrayBuffer>`, so a
      // view over an `ArrayBufferLike` needs the cast (no copy is made).
      body = args.raw instanceof Uint8Array ? (args.raw as BodyInit) : args.raw;
      headers["content-type"] = args.contentType ?? "text/plain; charset=utf-8";
    }

    return { method, headers, body };
  }

  private emit(
    method: string,
    url: string,
    status: number | undefined,
    start: number,
    attempts: number,
    errorClass: string | undefined,
  ): void {
    if (!this.config.debug) return;
    this.config.debug({
      method,
      url, // never carries the token; auth lives only in the (redacted) header
      status,
      latencyMs: Date.now() - start,
      attempts,
      errorClass,
    });
  }
}

/** Parse a non-2xx response into an {@link OxidHttpError}, tolerating non-JSON bodies. */
async function toHttpError(res: Response): Promise<OxidHttpError> {
  const text = await res.text().catch(() => "");
  const retryAfterSeconds =
    res.status === 429
      ? Math.round(parseRetryAfterMs(res.headers.get("retry-after"), text) / 1000)
      : undefined;
  return new OxidHttpError(res.status, text, parseErrorBody(text), retryAfterSeconds);
}

/** Parse the server's `{ error, code }` envelope from a body, or `undefined`. */
function parseErrorBody(text: string): OxidErrorBody | undefined {
  if (text.length === 0) return undefined;
  try {
    const obj = JSON.parse(text) as unknown;
    if (obj && typeof obj === "object" && "error" in obj && "code" in obj) {
      return obj as OxidErrorBody;
    }
  } catch {
    // e.g. the axum body-limit layer returns 413 with a plain-text body.
  }
  return undefined;
}

/** Compose an internal abort signal with an optional caller signal. */
function composeSignal(internal: AbortSignal, caller?: AbortSignal): AbortSignal {
  if (!caller) return internal;
  // AbortSignal.any is available in all supported browsers (Chrome 116+, Safari
  // 17.4+, Firefox 124+). Fall back to a manual relay for older engines.
  if (typeof AbortSignal.any === "function") return AbortSignal.any([internal, caller]);
  const relay = new AbortController();
  const onAbort = (): void => relay.abort();
  if (internal.aborted || caller.aborted) relay.abort();
  internal.addEventListener("abort", onAbort);
  caller.addEventListener("abort", onAbort);
  return relay.signal;
}

/**
 * A browser `fetch` reports a network / CORS / pre-flight failure as a
 * `TypeError` with no `Response`. Match on the constructor (robust across
 * realms) rather than the message text (which is browser-specific).
 */
function isFetchTypeError(e: unknown): boolean {
  return e instanceof TypeError;
}

/** The document origin, when running in a browser; `"unknown"` otherwise (jsdom/tests). */
function currentOrigin(): string {
  const loc = (globalThis as { location?: { origin?: string } }).location;
  return loc?.origin ?? "unknown";
}

/**
 * Guard a browser `ReadableStream` with a between-chunk timeout: if no data
 * arrives within `ms`, the wrapped stream errors with a timeout. The timer is
 * rearmed on every chunk, so a slow-but-progressing consumer never trips it.
 * A non-finite / non-positive `ms` disables the guard (returns the stream as-is).
 */
function withChunkTimeout(
  source: ReadableStream<Uint8Array>,
  ms: number,
): ReadableStream<Uint8Array> {
  if (!Number.isFinite(ms) || ms <= 0) return source;
  const reader = source.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Set once the wrapped stream is done (closed / errored / cancelled) so a
  // late-resolving `reader.read()` never touches an already-settled controller.
  let stopped = false;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const clear = (): void => {
        if (timer) clearTimeout(timer);
        timer = undefined;
      };
      const arm = (): void => {
        clear();
        timer = setTimeout(() => {
          if (stopped) return;
          stopped = true;
          const err = new OxidNetworkError(`stream stalled: no data for ${ms}ms`);
          reader.cancel(err).catch(() => undefined);
          controller.error(err);
        }, ms);
      };
      const pump = (): void => {
        arm();
        reader.read().then(
          ({ done, value }) => {
            if (stopped) {
              clear();
              return;
            }
            if (done) {
              clear();
              stopped = true;
              controller.close();
              return;
            }
            controller.enqueue(value);
            pump();
          },
          (err) => {
            clear();
            if (stopped) return;
            stopped = true;
            controller.error(err);
          },
        );
      };
      pump();
    },
    cancel(reason) {
      stopped = true;
      if (timer) clearTimeout(timer);
      return reader.cancel(reason);
    },
  });
}

function backoffMs(attempt: number): number {
  // 100ms * 2^(attempt-1) + up to 100ms jitter (sdk-00 §4.4b).
  const base = 100 * 2 ** (attempt - 1);
  return base + Math.floor(Math.random() * 100);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Caps how long a single `429` backoff will block (mirrors the Go SDK's
 * `maxRateLimitWait`), so a wedged limiter or a hostile `Retry-After` can't
 * stall a request indefinitely; `config.rateLimitRetries` bounds the count.
 */
const MAX_RATE_LIMIT_WAIT_MS = 30_000;

const RETRY_IN_RE = /retry in (\d+)s/;

/**
 * Resolve the `429` backoff to milliseconds (mirrors the Go SDK's
 * `parseRetryAfter`): the `Retry-After` header (integer seconds, what
 * oxd-server sends — and, since the CORS layer exposes it, readable
 * cross-origin) first, else the body's `retry in Ns` hint, else 1s. The result
 * is clamped to `[0, MAX_RATE_LIMIT_WAIT_MS]`.
 */
function parseRetryAfterMs(header: string | null, body: string): number {
  if (header !== null && header.trim().length > 0) {
    // oxd-server sends integer seconds (not an HTTP-date).
    const secs = Number.parseInt(header.trim(), 10);
    if (Number.isFinite(secs)) return clampWaitMs(secs * 1000);
  }
  const m = RETRY_IN_RE.exec(body);
  if (m?.[1] !== undefined) {
    const secs = Number.parseInt(m[1], 10);
    if (Number.isFinite(secs)) return clampWaitMs(secs * 1000);
  }
  return 1000;
}

function clampWaitMs(ms: number): number {
  if (ms < 0) return 0;
  if (ms > MAX_RATE_LIMIT_WAIT_MS) return MAX_RATE_LIMIT_WAIT_MS;
  return ms;
}

/**
 * Sleep for `ms`, abortable by the caller's `AbortSignal` (races the timer
 * against the signal, mirroring the Go SDK's `sleepCtx`). Resolves `false` when
 * the timer fired (the caller should retry) and `true` when the signal aborted
 * first (the caller should stop and surface the 429). A non-positive `ms`
 * resolves `false` immediately.
 */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(true);
  if (ms <= 0) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(false);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
