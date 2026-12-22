// @vitest-environment node
//
// apidx-11 Items A + B against a REAL oxd-server.
//
// Everything this SDK knew about apidx-11 was mocked (`test/unit/transaction.test.ts`
// stubs `fetch` and asserts the method + path + `?txn=` of each call). A stub cannot
// tell the difference between "the server honours `?txn=` on this route" and "the
// server answers `400 TXN_READ_UNSUPPORTED` / `400 TXN_UNSUPPORTED_ON_ROUTE` and the
// SDK ships a method nobody can call" — which is what all nine of these routes
// answered BEFORE apidx-11. This file closes that gap on the wire.
//
// Node env, not jsdom, for the same reason as `sdk-shapes.test.ts`: jsdom has no real
// `fetch` and its `AbortController` lives in another realm.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OxidWebClient, OxidHttpError, type OxidWebTxn, type QueryHit } from "../../src/index.js";
import { startServer, type RunningServer } from "../helpers/server.js";

let server: RunningServer;
let db: OxidWebClient;

beforeAll(async () => {
  server = await startServer({ prepare: "seed" });
  db = new OxidWebClient({ baseUrl: server.url });
});
afterAll(async () => {
  await server?.stop();
});

const BEERS = { query: "FIND ?x WHERE ?x IS-A Beer LIMIT 200" };
const GEO_REQ = { field: "location", lat: 52.2, lon: 5.0, radius_m: 5_000 };

/** Every IRI the committed (non-transactional) plane can see. */
async function committedBeers(): Promise<string[]> {
  const out: string[] = [];
  for await (const h of db.queryAll(BEERS) as AsyncIterable<QueryHit>) out.push(h.iri);
  return out;
}

/**
 * Two of the six reads cannot answer 200 on the seeded DB — `/explain/analyze` needs a
 * classified ontology (and ANY insert, transactional or not, leaves it unclassified)
 * and `/predict-links` needs a trained KGE model. For those, "the server did not refuse
 * me for being in a transaction" IS the apidx-11 contract, so assert on the error CODE
 * rather than the status.
 */
const TXN_REFUSALS = ["TXN_READ_UNSUPPORTED", "TXN_UNSUPPORTED_ON_ROUTE"];
async function txnWasAccepted(label: string, call: () => Promise<unknown>): Promise<void> {
  try {
    await call();
  } catch (e) {
    if (e instanceof OxidHttpError && e.code && TXN_REFUSALS.includes(e.code)) {
      throw new Error(`${label} still refuses ?txn=: ${e.code}: ${e.message}`);
    }
  }
}

/**
 * Run `fn` against a fresh transaction and roll back whatever it left open. Without the
 * `finally`, a failing assertion abandons an ACTIVE transaction still holding its locks
 * and the NEXT test dies with `503 UNAVAILABLE: lock acquire timed out` — a cascade that
 * hides which assertion actually broke. (Seen while mutation-testing this file.)
 */
async function withTxn(fn: (txn: OxidWebTxn) => Promise<void>): Promise<void> {
  const txn = await db.begin();
  try {
    await fn(txn);
  } finally {
    if (!txn.settled) await txn.rollback().catch(() => undefined);
  }
}

