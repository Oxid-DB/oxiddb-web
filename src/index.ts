/**
 * `@oxiddb/web` — a typed browser HTTP client for a running `oxd-server`.
 *
 * Transport-only: every public server endpoint has a method on {@link OxidWebClient};
 * there is no embedded DB or reasoning. The browser projection of `@oxiddb/node`
 * — same wire contract, ESM-only, `ReadableStream`/`Blob`/CORS-aware. See the
 * README for the golden path and the browser-security warning.
 */
export { OxidWebClient, type BundleBody } from "./client.js";
export { OxidWebTxn } from "./transaction.js";
export {
  QueryBuilder,
  queryBuilder,
  type OxqlValue,
  type DistanceUnit,
} from "./query-builder.js";
export {
  DEFAULT_CONFIG,
  SDK_VERSION,
  resolveConfig,
  type OxidConfig,
  type RequestOpts,
  type DebugRecord,
} from "./config.js";
export {
  OxidError,
  OxidNetworkError,
  OxidHttpError,
  OxidDecodeError,
  OxidUsageError,
  OxidCommitRefusedError,
  OxidCorsError,
  type OxidErrorBody,
  type OxidErrorCode,
} from "./errors.js";
export { paginate } from "./pagination.js";
// The `$geo` document-value helper (geo-01): `geo(lat, lon)` → `{ $geo: { lat, lon } }`.
export { geo } from "./types/geo.js";

// All wire-contract types (byte-identical to `@oxiddb/node`'s `src/types/*`).
export type * from "./types/index.js";
