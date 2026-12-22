// S5-A review F4: Supervisor integration of MLX_RELEASE_RUNTIME_MISSING, synthetic HOME and a synthetic release only.
// The Supervisor and its real mlxRuntime run from a copy of this source placed at <top>/releases/<id>/ with an
// ai-runtime.json, so the release is mapped exactly as an installed 205 release is. The launcher passes no
// ZEROOS_RELEASE_MLX_PYTHON here, so the real resolver refuses; nothing in the refusal path is stubbed.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import { pathToFileURL } from "node:url";

const top = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "s5a-mapped-supervisor-")));
const home = path.join(top, "home"), release = path.join(top, "releases", "release");
await fs.mkdir(home); await fs.mkdir(release, { recursive: true });
for (const dir of ["server", "shared", "src", "scripts"]) await fs.cp(new URL("../" + dir, import.meta.url), path.join(release, dir), { recursive: true });
await fs.symlink(await fs.realpath(new URL("../node_modules", import.meta.url)), path.join(release, "node_modules"));
await fs.writeFile(path.join(release, "package.json"), "{}");
await fs.writeFile(path.join(release, "ai-runtime.json"), "{}");
const originalHome = process.env.HOME, originalPython = process.env.ZEROOS_RELEASE_MLX_PYTHON;
process.env.HOME = home;
delete process.env.ZEROOS_RELEASE_MLX_PYTHON;
test.after(async () => {
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalPython !== undefined) process.env.ZEROOS_RELEASE_MLX_PYTHON = originalPython;
  await fs.rm(top, { recursive: true, force: true });
});

const server = pathToFileURL(path.join(release, "server") + path.sep);
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, server).href, { namedExports });
const noop = async () => {};
let starts = 0, loads = 0;
const runtime = () => ({ state: "stopped", loaded: false, reasoningAvailable: false, model: "synthetic", runtime: "synthetic" });
stub("modelProvider", { localMlxProvider: { status: runtime, start: async () => { starts++; return runtime(); }, load: async () => { loads++; return runtime(); }, stop: async () => runtime(), cancel: noop } });
stub("ramPolice", { sample: async () => ({ totalGb: 32, pressureLevel: "normal", swap: { usedGb: 0 } }), ensureMonitor: async () => ({ totalGb: 32, pressureLevel: "normal", swap: { usedGb: 0 } }), stopMonitor: noop });
stub("semanticRecall", { openSemanticAdmission: noop, closeSemanticAdmission: noop, shutdownSemanticRuntime: noop, flushSemanticWrites: noop });
stub("storageTelemetry", { storageTelemetry: { start: noop, stop: noop, close: noop } });
const supervisor = await import(new URL("./supervisor.ts", server).href);
const marker = await import(new URL("./stateIntegrity.ts", server).href);
const { writeConfig } = await import(new URL("./config.ts", server).href);
const { PREFLIGHT_MESSAGES } = await import(new URL("./runtimePreflight.ts", server).href);
const { mappedReleaseFolder } = await import(new URL("./mlxRuntime.ts", server).href);

test("mapped release without its verified interpreter fails at System with MLX_RELEASE_RUNTIME_MISSING and no model start", async (t) => {
  assert.equal(mappedReleaseFolder(), release + path.sep, "the copied release is mapped");
  const root = path.join(home, "ZeroOS");
  // An older data-folder interpreter exists; the mapped release must not fall back to it.
  await fs.mkdir(path.join(root, "runtime/mlx/bin"), { recursive: true });
  await fs.writeFile(path.join(root, "runtime/mlx/bin/python"), "#!/bin/sh\nexit 99\n", { mode: 0o700 });
  await writeConfig({ dataRoot: root });
  const lines: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
  supervisor.start(); await supervisor.waitForCurrentTransition();
  const status = supervisor.status();
  assert.equal(status.lifecycle, "startup_failed");
  assert.equal(status.bootStages[1].name, "System");
  assert.equal(status.bootStages[1].state, "failed");
  assert.equal(status.bootStages[1].message, PREFLIGHT_MESSAGES.MLX_RELEASE_RUNTIME_MISSING);
  assert.equal(status.message, PREFLIGHT_MESSAGES.MLX_RELEASE_RUNTIME_MISSING);
  assert.match(status.message, /Reinstall zeroOS on this computer/);
  assert.ok(status.bootStages.slice(2).every((stage: { state: string }) => stage.state === "pending"), "no later stage ran");
  assert.equal(starts + loads, 0, "no model start/load attempted");
  const session = await fs.readFile(marker.sessionMarkerPath(), "utf8").catch(() => null);
  assert.ok(session === null || !/"state":"running"/.test(session), "session not marked running");
  const failure = lines.filter((line) => /runtime_preflight_failed|startup_failed/.test(line));
  assert.equal(failure.length, 2, lines.join("\n"));
  assert.match(failure[0], /^\[startup\] runtime_preflight_failed \S+ class=MLX_RELEASE_RUNTIME_MISSING findings=MLX_RELEASE_RUNTIME_MISSING probed=false warnings=none$/);
  assert.match(failure[1], /^\[startup\] startup_failed \S+ stage=System class=MLX_RELEASE_RUNTIME_MISSING$/);
  for (const line of lines) assert.ok(!line.includes(top), `no absolute path in log: ${line}`);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const recovery = await fs.readFile(marker.recoveryLogPath(), "utf8");
  assert.match(recovery, /Supervisor startup failed · System · MLX_RELEASE_RUNTIME_MISSING/);
  assert.ok(!recovery.includes(top));
});
