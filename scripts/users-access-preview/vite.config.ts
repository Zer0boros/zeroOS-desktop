// Development/test-only preview server for the Users & Access source UI.
// Not a production input: the production build only lists index.html and zer0.html.
// Served on an isolated loopback port; every 127.0.0.1:8787 request is answered by
// the synthetic guard in ./apiGuard.ts and never reaches the network. The `identity`
// mode is started only by scripts/identity-preview/server.ts, which serves the real
// Identity route on disposable data from the same origin.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
// The adapter is fixed when the server starts; the page has no switch of its own.
const requested = process.env.USERS_ACCESS_PREVIEW_ADAPTER;
const adapter = requested === "unavailable" || requested === "identity" ? requested : "synthetic";

export default defineConfig({
  root: repoRoot,
  // Keep the dependency cache out of the (possibly linked) node_modules tree.
  cacheDir: process.env.USERS_ACCESS_PREVIEW_CACHE ?? `/private/tmp/zeroos-users-access-preview-vite-cache-${adapter}`,
  server: {
    host: "127.0.0.1",
    port: Number(process.env.USERS_ACCESS_PREVIEW_PORT ?? (adapter === "identity" ? 4519 : adapter === "unavailable" ? 4518 : 4517)),
    strictPort: true,
    open: false,
  },
  define: { __USERS_ACCESS_PREVIEW_ADAPTER__: JSON.stringify(adapter) },
  plugins: [tailwindcss(), react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("../../src", import.meta.url)),
    },
  },
});