describe("apidx-11 Item A — the six POST reads honour ?txn= on a live server", () => {
  it("a staged write is visible on /query?txn=, invisible without it, and gone after rollback", async () => {
    await withTxn(async (txn) => {
      await txn.insert({ iri: "WebTxnReadProbe", class: "Beer" });

      // 1. read-your-own-writes. Before apidx-11 this route answered
      //    400 TXN_READ_UNSUPPORTED and a transaction was write-only.
      const inside = (await txn.query(BEERS)).results.map((h) => h.iri);
      expect(inside, "staged insert invisible to /query?txn=").toContain("WebTxnReadProbe");
      // 2. ...and the SAME query without `?txn=` must not see it. If this ever passes
      //    trivially, `?txn=` has stopped isolating and assertion 1 proves nothing.
      const outside = await committedBeers();
      expect(outside, "staged insert leaked to committed state").not.toContain("WebTxnReadProbe");

      // 3. the same proof on the second stateful read route: a staged DOCUMENT is
      //    visible to the transactional geo search and not to the autocommit one.
      //    (`places` is the seeded geo collection.)
      const docIri = await txn.insertDocument({
        collection: "places",
        document: { name: "WebTxnGeoProbe", location: { $geo: { lat: 52.2, lon: 5.0 } } },
        iri: "web-txn-geo-probe",
      });
      expect((await txn.geoSearch("places", GEO_REQ)).hits.map((h) => h.iri)).toContain(docIri);
      expect((await db.geoSearch("places", GEO_REQ)).hits.map((h) => h.iri)).not.toContain(docIri);

      // 4. the remaining four reads accept `?txn=` too.
      await txnWasAccepted("/explain", () => txn.explain(BEERS));
      await txnWasAccepted("/explain/analyze", () => txn.explainAnalyze(BEERS));
      await txnWasAccepted("/consistency/check", () => txn.checkConsistency({}));
      await txnWasAccepted("/predict-links", () => txn.predictLinks({ head: "Heineken", top_k: 3 }));

      // 5. rollback erases both staged writes.
      await txn.rollback();
      expect(await committedBeers(), "rolled-back insert survived").not.toContain("WebTxnReadProbe");
      expect((await db.geoSearch("places", GEO_REQ)).hits.map((h) => h.iri)).not.toContain(docIri);
      await expect(db.individual("WebTxnReadProbe")).rejects.toMatchObject({ status: 404 });
    });
  });
});

describe("apidx-11 Item B — the three EL⊥-gated single-entity routes honour ?txn=", () => {
  // These answered `400 TXN_UNSUPPORTED_ON_ROUTE` under apidx-07 D38: the gate ran
  // before their OWN commit while an explicit commit was ungated, so `?txn=` would have
  // BYPASSED the gate rather than deferring it. `commit_gated` makes the deferral real,
  // so the per-request answer must report `committed: false`.
  //
  // ⚠️ "Invisible outside" is asserted on the `POST /query` plane, NOT on
  // `db.individual()`. Transactional writes land in LIVE state and isolation is other
  // readers SUBTRACTING them; `POST /query` subtracts, but the GET plane reads the
  // ontology directly, so `GET /individuals/{iri}` answers 200 for a merely staged IRI
  // and 404 again after the rollback (a dirty read, measured on 0.9.11, and true of
  // plain `POST /insert?txn=` too — it predates apidx-11). Do NOT "tighten" this to
  // `db.individual()`: that assertion fails against the real server.
  it("stage an entity + a typed assertion + an axiom; all report committed:false", async () => {
    await withTxn(async (txn) => {
      const up = await txn.upsertEntity({ iri: "WebTxnGatedProbe", classes: ["Beer"], gate: true });
      // `gate: true` no longer decides alone. A `committed: true` here would mean the
      // route ignored `?txn=` and autocommitted behind the caller's back.
      expect(up).toMatchObject({ ok: true, iri: "WebTxnGatedProbe", committed: false });
      const typed = await txn.assertTyped({ individual: "WebTxnGatedProbe", class: "Lager" });
      expect(typed).toMatchObject({ committed: false });
      const axiom = await txn.addAxiom({ kind: "subproperty", sub: "webTxnWorksWith", sup: "knows" });
      expect(axiom).toMatchObject({ committed: false });

      // staged → visible to its own transaction, and to nobody else
      expect((await txn.query(BEERS)).results.map((h) => h.iri)).toContain("WebTxnGatedProbe");
      const outside = await committedBeers();
      expect(outside, "staged entity leaked to committed state").not.toContain("WebTxnGatedProbe");

      await txn.rollback();
      expect(await committedBeers()).not.toContain("WebTxnGatedProbe");
      await expect(db.individual("WebTxnGatedProbe")).rejects.toMatchObject({ status: 404 });
    });
  });
});
