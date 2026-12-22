# @oxiddb/web

A typed **browser** HTTP client for [Oxid-DB](../../README.md) — the
neurosymbolic ontology + vector database. Talks to a running `oxd-server` over
its public HTTP API from a browser (dashboards, admin UIs, in-page demos); every
public endpoint is a typed method. **Transport only**: no embedded database, no
reasoning, no LLM.

The browser projection of [`@oxiddb/node`](../oxiddb-nodejs-sdk/): the **same
wire contract** and the same full surface, shaped for modern ES2022 browsers —
ESM-only, `ReadableStream` exports, `Blob`/`File` uploads, a browser transaction
handle, idempotent-only retries, and a first-class `OxidCorsError`.

> ⚠️ **Browser-security warning.** This SDK can **mutate the database directly
> from a browser**. In production, put authentication in front of `oxd-server`
> and use CORS allowlisting. **Do not ship a browser app pointed at an open,
> mutating endpoint.** The bearer token you pass to the constructor lives in your
> app's memory — the SDK never reads it from `localStorage`/`sessionStorage` or
> the environment; **you** own where it lives.

> Server compatibility: pinned to and tested against **`oxd-server` v0.9.16**
> (unit, contract and Playwright suites green against a real 0.9.16 server).
> Pre-1.0 the wire contract can change in a minor version — match the SDK version
> to your server version. The full 0.9.16 data plane is covered — every in-scope
> route has a typed method, including the 0.9.5–0.9.7 additions
> ([geospatial](#geospatial), `reasonerFragment`, bundle export/import, OWL
> `?format=`) and the [0.9.16 surface](#whats-new-for-0916) (class schemas +
> drift, `classes[]` on hits, OWL export, import preview, the `/config` family,
> query stats, health probes). Only `/auth/*`, `/demos*` and `/openapi.json` are
> out of scope.

## Quick start

```html
<script type="module">
  import { OxidWebClient } from "@oxiddb/web";

  const db = new OxidWebClient({ baseUrl: "http://127.0.0.1:7878" }); // API port, not 6333

  const page = await db.query({ query: "FIND ?x WHERE ?x IS-A Beer LIMIT 20" });
  console.log(page.results.map((r) => r.iri));

  // Or stream every hit across pages (walks the cursor, stops on `has_more: false`):
  for await (const hit of db.queryAll({ query: "FIND ?x WHERE ?x IS-A Beverage" })) {
    console.log(hit.iri);
  }
</script>
```

### Bound parameters

Bind values with `params` instead of concatenating them into the query text
(apidx-04). A bound value is never parsed as OxQL, so a name containing a quote —
or the word `LIMIT` — stays a value rather than becoming a syntax error or a
different query:

```ts
await db.query({
  query: "FIND ?x WHERE ?x IS-A Beer AND ?x.brewery = $b LIMIT $n",
  params: { b: 'Brouwerij "De Halve Maan"', n: 10 },
});
```

Names are bare in `params` (`b`, not `$b`). A placeholder nothing binds is a `400`,
and so is a param the query never mentions — neither silently does nothing. The
query *text* is still assembled by you; it is the *values* that are bound.

## Which package?

| Package | Runtime | Use when |
|---|---|---|
| **`@oxiddb/web`** (this) | browsers (ES2022) | front-end apps — CORS-aware, `ReadableStream`, `Blob` uploads, no Node built-ins |
| `@oxiddb/node` | Node.js 20+ | server-side apps, scripts, CLIs talking to a remote `oxd-server` |
| `oxiddb-client` | Python | Python apps/services talking to a remote `oxd-server` |
| `oxiddb` | Python | **embedded** DB in-process (PyO3) — no server |

## Configuration

```ts
new OxidWebClient({
  baseUrl: "http://127.0.0.1:7878", // default (the API port)
  auth: undefined,                  // optional bearer token — composed last, never logged, never overridable
  timeout: 30_000,                  // ms, overall per-request (suspended for streams)
  chunkTimeout: 30_000,             // ms, between-chunk timeout for /export streams
  retries: 2,                       // transient retries, idempotent methods only (GET/HEAD/PUT/DELETE)
  userAgent: "@oxiddb/web/0.9.16",
  debug: undefined,                 // optional (record) => void; never receives bodies or tokens
});
```

There is **no env layer** in the browser: precedence is explicit constructor
args > defaults. There is no `apiKey` option and no client-mTLS — auth is the
optional bearer token only, and `/auth/*` is out of SDK scope.

## Differences from `@oxiddb/node`

The wire types (`src/types/*`) are **byte-identical** to `@oxiddb/node` (a CI
guard enforces it). Only the runtime shell differs:

- **10 runtime-shaped signatures** (name-identical, shape-different):
  - `exportStream()` / `exportDocumentsNdjson(collection)` / `exportOkfStream()` / `exportOwlStream()` / `adminExportStream()` → `ReadableStream<Uint8Array>` (Node returns a Node `Readable`).
  - `importCsv(csv)` / `importOwl(owl, opts)` / `importOwlPreview(owl, opts)` / `importDocumentsNdjson(collection, ndjson)` accept `string | Blob` — a `File` from `<input type=file>` is a `Blob`, so uploads work straight from the DOM.
  - `adminImport(body, opts)` accepts `Blob | ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>` (Node takes `Buffer | Uint8Array | Readable`).
- **1 added error class:** `OxidCorsError` (below).
- The **method-name set is identical** to Node's (`npm run type-diff` enforces
  both the byte-identical wire types and the name parity on every change).

