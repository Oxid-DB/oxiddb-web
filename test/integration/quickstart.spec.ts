import { test, expect } from "@playwright/test";

/**
 * Playwright integration skeleton (sdk-04 §7). Drives the Vite quickstart
 * example in a real browser (Chromium / Firefox / WebKit) against a real
 * oxd-server. Both are loopback origins, so no CORS config is needed.
 *
 * ⚠️ NOT run in the scaffold pass — it needs a release server binary
 * (`cargo build --release -p oxd-cli`) + `npx playwright install`. The
 * `webServer` block in `playwright.config.ts` boots both processes.
 *
 * The example app (`examples/quickstart/`) is expected to expose:
 *   - a "Run query" button (`#run`)
 *   - a results container (`#results`)
 *   - a status line (`#status`)
 *   - a geo button (`#geo`) + its result line (`#geo-result`) — sdk-sync-02
 */
test.describe("quickstart example against a real oxd-server", () => {
  test("golden path: loads, runs a query, renders hits", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#status")).toBeVisible();
    await page.locator("#run").click();
    // The seeded ontology has beers under IS-A Beer.
    await expect(page.locator("#results")).toContainText(/Heineken|Guinness|Beer/i, {
      timeout: 15_000,
    });
  });

  test("404: looking up a missing individual surfaces a typed error", async ({ page }) => {
    await page.goto("/");
    await page.locator("#lookup").fill("does-not-exist");
    await page.locator("#lookup-btn").click();
    await expect(page.locator("#status")).toContainText(/404|NOT_FOUND/i, { timeout: 15_000 });
  });

  test("geo (0.9.7): insert a $geo document, geoSearch around it, distance_m on the hit", async ({
    page,
  }) => {
    await page.goto("/");
    await page.locator("#geo").click();
    // The inserted point IS the search origin, so the nearest hit sits at 0 m.
    await expect(page.locator("#geo-result")).toContainText(/nearest pw-rotterdam-\d+-\d+ at distance_m=0\.0/, {
      timeout: 15_000,
    });
    await expect(page.locator("#status")).toContainText(/ok — geo 1 hit/);
  });
});
