// Cross-SDK type-divergence guard (sdk-04 §9). This SDK OWNS the CI step that
// keeps `@oxiddb/node` and `@oxiddb/web` from drifting apart.
//
// Two checks:
//   1. Wire-type diff — every shared `types/*.d.ts` module must be byte-identical
//      between the two SDKs. The wire is copied verbatim; there is no Blob /
//      ReadableStream in the wire types (those live only in client.ts). A
//      non-empty diff FAILS with the divergent files + a pointer to re-sync.
//   2. Method-name parity — `OxidWebClient` must expose EXACTLY the same public
//      method-name set as `@oxiddb/node`'s `OxidClient`. Since sdk-sync-01/02
//      (0.9.7) Node carries `collectionEntities` / `adminCompact` / `adminReset`
//      too, so the former Web-only allowlist is EMPTY: any extra or missing
//      name is drift. Catches a dropped, renamed or one-sided endpoint.
//
// The 10 known runtime-shaped signature differences (§2) are documented, not
// diffed (name-identical, shape-different, in client.ts only):
//   - exportStream / exportDocumentsNdjson / exportOkfStream / exportOwlStream /
//     adminExportStream resolve to a browser `ReadableStream<Uint8Array>`
//     (Node: `Readable`);
//   - importCsv / importOwl / importOwlPreview / importDocumentsNdjson accept
//     `string | Blob` (Node: `string`);
//   - adminImport accepts `Blob | ArrayBuffer | Uint8Array | ReadableStream`
//     (Node: `Buffer | Uint8Array | Readable`).
//
// Baseline recorded in scripts/type-diff.expected.txt. Runs on every PR in THIS
// SDK's CI; it does not block Node PRs.
//
// Usage:  node scripts/type-diff.mjs            (build .d.ts as needed + compare)
//         node scripts/type-diff.mjs --write    (refresh type-diff.expected.txt)
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, "..");
const SDK_ROOT = join(WEB, "..");
// Public repos rename this sibling to `oxiddb-node`; the monorepo keeps
// `oxiddb-nodejs-sdk`. Env wins, then whichever exists. (rewrite.sh)
const NODE = process.env.OXD_NODE_SDK_DIR
  ?? [join(SDK_ROOT, "oxiddb-node"), join(SDK_ROOT, "oxiddb-nodejs-sdk")]
       .find((d) => existsSync(d))
  ?? join(SDK_ROOT, "oxiddb-node");
const WRITE = process.argv.includes("--write");

let failed = false;
const fail = (msg) => {
  failed = true;
  console.error(`✗ ${msg}`);
};
const ok = (msg) => console.log(`✓ ${msg}`);

// --- build fresh declarations for both SDKs (plan §9 step 1) --------------------
// Emit into throwaway temp dirs rather than trusting either package's committed
// `dist/`, which can be stale (e.g. carry a `.d.ts` for a since-removed source
// file). This makes the guard depend only on the current `src/` of each package.
const tmpRoot = mkdtempSync(join(tmpdir(), "oxid-type-diff-"));
function emitTypes(pkgDir, label) {
  const out = join(tmpRoot, label);
  execFileSync(
    "npx",
    ["tsc", "-p", "tsconfig.json", "--declaration", "--emitDeclarationOnly", "--noEmit", "false", "--outDir", out],
    { cwd: pkgDir, stdio: "inherit" },
  );
  return join(out, "types");
}

const WEB_TYPES = emitTypes(WEB, "web");
const NODE_TYPES = emitTypes(NODE, "node");

const drifted = [];
if (!existsSync(WEB_TYPES) || !existsSync(NODE_TYPES)) {
  fail(`missing types/ declaration dir (web=${existsSync(WEB_TYPES)}, node=${existsSync(NODE_TYPES)})`);
} else {
  const files = readdirSync(NODE_TYPES).filter((f) => f.endsWith(".d.ts"));
  for (const f of files) {
    const webFile = join(WEB_TYPES, f);
    if (!existsSync(webFile)) {
      drifted.push(`${f} (missing in web)`);
      continue;
    }
    if (readFileSync(webFile, "utf8") !== readFileSync(join(NODE_TYPES, f), "utf8")) {
      drifted.push(f);
    }
  }
  // Any Web-only type modules Node lacks are also drift.
  for (const f of readdirSync(WEB_TYPES).filter((f) => f.endsWith(".d.ts"))) {
    if (!existsSync(join(NODE_TYPES, f))) drifted.push(`${f} (web-only)`);
  }
  if (drifted.length) {
    fail(
      `wire types diverged from @oxiddb/node in: ${drifted.join(", ")}. ` +
        `Re-sync sdk/oxiddb-web-sdk/src/types/* from sdk/oxiddb-nodejs-sdk/src/types/* ` +
        `(they must be byte-identical) and update the relevant sdk/_contract fixture.`,
    );
  } else {
    ok(`wire types identical to @oxiddb/node (${files.length} modules)`);
  }
}

