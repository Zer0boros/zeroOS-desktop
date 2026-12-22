// BA delta audit 815f9f2 NOTES D-1 and D-2 (parallel-gen-1 batch lane and the exclusive phone path), with a fake
// worker child and a manual clock. No model, no MLX, no network.
// D-1: after a Stop, only engine frames (progress, a batched reply's end) prove the shared worker is not stuck.
// D-2: an unanswered cancel for one batched reply never retires the shared worker on its own 30 s timer.
// D-3 (OPTION): a reply still waiting for admission ends PERSONAL_TIMED_OUT at the HTTP deadline (httpMs).
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { PERSONAL_REPLY_LIMITS as L } from "../shared/contracts/personalReply.js";
import { fixtureLoadIdentity, fixtureModel } from "./mlxBoundModel.fixture.js";
import { createAIRuntime } from "./mlxRuntime.js";
import type { Clock, Payload } from "./mlxWorkerChannel.js";

const WINDOW = L.maxTokens + 768;
const CANCEL_ACK_MS = 30_000;
type Wire = Payload & { id: string; protocol: number };
class TestClock {
  next = 0; timers = new Map<number, { fn: () => void; ms: number }>();
  clock: Clock = { set: (fn, ms) => { const id = ++this.next; this.timers.set(id, { fn, ms }); return id as unknown as ReturnType<typeof setTimeout>; },
    clear: id => { this.timers.delete(id as unknown as number); } };
  fire(ms: number) { const found = [...this.timers].find(([, t]) => t.ms === ms); assert.ok(found, `Missing ${ms} timer`); this.timers.delete(found[0]); found[1].fn(); }
  count(ms: number) { return [...this.timers.values()].filter(t => t.ms === ms).length; }
}
class FakeChild extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); writes: Wire[] = []; kills: string[] = [];
  binding?: unknown;
  stdio = [null, null, null, new Writable({ write: (chunk, _encoding, done) => {
    const frame = JSON.parse(chunk.toString());
    if (frame.schema === 1) this.binding = frame.model;
    done();
  } })];
  respond?: (wire: Wire) => void;
  stdin = new Writable({ write: (chunk, _e, cb) => { for (const line of chunk.toString().split("\n").filter(Boolean)) { const w = JSON.parse(line) as Wire; this.writes.push(w); this.respond?.(w); } cb(); } });
  kill(signal: string) { this.kills.push(signal); queueMicrotask(() => this.emit("exit", 0, null)); return true; }
  send(wire: Wire, result: Record<string, unknown>) { this.stdout.write(JSON.stringify({
    ...(["chat", "count_tokens"].includes(wire.op) ? { modelReceipt: fixtureModel.modelFingerprint } : {}),
    ...result, protocol: 1, id: wire.id, op: wire.op }) + "\n"); }
  progress(wire: Wire, n: number) { this.stdout.write(JSON.stringify({ kind: "progress", generationTokens: n, protocol: 1, id: wire.id, op: "chat" }) + "\n"); }
  asChild() { return this as unknown as ChildProcessWithoutNullStreams; }
}
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise<void>(r => setImmediate(r)); };
const load = { ...fixtureLoadIdentity, ok: true, loaded: true, loadSeconds: 0, reasoningAvailable: true, visionAvailable: true, imageAvailable: true };
const answer = (w: Wire, text: string) => ({ ok: true, text, model: fixtureModel.model, runtime: "mlx-lm", mode: w.mode, thinkingHidden: false, completionReason: "eos" });
const cancelled = { ok: false, cancelled: true, error: "Generation cancelled", completionReason: "cancelled" };
const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

function setup(concurrency = 4, ackCancels = true) {
  const clock = new TestClock(), children: FakeChild[] = [];
  const runtime = createAIRuntime({ approvedModel: fixtureModel, canAcceptOptionalWork: () => true, sampleOptionalPolicy: async () => ({ heavyWorkAllowed: true, reason: "synthetic allow" }), exists: () => true, clock: clock.clock, personalConcurrency: () => concurrency,
    spawn: (() => { const c = new FakeChild(); children.push(c); return c.asChild(); }) as unknown as typeof spawn });
  const auto = (c: FakeChild) => { c.respond = w => { if (w.op === "load") queueMicrotask(() => c.send(w, load)); else if (w.op === "count_tokens") queueMicrotask(() => c.send(w, { ok: true, promptTokens: 3, contextWindowTokens: WINDOW })); else if (w.op === "cancel" && ackCancels) queueMicrotask(() => c.send(w, { ok: true, cancelled: true, targetId: w.targetId })); }; };
  const model = runtime.getAIRuntimeStatus().model;
  const ask = (content: string, signal = new AbortController().signal, phases?: (boolean | "waiting")[]) =>
    runtime.chatPersonalAIRuntime([{ role: "user", content }], model, signal, () => {}, phases ? v => phases.push(v) : undefined);
  const chatFor = (c: FakeChild, content: string) => c.writes.find(w => w.op === "chat" && (w.messages as { content: string }[])[0].content === content)!;
  return { runtime, clock, children, auto, ask, chatFor };
}
async function warm(f: ReturnType<typeof setup>) {
  const loading = f.runtime.loadAIRuntime(); await flush(); const c = f.children[0]; f.auto(c); c.send(c.writes[0], load); await loading; assert.deepEqual(c.binding, fixtureModel); return c;
}

