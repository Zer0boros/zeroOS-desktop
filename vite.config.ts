import { defineConfig } from "vite";
import {frontendSurfaces, zer0ContentSecurityPolicy} from "./scripts/frontendSurfaces.ts";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";
import { startupMark } from "./scripts/startupTrace.mjs";
import { frontendDevFilePolicy, frontendDevLinks } from "./scripts/frontendDevFiles.ts";

const startupTracePlugin = {
  name: "zeroos-startup-trace",
  configResolved() {
    startupMark("vite_config_resolved");
  },
  configureServer(server: { httpServer: import("node:http").Server | null }) {
    startupMark("vite_configure_server");
    server.httpServer?.once("listening", () => startupMark("vite_dev_server_listening"));
  },
};

export default defineConfig({
  appType: "mpa",
  server: {
    host: "127.0.0.1",
    port: 8080,
    strictPort: true,
    fs: frontendDevFilePolicy(fileURLToPath(new URL(".", import.meta.url))),
  },
  preview: {
    host: "127.0.0.1",
    port: 8080,
    strictPort: true,
  },
  build: {
    rolldownOptions: {
      // Vite's minified default removes legal comments. Retain donor notices in shipped chunks.
      output: {comments: {legal: true}},
      input: {
        zeroOS: fileURLToPath(new URL("./index.html", import.meta.url)),
        zer0: fileURLToPath(new URL("./zer0.html", import.meta.url)),
      },
    },
  },
  plugins: [frontendSurfaces(), frontendDevLinks(), zer0ContentSecurityPolicy(), startupTracePlugin, tailwindcss(), react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
