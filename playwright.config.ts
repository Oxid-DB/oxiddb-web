import { defineConfig, devices } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

/**
 * Playwright integration config (sdk-04 §7). Boots a real oxd-server over a
 * seeded temp DB and serves the Vite quickstart example on a loopback origin
 * (`:5173`), so the browser reaches the API (`:7878`) with **no CORS config**
 * (both loopback). Drives real Chromium / Firefox / WebKit.
 *
 * ⚠️ Requires a release server binary (`cargo build --release -p oxd-cli`) and
 * `npx playwright install`. Not run in the scaffold pass — no live server here.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
// playwright.config.ts lives at the package root: sdk/oxiddb-web-sdk → up 2 →
// repo root. `OXD_BINARY` / `OXD_CONTRACT_DIR` overrides let the suite survive
// the git-split (mirrors test/helpers/server.ts).
const REPO_ROOT = resolve(HERE, "..", "..");
const OXD_BIN = process.env.OXD_BINARY ?? join(REPO_ROOT, "target", "release", "oxd");
// Sibling of this SDK folder — resolves in the engine monorepo (`sdk/_contract`)
// AND the extracted `Oxid-DB-SDK` repo (`./_contract`). `OXD_CONTRACT_DIR` wins.
const CONTRACT_DIR = process.env.OXD_CONTRACT_DIR ?? resolve(HERE, "..", "_contract");
const SEED_SH = join(CONTRACT_DIR, "seed", "seed.sh");
const SCRATCH_DB = join(HERE, ".pw-scratch.db");
// ⚠️ apidx-11b — NOT 7878. This suite SEEDS and WRITES (the geo spec inserts documents),
// and `reuseExistingServer` below used to be `!CI`, so running it locally with no overrides
// silently adopted whatever was already on 7878 — which on a developer machine is a
// long-lived seeded database, not a scratch one. The port default and the reuse flag were
// each individually defensible and together were a foot-gun. 17878 keeps the digits
// recognisable while colliding with nothing.
const API_PORT = Number(process.env.OXD_PORT ?? 17878);
const APP_PORT = Number(process.env.APP_PORT ?? 5173);

export default defineConfig({
  testDir: "./test/integration",
  timeout: 60_000,
  fullyParallel: false,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    trace: "on-first-retry",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: [
    {
      // Seed a fresh scratch DB (beverage ontology + 4-dim vectors) via the
      // shared contract seed, THEN serve it. The golden-path spec queries
      // `IS-A Beer`, so an unseeded DB would return zero hits. `--db` precedes
      // the subcommand (non-global arg).
      command:
        `bash -c 'rm -rf "${SCRATCH_DB}"; ` +
        `OXD="${OXD_BIN}" DB="${SCRATCH_DB}" bash "${SEED_SH}" && ` +
        `exec "${OXD_BIN}" --db "${SCRATCH_DB}" serve --bind 127.0.0.1:${API_PORT} --no-ui'`,
      // Poll /health, NOT /ready (503 until classified).
      url: `http://127.0.0.1:${API_PORT}/health`,
      timeout: 60_000,
      // Never reuse, even locally. Every spec here depends on the contract seed, so an
      // already-running server is at best a different fixture and at worst someone's real
      // data being written to. Failing with "port in use" is the correct outcome.
      reuseExistingServer: false,
    },
    {
      // The Vite quickstart example (integration target + manual test bed).
      // Force IPv4 (`--host 127.0.0.1`): Vite otherwise binds IPv6 `[::1]` only,
      // which the IPv4 `url`/`baseURL` poll below can't reach (30s timeout).
      command: `npx vite --port ${APP_PORT} --strictPort --host 127.0.0.1`,
      cwd: join(HERE, "examples", "quickstart"),
      // The app's own default is `http://127.0.0.1:7878` — the documented convention for a
      // human running `make run-local`. Under test it must follow API_PORT instead, or the
      // browser would talk to a server Playwright did not start. (Left as the app's
      // default deliberately: that path involves a person, not a suite that writes.)
      env: { VITE_OXD_URL: `http://127.0.0.1:${API_PORT}` },
      url: `http://127.0.0.1:${APP_PORT}`,
      timeout: 30_000,
      reuseExistingServer: !process.env.CI,
    },
  ],
});
