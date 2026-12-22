import "./offline-build-preload.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { build, loadConfigFromFile, mergeConfig, version as viteVersion } from "vite";

const repoRoot = process.cwd();
const output = process.env.ZEROOS_VALIDATE_SAFE_BUILD_OUTDIR;
const cache = process.env.ZEROOS_VALIDATE_SAFE_VITE_CACHE;
if (!output || !cache) throw new Error("Safe build requires isolated output and cache paths.");
if (!process.argv.includes("--configLoader=native")) throw new Error("Safe build requires the native Vite config loader.");

// Qualification does not publish frontend environment variables from the
// calling shell or read unapproved workspace .env files.
const ignoredViteNames = Object.keys(process.env).filter((name) => name.startsWith("VITE_")).sort();
for (const name of ignoredViteNames) delete process.env[name];

const loaded = await loadConfigFromFile(
  { command: "build", mode: "production", isSsrBuild: false, isPreview: false },
  path.join(repoRoot, "vite.config.ts"),
  repoRoot,
  undefined,
  undefined,
  "native",
);
if (!loaded) throw new Error("Vite configuration could not be loaded.");

await build(mergeConfig(loaded.config, {
  configFile: false,
  root: repoRoot,
  cacheDir: cache,
  envDir: false,
  // Vite's optional asset manifest can expose the host path of symlinked
  // dependencies. zeroOS inventories the actual files in frontend_resources.py.
  build: { outDir: output, emptyOutDir: true, manifest: false },
}));

await fs.writeFile(path.join(path.dirname(output), "build-environment.json"), JSON.stringify({
  command: ["node", "scripts/validate-safe-build.mjs", "--configLoader=native"],
  nodeVersion: process.version,
  viteVersion,
  environmentNames: Object.keys(process.env).sort(),
  viteEnvironment: {},
  ignoredViteNames,
  envFilesLoaded: false,
}, null, 2) + "\n", { mode: 0o600, flag: "wx" });
