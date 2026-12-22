import { defineConfig } from "vite";

/**
 * Top-level Vite config (sdk-04 §11). The SDK itself is built with `tsc`; this
 * config exists for local dev tooling and to host the `examples/quickstart/` app
 * during Playwright integration (see `playwright.config.ts`, which runs the
 * example's own `vite.config.ts` from its folder).
 */
export default defineConfig({
  build: { lib: false },
});
