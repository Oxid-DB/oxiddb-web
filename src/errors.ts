import type { SchemaIssue } from "./types/classes.js";
import type { SpeculativeViolation } from "./types/governance.js";
import type { TxnCommitResponse } from "./types/transaction.js";
/**
 * Error model — three categories + two locally raised errors, mirrored across all
 * Oxid-DB SDKs (sdk-00 §4.3) so support questions are portable, **plus one
 * browser-only class** ({@link OxidCorsError}) that `@oxiddb/node` has no analogue
 * for:
 *
 *  - {@link OxidNetworkError} — TCP/DNS failure, timeout, connection reset, abort.
 *  - {@link OxidHttpError}    — server returned 4xx/5xx with a structured body.
 *  - {@link OxidDecodeError}  — response body did not match the expected schema.
 *  - {@link OxidUsageError}   — client-side misuse caught before the network.
 *  - {@link OxidCommitRefusedError} — a scoped transaction's commit was refused by
 *    the EL⊥ consistency gate (a `200`, not an HTTP error).
 *  - {@link OxidCorsError}    — a browser CORS/pre-flight reject (browser-only).
 */

/** Base class so callers can `catch (e) { if (e instanceof OxidError) … }`. */
export class OxidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** Network-level failure: timeout, abort, DNS/TCP error, connection reset. */
export class OxidNetworkError extends OxidError {
  /** The underlying cause (an `AbortError`, `TypeError` from fetch, etc.). */
  override readonly cause?: unknown;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.cause = cause;
  }
}

/**
 * Every `code` the 0.9.16 server's error envelope can carry (the `Error.code`
 * enum of `openapi/oxid-db.v1.json`). Documentation-grade: `OxidHttpError.code`
 * stays a plain `string`, so a code a NEWER server adds is passed through and
 * never thrown on — compare against these names, do not exhaustively switch.
 *
 * New in 0.9.16 (all `400` unless the route says otherwise):
 * `DEFAULT_COLLECTION_UNRESOLVED`, `DOCUMENT_COLLECTION_NOT_FOUND`,
 * `EMBEDDER_FAILED`, `EMBEDDER_UNAVAILABLE`, `ENTITY_NOT_IN_COLLECTION`,
 * `UNKNOWN_CLASS`, `UNKNOWN_IRI`, `VECTOR_COLLECTION_NOT_FOUND`.
 */
export type OxidErrorCode =
  | "BACKUP_WOULD_LOSE_DATA"
  | "BAD_REQUEST"
  | "CLIENT_CLOSED"
  | "COLLECTION_ALREADY_MAPPED_DIFFERENT"
  | "COLLECTION_MAPPED"
  | "COLLECTION_NOT_EMPTY"
  | "COLLECTION_PAGED"
  | "COLLECTION_SHAPE_CONFLICT"
  | "CURSOR_QUERY_MISMATCH"
  | "DATABASE_NOT_EMPTY"
  | "DEFAULT_COLLECTION_EMBEDDER_OWNED"
  | "DEFAULT_COLLECTION_UNRESOLVED"
  | "DOCUMENT_COLLECTION_NOT_FOUND"
  | "EMBEDDER_FAILED"
  | "EMBEDDER_MODEL_MISMATCH"
  | "EMBEDDER_UNAVAILABLE"
  | "EMBED_CONFIG_CHANGED"
  | "ENTITY_NOT_IN_COLLECTION"
  | "FORBIDDEN"
  | "INTERNAL"
  | "INVALID_BODY"
  | "INVALID_FIELD_TYPE"
  | "INVALID_JSON"
  | "IN_MEMORY_NO_BUNDLE"
  | "IN_MEMORY_NO_IMPORT"
  | "LIMIT_TOO_LARGE"
  | "METHOD_NOT_ALLOWED"
  | "MISSING_FIELD"
  | "NOT_FOUND"
  | "ORPHAN_COUNT_MISMATCH"
  | "OVERLOADED"
  | "OWL_EXPORT_INVALID"
  | "PARAM_MISSING"
  | "PARAM_TYPE"
  | "PARAM_UNUSED"
  | "PAYLOAD_TOO_LARGE"
  | "QUERY_ERROR"
  | "QUERY_TIMEOUT"
  | "REQUEST_TIMEOUT"
  | "RESERVED_NAME"
  | "RESOURCE_EXHAUSTED"
  | "RESTORE_ALREADY_STAGED"
  | "ROUTE_MOVED"
  | "SCHEMA_INVALID"
  | "TOO_MANY_REQUESTS"
  | "TXN_ACTIVE"
  | "TXN_NOT_FOUND"
  | "TXN_READ_UNSUPPORTED"
  | "TXN_UNSUPPORTED_ON_ROUTE"
  | "UNAUTHORIZED"
  | "UNAVAILABLE"
  | "UNKNOWN_CLASS"
  | "UNKNOWN_FIELD"
  | "UNKNOWN_IRI"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "VECTOR_COLLECTION_NOT_FOUND";

