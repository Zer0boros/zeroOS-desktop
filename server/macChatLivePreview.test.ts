// server-fix-1120 web typing (Coordinator GO, 20 Nov 2026 18:24 CET), part (a): the web page's Mac Chat reply types live,
// fed by the worker's progress frames (the phone's live-typing path) through previewForwarder. Reasoning, Coding, the ZER0
// caller and requests without a preview sink are unchanged (no progressFrames, no preview). Part (b), runtime side: a
// previewed Mac Chat reply that times out or loses its worker carries the phone's failure code in its cause chain.
// Synthetic workers only; no inference runs.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createAIRuntime, macChatEndedEarly, MAC_CHAT_ENDED_EARLY_FAILURES } from "./mlxRuntime.js";
import type { Clock, Payload } from "./mlxWorkerChannel.js";
import { personalFailureCode } from "../shared/contracts/personalReply.js";
import type { PublicPreview } from "../shared/contracts/publicPreview.js";

import { fixtureLoadIdentity, fixtureModel } from "./mlxBoundModel.fixture.js";

type Wire = Payload & { id: string; protocol: number };
class TestClock {
  next = 0; timers = new Map<number, { fn: () => void; ms: number }>();
  clock: Clock = {
    set: (fn, ms) => { const id = ++this.next; this.timers.set(id, { fn, ms }); return id as unknown as ReturnType<typeof setTimeout>; },
    clear: id => { this.timers.delete(id as unknown as number); },
  };
  fire(ms: number) { const found = [...this.timers].find(([, t]) => t.ms === ms); assert.ok(found, `Missing ${ms} timer`); this.timers.delete(found[0]); found[1].fn(); }
}
class FakeChild extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); writes: Wire[] = []; kills: string[] = []; exitCode: number | null = null;
  readonly control = new PassThrough();
  readonly stdio = [null, null, null, this.control];
  respond?: (wire: Wire) => void;
  stdin = new Writable({ write: (chunk, _e, cb) => { const wire = JSON.parse(chunk.toString()) as Wire; this.writes.push(wire); this.respond?.(wire); cb(); } });
  kill(signal: string) { this.kills.push(signal); queueMicrotask(() => { this.exitCode = 0; this.emit("exit", 0, "SIGTERM"); }); return true; }
  reply(wire: Wire, result: Record<string, unknown>) { this.stdout.write(JSON.stringify({ ...result, protocol: 1, id: wire.id, op: wire.op }) + "\n"); }
  frame(wire: Wire, generationTokens: number, extra: Record<string, unknown>) {
    this.stdout.write(JSON.stringify({ kind: "progress", protocol: 1, id: wire.id, op: "chat", generationTokens, ...extra }) + "\n");
  }
  asChild() { return this as unknown as ChildProcessWithoutNullStreams; }
}
// Node 26 returns one buffered chunk per read(); drain every buffered control line.
const readControl = (control: { read(): Buffer | null }) => { const parts: Buffer[] = []; for (let part = control.read(); part !== null; part = control.read()) parts.push(part); return Buffer.concat(parts); };

function ok(p: Payload): Record<string, unknown> {
  if (p.op === "health") return { ok: true, device: "cpu", loaded: false, reasoningAvailable: true, visionAvailable: true, imageAvailable: true };
  if (p.op === "load") return { ...fixtureLoadIdentity, ok: true, loaded: true, loadSeconds: 0, reasoningAvailable: true, visionAvailable: true, imageAvailable: true };
  return { ok: true, text: "Hello world", model: fixtureModel.model, modelReceipt: fixtureModel.modelFingerprint, runtime: "mlx-lm", mode: p.mode, thinkingHidden: false, peakMemoryGb: 0, generationTps: 0, completionReason: "eos" };
}
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise<void>(r => setImmediate(r)); };
async function setup(approved = true) {
  const clock = new TestClock(), children: FakeChild[] = [];
  const runtime = createAIRuntime({ approvedModel: approved ? fixtureModel : undefined, canAcceptOptionalWork: () => true, sampleOptionalPolicy: async () => ({ heavyWorkAllowed: true, reason: "synthetic allow" }),
    exists: () => true, clock: clock.clock, spawn: (() => { const c = new FakeChild(); children.push(c); return c.asChild(); }) as unknown as typeof spawn });
  const started = runtime.startAIRuntime(); await flush();
  const c = children[0]; c.respond = wire => { if (wire.op !== "chat") queueMicrotask(() => c.reply(wire, ok(wire))); };
  c.reply(c.writes[0], ok(c.writes[0])); await started;
  return { runtime, c, clock };
}
const messages = [{ role: "system", content: "zeroOS context" }, { role: "user", content: "synthetic question" }];

