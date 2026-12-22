// HISTORICAL / RETIRED as current qualification (2026-10-24).
// See docs/reports/engineering/2026-10-24-p2-boundary-script-disposition.md.
// Isolated production-boundary regression harness. Run with --experimental-test-module-mocks.
import { promisify } from "node:util";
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
let seals = 0; let configHold: (() => Promise<void>) | undefined;
let records = 0;
const policy = async () => ({ pressureLevel: "normal", policy: { heavyWorkAllowed: true, reason: "synthetic capacity" } });
stub("ramPolice", { sample: policy, stopMonitor: () => {}, ensureMonitor: async () => ({ totalGb: 24, pressureLevel: "normal", swap: { usedGb: 0 } }) });
stub("config", { readConfig: async () => { await configHold?.(); return { dataRoot: root, layoutVersion: 1 }; } });
stub("dataRoot", { status: async () => ({ ok: true, data: { status: "available", path: root } }) });
stub("stateIntegrity", { inspectPreviousSession: async () => ({ requiresRecovery: false, kind: "first_run" }), markSessionRunning: noop, appendRecoveryLog: noop, markRecoveryValidated: async () => { seals++; }, markCleanShutdown: async () => { seals++; return { cleanShutdownAt: "synthetic" }; }, sessionMarkerPath: () => root, recoveryLogPath: () => root });
stub("conversations", { validateConversationStore: valid, flushConversationWrites: noop });
stub("memory", { validateMemoryStore: valid, ensureMemoryService: valid, flushMemoryWrites: noop, buildMemoryContext: async () => "" });
stub("continuity", { validateContinuityStore: valid, ensureContinuityService: valid, recordModelSeen: noop, flushContinuityWrites: noop });
stub("knowledge", { validateKnowledgeStore: valid, ensureKnowledgeService: valid, flushKnowledgeWrites: noop, retrieve: async () => ({ context: "", sources: [] }) });
stub("permissions", { ensurePermissionStore: noop, flushPermissionWrites: noop });
stub("deploymentGate", { ensureDeploymentStore: noop, flushDeploymentWrites: noop });

stub("semanticRecall", { closeSemanticAdmission: () => {}, openSemanticAdmission: () => {}, shutdownSemanticRuntime: noop });
stub("conversationRecall", {});
stub("biovault", { bioVault: { flush: noop } });
stub("appleHealth", { appleHealth: { flush: noop } });
stub("projects", { projects: { flush: noop } });
stub("lifecycleAudit", { lifecycleAudit: { append: noop, flush: noop } });
stub("storageTelemetry", { storageTelemetry: { close: () => {}, start: noop, stop: noop } });
stub("assets", { assets: { flush: noop, recordGenerated: async (input: object) => { records++; return { ...input, createdAt: "synthetic", sha256: "synthetic" }; } } });


let cancellations = 0;
let commandHold: ((args: string[]) => Promise<void>) | undefined;
let auditHold: ((event: Record<string, unknown>) => Promise<void>) | undefined;
let generationHold: (() => Promise<void>) | undefined;
let stateHold: (() => Promise<void>) | undefined;
let stateFailure = false;
let generationFailure = false;
let cleanupFailure = false;
let cleanupCount = 0;
const patch = "diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-old\n+new\n";
// Every command is synthetic, including cleanup; no real child is launched.
const fakeExec = Object.assign(() => {}, { [promisify.custom]: async (_file: string, args: string[]) => {
 await commandHold?.(args);
 if (args.includes("worktree") && args.includes("add")) {
   const wt = args[args.length - 2];
   await fs.mkdir(path.join(wt, "src"), { recursive: true });
   await fs.writeFile(path.join(wt, "src/a.js"), "const old = true;\n");
 }
 return { stdout: args.includes("rev-parse") ? "0".repeat(40) : args.includes("--name-only") ? "src/a.js" : args.includes("--unified=3") ? patch : "", stderr: "" };
} });
mock.module("node:child_process", { namedExports: { execFile: fakeExec } });
mock.module("node:fs/promises", { defaultExport: { ...fs, rm: async (file: string, options: any) => {
 if (file.includes("coding-worktrees")) {
   cleanupCount++;
   if (cleanupFailure) throw new Error("synthetic cleanup failure");
 }
 return fs.rm(file, options);
}, rename: async (from: string, to: string) => {
 if (to.endsWith("store.json")) {
   const store = JSON.parse(await fs.readFile(from, "utf8"));
   if (store.tasks[0]?.status === "review_ready") await stateHold?.();
   if (stateFailure) throw new Error("synthetic store persistence failure");
 }
 return fs.rename(from, to);
}, appendFile: async (file: string, data: string, options: any) => {
 if (file.endsWith("audit.log")) await auditHold?.(JSON.parse(data));
 return fs.appendFile(file, data, options);
} } });
const runtimeStatus = () => ({ state: "ready", loaded: true, reasoningAvailable: true });
stub("modelProvider", { localMlxProvider: { status: runtimeStatus, start: async () => runtimeStatus(), load: async () => runtimeStatus(), stop: async () => ({ state: "stopped", loaded: false }), cancel: () => { cancellations++; }, chat: async () => {
 await generationHold?.();
 if (generationFailure) throw new Error("synthetic ordinary failure");
 return { text: patch, model: "synthetic", runtime: "synthetic" };
} } });
// Git/application are synthetic in this ownership harness. Supply the complete
// post-application image; real capture/application is covered by Coding tests.
const candidateTools = await import("../server/codingCandidate.js");
const fixtureCandidate = Object.freeze({ fingerprint: "1".repeat(64), review: patch.replace("@@ -1 +1 @@", "@@ -1,1 +1,1 @@"),
  entries: Object.freeze([Object.freeze({ path: "src/a.js", before: Object.freeze({ mode: "100644" as const, text: "old\n" }), after: Object.freeze({ mode: "100644" as const, text: "new\n" }) })]) });