/**
 * The server's structured error envelope: `{ "error": "...", "code": "..." }`,
 * plus the optional `correlation_id` and — on a `422 SCHEMA_INVALID` from
 * `PUT /classes/{iri}/_schema` — the per-field `issues`.
 */
export interface OxidErrorBody {
  error: string;
  /** One of {@link OxidErrorCode} on a 0.9.16 server; any string from a newer one. */
  code: string;
  correlation_id?: string;
  issues?: SchemaIssue[];
}

/**
 * The server returned a non-2xx status with (usually) a structured JSON body.
 * The `code` is one of {@link OxidErrorCode} (`BAD_REQUEST`, `NOT_FOUND`,
 * `QUERY_ERROR`, `INTERNAL`, … — `crates/oxd-server/src/lib.rs`
 * `AppError::into_response`); an unknown code is passed through, never thrown
 * on. The axum body-limit layer emits a bare `413` with a plain-text body
 * (32 MiB cap).
 */
export class OxidHttpError extends OxidError {
  readonly status: number;
  /** Server `code` from the JSON envelope, or `undefined` if the body was not the envelope. */
  readonly code?: string;
  /** Parsed `{ error, code }` body when present. */
  readonly body?: OxidErrorBody;
  /** Raw response text, for escape-hatch debugging. */
  readonly rawBody: string;
  /**
   * The parsed `Retry-After` hint (in **seconds**) on a `429`, `undefined`
   * otherwise. It is only populated on a `429` that outlived the client's
   * auto-retry budget (`config.rateLimitRetries`); detect a rate limit with
   * `err instanceof OxidHttpError && err.status === 429`.
   */
  readonly retryAfterSeconds?: number;

  constructor(status: number, rawBody: string, body?: OxidErrorBody, retryAfterSeconds?: number) {
    const detail = body?.error ?? rawBody.slice(0, 200) ?? "(empty body)";
    super(`HTTP ${status}${body?.code ? ` [${body.code}]` : ""}: ${detail}`);
    this.status = status;
    this.rawBody = rawBody;
    if (body) {
      this.body = body;
      this.code = body.code;
    }
    if (retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = retryAfterSeconds;
    }
  }
}

/**
 * Client-side misuse caught before a request is issued — e.g. calling a method
 * on an {@link OxidWebTxn} that has already committed or rolled back, or an empty
 * `classes` list. Never originates from the server.
 */
export class OxidUsageError extends OxidError {}

/**
 * apidx-11 Item B — {@link OxidWebClient.transaction} could not commit because the
 * EL⊥ consistency gate **refused** the commit.
 *
 * Not an HTTP error: the server answered `200` and reported the refusal in the body,
 * because a policy refusal is not an abort. This exists because the scope helper has
 * nowhere honest to put that answer — it returns your callback's value, and returning
 * it for a transaction that never committed would tell you the work landed when it did
 * not. So the scope rolls the transaction back (its handle is gone once your callback
 * returns, and leaving it open would strand every lock it took until the lock timeout)
 * and throws this.
 *
 * To drive the documented retract-and-retry loop instead, use
 * {@link OxidWebClient.begin} and call `commit()` yourself: a refused `commit()` does
 * **not** settle the handle, so you can fix the clash and commit again.
 */
