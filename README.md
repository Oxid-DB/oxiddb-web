# Oxid-DB browser client

[![npm](https://img.shields.io/npm/v/@oxiddb/web.svg)](https://www.npmjs.com/package/@oxiddb/web)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A typed browser client for [Oxid-DB](https://www.oxid-db.com), the neurosymbolic
ontology + vector database. It talks to a running `oxd-server` over HTTP from
dashboards, admin UIs and in-page demos; every public endpoint is a typed
method.

The client targets modern ES2022 browsers and ships as ESM. It has the same
API as [`@oxiddb/node`](https://github.com/Oxid-DB/oxiddb-node), with
browser-native streams and `File`/`Blob` uploads.

> [!WARNING]
> This client can change the database directly from a browser. In production,
> put authentication in front of `oxd-server` and allowlist your origin in the
> server's CORS config. Do not ship a browser app pointed at an open, writable
> endpoint.

## Installation

```bash
npm install @oxiddb/web
```

## Quick start

```ts
import { OxidWebClient } from "@oxiddb/web";

const db = new OxidWebClient({ baseUrl: "http://127.0.0.1:7878" });

// Insert an individual.
await db.insert({ iri: "Heineken", class: "Lager" });

// Run an OxQL query, binding values with `params`.
const page = await db.query({
  query: "FIND ?x WHERE ?x IS-A Beer LIMIT $n",
  params: { n: 20 },
});
console.log(page.results.map((r) => r.iri));

// Or stream every hit across pages.
for await (const hit of db.queryAll({ query: "FIND ?x WHERE ?x IS-A Beverage" })) {
  console.log(hit.iri);
}

// Upload an ontology straight from <input type="file">.
await db.importOwl(fileInput.files[0]);
```

More in [`examples/`](examples/).

## Client versions

Until `oxd-server` reaches 1.0, the client version tracks the server minor it
is tested against. Use the client version that matches your server.

## Documentation

- [Oxid-DB website](https://www.oxid-db.com)
- The TypeScript types in [`src/`](src/) document every method, option and
  response field.

## Support

- Report bugs and request features in
  [GitHub issues](https://github.com/Oxid-DB/oxiddb-web/issues).
- A cross-origin request that fails throws `OxidCorsError`. Add your origin to
  `[server.cors] allowed_origins` in the server config; same-origin and
  loopback work without config.

## Development

```bash
npm install
npm run lint
npm run typecheck
npm test                  # unit tests
npm run test:integration  # Playwright, needs a built `oxd` server
```

## License

This client is licensed under the **MIT License**; see [`LICENSE`](LICENSE) and
[`NOTICE`](NOTICE).

> [!IMPORTANT]
> The MIT licence covers this client only. The Oxid-DB server it talks to is
> licensed under the **PolyForm Noncommercial License 1.0.0**
> ([terms](https://polyformproject.org/licenses/noncommercial/1.0.0)):
> commercial use of the server, including running it in production or offering
> it as a service, requires a separate licence. See <https://www.oxid-db.com>.