stub("codingCandidate", { ...candidateTools, assertCodingClean: async () => {}, materializeCodingBase: async () => {}, captureCodingCandidate: async () => fixtureCandidate, confirmCodingCandidate: async () => {},
  codingRepositoryIdentity: async (directory: string) => ({ path: directory, device: 1, inode: 1, commonPath: directory + "/.git", commonDevice: 1, commonInode: 2 }) });
const coding = await import("../server/codingAgent.js");
const supervisor = await import("../server/supervisor.js");
const { handleTransitions } = await import("../server/routes/lifecycle.js");
const { shutdownForSignal } = await import("../server/signalShutdown.js");
function barrier() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }
const project = { id: "synthetic", name: "synthetic", path: path.join(root,"repo"), realPath: path.join(root,"repo"), allowedRoots: ["src"], registeredAt: 1, baseBranch: "main" };
const input = { projectId: project.id, prompt: "Change synthetic file", targetPaths: ["src/a.js"] };
async function boot() { supervisor.start(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, "ready"); }
async function route(action: string) {
 let response: any;
 await handleTransitions({ req: { method: "POST" } as IncomingMessage, res: {} as ServerResponse, url: new URL(`http://synthetic/lifecycle/${action}`), sendJson: (_r, status, body) => { response = { status, body }; }, readJson: async () => ({}), streamUpload: async () => 0, sessionSecret: "synthetic" });
 return response;
}
async function settled() { await coding.prepareForShutdown(1_000); assert.equal((await coding.listStatus()).activeTaskId, null); }

