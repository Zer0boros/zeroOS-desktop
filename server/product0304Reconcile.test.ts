// PRODUCT-03/04 reconciliation (Bot A, candidate-0304): one shared preflight error type and
// code list; 04's classifier recognises 03's typed errors by code; an unconfigured runtime
// root fails classified (Supervisor System stage, dataRoot move) instead of crashing.
// Synthetic only: temp HOME, stubbed model provider, no model is spawned or loaded.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import { fixtureModel } from "./mlxBoundModel.fixture.js";
import type { spawn } from "node:child_process";

const home = await fs.mkdtemp(path.join(os.tmpdir(), "p0304-reconcile-"));
process.env.HOME = home;
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
const noop = async () => {};
let starts = 0; let loads = 0;
const stopped = () => ({ state: "stopped", loaded: false, reasoningAvailable: false, model: "synthetic", runtime: "synthetic" });
stub("modelProvider", { localMlxProvider: { status: stopped, start: async () => { starts++; return stopped(); }, load: async () => { loads++; return stopped(); }, stop: async () => stopped(), cancel: noop } });
stub("ramPolice", { sample: async () => ({ totalGb: 32, pressureLevel: "normal", swap: { usedGb: 0 } }), ensureMonitor: async () => ({ totalGb: 32, pressureLevel: "normal", swap: { usedGb: 0 } }), stopMonitor: noop });
stub("semanticRecall", { openSemanticAdmission: noop, closeSemanticAdmission: noop, shutdownSemanticRuntime: noop, flushSemanticWrites: noop, semanticRuntimeDependencies: () => [] });
stub("storageTelemetry", { storageTelemetry: { start: noop, stop: noop, close: noop } });
const pre = await import("./runtimePreflight.js");
const mlx = await import("./mlxRuntime.js");
const supervisor = await import("./supervisor.js");
const dataRoot = await import("./dataRoot.js");
test.after(() => fs.rm(home, { recursive: true, force: true }));

const MLX03 = ["MLX_RUNTIME_ROOT_UNCONFIGURED", "MLX_INTERPRETER_MISSING", "MLX_INTERPRETER_INCOMPATIBLE", "MLX_WORKER_MISSING"] as const;

/** No selected root and a relative HOME, inside a scratch cwd (never the real home: HOME is
 * never emptied, because os.homedir() would then fall back to the passwd entry). */
async function withRelativeHome<T>(fn: () => Promise<T>): Promise<T> {
  const cwd = process.cwd(); const scratch = await fs.mkdtemp(path.join(home, "cwd-"));
  process.chdir(scratch); process.env.HOME = "relative-home";
  try { return await fn(); } finally { process.env.HOME = home; process.chdir(cwd); }
}

test("one type, one code list: 03's aliases are 04's class and table", () => {
  assert.equal(mlx.MlxRuntimePreflightError, pre.RuntimePreflightError);
  assert.equal(mlx.MLX_RUNTIME_PREFLIGHT_MESSAGES, pre.PREFLIGHT_MESSAGES);
  assert.deepEqual(Object.keys(pre.PREFLIGHT_MESSAGES).sort(), [...pre.RUNTIME_PREFLIGHT_CLASSES].sort());
  for (const code of MLX03) assert.ok(pre.isRuntimePreflightClass(code), code);
});

test("every preflight message is actionable for this Mac: no 'Studio', no absolute path", () => {
  for (const [code, message] of Object.entries(pre.PREFLIGHT_MESSAGES)) {
    assert.ok(!/studio/i.test(message), `${code} mentions Studio`);
    assert.ok(!message.includes(home) && !message.includes("/"), `${code} carries a path (03 invariant: no "/" at all)`);
  }
  assert.match(pre.PREFLIGHT_MESSAGES.MLX_RUNTIME_ROOT_UNCONFIGURED, /this computer/);
  assert.match(pre.PREFLIGHT_MESSAGES.MLX_RUNTIME_ROOT_UNCONFIGURED, /Setup/);
});

test("03 root: relative HOME and no selected root throws a typed error 04 classifies by code", async () => {
  await withRelativeHome(async () => {
    let caught: unknown;
    try { mlx.mainRuntimeDependencies(); } catch (error) { caught = error; }
    assert.ok(caught instanceof pre.RuntimePreflightError);
    assert.equal(pre.startupFailureClass(caught), "MLX_RUNTIME_ROOT_UNCONFIGURED");
  });
});

for (const [state, code] of [["missing", "MLX_INTERPRETER_MISSING"], ["not-regular", "MLX_INTERPRETER_INCOMPATIBLE"], ["not-permitted", "MLX_INTERPRETER_INCOMPATIBLE"]] as const) {
  test(`03 interpreter ${state}: spawn refused, classified ${code}`, async () => {
    const calls: string[] = [];
    const runtime = mlx.createAIRuntime({ approvedModel: fixtureModel, inspectFile: (_f, mode) => mode === "execute" ? state : "ok", spawn: ((c: string) => { calls.push(c); throw new Error("x"); }) as unknown as typeof spawn });
    await assert.rejects(runtime.loadAIRuntime(), (e: unknown) => pre.startupFailureClass(e) === code);
    assert.deepEqual(calls, []);
  });
}

