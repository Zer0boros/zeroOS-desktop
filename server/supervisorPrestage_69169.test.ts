// 69169 C4 (FIX-LIST E): bounded pre-stage startup diagnostics, then Retry and a normal shutdown. Synthetic HOME only.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

const home = await fs.mkdtemp(path.join(os.tmpdir(), "c4-prestage-"));
process.env.HOME = home;
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
const noop = async () => {};
let failShutdown: Error | null = null;
let thinkingAvailable = true;
const runtime = () => ({ state: "ready", loaded: true, reasoningAvailable: thinkingAvailable, model: "synthetic", runtime: "synthetic" });
stub("modelProvider", { localMlxProvider: { status: runtime, start: async () => runtime(), load: async () => runtime(), stop: async () => ({ state: "stopped", loaded: false }), cancel: noop } });
stub("ramPolice", { sample: async () => ({ totalGb: 32, pressureLevel: "normal", swap: { usedGb: 0 } }), ensureMonitor: async () => ({ totalGb: 32, pressureLevel: "normal", swap: { usedGb: 0 } }), stopMonitor: noop });
stub("semanticRecall", { openSemanticAdmission: noop, closeSemanticAdmission: noop, flushSemanticWrites: noop,
  shutdownSemanticRuntime: async () => { const e = failShutdown; failShutdown = null; if (e) throw e; } });
stub("storageTelemetry", { storageTelemetry: { start: noop, stop: noop, close: noop } });
const supervisor = await import("./supervisor.js");
const { writeConfig } = await import("./config.js");
const { hostRunState } = await import("./hostRunState.js");
const root = path.join(home, "ZeroOS");
test.after(() => fs.rm(home, { recursive: true, force: true }));

test("C4 pre-stage line: fixed tokens only, never the message, a path or a stack", () => {
  const e = Object.assign(new Error(`EACCES: permission denied, open '${home}/secret-token-123'`), { code: "EACCES" });
  const line = supervisor.startupPreStageLine("semantic-shutdown", "UNCLASSIFIED", e, 1234.4, new Date("2026-11-12T10:00:00.000Z"));
  assert.equal(line, "[startup] prestage_failed 2026-11-12T10:00:00.000Z step=semantic-shutdown class=UNCLASSIFIED error=Error code=EACCES duration_ms=1234");
  const weird = Object.assign(new Error("x"), { name: "Bad Name/with path", code: "/etc/passwd" });
  assert.match(supervisor.startupPreStageLine("drain", "not a class", weird, -1), / step=drain class=UNCLASSIFIED error=other code=none duration_ms=0$/);
  assert.match(supervisor.startupPreStageLine("runtime-stop", "RECOVERY_REQUIRED", "plain string", Infinity), / error=other code=none duration_ms=0$/);
  assert.deepEqual([...supervisor.STARTUP_PRE_STEPS], ["drain", "semantic-shutdown", "runtime-stop", "background-open"]);
});

test("C4 first start fails before any stage: one bounded pre-stage line, unchanged startup_failed line; Retry reaches READY; normal stop", async (t) => {
  await writeConfig({ dataRoot: root });
  const lines: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
  failShutdown = Object.assign(new Error(`EACCES: permission denied, open '${home}/secret-token-123'`), { code: "EACCES" });
  assert.equal(hostRunState(), "off");
  supervisor.start(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, "startup_failed");
  const pre = lines.filter((line) => line.includes("prestage_failed"));
  assert.equal(pre.length, 1, lines.join("\n"));
  assert.match(pre[0], /^\[startup\] prestage_failed \S+ step=semantic-shutdown class=UNCLASSIFIED error=Error code=EACCES duration_ms=\d+$/);
  assert.ok(lines.some((line) => /^\[startup\] startup_failed \S+ stage=\S+ class=UNCLASSIFIED$/.test(line)), "the existing line and class are unchanged");
  assert.ok(!lines.some((line) => /stage_begin/.test(line)), "no stage ran");
  for (const line of lines) { assert.ok(!line.includes(home), line); assert.ok(!line.includes("secret-token"), line); }
  assert.notEqual(hostRunState(), "running");
  // Retry: a staged failure or success never writes a pre-stage line
  lines.length = 0;
  supervisor.start(); await supervisor.waitForCurrentTransition();
  assert.ok(!lines.some((line) => line.includes("prestage_failed")), lines.join("\n"));
  assert.equal(supervisor.status().lifecycle, "ready", "Retry succeeds");
  assert.equal(hostRunState(), "running");
  supervisor.stop(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, "off", "normal shutdown");
  assert.equal(hostRunState(), "off");
});

test("A loaded Chat model can finish Start with Reasoning unavailable", async () => {
  thinkingAvailable = false;
  try {
    await writeConfig({dataRoot: root});
    supervisor.start();
    await supervisor.waitForCurrentTransition();
    const status = supervisor.status();
    assert.equal(status.lifecycle, "ready");
    const reasoning = status.bootStages.find(stage => stage.name === "Reasoning");
    assert.equal(reasoning?.state, "optional");
    assert.equal(reasoning?.message, "Chat is ready. Reasoning is unavailable for this model.");
  } finally {
    supervisor.stop();
    await supervisor.waitForCurrentTransition();
    thinkingAvailable = true;
  }
});