test("D-1: after a Stop, cancel acks and other accounts' token counts do not count as progress: a stuck engine is retired at the stall limit", async () => {
  const f = setup(), c = await warm(f), stop = new AbortController();
  const a = f.ask("A", stop.signal), b = f.ask("B"); await flush();
  const stopped = assert.rejects(a), other = assert.rejects(b, code("PERSONAL_RUNTIME_RESTARTED"));
  stop.abort(); await flush();
  assert.equal(c.writes.at(-1)!.op, "cancel"); // acknowledged at once by the dispatcher thread (auto)
  const checks = L.stallMs / L.batchCancelGraceMs, joiners: Promise<unknown>[] = [];
  for (let i = 1; i < checks; i++) {
    // Other phones keep joining: their count_tokens replies come from the dispatcher, not the stuck engine.
    const late = f.ask(`C${i}`); joiners.push(late.catch(() => undefined)); await flush();
    f.clock.fire(L.batchCancelGraceMs); await flush();
    assert.deepEqual(c.kills, [], `not yet after check ${i}`);
  }
  f.clock.fire(L.batchCancelGraceMs); await flush();
  assert.deepEqual(c.kills, ["SIGTERM"], "60 s without one engine frame: retired, however many dispatcher replies came");
  await stopped; await other; await Promise.all(joiners);
  await f.runtime.stopAIRuntime(0);
});

test("D-1: a progress frame for ANY member (also one not in this channel's pending map) still proves the engine steps", async () => {
  const f = setup(), c = await warm(f), stop = new AbortController();
  const a = f.ask("A", stop.signal), b = f.ask("B"); await flush();
  const stopped = assert.rejects(a);
  stop.abort(); await flush();
  for (let i = 1; i <= 12; i++) { c.progress({ ...f.chatFor(c, "B"), id: `${f.chatFor(c, "B").id}x` }, i); await flush(); f.clock.fire(L.batchCancelGraceMs); await flush(); }
  assert.deepEqual(c.kills, [], "engine steps keep coming: busy, not stuck");
  c.send(f.chatFor(c, "A"), cancelled); await stopped;
  c.send(f.chatFor(c, "B"), answer(f.chatFor(c, "B"), "b")); assert.equal((await b).text, "b");
  assert.deepEqual(c.kills, []); await f.runtime.stopAIRuntime(0);
});

test("D-1: a batched reply's end, sent by the engine, also counts as progress (other replies finishing every 10 s keep a Stop from restarting the worker)", async () => {
  const f = setup(), c = await warm(f), stop = new AbortController();
  const a = f.ask("A", stop.signal), others = ["B1", "B2", "B3", "B4", "B5", "B6", "B7"].map(n => f.ask(n)); await flush();
  const stopped = assert.rejects(a);
  stop.abort(); await flush();
  for (const [i, name] of ["B1", "B2", "B3", "B4", "B5", "B6", "B7"].entries()) {
    c.send(f.chatFor(c, name), answer(f.chatFor(c, name), name)); assert.equal((await others[i]).text, name); await flush();
    f.clock.fire(L.batchCancelGraceMs); await flush();
  }
  assert.deepEqual(c.kills, [], "70 s of replies ending one by one: the engine is stepping, no restart");
  c.send(f.chatFor(c, "A"), cancelled); await stopped;
  assert.deepEqual(c.kills, []); await f.runtime.stopAIRuntime(0);
});

test("D-2: an unanswered cancel for one batched reply never retires the shared worker on a 30 s timer; the other reply finishes and a late ack is harmless", async () => {
  const f = setup(4, false), c = await warm(f), stop = new AbortController();
  const a = f.ask("A", stop.signal), b = f.ask("B"); await flush();
  const stopped = assert.rejects(a, (e: unknown) => (e as { cancelled?: boolean }).cancelled === true);
  stop.abort(); await flush();
  const cancel = c.writes.at(-1)!; assert.equal(cancel.op, "cancel"); assert.equal(cancel.targetId, f.chatFor(c, "A").id);
  assert.equal(f.clock.count(CANCEL_ACK_MS), 0, "no 30 s cancel-ack timer for a batched reply");
  assert.equal(f.clock.count(L.batchBackstopMs), 3, "the ack is bounded by the reply's own dispatch backstop (A, B and the cancel)");
  for (let i = 1; i <= 6; i++) { c.progress(f.chatFor(c, "B"), i); await flush(); f.clock.fire(L.batchCancelGraceMs); await flush(); }
  assert.deepEqual(c.kills, [], "60 s with the cancel unacknowledged but the engine stepping: no restart");
  c.send(f.chatFor(c, "A"), cancelled); await stopped;
  c.send(cancel, { ok: true, cancelled: true, targetId: cancel.targetId }); await flush(); // the late ack
  c.send(f.chatFor(c, "B"), answer(f.chatFor(c, "B"), "b")); assert.equal((await b).text, "b");
  assert.deepEqual(c.kills, [], "the late ack is still correlated: no protocol fault, no restart");
  assert.equal(f.clock.timers.size, 0, "nothing left armed (the ack's backstop is cleared by the ack)");
  const next = f.ask("C"); await flush(); c.send(f.chatFor(c, "C"), answer(f.chatFor(c, "C"), "c"));
  assert.equal((await next).text, "c"); assert.equal(f.children.length, 1); await f.runtime.stopAIRuntime(0);
});

