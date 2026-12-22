// parallel-gen-1: the Node runtime's batch lane for phone replies, with a fake worker child and a manual clock.
// No model, no MLX, no network. Covers: the config gate (default concurrency 1 = exclusive path), two replies in one
// batch, per-reply Stop, stall (60 s) and ceiling (600 s) limits, crash recovery (PERSONAL_RUNTIME_RESTARTED, fresh
// worker on the same downloaded model) and exclusivity with Coding/Reasoning/Vision/Imagine/Mac work.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { PERSONAL_REPLY_LIMITS as L, type PersonalPhase } from "../shared/contracts/personalReply.js";
import { fixtureLoadIdentity, fixtureModel } from "./mlxBoundModel.fixture.js";
import { createAIRuntime } from "./mlxRuntime.js";
import { configurePersonalReplyConcurrency, observeParallelReplyMemory, parallelReplyLimit, effectiveReplyMode, replyQueueEnabled, personalReplyConcurrency, PARALLEL_REPLY_MEMORY } from "./parallelReplies.js";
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

function setup(concurrency: number | 'configured' = 4) {
  const clock = new TestClock(), children: FakeChild[] = [];
  const runtime = createAIRuntime({ approvedModel: fixtureModel, fixtureOptionalModels: { vision: "synthetic-vision", image: "synthetic" },
    canAcceptOptionalWork: () => true, sampleOptionalPolicy: async () => ({ heavyWorkAllowed: true, reason: "synthetic allow" }), exists: () => true, clock: clock.clock,
    ...(typeof concurrency === 'number' ? {personalConcurrency: () => concurrency} : {}),
    spawn: ((_python: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => { const c = new FakeChild(); c.env = options.env; children.push(c); return c.asChild(); }) as unknown as typeof spawn });
  // A worker that answers load and token counts at once; chats wait for the test.
  const auto = (c: FakeChild) => { c.respond = w => { if (w.op === "load") queueMicrotask(() => c.send(w, load)); else if (w.op === "count_tokens") queueMicrotask(() => c.send(w, { ok: true, promptTokens: 3, contextWindowTokens: WINDOW })); else if (w.op === "cancel") queueMicrotask(() => c.send(w, { ok: true, cancelled: true, targetId: w.targetId })); }; };
  const model = runtime.getAIRuntimeStatus().model;
  const ask = (content: string, signal = new AbortController().signal, phases?: (boolean | "waiting")[]) =>
    runtime.chatPersonalAIRuntime([{ role: "user", content }], model, signal, () => {}, phases ? v => phases.push(v) : undefined);
  const chats = (c: FakeChild) => c.writes.filter(w => w.op === "chat");
  const chatFor = (c: FakeChild, content: string) => chats(c).find(w => (w.messages as { content: string }[])[0].content === content)!;
  return { runtime, clock, children, auto, ask, chats, chatFor, model };
}
async function warm(f: ReturnType<typeof setup>) {
  const loading = f.runtime.loadAIRuntime(); await flush(); const c = f.children[0]; f.auto(c); c.send(c.writes[0], load); await loading; return c;
}
const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

test("auto mode defaults to memory-based capacity and explicit serial/off preserve the exclusive limit", () => {
  assert.equal(process.env.ZEROOS_PARALLEL_REPLIES, undefined, "the test process has no environment override");
  assert.equal(effectiveReplyMode(),'auto');
  assert.equal(replyQueueEnabled(),true);
  assert.equal(personalReplyConcurrency(),1,'unknown RAM retains one resident slot');
  const GiB = 1024 ** 3;
  assert.equal(parallelReplyLimit(undefined, 200 * GiB), 32);
  assert.equal(parallelReplyLimit("serial", 200 * GiB), 1);
  assert.equal(parallelReplyLimit("off", 200 * GiB), 1);
  assert.equal(parallelReplyLimit("auto", 13.2 * GiB), 20);
  assert.equal(parallelReplyLimit(" AUTO ", 1.3 * GiB), 2);
  assert.equal(parallelReplyLimit("auto", 0.5 * GiB), 1, "never below 1");
  assert.equal(parallelReplyLimit("auto", 240 * GiB), PARALLEL_REPLY_MEMORY.ceiling);
  assert.equal(parallelReplyLimit("auto", Number.NaN), 1);
  observeParallelReplyMemory(4,6,false);
  assert.equal(personalReplyConcurrency(),1,'memory pressure permits one resident reply, no parallel allocation');
  observeParallelReplyMemory(9.25,6,true);
  assert.equal(personalReplyConcurrency(),5,'the available margin is refreshed by RAM Police');
  assert.equal(configurePersonalReplyConcurrency('1', 200 * GiB), 1);
  assert.equal(effectiveReplyMode(),'serial');
  assert.equal(replyQueueEnabled(),true);
  assert.equal(configurePersonalReplyConcurrency('0', 200 * GiB), 1);
  assert.equal(effectiveReplyMode(),'off');
  assert.equal(replyQueueEnabled(),false);
  assert.equal(personalReplyConcurrency(), 1);
});

test("concurrency 1 keeps the exclusive path: no batch wire, replies one at a time", async () => {
  const f = setup(1), c = await warm(f);
  const a = f.ask("A"), b = f.ask("B"); await flush();
  assert.equal(f.chats(c).length, 1, "the second reply waits for the first");
  assert.equal(f.chats(c)[0].batch, undefined, "exclusive wire (stream_generate path)");
  c.send(f.chatFor(c, "A"), answer(f.chatFor(c, "A"), "a")); assert.equal((await a).text, "a"); await flush();
  c.send(f.chatFor(c, "B"), answer(f.chatFor(c, "B"), "b")); assert.equal((await b).text, "b");
  await f.runtime.stopAIRuntime(0);
});

test("two accounts' replies run in one batch at once and each gets its own answer", async () => {
  const f = setup(), c = await warm(f);
  const a = f.ask("A"), b = f.ask("B"); await flush();
  assert.equal(f.chats(c).length, 2, "both replies were dispatched before either finished");
  for (const w of f.chats(c)) assert.deepEqual({ batch: w.batch, progressFrames: w.progressFrames, maxTokens: w.maxTokens, temperature: w.temperature, requireContextAdmission: w.requireContextAdmission },
    { batch: true, progressFrames: true, maxTokens: L.maxTokens, temperature: 0.7, requireContextAdmission: true });
  assert.equal(f.runtime.getAIRuntimeStatus().activeMode, "chat");
  c.send(f.chatFor(c, "B"), answer(f.chatFor(c, "B"), "answer B")); assert.equal((await b).text, "answer B");
  c.send(f.chatFor(c, "A"), answer(f.chatFor(c, "A"), "answer A")); assert.equal((await a).text, "answer A");
  assert.equal(f.runtime.getAIRuntimeStatus().activeMode, undefined, "an empty batch clears the active mode");
  assert.deepEqual(c.kills, []); await f.runtime.stopAIRuntime(0);
});

test("Stop cancels only that reply (its uid), the other reply and the worker keep running", async () => {
  const f = setup(), c = await warm(f), stop = new AbortController();
  const a = f.ask("A", stop.signal), b = f.ask("B"); await flush();
  const rejected = assert.rejects(a, (e: unknown) => (e as { cancelled?: boolean }).cancelled === true);
  stop.abort(); await flush();
  const cancel = c.writes.find(w => w.op === "cancel")!;
  assert.equal(cancel.targetId, f.chatFor(c, "A").id, "the cancel names only the stopped reply");
  assert.equal(f.clock.count(L.batchCancelGraceMs), 1, "the last-resort grace is armed while the worker confirms");
  c.send(f.chatFor(c, "A"), { ok: false, cancelled: true, error: "Generation cancelled", completionReason: "cancelled" }); await rejected;
  assert.equal(f.clock.count(L.batchCancelGraceMs), 0, "a confirmed Stop clears the grace");
  c.send(f.chatFor(c, "B"), answer(f.chatFor(c, "B"), "b")); assert.equal((await b).text, "b");
  assert.deepEqual(c.kills, [], "no worker restart"); assert.equal(f.children.length, 1); await f.runtime.stopAIRuntime(0);
});

test("stall: no new token for 60 s fails only that reply PERSONAL_STALLED; progress frames keep a reply alive", async () => {
  const f = setup(), c = await warm(f);
  const a = f.ask("A"), b = f.ask("B"); await flush();
  const failed = assert.rejects(a, code("PERSONAL_STALLED"));
  assert.equal(f.clock.count(L.stallMs), 2, "each reply has its own stall timer");
  const before = [...f.clock.timers.keys()];
  c.stdout.write(JSON.stringify({ kind: "progress", generationTokens: 5, protocol: 1, id: f.chatFor(c, "B").id, op: "chat" }) + "\n"); await flush();
  assert.equal(f.clock.count(L.stallMs), 2); assert.notDeepEqual([...f.clock.timers.keys()], before, "B's stall timer was re-armed by its progress frame");
  f.clock.fire(L.stallMs); await flush(); // A's timer is the older one
  const cancel = c.writes.find(w => w.op === "cancel")!; assert.equal(cancel.targetId, f.chatFor(c, "A").id);
  c.send(f.chatFor(c, "A"), { ok: false, cancelled: true, error: "Generation cancelled", completionReason: "cancelled" }); await failed;
  c.send(f.chatFor(c, "B"), answer(f.chatFor(c, "B"), "b")); assert.equal((await b).text, "b");
  assert.deepEqual(c.kills, []); await f.runtime.stopAIRuntime(0);
});

test("ceiling: 600 s after admission the reply fails PERSONAL_TIMED_OUT even while tokens keep coming", async () => {
  const f = setup(), c = await warm(f);
  const a = f.ask("A"); await flush();
  const failed = assert.rejects(a, code("PERSONAL_TIMED_OUT"));
  assert.equal(f.clock.count(L.ceilingMs), 1);
  f.clock.fire(L.ceilingMs); await flush();
  assert.equal(c.writes.at(-1)!.op, "cancel");
  c.send(f.chatFor(c, "A"), { ok: false, cancelled: true, error: "Generation cancelled", completionReason: "cancelled" }); await failed;
  await f.runtime.stopAIRuntime(0);
});

test("crash: every running reply fails PERSONAL_RUNTIME_RESTARTED; the next reply starts a fresh worker on the same model, offline", async () => {
  const f = setup(), c = await warm(f);
  const a = f.ask("A"), b = f.ask("B"); await flush();
  const failedA = assert.rejects(a, code("PERSONAL_RUNTIME_RESTARTED")), failedB = assert.rejects(b, code("PERSONAL_RUNTIME_RESTARTED"));
  c.exit(); await failedA; await failedB;
  const next = f.ask("C"); await flush();
  assert.equal(f.children.length, 2, "a new worker was started");
  const fresh = f.children[1]; f.auto(fresh);
  assert.equal(fresh.env?.HF_HUB_OFFLINE, "1", "R22: offline, the already-downloaded model");
  assert.equal(fresh.env?.ZEROOS_MAIN_MODEL, undefined);
  assert.deepEqual(c.binding, fixtureModel);
  assert.deepEqual(fresh.binding, c.binding);
  assert.equal(fresh.writes[0].op, "load"); fresh.send(fresh.writes[0], load); await flush();
  fresh.send(f.chatFor(fresh, "C"), answer(f.chatFor(fresh, "C"), "c")); assert.equal((await next).text, "c");
  await f.runtime.stopAIRuntime(0);
});

// S-2 (audit a724eb6): one account's Stop must not restart the shared worker while it is merely busy (a long prompt
// chunk delays the removal); only a worker that sends nothing for the stall limit is retired.
const progress = (c: FakeChild, w: Wire, n: number) => c.stdout.write(JSON.stringify({ kind: "progress", generationTokens: n, protocol: 1, id: w.id, op: "chat" }) + "\n");
test("S-2: a Stop the busy worker has not yet applied never restarts it, however long it takes; the other reply keeps going", async () => {
  const f = setup(), c = await warm(f), stop = new AbortController();
  const a = f.ask("A", stop.signal), b = f.ask("B"); await flush();
  const stopped = assert.rejects(a);
  stop.abort(); await flush(); assert.equal(c.writes.at(-1)!.op, "cancel");
  for (let i = 1; i <= 12; i++) { progress(c, f.chatFor(c, "B"), i); await flush(); f.clock.fire(L.batchCancelGraceMs); await flush(); }
  assert.deepEqual(c.kills, [], "two minutes of a busy worker: no restart");
  c.send(f.chatFor(c, "A"), { ok: false, cancelled: true, error: "Generation cancelled", completionReason: "cancelled" }); await stopped;
  assert.equal(f.clock.count(L.batchCancelGraceMs), 0, "the settled Stop clears its check");
  c.send(f.chatFor(c, "B"), answer(f.chatFor(c, "B"), "b")); assert.equal((await b).text, "b");
  assert.deepEqual(c.kills, []); assert.equal(f.children.length, 1); await f.runtime.stopAIRuntime(0);
});
test("S-2: a worker that sends nothing for the stall limit after a Stop is stuck: it is retired and the other reply fails RESTARTED", async () => {
  const f = setup(), c = await warm(f), stop = new AbortController();
  const a = f.ask("A", stop.signal), b = f.ask("B"); await flush();
  const stopped = assert.rejects(a), other = assert.rejects(b, code("PERSONAL_RUNTIME_RESTARTED"));
  stop.abort(); await flush(); // the cancel acknowledgement is the worker's last frame (D-1: not engine progress)
  const quietChecks = L.stallMs / L.batchCancelGraceMs;
  for (let i = 0; i < quietChecks - 1; i++) { f.clock.fire(L.batchCancelGraceMs); await flush(); assert.deepEqual(c.kills, [], `not yet after check ${i + 1}`); }
  f.clock.fire(L.batchCancelGraceMs); await flush();
  assert.deepEqual(c.kills, ["SIGTERM"], "60 s with no frame from the worker: retired"); await stopped; await other;
  await f.runtime.stopAIRuntime(0);
});

test("exclusive work (Coding on the Mac) waits for the batch to drain; replies arriving meanwhile wait and their wait does not count", async () => {
  const f = setup(), c = await warm(f);
  const a = f.ask("A"); await flush();
  const coding = f.runtime.chatAIRuntime([{ role: "user", content: "CODING" }], 64, "coding"); await flush();
  assert.equal(c.writes.filter(w => w.mode === "coding").length, 0, "Coding does not start beside the batch");
  const phases: (boolean | "waiting")[] = [];
  const timersBefore = f.clock.count(L.ceilingMs);
  const b = f.ask("B", undefined, phases); await flush();
  assert.deepEqual(phases, ["waiting"], "a reply behind exclusive work reports phase 'waiting'");
  assert.equal(f.chats(c).filter(w => w.batch).length, 1, "B has not joined the batch");
  assert.equal(f.clock.count(L.ceilingMs), timersBefore, "B's ceiling has not started while it waits");
  c.send(f.chatFor(c, "A"), answer(f.chatFor(c, "A"), "a")); await a; await flush();
  const codingWire = c.writes.find(w => w.mode === "coding")!; assert.ok(codingWire, "Coding runs once the batch is empty");
  assert.equal(codingWire.batch, undefined);
  assert.equal(f.chats(c).filter(w => w.batch).length, 1, "B still waits while Coding runs (no overlap)");
  c.send(codingWire, { ...answer(codingWire, "{}"), mode: "coding" }); await coding; await flush();
  assert.deepEqual(phases, ["waiting", false]);
  assert.equal(f.chats(c).filter(w => w.batch).length, 2, "B joins after Coding");
  c.send(f.chatFor(c, "B"), answer(f.chatFor(c, "B"), "b")); assert.equal((await b).text, "b");
  await f.runtime.stopAIRuntime(0);
});

test("Overview reply figures: a parallel reply replaces the last measured Coding reply's speed and peak instead of inheriting them", async () => {
  const f = setup(), c = await warm(f);
  assert.deepEqual([f.runtime.getAIRuntimeStatus().lastReplyAt, f.runtime.getAIRuntimeStatus().lastGenerationTps], [undefined, undefined], "nothing before the first reply");
  const coding = f.runtime.chatAIRuntime([{ role: "user", content: "CODING" }], 64, "coding"); await flush();
  const codingWire = c.writes.find(w => w.mode === "coding")!;
  const before = Date.now();
  c.send(codingWire, { ...answer(codingWire, "{}"), mode: "coding", generationTps: 31.5, peakMemoryGb: 7.25 }); await coding;
  const measured = f.runtime.getAIRuntimeStatus();
  assert.deepEqual([measured.lastGenerationTps, measured.lastInferencePeakGb], [31.5, 7.25]);
  assert.ok(measured.lastReplyAt! >= before && measured.lastReplyAt! <= Date.now(), "the finish time of that reply");
  const a = f.ask("A"), b = f.ask("B"); await flush();
  assert.equal(f.chats(c).filter(w => w.batch).length, 2, "two parallel replies");
  assert.equal(f.runtime.getAIRuntimeStatus().lastGenerationTps, 31.5, "a running reply does not change the last completed one");
  c.send(f.chatFor(c, "A"), answer(f.chatFor(c, "A"), "a")); await a;
  const parallel = f.runtime.getAIRuntimeStatus();
  assert.equal("lastGenerationTps" in parallel, false, "a parallel reply reports no speed and never carries the older one");
  assert.equal("lastInferencePeakGb" in parallel, false, "nor the older peak");
  assert.ok(parallel.lastReplyAt! >= measured.lastReplyAt!, "the parallel reply is now the last completed reply");
  c.send(f.chatFor(c, "B"), { ...answer(f.chatFor(c, "B"), "b"), generationTps: 0 }); await b;
  assert.equal("lastGenerationTps" in f.runtime.getAIRuntimeStatus(), false, "zero is not a measured speed");
  await f.runtime.stopAIRuntime(0);
});

test("a reply stopped while it waits behind exclusive work (an Imagine model load) never joins the batch", async () => {
  const f = setup(), c = await warm(f);
  c.respond = w => { if (w.op === "load") queueMicrotask(() => c.send(w, load)); };
  const image = f.runtime.loadCapability("image"); await flush();
  const stop = new AbortController(); const b = f.ask("B", stop.signal); const refused = assert.rejects(b); await flush();
  stop.abort(); await refused;
  const pending = c.writes.find(w => w.op === "load_capability")!; c.send(pending, { ok: true, capability: "image", loaded: true, model: "synthetic" }); await image; await flush();
  assert.equal(c.writes.filter(w => w.op === "count_tokens" || w.op === "chat").length, 0);
  await f.runtime.stopAIRuntime(0);
});

test("a cold model is loaded once for every reply that finds it cold (R22: same model, no download)", async () => {
  const f = setup(); const a = f.ask("A"), b = f.ask("B"); await flush();
  const c = f.children[0]; assert.equal(f.children.length, 1);
  assert.deepEqual(c.writes.map(w => w.op), ["load"], "one load for both replies");
  f.auto(c); c.send(c.writes[0], load); await flush();
  assert.equal(f.chats(c).length, 2);
  for (const content of ["A", "B"]) c.send(f.chatFor(c, content), answer(f.chatFor(c, content), content.toLowerCase()));
  assert.deepEqual([(await a).text, (await b).text], ["a", "b"]); await f.runtime.stopAIRuntime(0);
});

test("concurrency 1 (exclusive path) uses the same limits: stall fails PERSONAL_STALLED, a crash fails PERSONAL_RUNTIME_RESTARTED", async () => {
  const f = setup(1), c = await warm(f);
  const a = f.ask("A"); await flush();
  assert.equal(f.chats(c)[0].progressFrames, true);
  const stalled = assert.rejects(a, code("PERSONAL_STALLED"));
  f.clock.fire(L.stallMs); await flush();
  c.send(f.chatFor(c, "A"), { ok: false, cancelled: true, error: "Generation cancelled", completionReason: "cancelled" }); await stalled;
  const b = f.ask("B"); await flush();
  const restarted = assert.rejects(b, code("PERSONAL_RUNTIME_RESTARTED"));
  c.exit(); await restarted;
  await f.runtime.stopAIRuntime(0);
});


const replyPreview = (worker:FakeChild,wire:Wire,fragment:string) => worker.stdout.write(JSON.stringify({
  kind:'progress',generationTokens:1,text:fragment,protocol:1,id:wire.id,op:'chat',
})+'\n');

test('three mixed real channels stream separately, and a fourth waits until capacity frees', async () => {
  const f=setup(3),worker=await warm(f);
  const previews = new Map<string,string>();
  const stop = new AbortController();
  const phases: Parameters<PersonalPhase>[]=[];
  const local = (name:string,signal:AbortSignal,phase:PersonalPhase=()=>{}) => f.runtime.chatAIRuntime(
    [{role:'user',content:name}],32,'chat',undefined,true,signal,p=>{previews.set(name,p.text);},undefined,undefined,undefined,{check:()=>{},phase});
  const nextSignal=()=>new AbortController().signal;
  const mac=local('Mac',nextSignal());
  const web=local('Web',stop.signal);
  const phone=f.runtime.chatPersonalAIRuntime([{role:'user',content:'Phone'}],f.model,nextSignal(),()=>{},undefined,p=>{previews.set('Phone',p.text);});
  const fourth=local('Queued',nextSignal(),(...phase)=>{phases.push(phase);});
  const stopped=assert.rejects(web, (err:unknown)=>(err as {cancelled?:boolean}).cancelled===true);
  try {
    await flush();
    assert.deepEqual(f.chats(worker).map(w=>(w.messages as {content:string}[])[0].content),['Mac','Web','Phone']);
    assert.deepEqual(phases,[['waiting','memory']]);
    assert.equal(new Set(f.chats(worker).map(w=>w.id)).size,3);
    for(const name of ['Phone','Mac','Web'])replyPreview(worker,f.chatFor(worker,name),`${name}-only`);
    await flush();
    assert.deepEqual(Object.fromEntries(previews),{Phone:'Phone-only',Mac:'Mac-only',Web:'Web-only'});
    stop.abort();await flush();
    const cancelled=worker.writes.find(w=>w.op==='cancel');
    assert.equal(cancelled?.targetId,f.chatFor(worker,'Web').id);
    assert.equal(f.chatFor(worker,'Queued'),undefined,'a Stop acknowledgement alone has not freed the slot');
    worker.send(f.chatFor(worker,'Web'),{ok:false,cancelled:true,error:'Generation cancelled',completionReason:'cancelled'});
    await stopped;await flush();
    assert.deepEqual(phases,[['waiting','memory'],[false,undefined]]);
    assert.ok(f.chatFor(worker,'Queued'));
    for(const name of ['Phone','Queued','Mac'])worker.send(f.chatFor(worker,name),answer(f.chatFor(worker,name),`${name} result`));
    assert.deepEqual((await Promise.all([mac,phone,fourth])).map(r=>r.text),['Mac result','Phone result','Queued result']);
    assert.deepEqual(worker.kills,[]);
  } finally { await f.runtime.stopAIRuntime(0); }
});

test('a waiting reply times out before dispatch and does not touch the active replies', async () => {
  const f=setup(2),worker=await warm(f);
  const a=f.ask('A'),b=f.ask('B'),c=f.ask('C');
  const timedOut=assert.rejects(c,code('PERSONAL_TIMED_OUT'));
  try {
    await flush();
    f.clock.fire(L.httpMs);
    await timedOut;
    assert.equal(f.chatFor(worker,'C'),undefined);
    for(const name of ['A','B'])worker.send(f.chatFor(worker,name),answer(f.chatFor(worker,name),name));
    assert.deepEqual((await Promise.all([a,b])).map(r=>r.text),['A','B']);
  } finally { await f.runtime.stopAIRuntime(0); }
});

test('revoking a queued Mac reply source during token counting prevents its chat dispatch', async () => {
  const f=setup(2),worker=await warm(f);
  const respond=worker.respond;
  const phases:Parameters<PersonalPhase>[]=[];
  let sourceCurrent=true,checks=0,heldCount:Wire|undefined;
  worker.respond=wire=>{
    const message=(wire.messages as {content:string}[] | undefined)?.[0]?.content;
    if (message==='Queued Mac' && wire.op==='count_tokens') { heldCount=wire;return; }
    if (message==='Queued Mac' && wire.op==='chat') {
      queueMicrotask(()=>worker.send(wire,answer(wire,'Unexpected dispatch')));
      return;
    }
    respond?.(wire);
  };
  const first=f.ask('First'),other=f.ask('Other');
  const queued=f.runtime.chatAIRuntime([{role:'user',content:'Queued Mac'}],32,'chat',undefined,true,
    new AbortController().signal,()=>{},undefined,undefined,undefined,{
      check:()=>{},phase:(...phase)=>{phases.push(phase);},
      recheckSources:async()=>{checks++;if(!sourceCurrent)throw Error('Synthetic source revoked');},
    });
  const refused=assert.rejects(queued,{message:'Synthetic source revoked'});
  void refused.catch(()=>undefined);
  try {
    await flush();
    assert.deepEqual(phases,[['waiting','memory']]);
    assert.equal(heldCount,undefined);
    const firstWire=f.chatFor(worker,'First');
    worker.send(firstWire,answer(firstWire,'First answer'));
    await first;await flush();
    assert.ok(heldCount,'the queued turn reached the delayed count');
    assert.equal(checks,1);
    sourceCurrent=false;
    worker.send(heldCount,{ok:true,promptTokens:3,contextWindowTokens:WINDOW});
    await refused;
    assert.equal(checks,2);
    assert.equal(f.chatFor(worker,'Queued Mac'),undefined);
    const otherWire=f.chatFor(worker,'Other');
    worker.send(otherWire,answer(otherWire,'Other answer'));
    assert.equal((await other).text,'Other answer');
    assert.deepEqual(worker.kills,[]);
  } finally {
    const settled=Promise.allSettled([first,other,queued]);
    await f.runtime.stopAIRuntime(0);
    await settled;
  }
});


test('the Mac context count can finish while another reply streams on the same worker', async () => {
  const f=setup(3),worker=await warm(f);
  const first=f.ask('Phone starts first');
  const other=[{role:'user',content:'Mac counted second'}];
  try {
    await flush();
    assert.ok(f.chatFor(worker,'Phone starts first'));
    const counting=f.runtime.countPromptTokens(other,'chat');
    await flush();
    const counted=worker.writes.findIndex(w=>w.op==='count_tokens'&&(w.messages as {content:string}[])[0].content==='Mac counted second');
    assert.ok(counted>0,'ordinary context assembly must not wait for the first stream');
    assert.equal((await counting).promptTokens,3);
    const second=f.runtime.chatAIRuntime(other,32,'chat',undefined,true,new AbortController().signal,()=>{},undefined,
      undefined,undefined,{check:()=>{},phase:()=>{}});
    await flush();
    assert.equal(f.chatFor(worker,'Mac counted second')?.batch,true);
    for (const label of ['Phone starts first','Mac counted second'])worker.send(f.chatFor(worker,label),answer(f.chatFor(worker,label),label));
    assert.deepEqual((await Promise.all([first,second])).map(r=>r.text),['Phone starts first','Mac counted second']);
  } finally {await f.runtime.stopAIRuntime(0);}
});


test('One at a time queues the next reply with visible status and Off keeps the old worker wire', async () => {
  configurePersonalReplyConcurrency('serial');
  const f=setup('configured'),worker=await warm(f);
  const phases:(boolean|'waiting')[]=[];
  const a=f.ask('A'),b=f.ask('B',undefined,phases);
  try {
    await flush();
    assert.equal(f.chats(worker).length,1);
    assert.deepEqual(phases,['waiting']);
    worker.send(f.chatFor(worker,'A'),answer(f.chatFor(worker,'A'),'first'));
    assert.equal((await a).text,'first');await flush();
    worker.send(f.chatFor(worker,'B'),answer(f.chatFor(worker,'B'),'second'));
    assert.equal((await b).text,'second');assert.deepEqual(phases,['waiting',false]);
    configurePersonalReplyConcurrency('off');
    const c=f.ask('C');await flush();
    assert.equal(f.chatFor(worker,'C').batch,undefined);
    worker.send(f.chatFor(worker,'C'),answer(f.chatFor(worker,'C'),'third'));await c;
  } finally { configurePersonalReplyConcurrency(undefined);await f.runtime.stopAIRuntime(0); }
});
