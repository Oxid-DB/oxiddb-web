import { defineConfig } from "vite";

/**
 * Vite config for the quickstart example (integration target + manual test bed).
 * Served on loopback `:5173` so it reaches the API on `:7878` with no CORS
 * config (both loopback). Point at another server with `VITE_OXD_URL`.
 */
export default defineConfig({
  server: { port: 5173, strictPort: true },
});