test("(a) Mac Chat with a preview sink opts into progress frames and types the full visible text so far", async () => {
  const { runtime, c } = await setup();
  const seen: PublicPreview[] = [];
  const reply = runtime.chatAIRuntime(messages, 2700, "chat", undefined, true, undefined, p => seen.push(p)); await flush();
  const chat = c.writes.find(w => w.op === "chat")!;
  const grants = readControl(c.control).toString().trim().split("\n").map((line: string) => JSON.parse(line));
  assert.deepEqual(grants[0].model, fixtureModel);
  assert.ok(grants.some((grant: Wire) => grant.op === "load" && grant.id === c.writes.find(w => w.op === "load")?.id));
  assert.ok(grants.some((grant: Wire) => grant.op === "chat" && grant.mode === "chat" && grant.id === chat.id));
  assert.equal(chat.progressFrames, true);
  assert.equal(chat.publicPreview, undefined, "the raw public_preview adapter is never requested");
  c.frame(chat, 1, {}); // token-only frame: nothing to type
  c.frame(chat, 2, { text: "Hello" }); c.frame(chat, 3, { text: " world" }); await flush();
  c.reply(chat, ok(chat));
  assert.equal((await reply).text, "Hello world");
  assert.deepEqual(seen, [{ sequence: 1, text: "Hello" }, { sequence: 2, text: "Hello world" }]);
  await runtime.stopAIRuntime(0);
});

test("Mac Chat without a bound model refuses the reply before sending a worker command or preview", async () => {
  const { runtime, c } = await setup(false);
  const seen: PublicPreview[] = [];
  try {
    await assert.rejects(runtime.chatAIRuntime(messages, 768, "chat", undefined, true, undefined,
      preview => seen.push(preview)), /A current bound model operation is required/);
    assert.deepEqual(c.writes.map(wire => wire.op), ["health"]);
    assert.deepEqual(seen, []);
  } finally {
    await runtime.stopAIRuntime(0);
  }
});

test("(a) a withdrawn preview (the worker's think rule) disables it at once; nothing after it is typed", async () => {
  const { runtime, c } = await setup();
  const seen: PublicPreview[] = [];
  const reply = runtime.chatAIRuntime(messages, 768, "chat", undefined, true, undefined, p => seen.push(p)); await flush();
  const chat = c.writes.find(w => w.op === "chat")!;
  c.frame(chat, 1, { text: "Answer" }); c.frame(chat, 2, { textWithdrawn: true }); c.frame(chat, 3, { text: " SECRET" }); await flush();
  c.reply(chat, ok(chat)); await reply;
  assert.deepEqual(seen, [{ sequence: 1, text: "Answer" }, { sequence: 2, text: "Answer", disabled: true }]);
  assert.ok(!seen.some(p => p.text.includes("SECRET")));
  await runtime.stopAIRuntime(0);
});

for (const mode of ["reasoning", "coding"] as const) {
  test(`(a) ${mode} gets no progress frames and no preview, even with a sink and frames on the wire`, async () => {
    const { runtime, c } = await setup();
    const seen: PublicPreview[] = [];
    const reply = runtime.chatAIRuntime(messages, 768, mode, undefined, true, undefined, p => seen.push(p)); await flush();
    const chat = c.writes.find(w => w.op === "chat")!;
    assert.equal(chat.progressFrames, undefined); assert.equal(chat.publicPreview, undefined);
    c.frame(chat, 1, { text: "visible?" }); await flush();
    c.reply(chat, ok(chat)); await reply;
    assert.deepEqual(seen, []);
    await runtime.stopAIRuntime(0);
  });
}

test("(a) Mac Chat without a preview sink sends the exact pre-change wire (no progressFrames key)", async () => {
  const { runtime, c } = await setup();
  const reply = runtime.chatAIRuntime(messages, 768, "chat", undefined, true); await flush();
  const chat = c.writes.find(w => w.op === "chat")!;
  assert.deepEqual(Object.keys(chat).sort(), ["id", "maxTokens", "messages", "mode", "op", "protocol", "requireContextAdmission", "temperature"]);
  c.reply(chat, ok(chat)); await reply;
  await runtime.stopAIRuntime(0);
});

