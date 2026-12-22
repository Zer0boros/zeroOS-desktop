// live-typing-1: the Node runtime forwards the worker's text deltas as the reply's full visible text so far, on the
// exclusive path and the batch path, with a fake worker child and a manual clock (helpers copied from
// parallelRepliesRuntime.test.ts). No model, no MLX, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { PERSONAL_REPLY_LIMITS as L } from "../shared/contracts/personalReply.js";
import type { PreviewSink, PublicPreview } from "../shared/contracts/publicPreview.js";
import { fixtureLoadIdentity, fixtureModel } from "./mlxBoundModel.fixture.js";
import { createAIRuntime } from "./mlxRuntime.js";
import type { Clock, Payload } from "./mlxWorkerChannel.js";

const WINDOW = L.maxTokens + 768;
type Wire = Payload & { id: string; protocol: number };
class TestClock {
  next = 0; timers = new Map<number, { fn: () => void; ms: number }>();
  clock: Clock = { set: (fn, ms) => { const id = ++this.next; this.timers.set(id, { fn, ms }); return id as unknown as ReturnType<typeof setTimeout>; },
    clear: id => { this.timers.delete(id as unknown as number); } };
  fire(ms: number) { const found = [...this.timers].find(([, t]) => t.ms === ms); assert.ok(found, `Missing ${ms} timer`); this.timers.delete(found[0]); found[1].fn(); }
  count(ms: number) { return [...this.timers.values()].filter(t => t.ms === ms).length; }
}
class FakeChild extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); writes: Wire[] = []; kills: string[] = []; env?: NodeJS.ProcessEnv;
  binding?: unknown;
  stdio = [null, null, null, new Writable({ write: (chunk, _encoding, done) => {
    const frame = JSON.parse(chunk.toString());
    if (frame.schema === 1) this.binding = frame.model;
    done();
  } })];
  autoExit = true; respond?: (wire: Wire) => void;
  stdin = new Writable({ write: (chunk, _e, cb) => { for (const line of chunk.toString().split("\n").filter(Boolean)) { const w = JSON.parse(line) as Wire; this.writes.push(w); this.respond?.(w); } cb(); } });
  kill(signal: string) { this.kills.push(signal); if (this.autoExit) queueMicrotask(() => this.exit()); return true; }
  exit() { this.emit("exit", 0, null); }
  send(wire: Wire, result: Record<string, unknown>) { this.stdout.write(JSON.stringify({
    ...(["chat", "count_tokens"].includes(wire.op) ? { modelReceipt: fixtureModel.modelFingerprint } : {}),
    ...result, protocol: 1, id: wire.id, op: wire.op }) + "\n"); }
  asChild() { return this as unknown as ChildProcessWithoutNullStreams; }
}
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise<void>(r => setImmediate(r)); };
const load = { ...fixtureLoadIdentity, ok: true, loaded: true, loadSeconds: 0, reasoningAvailable: true, visionAvailable: true, imageAvailable: true };
const answer = (w: Wire, text: string) => ({ ok: true, text, model: fixtureModel.model, runtime: "mlx-lm", mode: w.mode, thinkingHidden: false, completionReason: "eos" });

