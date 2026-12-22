import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Unit tests run in a browser-like DOM so the transport's browser idioms
    // (`fetch`, `ReadableStream`, `Blob`, `location`) resolve as in a browser.
    environment: "jsdom",
    // The contract test spawns a real oxd-server, seeds it, and tears it down —
    // give hooks and cases generous budgets.
    testTimeout: 30_000,
    hookTimeout: 90_000,
    // Playwright drives the integration suite; keep vitest off it.
    exclude: ["node_modules/**", "dist/**", "test/integration/**"],
  },
});
