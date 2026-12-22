// @oxiddb/web — quickstart (golden path against a running oxd-server).
//
// Dev:  npx vite  (from this folder), with an oxd-server on 127.0.0.1:7878.
// Both are loopback origins, so no CORS config is needed.
//
// When installed from npm this import is `from "@oxiddb/web"`; here we import the
// package source directly so the example runs in-repo.
import { OxidWebClient, OxidHttpError, OxidCorsError, geo } from "../../src/index.js";

const db = new OxidWebClient({
  baseUrl: import.meta.env?.VITE_OXD_URL ?? "http://127.0.0.1:7878",
});

const $ = (id: string): HTMLElement => document.getElementById(id)!;
const status = $("status");
const results = $("results") as HTMLUListElement;
const geoResult = $("geo-result");

$("run").addEventListener("click", async () => {
  status.textContent = "querying…";
  results.replaceChildren();
  try {
    const page = await db.query({ query: "FIND ?x WHERE ?x IS-A Beer LIMIT 20" });
    for (const hit of page.results) {
      const li = document.createElement("li");
      li.textContent = hit.score !== undefined ? `${hit.iri}  (score ${hit.score})` : hit.iri;
      results.appendChild(li);
    }
    status.textContent = `ok — ${page.total_count} hit(s)`;
  } catch (e) {
    if (e instanceof OxidCorsError) {
      status.textContent = `CORS/reach error — see [server.cors] allowed_origins`;
    } else {
      status.textContent = `error: ${(e as Error).message}`;
    }
  }
});

$("lookup-btn").addEventListener("click", async () => {
  const iri = ($("lookup") as HTMLInputElement).value.trim();
  if (!iri) return;
  status.textContent = `looking up ${iri}…`;
  try {
    const ind = await db.individual(iri);
    status.textContent = `found ${ind.iri} (classes: ${ind.classes.join(", ")})`;
  } catch (e) {
    if (e instanceof OxidHttpError) {
      status.textContent = `lookup miss → HTTP ${e.status} ${e.code ?? ""}`.trim();
    } else {
      status.textContent = `error: ${(e as Error).message}`;
    }
  }
});

// Geospatial (server ≥ 0.9.7): write a `$geo` GeoPoint document, then run the
// typed radius search around it — every hit carries its great-circle
// `distance_m`. A fresh IRI per click keeps repeated runs (three browsers share
// one seeded server) from colliding.
$("geo").addEventListener("click", async () => {
  status.textContent = "geo…";
  geoResult.textContent = "";
  const iri = `pw-rotterdam-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  try {
    await db.insertDocument("places", {
      _iri: iri,
      name: "Rotterdam",
      location: geo(51.92, 4.48),
    });
    const near = await db.geoSearch("places", {
      field: "location",
      lat: 51.92,
      lon: 4.48,
      radius_m: 1_000,
      nearest: 1,
    });
    const hit = near.hits[0];
    if (!hit || typeof hit.distance_m !== "number") {
      throw new Error(`expected a geo hit with distance_m, got ${JSON.stringify(near)}`);
    }
    geoResult.textContent = `nearest ${hit.iri} at distance_m=${hit.distance_m.toFixed(1)}`;
    status.textContent = `ok — geo ${near.count} hit(s)`;
  } catch (e) {
    if (e instanceof OxidCorsError) {
      status.textContent = `CORS/reach error — see [server.cors] allowed_origins`;
    } else {
      status.textContent = `error: ${(e as Error).message}`;
    }
  }
});