function setup(concurrency = 4) {
  const clock = new TestClock(), children: FakeChild[] = [];
  const runtime = createAIRuntime({ approvedModel: fixtureModel, canAcceptOptionalWork: () => true, sampleOptionalPolicy: async () => ({ heavyWorkAllowed: true, reason: "synthetic allow" }), exists: () => true, clock: clock.clock, personalConcurrency: () => concurrency,
    spawn: ((_python: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => { const c = new FakeChild(); c.env = options.env; children.push(c); return c.asChild(); }) as unknown as typeof spawn });
  // A worker that answers load and token counts at once; chats wait for the test.
  const auto = (c: FakeChild) => { c.respond = w => { if (w.op === "load") queueMicrotask(() => c.send(w, load)); else if (w.op === "count_tokens") queueMicrotask(() => c.send(w, { ok: true, promptTokens: 3, contextWindowTokens: WINDOW })); else if (w.op === "cancel") queueMicrotask(() => c.send(w, { ok: true, cancelled: true, targetId: w.targetId })); }; };
  const model = runtime.getAIRuntimeStatus().model;
  const ask = (content: string, signal = new AbortController().signal, onPreview?: PreviewSink) =>
    runtime.chatPersonalAIRuntime([{ role: "user", content }], model, signal, () => {}, undefined, onPreview);
  const chats = (c: FakeChild) => c.writes.filter(w => w.op === "chat");
  const chatFor = (c: FakeChild, content: string) => chats(c).find(w => (w.messages as { content: string }[])[0].content === content)!;
  return { runtime, clock, children, auto, ask, chats, chatFor, model };
}
async function warm(f: ReturnType<typeof setup>) {
  const loading = f.runtime.loadAIRuntime(); await flush(); const c = f.children[0]; f.auto(c); c.send(c.writes[0], load); await loading; assert.deepEqual(c.binding, fixtureModel); return c;
}
const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

const frame = (c: FakeChild, w: Wire, extra: Record<string, unknown>) => c.stdout.write(JSON.stringify({ kind: "progress", generationTokens: 1, ...extra, protocol: 1, id: w.id, op: "chat" }) + "\n");
const recorder = () => { const seen: PublicPreview[] = []; return { seen, sink: ((p: PublicPreview) => { seen.push(p); }) as PreviewSink }; };
const cancelled = { ok: false, cancelled: true, error: "Generation cancelled", completionReason: "cancelled" };

test("exclusive path: text deltas become the full visible text so far, in order; a withdrawal disables it", async () => {
  const f = setup(1), c = await warm(f), r = recorder();
  const a = f.ask("A", undefined, r.sink); await flush();
  const w = f.chatFor(c, "A"); assert.equal(w.progressFrames, true);
  frame(c, w, {}); frame(c, w, { text: "Hel" }); frame(c, w, { text: "lo, " }); frame(c, w, { text: "wörld 漢" }); await flush();
  assert.deepEqual(r.seen, [{ sequence: 1, text: "Hel" }, { sequence: 2, text: "Hello, " }, { sequence: 3, text: "Hello, wörld 漢" }]);
  frame(c, w, { textWithdrawn: true }); frame(c, w, { text: "more" }); await flush();
  assert.deepEqual(r.seen.at(-1), { sequence: 4, text: "Hello, wörld 漢", disabled: true }); assert.equal(r.seen.length, 4, "nothing after a withdrawal");
  c.send(w, answer(w, "final")); assert.equal((await a).text, "final");
  await f.runtime.stopAIRuntime(0);
});

test("exclusive path: a frame with a non-string text is ignored; text frames still keep the reply alive (stall timer)", async () => {
  const f = setup(1), c = await warm(f), r = recorder();
  const a = f.ask("A", undefined, r.sink); await flush();
  const w = f.chatFor(c, "A"), before = [...f.clock.timers.keys()];
  frame(c, w, { text: 7 }); await flush(); assert.deepEqual(r.seen, []); assert.deepEqual([...f.clock.timers.keys()], before, "an invalid frame is not liveness");
  frame(c, w, { text: "ok" }); await flush(); assert.notDeepEqual([...f.clock.timers.keys()], before, "a text frame re-arms the stall timer");
  assert.deepEqual(r.seen, [{ sequence: 1, text: "ok" }]);
  c.send(w, answer(w, "ok")); await a; await f.runtime.stopAIRuntime(0);
});

test("exclusive path: frames after Stop are not forwarded", async () => {
  const f = setup(1), c = await warm(f), r = recorder(), stop = new AbortController();
  const a = f.ask("A", stop.signal, r.sink); await flush();
  const w = f.chatFor(c, "A"); frame(c, w, { text: "before" }); await flush();
  stop.abort(); await flush(); frame(c, w, { text: " after" }); await flush();
  assert.deepEqual(r.seen, [{ sequence: 1, text: "before" }]);
  c.send(w, cancelled); await assert.rejects(a); await f.runtime.stopAIRuntime(0);
});

test("batch path: two replies each get only their own text; one times out and the other keeps typing and completes", async () => {
  const f = setup(4), c = await warm(f), ra = recorder(), rb = recorder();
  const a = f.ask("A", undefined, ra.sink), b = f.ask("B", undefined, rb.sink); await flush();
  const wa = f.chatFor(c, "A"), wb = f.chatFor(c, "B"); assert.equal(wa.batch, true); assert.equal(wb.batch, true);
  frame(c, wa, { text: "Alpha" }); frame(c, wb, { text: "Bravo" }); frame(c, wa, { text: " one" }); await flush();
  assert.deepEqual(ra.seen.map(p => p.text), ["Alpha", "Alpha one"]); assert.deepEqual(rb.seen.map(p => p.text), ["Bravo"]);
  const failed = assert.rejects(a, code("PERSONAL_TIMED_OUT"));
  assert.equal(f.clock.count(L.ceilingMs), 2); f.clock.fire(L.ceilingMs); await flush(); // A's ceiling is the older one
  const cancel = c.writes.find(x => x.op === "cancel")!; assert.equal(cancel.targetId, wa.id, "only A is cancelled");
  frame(c, wa, { text: " late" }); frame(c, wb, { text: " two" }); await flush();
  assert.deepEqual(ra.seen.map(p => p.text), ["Alpha", "Alpha one"], "nothing forwarded for A after its time-out");
  assert.deepEqual(rb.seen.map(p => p.text), ["Bravo", "Bravo two"], "B keeps typing");
  c.send(wa, cancelled); await failed;
  c.send(wb, answer(wb, "Bravo two.")); assert.equal((await b).text, "Bravo two.");
  assert.deepEqual(c.kills, [], "no worker restart"); await f.runtime.stopAIRuntime(0);
});

test("batch path: one reply stalls (60 s) while the other keeps typing; only the stalled one fails", async () => {
  const f = setup(4), c = await warm(f), ra = recorder(), rb = recorder();
  const a = f.ask("A", undefined, ra.sink), b = f.ask("B", undefined, rb.sink); await flush();
  const wa = f.chatFor(c, "A"), wb = f.chatFor(c, "B");
  frame(c, wa, { text: "Alpha" }); await flush();
  const failed = assert.rejects(a, code("PERSONAL_STALLED"));
  frame(c, wb, { text: "Bravo" }); await flush();
  f.clock.fire(L.stallMs); await flush(); // A's stall timer is the older one (B's was re-armed after it)
  assert.equal(c.writes.find(x => x.op === "cancel")!.targetId, wa.id);
  c.send(wa, cancelled); await failed;
  frame(c, wb, { text: " still" }); await flush(); assert.deepEqual(rb.seen.map(p => p.text), ["Bravo", "Bravo still"]);
  c.send(wb, answer(wb, "Bravo still.")); await b; await f.runtime.stopAIRuntime(0);
});

test("worker crash: both replies fail PERSONAL_RUNTIME_RESTARTED and each keeps the last text it received (not withdrawn)", async () => {
  const f = setup(4), c = await warm(f), ra = recorder(), rb = recorder();
  const a = f.ask("A", undefined, ra.sink), b = f.ask("B", undefined, rb.sink); await flush();
  frame(c, f.chatFor(c, "A"), { text: "Alpha typed" }); frame(c, f.chatFor(c, "B"), { text: "Bravo typed" }); await flush();
  const failedA = assert.rejects(a, code("PERSONAL_RUNTIME_RESTARTED")), failedB = assert.rejects(b, code("PERSONAL_RUNTIME_RESTARTED"));
  c.exit(); await failedA; await failedB;
  assert.deepEqual(ra.seen, [{ sequence: 1, text: "Alpha typed" }]); assert.deepEqual(rb.seen, [{ sequence: 1, text: "Bravo typed" }]);
  await f.runtime.stopAIRuntime(0);
});

test("without a sink nothing is forwarded and replies work as before", async () => {
  const f = setup(4), c = await warm(f);
  const a = f.ask("A"); await flush();
  const w = f.chatFor(c, "A"); frame(c, w, { text: "ignored" }); await flush();
  c.send(w, answer(w, "a")); assert.equal((await a).text, "a"); await f.runtime.stopAIRuntime(0);
});