## API surface

All server endpoints are typed methods **except** `/auth/*`, `/demos*` and
`/openapi.json` (out of scope). Selected mapping (mind the wire-field traps —
the key is `class` not `name`, `dimensions` not `dim`, `top_k` not `k`):

| Method | Endpoint |
|---|---|
| `health` / `healthLive` / `healthQuery` / `ready` / `metrics` | `GET /health` · `GET /health/live` · `GET /health/query` · `GET /ready` (the probes and `ready` return the body on 200 **and** 503) · `GET /metrics` (`oxdb_` namespace) |
| `schema` / `properties` / `ontology` / `ontologySummary` / `collections` / `collection` | `GET /schema` · `/properties` · `/ontology` · `/ontology/summary` (all three take `include_deprecated`) · `/collections` · `GET /collections/{name}` |
| `query` / `queryAll` / `explain` / `explainAnalyze` / `snapshot` · `queryBuilder()` | `POST /query` (+ cursor paging; `classes: true` / `inferred: true` put each hit's class memberships on the response) · `POST /explain` · `POST /explain/analyze` · `GET /snapshot` |
| `geo()` / `geoSearch` | `{ $geo: { lat, lon } }` value helper · `POST /documents/{name}/_search/geo` (see [Geospatial](#geospatial)) |
| `insert` / `insertBatch` / `upsertEntity` / `upsertEntities` | `POST /insert` (`class`) · `POST /insert/batch` · `POST /entities` (+ `/batch`) |
| `individual` / `individualSimilar` (with `classes` / `inferred`) / `searchIndividuals` / `updateIndividual` / `deleteIndividual` | `/individuals/{iri}` (+ `/_similar?k=&collection=&classes=&inferred=`) · `GET /individuals/_search` |
| `addIndividualClasses` / `replaceIndividualClasses` / `assertProperty` / `retractProperty` | `/individuals/{iri}/_classes` · `/property` |
| `listClasses` / `classDetail` / `createClass` / `addSubclass` / `addDisjoint` / `deleteClass` / `previewDeleteClass` / `deprecateClass` / `undeprecateClass` / `deleteSubclass` / `classIndividuals` | `GET /classes` · `GET /classes/{iri}` · `/classes*` · `/subclass` · `/disjoint` · `GET /classes/{iri}/_individuals` |
| `listClassSchemas` / `classSchema` / `putClassSchema` / `deleteClassSchema` / `classDrift` | `GET /classes/_schemas` · `GET` / `PUT` / `DELETE /classes/{iri}/_schema` · `GET /classes/{iri}/_drift` (see [What's new for 0.9.16](#whats-new-for-0916)) |
| `createCollection` / `dropCollection` / `patchCollection` / `setDefaultCollection` / `provisionCollection` | `/collections*` (`dimensions`) |
| `listIndexes` / `createIndex` (field / compound / `spatial: true`) / `dropIndex` / `dropSpatialIndex` / `collectionSchema` / `collectionStats` / `collectionEntities` / `collectionOrphans` / `deleteCollectionOrphans` | `/documents/{name}/_indexes*` · `/documents/{name}/_schema` · `/_stats` · `/collections/{name}/_entities` · `GET` / `DELETE /collections/{name}/_orphans` |
| `classify` / `reasonerFragment` / `checkConsistency` / `assertTyped` / `addAxiom` / `addEquivalent` / `addSubproperty` / `addChain` / `addTransitive` | `POST /classify` · `GET /reasoner/fragment` · `/consistency/check` · `/actions/*` (200 whether committed or vetoed) |
| `train` / `trainStatus` / `predictLinks` / `configEmbedder` / `embedderConfig` / `probeEmbedder` | `POST /train` · `GET /train/status` · `/predict-links` (`top_k`) · `PUT` + `GET /config/embedder` · `POST /config/embedder/probe` |
| `config` / `configPlan` / `configApply` / `configHistory` / `configRollback` | `GET /config` · `POST /config/plan` · `POST /config/apply` · `GET /config/history` · `POST /config/rollback` |
| `backup` / `adminMemory` / `adminMemoryReclaim` / `adminCheckpoint` / `adminCompact` / `adminReset` / `adminExportStream` / `adminImport` | `POST /backup` · `GET /admin/memory` · `POST /admin/memory/reclaim` · `POST /admin/checkpoint` · `POST /admin/compact` · `POST /admin/reset` · `GET /admin/export` · `POST /admin/import` (see [Backup & restore](#backup--restore)) |
| `queryStats` / `resetQueryStats` | `GET /admin/query-stats?limit=&sort=` · `DELETE /admin/query-stats` |
| `listMappings` / `registerMapping` (with `replace`) / `unregisterMapping` | `/collections/_map*` |
| `insertDocument` / `bulkInsertDocuments` / `importDocumentsNdjson` / `exportDocumentsNdjson` / `replaceDocument` / `deleteDocument` / `batchDeleteDocuments` / `listDocumentCollections` / `getDocument` | `/documents/*` (`POST /documents/{c}/_delete` for the batch). `replaceDocument(c, iri, document)` is `PUT /documents/{c}/{iri}` with **no** `?txn=` — autocommitted, so it is one round trip rather than a three-call transaction. A **replace, not an upsert**: an unknown id is a `404` and a field absent from `document` is dropped |
| `importCsv` / `importOwl` / `importOwlPreview` | `POST /import/csv` · `/import/owl` · `/import/owl/_preview` (all accept `Blob`; `importOwl` takes `format` / `base` / `checkpoint`, see [Ontology import formats](#ontology-import-formats)) |
| `exportStream` / `exportOkfStream` / `exportOwlStream` | `GET /export` (opaque **bincode** blob → `ReadableStream`) · `GET /export/okf` (OKF `.tar.gz` → `ReadableStream`) · `GET /export/owl` (OWL/XML, functional syntax or Turtle text → `ReadableStream`) |
| `begin` / `transaction` | `POST /txn` + the transaction handle (`OxidWebTxn`; 0.9.16 adds `createClass`, `putClassSchema`, `deleteClassSchema` and `registerMapping(…, { replace })`) |

### Route table — added for 0.9.16

| Method | Route |
|---|---|
| `listClasses({ offset, limit, include_deprecated })` | `GET /classes` |
| `classDetail(iri)` | `GET /classes/{iri}` |
| `listClassSchemas({ offset, limit, effective })` | `GET /classes/_schemas` |
| `classSchema(iri, { effective })` | `GET /classes/{iri}/_schema` |
| `putClassSchema(iri, schema, { assert_reasoned })` | `PUT /classes/{iri}/_schema` |
| `deleteClassSchema(iri)` | `DELETE /classes/{iri}/_schema` |
| `classDrift(iri, { individuals })` | `GET /classes/{iri}/_drift` |
| `collection(name)` | `GET /collections/{name}` |
| `collectionOrphans(name, { limit })` | `GET /collections/{name}/_orphans` |
| `deleteCollectionOrphans(name, { expected_total })` | `DELETE /collections/{name}/_orphans` |
| `exportOwlStream({ format, iri, base, on_invalid })` | `GET /export/owl` |
| `importOwlPreview(owl, { diff, max_diff_pairs, base, format })` | `POST /import/owl/_preview` |
| `adminCheckpoint()` | `POST /admin/checkpoint` |
| `adminMemoryReclaim({ heap_dump })` | `POST /admin/memory/reclaim` |
| `queryStats({ limit, sort })` / `resetQueryStats()` | `GET` / `DELETE /admin/query-stats` |
| `healthLive()` / `healthQuery()` | `GET /health/live` / `GET /health/query` |
| `config()` | `GET /config` |
| `configPlan({ changes })` / `configApply({ changes })` | `POST /config/plan` / `POST /config/apply` |
| `configHistory({ limit })` / `configRollback({ revision })` | `GET /config/history` / `POST /config/rollback` |
| `probeEmbedder({ provider, endpoint, model, api_key })` | `POST /config/embedder/probe` |

## What's new for 0.9.16

Everything below is additive — no existing method changed its request bytes
when the new options are left unset, and the wire types stay byte-identical to
`@oxiddb/node`'s.

- **Class drift** — `classDrift(iri, { individuals })` observes a class's
  extent against its effective schema (undeclared properties with the literal
  kinds seen, missing required columns, constraint violations, missing vectors
  per declared embedding, namespace mismatches). An observation, never a gate.
- **Class memberships on hits** — `query` / `explain` / `explainAnalyze` take
  top-level `classes: true` (asserted `classes` on each `QueryHit`, `classified`
  on the response) and `inferred: true` on top of it (`inferred_classes`);
  `individualSimilar(iri, { classes, inferred })` does the same for
  `SimilarHit`. `inferred` without `classes` is a `400`. `individual()` now
  also carries `classes`, `label` and `annotations`.
- **Class schemas** — `listClassSchemas`, `classSchema` (canonical JSON;
  `effective: true` folds in inherited columns, overrides and conflicts),
  `putClassSchema` (whole-value replace; an invalid schema is `422
  SCHEMA_INVALID` with per-field `issues` on `err.body`), `deleteClassSchema`.
  The transaction handle stages the same two writes (`txn.putClassSchema` /
  `txn.deleteClassSchema`) and `txn.createClass`.
- **OWL export** — `exportOwlStream({ format: "ttl", base, on_invalid })`
  streams the stored ontology as OWL/XML, functional syntax or Turtle text
  (`await new Response(stream).text()` reads it whole); an axiom the format
  cannot write validly is `422 OWL_EXPORT_INVALID` unless `on_invalid: "skip"`.
- **Import preview** — `importOwlPreview(file, { diff: true })` dry-runs an
  import straight from a `File`: consistency / coherence verdict with
  witnesses, `counts` of what it would add, and the `SubsumptionDiff` (`added`
  / `removed` subsumptions, memberships, role edges, each with an uncapped
  `*_total`, plus the `conservative` verdict). `checkConsistency({ diff: true })`
  carries the same diff and accepts a `retract_subclass` assertion. `importOwl`
  / `importCsv` take `checkpoint: "defer"`; `adminCheckpoint()` lands the
  deferred batch.
- **Runtime config** — `config()`, `configPlan` (dry run), `configApply`
  (process-only; records a revision), `configHistory` (in-memory ring),
  `configRollback`, and `probeEmbedder` to test a provider without applying it.
- **Query stats** — `queryStats({ limit, sort })` is the
  `pg_stat_statements`-style table of query shapes; `resetQueryStats()` clears it.
- **Health probes** — `healthLive()` / `healthQuery()` answer `{ healthy }` for
  both 200 and 503 (each bounds its own wait at 2 s); `adminMemoryReclaim()`
  is the lever for an RSS-driven `507`, and `adminMemory()` now reports
  `allocator` and `mvcc`.
- **New error codes** — `DEFAULT_COLLECTION_UNRESOLVED`,
  `DOCUMENT_COLLECTION_NOT_FOUND`, `EMBEDDER_FAILED`, `EMBEDDER_UNAVAILABLE`,
  `ENTITY_NOT_IN_COLLECTION`, `UNKNOWN_CLASS`, `UNKNOWN_IRI`,
  `VECTOR_COLLECTION_NOT_FOUND` (all `400` unless the route says otherwise).
  The full set is the exported `OxidErrorCode` type; `err.code` stays a plain
  `string`, so a code a newer server adds is passed through, never thrown on.
- **Score basis** (#1078) — `QueryHit.score` / `SimilarHit.score` is ONE basis:
  a per-metric similarity (higher is better) for a single `NEAR`, the RRF score
  for two or more; see the field docs.

## Geospatial

Server ≥ 0.9.7 stores a document field written as `{ "$geo": { lat, lon } }` as
a `GeoPoint`. Build it with `geo(lat, lon)` (range-checked client-side; the
server also validates and answers `400 BAD_REQUEST` for a bad point):

```ts
import { OxidWebClient, geo, queryBuilder } from "@oxiddb/web";

await db.insertDocument("places", { _iri: "ams", name: "Amsterdam", location: geo(52.37, 4.9) });
await db.insertDocument("places", { _iri: "utr", name: "Utrecht", location: geo(52.09, 5.12) });

// Optional spatial grid index over the GeoPoint field.
await db.createIndex("places", { field: "location", spatial: true });
// → { ok: true, field: "location", spatial: true, cells: 2 }

// Typed radius / nearest search: every hit carries its great-circle distance.
// Wire it to the browser's Geolocation API for a "near me" panel:
navigator.geolocation.getCurrentPosition(async ({ coords }) => {
  const near = await db.geoSearch("places", {
    field: "location", lat: coords.latitude, lon: coords.longitude, radius_m: 100_000, nearest: 5,
  });
  // near.hits → [{ iri: "ams", distance_m: 0, location: { lat: 52.37, lon: 4.9 } }, { iri: "utr", distance_m: 34552.3, … }]
});

// The same through OxQL (`WITHIN … OF` predicate + `SORT DISTANCE(...)`), via
// the builder or a hand-written string. SORT comes AFTER PROJECT.
const oxql = queryBuilder()
  .find("x").from("places")
  .within("location", 100, "km", 52.37, 4.9)
  .project("name", "location")
  .sortDistance("location", 52.37, 4.9)
  .toOxql();
// "FIND ?x FROM places WHERE ?x.location WITHIN 100 km OF (52.37, 4.9) PROJECT name, location SORT DISTANCE(?x.location, (52.37, 4.9))"
for await (const hit of db.queryAll({ query: oxql })) {
  console.log(hit.iri, hit.distance_m, hit.fields?.location); // "ams" 0 { lat: 52.37, lon: 4.9 }
}
```

Two read shapes to know: `getDocument` echoes the field **verbatim**
(`{ $geo: { lat, lon } }`), while a `PROJECT`ed field on a query hit comes back
as a plain `{ lat, lon }`. `distance_m` is present on a `QueryHit` **only** for
`WITHIN` / `SORT DISTANCE` queries. `sort()` and `sortDistance()` share the
single SORT slot (calling both throws `OxidUsageError`). `SORT` is honoured
server-side, so `SORT DISTANCE(...)` keeps hits nearest-first **across**
`queryAll` pages.

A spatial index is listed by `listIndexes` under `spatial_indexes`
(`[{ field_path, cells }]`) and removed with `dropSpatialIndex("places", "location")`
(`DELETE …/indexes/location?spatial=true`, which leaves a plain field index on the
same path alone) or the generic `dropIndex`, which tries compound name, field
path, then spatial path. Servers before the fix (0.9.8 and earlier) listed nothing and answered
404 on the drop ([#405](https://github.com/vincentbrand/Oxid-DB/issues/405)).

## Ontology import formats

`importOwl` takes the **raw** ontology text — a `string`, or a `File` straight
from `<input type=file>`. Server ≥ 0.9.7 accepts OWL/XML (`owx` / `owl` /
`xml`), functional syntax (`ofn`), OBO, Manchester (`omn`), Turtle (`ttl`) and
N-Triples (`nt`); **RDF/XML is not supported**. Omit `format` to let the server
content-sniff, or force one; `base` supplies a base IRI for relative / bare
references (the document's own `xml:base` still wins):

```ts
const file = fileInput.files[0];                       // e.g. ontology.ttl
const res = await db.importOwl(file, { format: "ttl", base: "http://example.org/" });
// { ok, classes_added, individuals_added, axioms_added, edges_added, edges_skipped,
//   individuals_skipped, iris_unresolved, data_properties_added, annotations_added,
//   axiom_annotations_dropped, language_tags_dropped, namespaces_distinct, checkpoint, warnings }

// Dry-run first: the verdict, the counts, and (with diff) what the closure would gain/lose.
const preview = await db.importOwlPreview(file, { format: "ttl", diff: true });
// preview.consistent, preview.counts.classes_added, preview.diff?.added, preview.diff?.conservative
```

An unknown `format` is a `400 BAD_REQUEST`. After an import, `reasonerFragment()`
tells you whether everything loaded is inside the reasoner's EL⊥ fragment
(`fully_supported`) and lists what was collapsed / skipped at import. For a
batch of files pass `checkpoint: "defer"` to each import and call
`adminCheckpoint()` once at the end (#490).

> Role chains (`SubObjectPropertyOf` with a property chain, CR8) are **on by
> default** since 0.9.7 (`OXD_REASONER_ROLE_CHAINS=0` opts out server-side), so
> classification results can include chain-derived object-property inferences.
> `addSubproperty(sub, sup)` adds a gated role-hierarchy axiom; `addChain(r1, r2, sup)`
> authors the length-2 chain `r1 ∘ r2 ⊑ sup` itself (exactly two — the server answers
> 400 for longer chains) and `addTransitive(property)` makes a property transitive
> (`kind: "chain"` / `"transitive"` on `addAxiom`; also on a transaction).

## Backup & restore

`backup({ name })` writes a server-side snapshot under `<data_dir>/backups/`. The
default `"legacy"` single file cannot carry paged documents or KGE models, so
when the database holds either, the server **refuses with 422
`BACKUP_WOULD_LOSE_DATA`** unless you opt in:

```ts
try {
  const r = await db.backup({ name: "nightly.oxbak" });
  console.log(r.format, r.partial, r.dropped); // "legacy" false []
} catch (e) {
  if (e instanceof OxidHttpError && e.status === 422 && e.code === "BACKUP_WOULD_LOSE_DATA") {
    // Either take a full-fidelity bundle …
    await db.backup({ name: "nightly.oxdb-bundle", format: "bundle" }); // → { format: "bundle", profile, includes }
    // … or accept the loss explicitly (the response lists what was dropped).
    await db.backup({ name: "nightly.oxbak", allow_partial: true });
  } else throw e;
}
```

For a whole-database move there is a streaming pair (server ≥ 0.9.6, needs a
durable `--data-dir` server; both are admin-gated like `backup`):

```ts
// Download a full-fidelity `.oxdb-bundle` (checkpoint + paged docs + cold vectors + KGE models)
// straight to the user's disk:
const blob = await new Response(await db.adminExportStream()).blob();
const a = Object.assign(document.createElement("a"), {
  href: URL.createObjectURL(blob), download: "snapshot.oxdb-bundle",
});
a.click();

// DESTRUCTIVE: stage a bundle picked from <input type=file> as the new database and
// RESTART the server to apply it.
const res = await db.adminImport(fileInput.files[0], { restart: "exec" });
// 202 → { ok, staged: true, restart: "exec", bundle: { oxdb_version, profile, includes } }
```

`adminImport` also takes an `ArrayBuffer`, a `Uint8Array` or a
`ReadableStream<Uint8Array>` (buffered client-side). `restart: "exec"`
(default) re-execs the process, `"exit"` exits 0 for a supervisor to restart,
`"manual"` only stages (applied on the next boot). Expect the server to be
unreachable for a moment after the 202. `keep_secret` (default `true`) keeps
the destination's embedder secret. A second import while one is staged is
`409 RESTORE_ALREADY_STAGED`. The server caps the body at `max_body_mb` (32 MiB
by default — larger restores go through the offline `oxd restore` CLI).
`adminReset({ scope })` and `adminCompact()` complete the admin family.

## Transactions

```ts
await db.transaction(async (txn) => {
  await txn.insert({ iri: "Alice", class: "Person" });
  await txn.addObjectProperty({ subject: "Alice", property: "knows", object: "Bob" });
}); // commits on resolve, best-effort rolls back on throw (re-raising the original error)
```

`begin()` returns a handle for manual control. The transaction id is
**non-deterministic** — it is captured from the `POST /txn` response. Calling a
mutator on a settled handle throws `OxidUsageError` before any network call.
POST is never retried, including every transaction step.

> **apidx-07 — how a transaction reaches the server.** There is no separate
> transactional route family any more. Every mutator above calls the SAME endpoint
> its autocommit twin calls with `?txn={id}` appended — `POST /insert?txn=7` is
> `db.insert()` running in your transaction. Only the lifecycle (`POST /txn`,
> `_commit`, `_rollback`, `_savepoint`, `_rollback-to/{n}`, `GET /txn/{id}`) names a
> transaction in its path. Consequences: bodies are the autocommit bodies;
> `insert()` resolves to `void` and `insertDocument()` to the document's IRI (the
> raw `Term` id is off the wire); `deleteDocument()` / `unregisterMapping()` are
> `void` (a missing target is a `404`, not `{existed:false}`); and
> `setEmbedderConfig` is **gone** — `PUT /config/embedder` refuses `?txn=` (D38), so
> use `db.configEmbedder()` outside a transaction.
>
> **apidx-11 — reads inside a transaction.** Reads DO take `?txn=`, on the six POST
> read routes: `query`, `explain`, `explainAnalyze`, `checkConsistency`,
> `predictLinks`, `geoSearch`. Each returns the latest committed state **plus this
> transaction's own staged writes, and no other transaction's** —
> read-your-own-writes — so write, read back what you wrote, decide, write again,
> commit once. `AS OF <ts>` is unaffected: it means committed history, and a staged
> write has no commit timestamp. The GET plane still refuses `?txn=`
> (`400 TXN_READ_UNSUPPORTED`), which is why the reads on the handle are those six
> and not `individual()`; use `query()` to read an individual you have just staged.
>
> **apidx-11 — gated writes, and a refused commit.** Three EL⊥-gated writes take
> `?txn=` too: `upsertEntity`, `assertTyped`, `addAxiom`. Inside a transaction the
> gate is DEFERRED, not skipped — staging work through any of them marks the
> transaction, so `commit()` must classify before it publishes, whether or not you
> ask for it. `upsertEntities` (`POST /entities/batch`) stays absent: it commits in
> CHUNKS, so it cannot run inside one transaction at all. A refusal from that gate is
> a `200`, **not** an error — `ok: false`, `state: "active"`, plus the clashing
> `violations` — and the server deliberately leaves the transaction OPEN, so a
> refused `commit()` does not settle a handle from `begin()`: retract the offending
> axiom and commit again on it. The `db.transaction(fn)` scope cannot offer that loop
> (your handle is gone once the callback returns, and an open transaction nobody can
> reach holds its locks until the lock timeout), so it rolls back and throws
> `OxidCommitRefusedError` instead of returning your callback's value for work that
> never landed.


## Uploads & streaming (browser-native)

```ts
// A File from <input type=file> is a Blob — upload straight from the DOM:
await db.importOwl(fileInput.files[0]);              // content-sniffed; or { format: "ttl" }
await db.importCsv("subject,predicate,object\n...");

// Five byte-stream exports as ReadableStream<Uint8Array>:
const bin = await db.exportStream();                 // opaque bincode → download/Blob (do NOT parse)
const ndjson = await db.exportDocumentsNdjson("people"); // line-parseable NDJSON
const okf = await db.exportOkfStream();              // OKF v0.2 .tar.gz
const bundle = await db.adminExportStream();         // full-fidelity .oxdb-bundle (see Backup & restore)
// The stored ontology as Turtle text. Turtle needs absolute IRIs: pass `base` for
// bare terms, or `on_invalid: "skip"` — otherwise 422 OWL_EXPORT_INVALID.
const ttl = await new Response(await db.exportOwlStream({ format: "ttl", base: "http://example.org/" })).text();
```

## Errors

`catch (e) { if (e instanceof OxidError) … }` catches anything from the SDK.

- `OxidNetworkError` — TCP/DNS failure, timeout, abort, connection reset.
- `OxidHttpError` — non-2xx; carries `status`, server `code` (one of the
  exported `OxidErrorCode` names — `BAD_REQUEST`, `NOT_FOUND`, `QUERY_ERROR`,
  `INTERNAL`, `SCHEMA_INVALID`, `UNKNOWN_CLASS`, … — typed as a plain `string`
  so an unknown code is passed through, never thrown on), the parsed
  `{ error, code }` body when present (a `422 SCHEMA_INVALID` also carries
  `body.issues`), and `rawBody`. Tolerates the bare **413** plain-text body
  from the body-limit layer (32 MiB cap).
- `OxidDecodeError` — a 2xx body that didn't parse ("the server is ahead of us").
- `OxidUsageError` — client-side misuse caught before the network (settled txn, etc.).
- `OxidCommitRefusedError` — a `db.transaction(fn)` scope whose commit the EL⊥
  consistency gate refused (a `200`, not an HTTP error). Carries `.response` with
  `violations` / `unsatisfiable` / `gated_because`; the scope has already rolled the
  transaction back. Use `begin()` + `commit()` to repair and retry instead.
- `OxidCorsError` (browser-only) — a cross-origin `fetch` rejected before a
  response existed. See Troubleshooting.

### Rate limiting (`429`)

oxd-server has a per-IP rate limiter (default **1000 req/s**) that rejects
excess requests with `429 TOO_MANY_REQUESTS` **before** the handler runs. Because
the request never executed, replaying it is safe — so `@oxiddb/web` auto-retries
a `429` on **every** method (including `POST`), honoring the server's
`Retry-After`:

- The wait is `Retry-After` (integer **seconds**) when present, else the body's
  `retry in Ns` hint, else `1s`; it is clamped to `[0, 30s]`.
- The server's CORS layer exposes `Retry-After` (`expose_headers`), so a
  cross-origin browser `fetch` can read it directly; the body hint is a fallback
  for older servers.
- The wait is abortable via the call's `AbortSignal`.
- The budget is `config.rateLimitRetries` (default **4**, a *separate* budget
  from `retries`). Set `0` to surface a `429` immediately.

On exhaustion (or `rateLimitRetries: 0`) the SDK throws an `OxidHttpError` with
`status === 429` and `retryAfterSeconds` set to the parsed hint:

```ts
try { await db.insert(doc); }
catch (e) {
  if (e instanceof OxidHttpError && e.status === 429) {
    // e.retryAfterSeconds — seconds the server asked us to wait
  }
}
```

## Troubleshooting — CORS

A browser `fetch` reports both a pre-flight/CORS reject and a plain unreachable
host as an opaque `TypeError: Failed to fetch` with **no** response, so they are
indistinguishable from JS. `@oxiddb/web` wraps that in `OxidCorsError`:

```ts
try { await db.schema(); }
catch (e) {
  if (e instanceof OxidCorsError) {
    // e.message names the real config knob: [server.cors] allowed_origins
  }
}
```

Same-origin and any loopback origin work with **no server config**. A
cross-origin deploy must add its origin to `[server.cors] allowed_origins` in the
server config (`[]` ⇒ same-origin + loopback; a concrete list ⇒ exactly those
origins with credentials; `["*"]` ⇒ permissive). **There is no `--cors` CLI
flag.**

## Bundle size

`@size-limit/preset-small-lib` measures the full min+gzip ESM bundle on every
build. In v0.1 the gate is **warn-only** (calibration goal ≈ 22 KB min+gzip);
after the first release candidate it flips to fail mode at *measured × 1.2* and
the locked number is recorded here.

| Bundle | Budget | Measured |
|---|---|---|
| full client (`OxidWebClient`, min+gzip) | ~22 KB (warn-only in v0.1) | _recorded after the RC_ |

## Known limitations

- OxQL crosses the wire as an **opaque string** — `query`/`explain` take
  `{ query: "..." }`, and the fluent `queryBuilder()` only assembles that string.
  `FIND ?x` + ≥1 `WHERE` required; default `LIMIT 10`. Values, though, do **not**
  belong inside the text: bind them with `params` (see
  [Bound parameters](#bound-parameters)).
- **Order across pages.** An OxQL `SORT` **is** carried across pages (apidx-02 added
  deep cursors over `SORT` and `NEAR`), so draining a sorted query with `queryAll`
  yields the same sequence one large page would — `SORT score DESC` stays
  highest-first, `SORT DISTANCE(...)` stays nearest-first. Without a `SORT` the order
  is **unspecified**: it is the engine's natural order for that path (extent order for
  an unsorted `FROM`, which is *not* IRI order), so write a `SORT` if the order matters
  instead of relying on what you observe. Separately, a sorted or `NEAR` query pages by
  offset, so its `cursor_stability` is `best_effort` — a concurrent write can shift a
  page BOUNDARY (repeating or missing a row on a long walk) without disturbing the
  order itself.
- None of the export streams stream incrementally today (they buffer
  server-side); the suspended overall timeout + per-chunk `chunkTimeout` handle
  a long time-to-first-byte.
- **`adminExportStream` on a `--db` (non-`--data-dir`) server** answers a bare
  `500` on 0.9.7 instead of the typed `IN_MEMORY_NO_BUNDLE`
  ([#406](https://github.com/vincentbrand/Oxid-DB/issues/406)).

## License

This SDK (`@oxiddb/web`) is licensed under the **MIT License** — see
[`LICENSE`](LICENSE). It is permissive: use it commercially, fork it, vendor it,
or ship it inside a closed-source product. The only condition is that the
copyright and permission notice travel with it.

> [!IMPORTANT]
> **The Oxid-DB server is NOT MIT.** This package is only a *client*: it speaks
> HTTP to an `oxd` server that it neither contains nor licenses to you. The
> engine is licensed under the **PolyForm Noncommercial License 1.0.0**
> ([terms](https://polyformproject.org/licenses/noncommercial/1.0.0)) —
> research, teaching, personal projects, experiments and evaluation are
> permitted with no time limit, but **commercial use of the server, including
> running it in production or offering it as a service, requires a separate
> licence.** The MIT grant above conveys no rights of any kind in the server.

The two licences are deliberately different, and that split is enforced: the
`LICENSE` and `NOTICE` files in this directory are gated against the engine by
`scripts/check_sdk_licence_lockstep.py`, which fails CI if this client's MIT
declaration drifts across its manifest, its `LICENSE` file and this section —
or if the engine's own noncommercial terms ever leak back into it. On publish,
both are in the npm tarball (`files` in `package.json`), so both the grant and
the server caveat travel with every install. Section 2 of [`NOTICE`](NOTICE)
restates the split; section 3 lists third-party attributions.

Commercial licences and pilots **for the server**: <https://oxiddb.com>