test("R09.1 production ownership, lifecycle routes, deadline, recovery and signal boundaries", async () => {
 await fs.mkdir(path.join(root, "coding"), { recursive: true });
 await fs.writeFile(path.join(root, "coding/store.json"), JSON.stringify({ schemaVersion: 1, projects: [project], tasks: [], savedAt: 1 }));
 await boot();
 // Creation is reserved before the first read. Admission closes synchronously.
 const entered = barrier(); const resume = barrier();
 configHold = async () => { entered.release(); await resume.promise; };
 const creation = coding.createTask(input);
 await entered.promise;
 await assert.rejects(coding.createTask(input), /outstanding/);
 const before = seals;
 const stopped = await route("stop"); assert.equal(stopped.status, 202);
 assert.equal(supervisor.canAcceptAIRequests(), false);
 await assert.rejects(coding.createTask(input), /not accepting/);
 await assert.rejects(coding.prepareForShutdown(10), /deadline/);
 assert.equal(seals, before);
 resume.release(); configHold = undefined; await creation;
 await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().lifecycle, "off");
 assert.equal((await coding.listStatus()).tasks[0].status, "cancelled");
 console.log("PASS delayed creation, synchronous admission, short deadline, completion before Supervisor deadline");

 // A running apply or check must settle before any reset/clean or seal.
 for (const stage of ["apply", "check", "persistence", "state", "generation"] as const) {
   await boot();
   const entered = barrier(); const resume = barrier();
   const hold = async () => { entered.release(); await resume.promise; };
   commandHold = async args => {
     if (stage === "apply" && args.includes("apply") && !args.includes("--check")) await hold();
     if (stage === "check" && args.includes("--check") && !args.includes("apply")) await hold();
   };
   auditHold = async event => { if (stage === "persistence" && event.action === "task_review_ready") await hold(); };
   generationHold = stage === "generation" ? hold : undefined;
   stateHold = stage === "state" ? hold : undefined;
   const task = await coding.createTask(input); await entered.promise;
   const count = cleanupCount; const seal = seals;
   if (stage === "apply") {
     await route("stop"); supervisor.stop();
     await supervisor.waitForCurrentTransition();
     assert.equal(supervisor.status().lifecycle, "recovery");
     assert.equal(supervisor.status().shutdownCompletedAt, null);
     assert.equal((await coding.listStatus()).activeTaskId, task.id);
     supervisor.recover(); await supervisor.waitForCurrentTransition();
     assert.equal(supervisor.status().recovery.state, "failed");
     await assert.rejects(coding.createTask(input), /not accepting/);
     assert.equal(seals, seal); assert.equal(cleanupCount, count);
     resume.release(); await settled();
     supervisor.stop(); await supervisor.waitForCurrentTransition();
     assert.equal(supervisor.status().lifecycle, "off");
   } else {
     const transition = stage === "check" ? route("restart") : shutdownForSignal();
     await assert.rejects(coding.prepareForShutdown(10), /deadline/);
     assert.equal(cleanupCount, count); assert.equal(seals, seal);
     resume.release(); await transition; await supervisor.waitForCurrentTransition();
     assert.equal(supervisor.status().lifecycle, stage === "check" ? "ready" : "off");
     if (stage === "check") { supervisor.stop(); await supervisor.waitForCurrentTransition(); }
   }
   commandHold = undefined; auditHold = undefined; generationHold = undefined; stateHold = undefined;
   assert.equal(cancellations, 0);
   console.log(`PASS held ${stage}, no detached cleanup, truthful transition/retry`);
 }
 await boot();
 // Ordinary failure with durable task and audit completion is clean.
 generationFailure = true;
 const recorded = barrier(); auditHold = async e => { if (e.action === "task_failed") recorded.release(); };
 await coding.createTask(input); await recorded.promise; await settled();
 assert.equal((await coding.listStatus()).tasks[0].status, "failed");
 generationFailure = false; auditHold = undefined;
 await shutdownForSignal(); assert.equal(supervisor.status().lifecycle, "off");

 // A task in preparation must never cancel unrelated active AI work.
 await boot(); assert.equal(supervisor.beginAIRequest("unrelated"), true);
 const pending = barrier(); const resumePending = barrier();
 commandHold = async args => { if (args.includes("worktree")) { pending.release(); await resumePending.promise; } };
 const task = await coding.createTask(input); await pending.promise;
 await coding.cancelTask(task.id); assert.equal(cancellations, 0);
 resumePending.release(); await settled(); commandHold = undefined; supervisor.endAIRequest();
 await shutdownForSignal();

 // Required finalization failures remain fail-closed on stop and recovery.
 await boot();
 const held = barrier(); const release = barrier();
 generationHold = async () => { held.release(); await release.promise; };
 await coding.createTask(input); await held.promise;
 const failedDrain = coding.prepareForShutdown(1_000);
 if (process.env.R09_FAILURE === "cleanup") cleanupFailure = true;
 else if (process.env.R09_FAILURE === "state") stateFailure = true;
 else auditHold = async () => { throw new Error("synthetic final audit failure"); };
 const cleanupBeforeFailure = cleanupCount;
 release.release(); await assert.rejects(failedDrain, /finalization failed/);
 if (cleanupFailure) assert.equal(cleanupCount, cleanupBeforeFailure + 1);
 await assert.rejects(coding.createTask(input), /finalization failed/);
 const seal = seals;
 await assert.rejects(shutdownForSignal(), /incomplete/);
 supervisor.stop(); await supervisor.waitForCurrentTransition();
 supervisor.recover(); await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().lifecycle, "recovery"); assert.equal(seals, seal);
 assert.equal(cancellations, 0);
 console.log("PASS ordinary failure recorded; unrelated AI untouched; required finalization failure blocks signal/stop/recovery");
});