// --- 2. method-name parity -----------------------------------------------------
// Extract public method names from the two client sources (a d.ts parse is
// heavier than needed; the source is stable and the regex is scoped to the class
// body's top-level method declarations).
function methodNames(clientSrc) {
  const src = readFileSync(clientSrc, "utf8");
  const names = new Set();
  // Match top-level (2-space indented) method decls: optional `async`, a name,
  // then `(`. Excludes the constructor and private #methods.
  const re = /^ {2}(?:async\s+)?(?:get\s+)?([a-zA-Z_$][\w$]*)\s*(?:<[^>]*>)?\(/gm;
  let m;
  while ((m = re.exec(src)) !== null) {
    const name = m[1];
    if (name === "constructor") continue;
    names.add(name);
  }
  return names;
}

// Intentionally empty since 0.9.7 — Node now ships every route Web has.
const WEB_ONLY_ALLOWLIST = new Set([]);

const nodeMethods = methodNames(join(NODE, "src", "client.ts"));
const webMethods = methodNames(join(WEB, "src", "client.ts"));

const missingInWeb = [...nodeMethods].filter((n) => !webMethods.has(n));
const extraInWeb = [...webMethods].filter(
  (n) => !nodeMethods.has(n) && !WEB_ONLY_ALLOWLIST.has(n),
);
const allowlistPresent = [...WEB_ONLY_ALLOWLIST].filter((n) => webMethods.has(n));

if (missingInWeb.length) {
  fail(`OxidWebClient is MISSING Node methods: ${missingInWeb.join(", ")}`);
}
if (extraInWeb.length) {
  fail(
    `OxidWebClient has un-allowlisted extra methods (drift): ${extraInWeb.join(", ")}. ` +
      `If intentional, add them to WEB_ONLY_ALLOWLIST in this script.`,
  );
}
if (allowlistPresent.length !== WEB_ONLY_ALLOWLIST.size) {
  const absent = [...WEB_ONLY_ALLOWLIST].filter((n) => !webMethods.has(n));
  fail(`expected Web-only additions are absent: ${absent.join(", ")}`);
}
if (!missingInWeb.length && !extraInWeb.length) {
  ok(
    `method-name parity: ${nodeMethods.size} Node methods matched + ` +
      `${WEB_ONLY_ALLOWLIST.size} allowlisted Web-only additions`,
  );
}

// --- baseline report -----------------------------------------------------------
const report = [
  `node_client_methods=${nodeMethods.size}`,
  `web_client_methods=${webMethods.size}`,
  `web_only_additions=${[...WEB_ONLY_ALLOWLIST].sort().join(",") || "(none)"}`,
  `wire_type_modules=${existsSync(NODE_TYPES) ? readdirSync(NODE_TYPES).filter((f) => f.endsWith(".d.ts")).length : 0}`,
  `wire_types_identical=${drifted.length === 0}`,
].join("\n") + "\n";

const expectedPath = join(HERE, "type-diff.expected.txt");
if (WRITE) {
  writeFileSync(expectedPath, report);
  console.log(`\nwrote baseline → ${expectedPath}`);
} else if (existsSync(expectedPath)) {
  const expected = readFileSync(expectedPath, "utf8");
  if (expected !== report) {
    fail(
      `baseline drift vs scripts/type-diff.expected.txt:\n--- expected ---\n${expected}--- actual ---\n${report}` +
        `If intentional, re-run with --write.`,
    );
  } else {
    ok("baseline matches scripts/type-diff.expected.txt");
  }
} else {
  console.warn(`(no baseline at ${expectedPath}; run with --write to record one)`);
  console.log(report);
}

rmSync(tmpRoot, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
