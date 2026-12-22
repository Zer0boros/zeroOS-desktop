import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createIsolatedRun } from "./validate-safe.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const tests = ["ControllerTests", "BrowserHandoffTests", "ControllerWindowTests", "HostEntryTests", "PresentationTests", "PairingTests"];
// Each subtest compiles with swiftc (60 s) and runs its binary (30 s); the source list allows 30 s.
// The parent awaits all six in turn, so its own deadline must cover their sum. The runner's
// child limit is explicit so a longer parent never relaxes an individual check.
const PARENT_TIMEOUT_MS = 30_000 + tests.length * (60_000 + 30_000);

test("native Open zeroOS readiness, retry and handoff", { skip: process.platform !== "darwin", timeout: PARENT_TIMEOUT_MS }, async (context) => {
  const run = await createIsolatedRun(root);
  try {
    const invoke = (command, args, timeout = 30_000) => spawnSync(command, args, {
      cwd: root, env: run.env, encoding: "utf8", timeout, maxBuffer: 1024 * 1024,
    });
    const checked = (result) => {
      const diagnostic = `${result.error ?? ""}\n${result.stdout ?? ""}\n${result.stderr ?? ""}`
        .replaceAll(root, "./").replaceAll(run.root, "<fixture>")
        .replace(/\/(?:Users|private\/tmp)\/[^\s"']+/g, "<path>");
      assert.equal(result.status, 0, diagnostic);
      return result.stdout;
    };
    const loadSourceFiles = [
      "import json, runpy",
      "print(json.dumps(runpy.run_path('native/zeroos/build-paired.py')['CONTROLLER_SOURCES']))",
    ].join("\n");
    const files = JSON.parse(checked(invoke("/usr/bin/python3", ["-I", "-B", "-c", loadSourceFiles])))
      .filter((source) => source !== "native/zeroos/ControllerApp.swift");
    const cache = path.join(run.directories.tmp, "swift-cache");
    for (const name of tests) {
      await context.test(name, { timeout: 120_000 }, () => {
        const binary = path.join(run.directories.tmp, name);
        checked(invoke("/usr/bin/xcrun", [
          "swiftc", "-swift-version", "5", "-target", "arm64-apple-macos13.0", "-module-cache-path", cache,
          "-Xcc", `-fmodules-cache-path=${cache}`, "-framework", "AppKit", "-framework", "QuartzCore", "-framework",
          "LocalAuthentication", ...files, `native/zeroos/tests/${name}.swift`, "-o", binary,
        ], 60_000));
        checked(invoke(binary, []));
      });
    }
  } finally {
    await run.cleanup();
  }
});