test("D-2: the exclusive path (concurrency 1) keeps its 30 s cancel-ack timer and 1 s Stop grace unchanged", async () => {
  const f = setup(1, false), c = await warm(f), stop = new AbortController();
  const a = f.ask("A", stop.signal); await flush();
  const stopped = assert.rejects(a);
  stop.abort(); await flush();
  assert.equal(c.writes.at(-1)!.op, "cancel");
  assert.equal(f.clock.count(CANCEL_ACK_MS), 1); assert.equal(f.clock.count(L.cancelGraceMs), 1);
  c.send(f.chatFor(c, "A"), cancelled); await stopped;
  await f.runtime.stopAIRuntime(0);
});

test("D-3 batch lane: a reply still waiting behind exclusive work ends PERSONAL_TIMED_OUT at the HTTP deadline and never joins; an admitted reply has no wait bound", async () => {
  const f = setup(), c = await warm(f);
  const a = f.ask("A"); await flush();
  assert.equal(f.clock.count(L.httpMs), 0, "an admitted reply carries no wait bound (only its ceiling and stall limit)");
  const coding = f.runtime.chatAIRuntime([{ role: "user", content: "CODING" }], 64, "coding"); await flush();
  const phases: (boolean | "waiting")[] = [];
  const b = f.ask("B", undefined, phases); await flush();
  assert.deepEqual(phases, ["waiting"]);
  assert.equal(f.clock.count(L.httpMs), 1, "B's wait is bounded");
  const timedOut = assert.rejects(b, code("PERSONAL_TIMED_OUT"));
  f.clock.fire(L.httpMs); await timedOut; await flush();
  assert.deepEqual(phases, ["waiting", false]);
  c.send(f.chatFor(c, "A"), answer(f.chatFor(c, "A"), "a")); await a; await flush();
  const codingWire = c.writes.find(w => w.mode === "coding")!; c.send(codingWire, { ...answer(codingWire, "{}"), mode: "coding" }); await coding; await flush();
  assert.equal(c.writes.filter(w => (w.messages as { content: string }[] | undefined)?.[0]?.content === "B").length, 0, "B never counted or generated");
  assert.equal(f.clock.count(L.httpMs), 0); assert.deepEqual(c.kills, []);
  await f.runtime.stopAIRuntime(0);
});

test("D-3 batch lane: a Stop while waiting clears the wait bound (no timer left behind)", async () => {
  const f = setup(), c = await warm(f);
  const a = f.ask("A"); await flush();
  const coding = f.runtime.chatAIRuntime([{ role: "user", content: "CODING" }], 64, "coding"); await flush();
  const stop = new AbortController(), b = f.ask("B", stop.signal), refused = assert.rejects(b); await flush();
  assert.equal(f.clock.count(L.httpMs), 1);
  stop.abort(); await refused; assert.equal(f.clock.count(L.httpMs), 0);
  c.send(f.chatFor(c, "A"), answer(f.chatFor(c, "A"), "a")); await a; await flush();
  const codingWire = c.writes.find(w => w.mode === "coding")!; c.send(codingWire, { ...answer(codingWire, "{}"), mode: "coding" }); await coding;
  await f.runtime.stopAIRuntime(0);
});

test("D-3 exclusive path (concurrency 1): a reply queued behind Mac work ends PERSONAL_TIMED_OUT at the HTTP deadline and never dispatches; once admitted it has no wait bound", async () => {
  const f = setup(1), c = await warm(f);
  const coding = f.runtime.chatAIRuntime([{ role: "user", content: "CODING" }], 64, "coding"); await flush();
  const a = f.ask("A"); await flush();
  assert.equal(f.clock.count(L.httpMs), 1, "A's wait in the queue is bounded");
  const timedOut = assert.rejects(a, code("PERSONAL_TIMED_OUT"));
  f.clock.fire(L.httpMs); await timedOut;
  const codingWire = c.writes.find(w => w.mode === "coding")!; c.send(codingWire, { ...answer(codingWire, "{}"), mode: "coding" }); await coding; await flush();
  assert.equal(c.writes.filter(w => (w.messages as { content: string }[] | undefined)?.[0]?.content === "A").length, 0, "A never counted or generated");
  const b = f.ask("B"); await flush();
  assert.ok(f.chatFor(c, "B"), "B is admitted and dispatched");
  assert.equal(f.clock.count(L.httpMs), 0, "admission cleared B's wait bound");
  c.send(f.chatFor(c, "B"), answer(f.chatFor(c, "B"), "b")); assert.equal((await b).text, "b");
  assert.equal(f.clock.timers.size, 0, "nothing left armed"); await f.runtime.stopAIRuntime(0);
});
