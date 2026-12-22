// Isolated production-boundary regression harness. Run with --experimental-test-module-mocks.
import assert from "node:assert/strict";
import { test, mock } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { spawn, ChildProcessWithoutNullStreams } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RouteContext } from "../server/routes/types.js";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-r10-boundaries-"));
process.env.HOME = root;
process.env.HF_HOME = path.join(root, "cache");
process.env.ZEROOS_MAIN_MODEL = path.join(root, "models/main");
process.env.ZEROOS_VISION_MODEL = path.join(root, "models/vision");
process.env.ZEROOS_IMAGE_MODEL = path.join(root, "models/image");
const noop = async () => {};
const valid = async () => ({ ok: true, message: "synthetic", checked: [], count: 0, sourceCount: 0 });
function stub(name: string, namedExports: Record<string, unknown>) {
  mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports });
}
let allowed = true; let records = 0; let failing = false;
let hold: (() => Promise<void>) | undefined;
const policy = async () => { await hold?.(); return { policy: { heavyWorkAllowed: allowed, reason: "synthetic capacity" } }; };
stub("ramPolice", { sample: policy, stopMonitor: () => {}, ensureMonitor: async () => ({ totalGb: 24, pressureLevel: "normal", swap: { usedGb: 0 } }) });
stub("config", { readConfig: async () => ({ dataRoot: root, layoutVersion: 1 }) });
stub("dataRoot", { status: async () => ({ ok: true, data: { status: "available", path: root } }) });
stub("stateIntegrity", { inspectPreviousSession: async () => ({ requiresRecovery: false, kind: "first_run" }), markSessionRunning: noop, markCleanShutdown: async () => ({ cleanShutdownAt: "synthetic" }), sessionMarkerPath: () => root, recoveryLogPath: () => root });
stub("conversations", { validateConversationStore: valid, flushConversationWrites: noop });
stub("memory", { validateMemoryStore: valid, ensureMemoryService: valid, flushMemoryWrites: noop, buildMemoryContext: async () => "" });
stub("continuity", { validateContinuityStore: valid, ensureContinuityService: valid, recordModelSeen: noop, flushContinuityWrites: noop });
stub("knowledge", { validateKnowledgeStore: valid, ensureKnowledgeService: valid, flushKnowledgeWrites: noop, retrieve: async () => ({ context: "", sources: [] }) });
stub("permissions", { ensurePermissionStore: noop, flushPermissionWrites: noop });
stub("deploymentGate", { ensureDeploymentStore: noop, flushDeploymentWrites: noop });
stub("codingAgent", { flushCodingWrites: noop, prepareForShutdown: noop });
stub("semanticRecall", { closeSemanticAdmission: () => {}, openSemanticAdmission: () => {}, shutdownSemanticRuntime: noop });
stub("conversationRecall", {});
stub("biovault", { bioVault: { flush: noop } });
stub("appleHealth", { appleHealth: { flush: noop } });
stub("projects", { projects: { flush: noop } });
stub("lifecycleAudit", { lifecycleAudit: { append: noop, flush: noop } });
stub("storageTelemetry", { storageTelemetry: { close: () => {}, start: noop, stop: noop } });
stub("assets", { assets: { flush: noop, recordGenerated: async (input: object) => { records++; return { ...input, createdAt: "synthetic", sha256: "synthetic" }; } } });
const { createAIRuntime } = await import("../server/mlxRuntime.js");
const { createModelProvider, localMlxProvider } = await import("../server/modelProvider.js");
const supervisor = await import("../server/supervisor.js");
const { handle } = await import("../server/routes/aiRuntime.js");
const writes: Array<Record<string, any>> = [];
class SyntheticWorker extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); exitCode: number | null = null;
  vision = false; image = false;
  stdin = new Writable({ write: (chunk, _encoding, callback) => {
    const w = JSON.parse(chunk.toString()); writes.push(w); callback();
    void this.respond(w);
  } });
  async respond(w: Record<string, any>) {
    let result: Record<string, unknown>;
    if (w.op === "health" || w.op === "load") result = { ok: true, device: "synthetic", loaded: true, loadSeconds: 0, reasoningAvailable: true, visionAvailable: true, imageAvailable: true, visionLoaded: this.vision, imageLoaded: this.image };
    else if (w.op === "load_capability" || w.op === "unload_capability") {
      const loaded = w.op === "load_capability";
      if (w.capability === "vision") this.vision = loaded; else this.image = loaded;
      result = { ok: true, capability: w.capability, loaded, model: "synthetic" };
    } else if (failing) result = { ok: false, error: "synthetic generation failure" };
    else {
      if (w.op === "image") { await fs.mkdir(path.dirname(w.outputPath), { recursive: true }); await fs.writeFile(w.outputPath, "synthetic PNG bytes"); }
      result = { ok: true, text: "synthetic", model: "synthetic", runtime: w.op === "image" ? "mflux" : "mlx-vlm", mode: w.mode, thinkingHidden: false, imagePath: w.outputPath, width: 512, height: 512, steps: 1, seed: 0 };
    }
    this.stdout.write(JSON.stringify({ ...result, protocol: 1, id: w.id, op: w.op }) + "\n");
  }
  kill() { queueMicrotask(() => { this.exitCode = 0; this.emit("exit", 0, "SIGTERM"); }); return true; }
}
const runtime = createAIRuntime({ exists: () => true, spawn: (() => new SyntheticWorker() as unknown as ChildProcessWithoutNullStreams) as unknown as typeof spawn });
Object.assign(localMlxProvider, createModelProvider(runtime));
function barrier() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }
async function request(capability: "vision" | "image", invalid = false) {
  const sent: Array<{ status: number; body: any }> = [];
  const body = capability === "vision" ? { messages: [{ role: "user", content: "synthetic" }], images: [{ dataUrl: "data:image/png;base64,iVBORw0KGgo=" }] } : { prompt: "synthetic" };
  await handle({ sessionSecret: "synthetic", streamUpload: async () => 0, req: { method: "POST" } as IncomingMessage, res: {} as ServerResponse, url: new URL(`http://synthetic/ai-runtime/${capability}`), readJson: async () => invalid ? {} : body, sendJson: (_res, status, body) => sent.push({ status, body }) } as RouteContext);
  return sent[0];
}
test("R10 production routes and Supervisor use runtime admission without waiting for themselves", async () => {
  supervisor.start(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, "ready");
  for (const capability of ["vision", "image"] as const) {
    writes.length = 0; assert.equal((await request(capability, true)).status, 400); assert.equal(writes.length, 0);
    allowed = false;
    await assert.rejects(supervisor.controlModel(capability, "load"), /RAM Police denied/);
    assert.equal((await request(capability)).status, 500); assert.equal(writes.length, 0); assert.equal(supervisor.status().lifecycle, "ready");
    allowed = true; await supervisor.controlModel(capability, "load");
    allowed = false; assert.equal((await request(capability)).status, 200);
    await supervisor.controlModel(capability, "unload");
    allowed = true; assert.equal((await request(capability)).status, 200);
    failing = true; const before = records; assert.equal((await request(capability)).status, 500); assert.equal(records, before); failing = false;
    await supervisor.controlModel(capability, "unload");
  }
  assert.equal(records, 2);
  // An explicit control waits for the active request, but the request's own
  // admission never enters controlModel or waits for that active count.
  const entered = barrier(); const resume = barrier();
  hold = async () => { entered.release(); await resume.promise; };
  const active = request("vision"); await entered.promise;
  const control = supervisor.controlModel("image", "load");
  resume.release(); assert.equal((await active).status, 200); await control; hold = undefined;
  await supervisor.controlModel("vision", "unload"); await supervisor.controlModel("image", "unload");
  // Restart closes lifecycle while admission owns the queue; no late load or asset.
  const waiting = barrier(); const finish = barrier(); hold = async () => { waiting.release(); await finish.promise; };
  const pending = request("image"); await waiting.promise;
  const queuedControl = assert.rejects(supervisor.controlModel("vision", "load"), /unavailable/);
  const beforeRestart = writes.length; const beforeRecords = records;
  const restart = supervisor.restart(); finish.release();
  assert.equal((await pending).status, 500); await queuedControl; await restart;
  assert.equal(records, beforeRecords);
  assert.equal(writes.slice(beforeRestart).some(w => w.op === "load_capability" || w.op === "image"), false);
  assert.equal(supervisor.status().lifecycle, "ready"); hold = undefined;
  assert.equal((await request("image")).status, 200);
  supervisor.stop(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, "off");
});