test("(b) a previewed Mac Chat that hits the worker limit fails with the same message plus PERSONAL_TIMED_OUT in its cause chain", async () => {
  const { runtime, c, clock } = await setup();
  const reply = runtime.chatAIRuntime(messages, 2700, "chat", undefined, true, undefined, () => undefined);
  const settled = reply.then(() => assert.fail("must time out"), (error: Error) => error); await flush();
  clock.fire(300_000);
  const error = await settled;
  assert.equal(error.message, "MLX worker timed out");
  assert.equal(personalFailureCode(error), "PERSONAL_TIMED_OUT");
  assert.ok(c.kills.length >= 1);
  await runtime.stopAIRuntime(0).catch(() => undefined);
});

test("(b) without a preview sink the time-out error is untouched (no failure code)", async () => {
  const { runtime, clock } = await setup();
  const settled = runtime.chatAIRuntime(messages, 768, "chat", undefined, true).then(() => assert.fail("must time out"), (error: Error) => error); await flush();
  clock.fire(180_000);
  const error = await settled;
  assert.equal(error.message, "MLX worker timed out"); assert.equal(personalFailureCode(error), undefined);
  await runtime.stopAIRuntime(0).catch(() => undefined);
});

test("(b) a previewed Mac Chat whose worker dies mid-reply carries PERSONAL_RUNTIME_RESTARTED", async () => {
  const { runtime, c } = await setup();
  const settled = runtime.chatAIRuntime(messages, 768, "chat", undefined, true, undefined, () => undefined).then(() => assert.fail("must fail"), (error: Error) => error);
  await flush();
  c.exitCode = 1; c.emit("exit", 1, null);
  const error = await settled;
  assert.equal(personalFailureCode(error), "PERSONAL_RUNTIME_RESTARTED");
  await runtime.stopAIRuntime(0).catch(() => undefined);
});

test("(b) macChatEndedEarly: only the channel's own failures, flags kept, cancellation and other errors untouched", () => {
  assert.deepEqual(Object.keys(MAC_CHAT_ENDED_EARLY_FAILURES).sort(),
    ["MLX worker exited before shutdown", "MLX worker process failed", "MLX worker stream failed", "MLX worker timed out"]);
  const channel = readFileSync(new URL("./mlxWorkerChannel.ts", import.meta.url), "utf8");
  for (const message of Object.keys(MAC_CHAT_ENDED_EARLY_FAILURES)) assert.ok(channel.includes(`new Error("${message}")`), message);
  const other = new Error("Something else"); assert.equal(macChatEndedEarly(other), other);
  const cancelled = Object.assign(new Error("MLX worker timed out"), { cancelled: true }); assert.equal(macChatEndedEarly(cancelled), cancelled);
  assert.equal(macChatEndedEarly("MLX worker timed out"), "MLX worker timed out");
  const retired = Object.assign(new Error("MLX worker timed out", { cause: new Error("MLX worker timed out") }), { workerRetired: true });
  const wrapped = macChatEndedEarly(retired) as Error & { workerRetired?: boolean };
  assert.equal(wrapped.message, "MLX worker timed out"); assert.equal(wrapped.workerRetired, true);
  assert.equal(personalFailureCode(wrapped), "PERSONAL_TIMED_OUT");
  assert.equal(personalFailureCode(new Error("outer", { cause: retired })), undefined, "only wrapped by chatAIRuntime");
});

test("source: Mac preview is Chat only in the provider, and the route attaches it for zeroOS (not ZER0) only", () => {
  const provider = readFileSync(new URL("./modelProvider.ts", import.meta.url), "utf8");
  assert.match(provider, /supportsPublicPreview: \(mode\) => mode === "chat"/);
  const route = readFileSync(new URL("./routes/aiRuntime.ts", import.meta.url), "utf8");
  const gate = route.split('\n').find(line => line.includes('provider.supportsPublicPreview?.(mode)'))?.trim();
  assert.equal(gate, 'verifiedValue === undefined && verifiedPair === undefined && provider.supportsPublicPreview?.(mode) && !retrieval.sources.length && !canonicalContext?.documentFormat && !canonicalContext?.dataCard && canonicalContext?.experience !== "zer0" ? canonicalContext?.publicPreview : undefined,');
  const runtime = readFileSync(new URL("./mlxRuntime.ts", import.meta.url), "utf8");
  assert.match(runtime, /const typing = mode === "chat" && !callerOptions && onPreview \? previewForwarder\(onPreview\) : undefined;/);
  assert.doesNotMatch(runtime, /void onPreview/);
});