/**
 * One clause per witness, whichever rl-04 shape the server sent (the legacy
 * disjoint-pair row has no `witness` key).
 */
function describeViolation(v: SpeculativeViolation): string {
  switch (v.witness) {
    case "individual_in_bottom":
      return `${v.individual}: in unsatisfiable ${v.class}`;
    case "unsatisfiable_class":
      return `${v.class}: unsatisfiable`;
    // rl-04 §1 (lane W2-2) — the property-clash shapes.
    case "edge":
      return `edge ${v.property}(${v.subject}, ${v.object}) is forbidden`;
    case "self_edge":
      return `self edge ${v.property}(${v.individual}, ${v.individual}) is forbidden`;
    case "data_edge":
      return `data edge ${v.property} on ${v.subject} contradicts a negative data property assertion`;
    default:
      return `${v.individual}: ${v.class_a} ⊓ ${v.class_b}`;
  }
}

export class OxidCommitRefusedError extends OxidError {
  /** The refusal body, including `violations` / `unsatisfiable` / `gated_because`. */
  readonly response: TxnCommitResponse;

  constructor(response: TxnCommitResponse) {
    // `??` alone is wrong here: an EMPTY `violations` array maps and joins to `""`,
    // which is not nullish, so the chain would stop and `unsatisfiable` would never
    // surface — and TBox incoherence is reported through `unsatisfiable` with
    // `violations: []`, so that is not a hypothetical case. Check for content, not
    // for presence.
    const clashes = response.violations?.length
      ? response.violations.map(describeViolation).join("; ")
      : undefined;
    const unsat = response.unsatisfiable?.length
      ? `unsatisfiable: ${response.unsatisfiable.join(", ")}`
      : undefined;
    const detail = [clashes, unsat].filter(Boolean).join(" / ") || "no detail reported";
    super(
      `transaction ${response.txn_id} was refused at commit by the consistency gate ` +
        `(${response.gated_because ?? "gate ran"}): ${detail}. The transaction has ` +
        `been rolled back; use begin() + commit() if you want to repair and retry.`,
    );
    this.response = response;
  }
}

/**
 * The response status was OK but the body could not be parsed into the expected
 * shape — the SDK's "the server is ahead of us" signal (sdk-00 §4.3).
 */
export class OxidDecodeError extends OxidError {
  /** The raw response text that failed to decode. */
  readonly rawBody: string;
  override readonly cause?: unknown;

  constructor(message: string, rawBody: string, cause?: unknown) {
    super(message);
    this.rawBody = rawBody;
    this.cause = cause;
  }
}

/**
 * Browser-only: a cross-origin fetch was rejected before a response was
 * produced. `fetch` reports both a pre-flight/CORS reject and a plain
 * unreachable-host as an opaque `TypeError: Failed to fetch` with **no**
 * `Response`; we cannot distinguish the two from JS, so this error names both
 * possibilities and points at the real config knob.
 *
 * ⭐ There is **no `--cors` CLI flag**. `build_cors_layer` in
 * `crates/oxd-server/src/security.rs` reads `[server.cors] allowed_origins` from
 * `CorsConfig`: `[]` (default) ⇒ same-origin + any loopback origin; a concrete
 * list ⇒ exactly those origins (with credentials); `["*"]` ⇒ permissive
 * (explicit operator opt-in). A cross-origin browser app must be added to
 * `[server.cors] allowed_origins` in the server config.
 */
export class OxidCorsError extends OxidNetworkError {
  /** The URL the request targeted. */
  readonly url: string;
  /** The document origin the request was made from (`location.origin` when available). */
  readonly requestOrigin: string;

  constructor(url: string, requestOrigin: string, cause?: unknown) {
    super(
      `Failed to reach oxd-server at ${url} from origin ${requestOrigin}. ` +
        `Possible causes: (1) the server is unreachable on this URL; ` +
        `(2) CORS blocked this origin — oxd-server allows same-origin and any ` +
        `loopback origin by default, so a cross-origin app must be added to ` +
        `\`[server.cors] allowed_origins\` in the server config. ` +
        `See the README's Troubleshooting section.`,
      cause,
    );
    this.url = url;
    this.requestOrigin = requestOrigin;
  }
}