test("03 worker missing: classified MLX_WORKER_MISSING", async () => {
  const runtime = mlx.createAIRuntime({ approvedModel: fixtureModel, inspectFile: (_f, mode) => mode === "execute" ? "ok" : "missing", spawn: (() => { throw new Error("x"); }) as unknown as typeof spawn });
  await assert.rejects(runtime.loadAIRuntime(), (e: unknown) => pre.startupFailureClass(e) === "MLX_WORKER_MISSING");
});

test("classification is by code: a foreign-realm/duplicate error with the same name+code classifies; others do not", () => {
  class Foreign extends Error { constructor(readonly code: string) { super("x"); this.name = "RuntimePreflightError"; } }
  for (const code of pre.RUNTIME_PREFLIGHT_CLASSES) assert.equal(pre.startupFailureClass(new Foreign(code)), code);
  assert.equal(pre.startupFailureClass(new Foreign("MLX_NOT_A_CODE")), "UNCLASSIFIED");
  const wrongName = Object.assign(new Error("x"), { code: "MLX_WORKER_MISSING" });
  assert.equal(pre.startupFailureClass(wrongName), "UNCLASSIFIED");
  assert.equal(pre.startupFailureClass("MLX_WORKER_MISSING"), "UNCLASSIFIED");
});

test("legacy absolute-HOME default stays a WARNING (open Owner decision), not a failure", async () => {
  const result = await pre.runRuntimePreflight({ pythonPath: path.join(home, "ZeroOS/runtime/mlx/bin/python"), workerPath: path.join(home, "nope.py"), rootAuthority: "legacy-default" });
  assert.ok(result.warnings.includes("MLX_RUNTIME_ROOT_LEGACY_DEFAULT"));
  assert.ok(mlx.mainRuntimeDependencies()[0].startsWith(path.join(home, "ZeroOS")), "absolute HOME still resolves the legacy default");
});

test("Supervisor: unconfigured root fails at System, class=MLX_RUNTIME_ROOT_UNCONFIGURED, no model start, no crash", async (t) => {
  const lines: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
  // The startup-failure recovery log resolves its folder when the fire-and-forget write runs, while
  // HOME is still the relative name and cwd is the scratch folder, so it lands in <scratch>/relative-home.
  // Read it there, by absolute path, before HOME and cwd are restored.
  let recovery = "";
  await withRelativeHome(async () => {
    supervisor.start(); await supervisor.waitForCurrentTransition();
    await new Promise((resolve) => setTimeout(resolve, 50));
    recovery = await fs.readFile(path.resolve("relative-home", ".zeroos", "recovery.log"), "utf8");
  });
  const status = supervisor.status();
  assert.equal(status.lifecycle, "startup_failed");
  assert.equal(status.bootStages[1].name, "System");
  assert.equal(status.bootStages[1].state, "failed");
  assert.equal(status.bootStages[1].message, pre.PREFLIGHT_MESSAGES.MLX_RUNTIME_ROOT_UNCONFIGURED);
  assert.ok(status.bootStages.slice(2).every((stage) => stage.state === "pending"));
  assert.equal(starts + loads, 0);
  assert.ok(lines.some((l) => /runtime_preflight_failed .*class=MLX_RUNTIME_ROOT_UNCONFIGURED/.test(l)), lines.join("\n"));
  assert.ok(lines.some((l) => /^\[startup\] startup_failed \S+ stage=System class=MLX_RUNTIME_ROOT_UNCONFIGURED$/.test(l)), lines.join("\n"));
  for (const line of lines) assert.ok(!line.includes(home), `no absolute path in log: ${line}`);
  assert.match(recovery, /Supervisor startup failed · System · MLX_RUNTIME_ROOT_UNCONFIGURED/);
});

test("dataRoot: runtimeRootDependencies rejects classified; move refuses fail-closed without copy or config write", async () => {
  const from = await fs.mkdtemp(path.join(home, "root-a-")); const to = path.join(home, "root-b");
  let copies = 0; let writes = 0;
  await withRelativeHome(async () => {
    await assert.rejects(dataRoot.runtimeRootDependencies(), (e: unknown) => pre.startupFailureClass(e) === "MLX_RUNTIME_ROOT_UNCONFIGURED");
    const result = await dataRoot.move(from, to, { lifecycle: "off", configuredRoot: from, copySource: async () => { copies++; }, configWriter: async () => { writes++; } });
    assert.equal(result.ok, false);
    if (result.ok === false) {
      assert.equal(result.error.code, "MOVE_RUNTIME_DEPENDENCY");
      assert.match(result.error.message, /MLX_RUNTIME_ROOT_UNCONFIGURED/);
      assert.match(result.error.message, /configured root was not changed/);
    }
  });
  assert.equal(copies + writes, 0);
  assert.equal(await fs.stat(to).then(() => true, () => false), false, "destination not created");
});
