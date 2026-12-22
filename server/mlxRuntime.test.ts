import test from "node:test";
import assert from "node:assert/strict";
import {PersonalRuntimeUnavailableError,PERSONAL_REPLY_LIMITS} from "../shared/contracts/personalReply.js";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createModelProvider } from "./modelProvider.js";
import { classifyRamPressure, evaluateRamAdmission } from "./ramPolice.js";
import { defaultRamLimits } from "../shared/contracts/runtimePreferences.js";
import { createAIRuntime } from "./mlxRuntime.js";
import { fixtureLoadIdentity, fixtureModel, fixtureRevision } from "./mlxBoundModel.fixture.js";
import { WorkerChannel, type Clock, type Payload } from "./mlxWorkerChannel.js";
// better-chats-1: Personal fixtures size the window from the reply cap (was a fixed 1024 for the old 256 cap).
const PERSONAL_WINDOW=PERSONAL_REPLY_LIMITS.maxTokens+768;

type Wire = Payload & { id: string; protocol: number };
class TestClock {
  next = 0;
  timers = new Map<number, { fn: () => void; ms: number }>();
  clock: Clock = {
    set: (fn, ms) => { const id = ++this.next; this.timers.set(id, { fn, ms }); return id as unknown as ReturnType<typeof setTimeout>; },
    clear: id => { this.timers.delete(id as unknown as number); },
  };
  fire(ms: number) { const found = [...this.timers].find(([, t]) => t.ms === ms); assert.ok(found, `Missing ${ms} timer`); this.timers.delete(found[0]); found[1].fn(); }
}
class FakeChild extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough();
  stdio=[null,null,null,new Writable({write(_chunk,_encoding,done){done();}})];
  writes: Wire[] = []; kills: string[] = []; exitCode: number | null = null;
  autoExit = true; writeFails = false;
  respond?: (wire: Wire) => void;
  stdin = new Writable({ write: (chunk, _encoding, callback) => {
    if (this.writeFails) { callback(new Error("synthetic write failure")); return; }
    const wire = JSON.parse(chunk.toString()) as Wire; this.writes.push(wire); this.respond?.(wire); callback();
  } });
  kill(signal: string) { this.kills.push(signal); if (this.autoExit) queueMicrotask(() => this.exit()); return true; }
  exit() { this.exitCode = 0; this.emit("exit", 0, "SIGTERM"); }
  reply(wire: Wire, result = success(wire)) { this.stdout.write(JSON.stringify({ ...(wire.op==='load'?fixtureLoadIdentity:{}),
      ...(wire.op==='health' && result.loaded===true?{modelPath:fixtureModel.modelPath,modelSnapshot:fixtureRevision}:{}),
      ...(['chat','count_tokens'].includes(wire.op)?{modelReceipt:fixtureModel.modelFingerprint}:{}), ...result, protocol: 1, id: wire.id, op: wire.op }) + "\n"); }
  asChild() { return this as unknown as ChildProcessWithoutNullStreams; }
}
function success(p: Payload): Record<string, unknown> {
  switch (p.op) {
    case "health": return { ok: true, device: "cpu", loaded: false, reasoningAvailable: true, visionAvailable: true, imageAvailable: true };
    case "load": return { ok: true, loaded: true, loadSeconds: 0, reasoningAvailable: true, visionAvailable: true, imageAvailable: true };
    case "count_tokens": return { ok: true, promptTokens: 0, contextWindowTokens: 0 };
    case "load_capability": case "unload_capability": return { ok: true, capability: p.capability, loaded: p.op === "load_capability", model: "synthetic" };
    case "cancel": return { ok: true, cancelled: true, targetId: p.targetId };
    default: return { ...(p.callerResponseFormat ? {callerResponseFormat:p.callerResponseFormat}:{}), ok: true, text: "synthetic", model: "synthetic", runtime: p.op === "image" ? "mflux" : p.op === "vision" ? "mlx-vlm" : "mlx-lm", mode: p.mode, thinkingHidden: p.mode === "reasoning", peakMemoryGb: 0, generationTps: 0, ...(p.op === "chat" ? { completionReason: "eos" } : {}), ...(p.op === "image" ? { imagePath: "/synthetic/image", seed: 0, width: 512, height: 512, steps: 1 } : {}) };
  }
}
const flush = async () => { await new Promise<void>(r => setImmediate(r)); };
function setup(admission: Pick<NonNullable<Parameters<typeof createAIRuntime>[0]>,
  'canAcceptOptionalWork' | 'sampleOptionalPolicy' | 'readImageIdleUnloadEnabled' | 'imageIdleNow'> = {}) {
  const clock = new TestClock(); const children: FakeChild[] = [];
  const runtime = createAIRuntime({ approvedModel:fixtureModel, fixtureOptionalModels:{vision:'synthetic-vision',image:'synthetic-image'}, personalConcurrency: () => 1, canAcceptOptionalWork: () => true, sampleOptionalPolicy: async () => ({ heavyWorkAllowed: true, reason: "synthetic allow" }), ...admission, exists: () => true, clock: clock.clock, spawn: (() => { const c = new FakeChild(); children.push(c); return c.asChild(); }) as unknown as typeof spawn });
  return { runtime, children, clock };
}
const messages = [{ role: "user", content: "synthetic question" }];

test("direct MLX worker starts inside network isolation with bytecode writes disabled", async () => {
  const child = new FakeChild();
  let command = "";
  let workerArgs: readonly string[] = [];
  const runtime = createAIRuntime({
    exists: () => true,
    spawn: ((executable: string, args: readonly string[]) => {
      command = executable;
      workerArgs = args;
      return child.asChild();
    }) as typeof spawn,
  });
  try {
    const starting = runtime.startAIRuntime();
    await flush();
    child.reply(child.writes[0]);
    await starting;
    const [policyFlag, policy, python, bytecodeFlag, worker, ...otherArgs] = workerArgs;
    assert.equal(command,"/usr/bin/sandbox-exec");
    assert.equal(policyFlag,"-p");
    assert.match(policy,/\(deny network\*\)/);
    assert.match(python,/\/runtime\/mlx\/bin\/python$/);
    assert.equal(bytecodeFlag, "-B");
    assert.match(worker, /[/]mlxRuntimeWorker\.py$/);
    assert.deepEqual(otherArgs, []);
  } finally {
    await runtime.stopAIRuntime(0);
  }
});

test('the normal local snapshot receipt is private and retires with the exact MLX worker', async () => {
  const { runtime, children } = setup();
  const revision = 'a'.repeat(40);
  const fingerprint = 'b'.repeat(64);
  const path = '/synthetic/models--fixture--coder/snapshots/' + revision;
  const loading = runtime.loadAIRuntime();
  await flush();
  children[0].reply(children[0].writes[0], {
    ...success({ op: 'load' }), codingSnapshot: { path, revision, fingerprint },
  });
  const loaded = await loading;
  assert.deepEqual(runtime.getCodingModelIdentity(), {
    model: loaded.model, modelPath: path, modelSnapshot: revision, modelFingerprint: fingerprint, workerEpoch: 0,
  });
  assert.equal(loaded.modelPath,path);
  assert.ok(!Object.hasOwn(runtime.getAIRuntimeStatus(), 'codingSnapshot'));
  await runtime.stopAIRuntime(0);
  assert.equal(runtime.getCodingModelIdentity(), undefined);
});

test('S02 worker abort targets the original wire ID and its late acknowledgement cannot cancel the next request', async () => {
  const child = new FakeChild(), clock = new TestClock();
  const channel = new WorkerChannel(child.asChild(), () => {}, clock.clock), controller = new AbortController();
  const first = channel.request({ op: 'chat', mode: 'reasoning' }, 1000, controller.signal);
  const checked = assert.rejects(first, /cancelled/); controller.abort();
  const [original, cancel] = child.writes;
  assert.equal(cancel.targetId, original.id);
  child.reply(original, { ok: false, error: 'cancelled', cancelled: true }); await checked;
  const next = channel.request({ op: 'chat', mode: 'chat' }, 1000), nextWire = child.writes.at(-1)!;
  child.reply(cancel); assert.equal(channel.active?.id, nextWire.id);
  controller.abort(); assert.equal(child.writes.length, 3);
  child.reply(nextWire); await next; assert.equal(clock.timers.size, 0); await channel.retire(new Error('fixture complete'));
});
test('B-02 reserves the exact UTF-8 worker envelope before token work and writes it only after dispatch', async () => {
  const child = new FakeChild(), channel = new WorkerChannel(child.asChild(), () => {});
  const payload = {op: 'chat', mode: 'chat', messages: [{role: 'user', content: 'é'}]};
  let measured = 0;
  const prepared = channel.prepare(payload, wire => { measured = Buffer.byteLength(wire, 'utf8'); assert.ok(wire.endsWith('\n')); });
  assert.equal(child.writes.length, 0);
  assert.ok(measured > Buffer.byteLength(JSON.stringify(payload), 'utf8'));
  const pending = prepared.dispatch(1000);
  assert.equal(child.writes.length, 1);
  child.reply(child.writes[0]); await pending;
  assert.throws(() => channel.prepare(payload, () => { throw new Error('envelope refused'); }), /envelope refused/);
  assert.equal(child.writes.length, 1);
  await channel.retire(new Error('fixture complete'));
});
test('B-02 runtime checks exact envelope and token window before chat dispatch', async () => {
  const {runtime, children} = setup();
  const started = runtime.startAIRuntime(); await flush();
  const c = children[0]; c.reply(c.writes[0]); await started;
  c.respond = wire => queueMicrotask(() => c.reply(wire, wire.op === 'count_tokens'
    ? {ok: true, promptTokens: 3, contextWindowTokens: 10}
    : success(wire)));
  let measured = 0;
  const inspect = (wire: string) => { measured = Buffer.byteLength(wire, 'utf8'); assert.match(wire, /"op":"chat"/); };
  await assert.rejects(runtime.chatAIRuntime(messages, 8, 'chat', undefined, false, undefined, undefined, inspect), /complete supported Health context/i);
  assert.equal(c.writes.filter(w => w.op === 'chat').length, 0);
  assert.ok(measured > 0);
  await runtime.chatAIRuntime(messages, 7, 'chat', undefined, false, undefined, undefined, inspect);
  assert.equal(c.writes.filter(w => w.op === 'chat').length, 1);
  await runtime.stopAIRuntime(0);
});
test('B-02 envelope refusal performs no worker request or model load', async () => {
  const {runtime,children}=setup();
  await assert.rejects(runtime.chatAIRuntime(messages,768,'chat',undefined,false,undefined,undefined,()=>{throw new Error('synthetic envelope refusal');}),/synthetic envelope refusal/);
  assert.equal(children.length,1);
  assert.equal(children[0].writes.length,0);
  await runtime.stopAIRuntime(0);
});
test('B-02 late source/deadline check refuses after token count and before chat dispatch', async () => {
  const {runtime,children}=setup();
  const started=runtime.startAIRuntime();await flush();const c=children[0];c.reply(c.writes[0]);await started;
  c.respond=wire=>queueMicrotask(()=>c.reply(wire,wire.op==='count_tokens'
    ? {ok:true,promptTokens:1,contextWindowTokens:1000}:success(wire)));
  await assert.rejects(runtime.chatAIRuntime(messages,10,'chat',undefined,false,undefined,undefined,()=>{},async()=>{throw new Error('synthetic source changed');}),/synthetic source changed/);
  assert.equal(c.writes.filter(w=>w.op==='count_tokens').length,1);
  assert.equal(c.writes.filter(w=>w.op==='chat').length,0);
  await runtime.stopAIRuntime(0);
});
test('S02 abort of a completed wire never emits a cancellation for following work', async () => {
  const child = new FakeChild(), channel = new WorkerChannel(child.asChild(), () => {}), controller = new AbortController();
  const first = channel.request({ op: 'chat', mode: 'chat' }, 1000, controller.signal);
  child.reply(child.writes[0]); await first;
  const next = channel.request({ op: 'chat', mode: 'chat' }, 1000); controller.abort();
  assert.equal(child.writes.length, 2); child.reply(child.writes[1]); await next; await channel.retire(new Error('fixture complete'));
});
for (const mode of ['chat', 'vision', 'image'] as const) test(`S02 cancelling queued ${mode} leaves unrelated active inference untouched`, async () => {
  const { runtime, c, provider } = await optionalSetup(), controller = new AbortController(), entered = barrier();
  let wire!: Wire;
  c.respond = value => { if (value.op === 'chat') { wire = value; entered.release(); } else queueMicrotask(() => c.reply(value)); };
  const first = provider.chat(messages); await entered.promise;
  const second = mode === 'chat' ? provider.chat(messages, 12, 'reasoning', undefined, false, controller.signal)
    : mode === 'vision' ? provider.vision(messages, [], 12, controller.signal)
    : provider.image('synthetic', '/synthetic/image', {}, controller.signal);
  const rejected = assert.rejects(second, /cancelled before execution/); controller.abort(new Error('cancelled before execution'));
  assert.deepEqual(c.writes.filter(w => w.op !== 'load').map(w => w.op), ['chat']); c.reply(wire); await first; await rejected;
  assert.deepEqual(c.writes.filter(w => w.op !== 'load').map(w => w.op), ['chat']); await runtime.stopAIRuntime(0);
});
for (const mode of ['vision', 'image'] as const) {
  test(`Stop during the ${mode} memory check skips the cold load and permits retry`, async () => {
    const entered = barrier(), resume = barrier(), controller = new AbortController();
    const { runtime, c, provider } = await optionalSetup({ sampleOptionalPolicy: async () => {
      entered.release();
      await resume.promise;
      return { heavyWorkAllowed: true, reason: 'allow' };
    } });
    try {
      const request = mode === 'vision' ? provider.vision(messages, [], 12, controller.signal)
        : provider.image('synthetic', '/synthetic/image', {}, controller.signal);
      const stopped = assert.rejects(request, /stopped before dispatch/);
      await entered.promise;
      controller.abort(new Error('stopped before dispatch'));
      resume.release();
      await stopped;
      assert.deepEqual(c.writes.map(w => w.op), []);
      await optionalRequest(provider, mode);
      assert.deepEqual(c.writes.map(w => w.op), ['load_capability', mode]);
    } finally {
      resume.release();
      await runtime.stopAIRuntime(0);
    }
  });
  test(`Stop during ${mode} startup waits for health without loading any weights`, async () => {
    const controller = new AbortController();
    let samples = 0;
    const { runtime, children } = setup({ sampleOptionalPolicy: async () => {
      samples++;
      return { heavyWorkAllowed: true, reason: 'allow' };
    } });
    const provider = createModelProvider(runtime);
    const request = mode === 'vision' ? provider.vision(messages, [], 12, controller.signal)
      : provider.image('synthetic', '/synthetic/image', {}, controller.signal);
    const stopped = assert.rejects(request, /stopped during startup/);
    try {
      await flush();
      const c = children[0];
      c.respond = w => queueMicrotask(() => c.reply(w));
      controller.abort(new Error('stopped during startup'));
      c.reply(c.writes[0]);
      await stopped;
      assert.deepEqual(c.writes.map(w => w.op), ['health']);
      assert.equal(samples, 1);
      await optionalRequest(provider, mode);
      assert.deepEqual(c.writes.map(w => w.op), ['health', 'load_capability', mode]);
    } finally { await runtime.stopAIRuntime(0); }
  });
  test(`Stop after ${mode} load dispatch preserves residency and skips generation`, async () => {
    const entered = barrier(), controller = new AbortController();
    const { runtime, c, provider } = await optionalSetup();
    let loading!: Wire;
    c.respond = w => {
      if (w.op === 'load_capability') { loading = w; entered.release(); }
      else queueMicrotask(() => c.reply(w));
    };
    try {
      const request = mode === 'vision' ? provider.vision(messages, [], 12, controller.signal)
        : provider.image('synthetic', '/synthetic/image', {}, controller.signal);
      const stopped = assert.rejects(request, /stopped during load/);
      await entered.promise;
      controller.abort(new Error('stopped during load'));
      c.reply(loading);
      await stopped;
      assert.deepEqual(c.writes.map(w => w.op), ['load_capability']);
      assert.equal(mode === 'vision' ? runtime.getAIRuntimeStatus().visionLoaded : runtime.getAIRuntimeStatus().imageLoaded, true);
      c.respond = w => queueMicrotask(() => c.reply(w));
      await optionalRequest(provider, mode);
      assert.deepEqual(c.writes.map(w => w.op), ['load_capability', mode]);
    } finally { await runtime.stopAIRuntime(0); }
  });
}

test('S02 cancellation while loading is checked before generation starts', async () => {
  const { runtime, children } = setup(), controller = new AbortController();
  const request = runtime.chatAIRuntime(messages, 12, 'reasoning', undefined, false, controller.signal);
  const checked = assert.rejects(request, /cancelled during load/); await flush(); const child = children[0];
  assert.equal(child.writes[0].op, 'load'); controller.abort(new Error('cancelled during load')); child.reply(child.writes[0]);
  await checked; assert.deepEqual(child.writes.map(w => w.op), ['load']); await runtime.stopAIRuntime(0);
});

test("A times out, queued B rejects, late A cannot contaminate intentional fresh count", async () => {
  const { runtime: r, children, clock } = setup();
  const a = r.countPromptTokens(messages); const b = r.countPromptTokens(messages); const results = Promise.allSettled([a, b]);
  await flush(); const old = children[0]; old.autoExit = false; clock.fire(60_000);
  assert.deepEqual((await results).map(x => x.status), ["rejected", "rejected"]); assert.equal(old.writes.length, 1);
  old.reply(old.writes[0], { ok: true, promptTokens: 111 });
  await assert.rejects(r.startAIRuntime(), /termination/); assert.equal(children.length, 1);
  clock.fire(2_000); await flush(); clock.fire(1_000); await flush();
  await assert.rejects(r.startAIRuntime(), /termination/); assert.deepEqual(old.kills, ["SIGTERM", "SIGKILL"]);
  old.exit(); const fresh = r.countPromptTokens(messages); await flush(); const current = children[1];
  old.stdout.emit("data", Buffer.from('{"ok":true}\n')); old.emit("error", new Error("late")); old.emit("exit", 9, null);
  current.reply(current.writes[0], { ok: true, promptTokens: 22 }); assert.equal((await fresh).promptTokens, 22);
  await r.stopAIRuntime(0); assert.equal(clock.timers.size, 0);
});

test("fragmented UTF8 and multiple correlated generation/cancellation responses in one chunk", async () => {
  const c = new FakeChild(); const clock = new TestClock(); let failures = 0;
  const ch = new WorkerChannel(c.asChild(), () => failures++, clock.clock);
  const generation = ch.request({ op: "chat", mode: "chat" }, 100); ch.cancel();
  const [a, cancel] = c.writes;
  const encoded = Buffer.from(JSON.stringify({ ...success(a), text: "é synthetic", protocol: 1, id: a.id, op: a.op }) + "\n" + JSON.stringify({ ...success(cancel), protocol: 1, id: cancel.id, op: cancel.op }) + "\n");
  const split = encoded.indexOf(Buffer.from('é')) + 1;c.stdout.write(encoded.subarray(0, split));c.stdout.write(encoded.subarray(split));
  assert.equal((await generation).text, "é synthetic"); await flush(); assert.equal(ch.pendingCount, 0); assert.equal(failures, 0); assert.equal(clock.timers.size, 0); await ch.retire(new Error("done"));
});

for (const kind of ["missing-id", "wrong-id", "malformed", "wrong-op", "missing-count", "old-protocol", "contamination", "oversize"] as const) {
  test(`fatal envelope ${kind} rejects active work and retires`, async () => {
    const c = new FakeChild();const time = new TestClock();const ch = new WorkerChannel(c.asChild(), () => {}, time.clock);
    const p = ch.request({ op: "count_tokens" }, 100); const rejected = assert.rejects(p);const wire = c.writes[0];
    const r: Record<string, unknown> = { ...success(wire), protocol: 1, id: wire.id, op: wire.op };
    if (kind === "missing-id") delete r.id;if (kind === "wrong-id") r.id = "other-worker:1";if (kind === "wrong-op") r.op = "load";if (kind === "missing-count") delete r.promptTokens;if (kind === "old-protocol") delete r.protocol;
    c.stdout.write(kind === "malformed" ? "{\n" : kind === "contamination" ? "model progress\n" : kind === "oversize" ? "x".repeat(8 * 1024 * 1024 + 1) : JSON.stringify(r) + "\n");
    await rejected; await flush();assert.equal(ch.invalid, true);assert.equal(ch.terminated, true);assert.equal(ch.pendingCount, 0);assert.equal(time.timers.size, 0);
  });
}

test("duplicate/completed IDs and unsolicited replies retire without a stale-ID registry", async () => {
  for (const duplicate of [true, false]) {
    const c = new FakeChild();const ch = new WorkerChannel(c.asChild(), () => {});const a = ch.request({ op: "count_tokens" }, 1000);c.reply(c.writes[0]);await a;
    const b = ch.request({ op: "count_tokens" }, 1000);const failed = assert.rejects(b);c.reply(duplicate ? c.writes[0] : { ...c.writes[0], id: "unsolicited" });await failed;await flush();assert.equal(ch.pendingCount, 0);
  }
});

const operations: Payload[] = [{ op: "health" }, { op: "load" }, { op: "count_tokens" }, ...["vision", "image"].flatMap(capability => [{ op: "load_capability", capability }, { op: "unload_capability", capability }]), ...["chat", "reasoning", "coding"].map(mode => ({ op: "chat", mode })), { op: "vision", mode: "vision" }, { op: "image", mode: "image" }, { op: "cancel", targetId: "owned:1" }];
for (const operation of operations) test(`success/error contract ${operation.op}/${operation.mode ?? operation.capability ?? ""}`, async () => {
  const c = new FakeChild();const ch = new WorkerChannel(c.asChild(), () => {});
  const p = ch.request(operation, 1000); c.reply(c.writes.at(-1)!); assert.equal((await p).ok, true);
  const failure = ch.request(operation, 1000);const checked = assert.rejects(failure, /synthetic application/);c.reply(c.writes.at(-1)!, { ok: false, error: "synthetic application" });await checked;assert.equal(ch.invalid, false);await ch.retire(new Error("done"));
});

test("all public adapter operations retain public shapes, capability residency and zero metrics", async () => {
  const {runtime:r,children,clock}=setup();const health=r.startAIRuntime();await flush();const c=children[0];c.respond=w=>queueMicrotask(()=>c.reply(w));c.reply(c.writes[0]);await health;
  await r.loadAIRuntime();assert.equal(r.getAIRuntimeStatus().loaded,true);
  for(const capability of ["reasoning","coding","vision","image"] as const) await r.loadCapability(capability);
  assert.equal(r.getAIRuntimeStatus().visionLoaded,true);assert.equal(r.getAIRuntimeStatus().imageLoaded,true);
  for(const mode of ["chat","reasoning","coding"] as const){const result=await r.chatAIRuntime(messages,12,mode);assert.equal(result.mode,mode);assert.equal("id" in result,false);}
  await r.visionAIRuntime(messages,[],12);await r.imageAIRuntime("synthetic","/synthetic/image");assert.equal(r.getAIRuntimeStatus().lastInferencePeakGb,undefined,'a zero peak is not a measurement');assert.equal(r.getAIRuntimeStatus().lastGenerationTps,undefined,'nor a zero speed');
  await r.unloadCapability("vision");await r.unloadCapability("image");assert.equal(r.getAIRuntimeStatus().visionLoaded,false);assert.equal((await r.countPromptTokens(messages)).promptTokens,0);
  await r.stopAIRuntime(0);assert.equal(clock.timers.size,0);
});

for(const operation of ["load","count","generation"] as const) test(`timeout during ${operation} rejects queue and clears residency`, async()=>{
  const {runtime:r,children,clock}=setup();const p=operation==="load"?r.loadAIRuntime():operation==="count"?r.countPromptTokens(messages):r.chatAIRuntime(messages);const a=assert.rejects(p);const queued=assert.rejects(r.startAIRuntime());await flush();const c=children[0];
  if(operation==="generation"){c.reply(c.writes[0]);await flush();assert.equal(c.writes.at(-1)?.op,"chat");}
  clock.fire(operation==="load"?600_000:operation==="count"?60_000:180_000);await Promise.all([a,queued]);await flush();assert.equal(r.getAIRuntimeStatus().loaded,false);assert.equal(r.getAIRuntimeStatus().state,"error");assert.equal(clock.timers.size,0);
  const fresh=r.loadAIRuntime();await flush();children[1].reply(children[1].writes[0]);await fresh;assert.equal(r.getAIRuntimeStatus().loaded,true);await r.stopAIRuntime(0);
});

test("cancel is targeted, ack cannot resolve generation, and late cancel cannot target next queued work",async()=>{
  const {runtime:r,children,clock}=setup();const p=r.chatAIRuntime(messages);let settled=false;const rejected=p.then(()=>{settled=true;},e=>{settled=true;assert.equal(e.cancelled,true);});await flush();const c=children[0];c.reply(c.writes[0]);await flush();const generation=c.writes[1];assert.equal(r.cancelCurrentGeneration().cancelled,true);const cancel=c.writes[2];assert.equal(cancel.targetId,generation.id);r.cancelCurrentGeneration();assert.equal(c.writes.length,3);c.reply(cancel);await flush();assert.equal(settled,false);c.reply(generation,{ok:false,cancelled:true,error:"cancelled"});await rejected;assert.equal(r.cancelCurrentGeneration().cancelled,false);assert.equal(clock.timers.size,0);await r.stopAIRuntime(0);
});

test("stop invalidates active and queued work; old events and handlers cannot erase replacement",async()=>{
  const {runtime:r,children}=setup();const p=r.chatAIRuntime(messages);const failed=assert.rejects(p);await flush();const old=children[0];old.reply(old.writes[0]);await flush();const q=assert.rejects(r.loadAIRuntime());await r.stopAIRuntime(0);await Promise.all([failed,q]);await flush();assert.equal(children.length,1);
  const fresh=r.chatAIRuntime(messages);await flush();const current=children[1];current.reply(current.writes[0]);await flush();old.emit("error",new Error("late"));old.emit("exit",0,null);old.stdout.emit("data",Buffer.from("bad\n"));old.stderr.emit("data",Buffer.from("old diagnostic\n"));assert.equal(r.getAIRuntimeStatus().loaded,true);assert.equal(r.getAIRuntimeStatus().activeMode,"chat");current.reply(current.writes[1]);await fresh;assert.equal(r.getAIRuntimeStatus().loaded,true);await r.stopAIRuntime(0);
});

test("stdin failure is immediate; repeated failures leave settled queues and bounded listeners",async()=>{
  const {runtime:r,children,clock}=setup();
  for(let i=0;i<12;i++){
    const p=r.countPromptTokens(messages);const rejected=assert.rejects(p);await flush();const c=children.at(-1)!;
    if(i%2)c.stdin.emit("error",new Error("synthetic"));else clock.fire(60_000);
    await rejected;await flush();assert.equal(c.exitCode,0);assert.equal(c.stdout.listenerCount("data"),0);assert.equal(c.listenerCount("exit"),0);assert.equal(c.listenerCount("error"),1);assert.equal(clock.timers.size,0);
  }
  const c=new FakeChild();c.writeFails=true;const ch=new WorkerChannel(c.asChild(),()=>{},clock.clock);await assert.rejects(ch.request({op:"load"},600_000));await flush();assert.equal(clock.timers.size,0);assert.equal(ch.terminated,true);
});

test("stop during existing retirement invalidates work admitted since the failure", async () => {
  const {runtime:r,children,clock}=setup();const p=assert.rejects(r.countPromptTokens(messages));await flush();const old=children[0];old.autoExit=false;clock.fire(60_000);await p;
  const queued=assert.rejects(r.startAIRuntime());const stopping=r.stopAIRuntime(0);old.exit();await stopping;await queued;await flush();assert.equal(children.length,1);assert.equal(r.getAIRuntimeStatus().loaded,false);
});

test("late success continuation cannot restore ready after immediate stop", async () => {
  const {runtime:r,children}=setup();const loaded=r.loadAIRuntime();const rejected=assert.rejects(loaded);await flush();children[0].reply(children[0].writes[0]);await r.stopAIRuntime(0);await rejected;assert.equal(r.getAIRuntimeStatus().state,"stopped");assert.equal(r.getAIRuntimeStatus().loaded,false);
});

test("required fields are checked for every successful operation", async () => {
  for (const p of operations) {
    const c = new FakeChild();const ch = new WorkerChannel(c.asChild(),()=>{});
    const result = success(p);const field = p.op === "health" ? "device" : p.op === "load" ? "loadSeconds" : p.op === "count_tokens" ? "promptTokens" : p.op.includes("capability") ? "capability" : p.op === "cancel" ? "targetId" : "text";
    delete result[field];const request=ch.request(p,1000);const rejected=assert.rejects(request);c.reply(c.writes[0],result);await rejected;await flush();assert.equal(ch.terminated,true);
  }
});

test("process/stream errors and synchronous write throws retire immediately", async () => {
  for (const kind of ["process","stdout","stderr","throw"] as const) {
    const c=new FakeChild();const t=new TestClock();const ch=new WorkerChannel(c.asChild(),()=>{},t.clock);
    if(kind==="throw") c.stdin.write=(()=>{throw new Error("synthetic");}) as typeof c.stdin.write;
    const p=ch.request({op:"health"},180_000);const rejected=assert.rejects(p);
    if(kind==="process")c.emit("error",new Error("synthetic"));else if(kind!=="throw")c[kind].emit("error",new Error("synthetic"));
    await rejected;await flush();assert.equal(ch.terminated,true);assert.equal(t.timers.size,0);
  }
});

test("failed health/load and spawn report error status without false residency", async () => {
  const {runtime:r,children}=setup();const loaded=r.loadAIRuntime();const rejected=assert.rejects(loaded,/synthetic/);await flush();children[0].reply(children[0].writes[0],{ok:false,error:"synthetic"});await rejected;assert.equal(r.getAIRuntimeStatus().state,"error");assert.equal(r.getAIRuntimeStatus().loaded,false);await r.stopAIRuntime(0);
  const fail=createAIRuntime({exists:()=>true,spawn:(()=>{throw new Error("synthetic");}) as unknown as typeof spawn});await assert.rejects(fail.startAIRuntime());assert.equal(fail.getAIRuntimeStatus().state,"error");
});

test("spawn error followed by close without exit confirms retirement and detaches diagnostics", async () => {
  const {runtime:r,children,clock}=setup();const p=assert.rejects(r.startAIRuntime());await flush();const old=children[0];old.autoExit=false;old.emit("error",new Error("spawn failed"));old.emit("close",-2,null);await p;await flush();assert.equal(old.stderr.listenerCount("data"),0);assert.equal(old.listenerCount("exit"),0);assert.equal(old.listenerCount("close"),0);assert.equal(clock.timers.size,0);
  const fresh=r.startAIRuntime();await flush();children[1].reply(children[1].writes[0]);await fresh;await r.stopAIRuntime(0);
});

for (const initiation of ["timeout", "stop", "spawn-error"] as const) {
  for (const confirmation of initiation === "spawn-error" ? ["close"] as const : ["exit", "close"] as const) {
    for (const timing of ["before-stop", "during-stop-await"] as const) {
      test(`R06-A late ${confirmation} after ${initiation}, ${timing}, refreshes stop confirmation`, async () => {
        const { runtime: r, children, clock } = setup();
        const rejected = assert.rejects(r.countPromptTokens(messages));
        await flush();
        const old = children[0]; old.autoExit = false;
        let firstStop: ReturnType<typeof r.stopAIRuntime> | undefined;
        if (initiation === "timeout") clock.fire(60_000);
        else if (initiation === "stop") firstStop = r.stopAIRuntime(0);
        else old.emit("error", new Error("synthetic spawn failure"));
        await rejected;
        clock.fire(2_000); await flush();
        clock.fire(1_000); await flush();
        const historical = firstStop ? await firstStop : await r.stopAIRuntime(0);
        assert.equal(historical.state, "error");
        assert.equal(historical.loaded, false);
        assert.equal((await r.stopAIRuntime(0)).state, "error");
        await assert.rejects(r.startAIRuntime(), /termination/);
        assert.equal(children.length, 1);
        assert.deepEqual(old.kills, ["SIGTERM", "SIGKILL"]);
        assert.equal(clock.timers.size, 0);

        const confirm = () => {
          if (confirmation === "exit") old.exit();
          else old.emit("close", initiation === "spawn-error" ? -2 : 0, null);
        };
        let stopped: Awaited<ReturnType<typeof r.stopAIRuntime>>;
        if (timing === "before-stop") {
          confirm(); stopped = await r.stopAIRuntime(0);
        } else {
          const stopping = r.stopAIRuntime(0);
          // Synchronous confirmation after method entry but before its awaited
          // retirement continuation: an entry-only check is insufficient.
          confirm(); stopped = await stopping;
        }
        assert.equal(stopped.state, "stopped");
        assert.equal(stopped.loaded, false);
        assert.equal((await r.stopAIRuntime(0)).state, "stopped");
        assert.equal((await r.stopAIRuntime(0)).loaded, false);
        assert.equal(historical.state, "error");
        assert.equal(children.length, 1);
        assert.equal(old.writes.length, 1);
        assert.deepEqual(old.kills, ["SIGTERM", "SIGKILL"]);
        assert.equal(clock.timers.size, 0);
        assert.equal(old.stdout.listenerCount("data"), 0);
        assert.equal(old.stderr.listenerCount("data"), 0);
        assert.equal(old.listenerCount("exit"), 0);
        assert.equal(old.listenerCount("close"), 0);
        assert.equal(old.listenerCount("error"), 1);
      });
    }
  }
}

for (const capability of ["vision", "image"] as const) {
  test(`R10 bypass reproduction: denied implicit ${capability} invokes no loading or generation`, async () => {
    const { runtime: r, children } = setup({ sampleOptionalPolicy: async () => ({ heavyWorkAllowed: false, reason: "synthetic denial" }) });
    const p = capability === "vision" ? r.visionAIRuntime(messages, []) : r.imageAIRuntime("synthetic", "/synthetic/image");
    // Baseline completes successfully via the fake worker despite denial.
    const outcome = p.then(() => "generated", () => "denied");
    await flush();
    if (children[0]) {
      const c = children[0]; c.respond = w => queueMicrotask(() => c.reply(w)); c.reply(c.writes[0]);
    }
    assert.equal(await outcome, "denied");
    assert.equal(children.length, 0);
  });
}

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
async function optionalSetup(admission: Parameters<typeof setup>[0] = {}) {
  const fixture = setup(admission);
  const health = fixture.runtime.startAIRuntime();
  await flush();
  const c = fixture.children[0];
  c.respond = w => queueMicrotask(() => c.reply(w));
  c.reply(c.writes[0]);
  await health;
  await fixture.runtime.loadAIRuntime();
  c.writes = [];
  const provider = createModelProvider(fixture.runtime);
  return { ...fixture, c, provider };
}
const IMAGE_IDLE_MS = 5 * 60_000;

async function idleImageSetup(readImageIdleUnloadEnabled?: () => Promise<boolean>) {
  let now = 0;
  const fixture = await optionalSetup({ imageIdleNow: () => now, readImageIdleUnloadEnabled });
  return { ...fixture, advanceImageIdle: (ms = IMAGE_IDLE_MS) => { now += ms; fixture.clock.fire(ms); } };
}

test('Imagine retires only the image model after five idle minutes, with the main and Vision worker intact', async () => {
  const { runtime, c, children, advanceImageIdle } = await idleImageSetup();
  await runtime.loadCapability('vision');
  await runtime.imageAIRuntime('synthetic', '/synthetic/image');
  assert.equal(runtime.getAIRuntimeStatus().imageLoaded, true);
  c.writes = [];
  advanceImageIdle();
  await flush();
  assert.deepEqual(c.writes.map(w => [w.op, w.capability]), [['unload_capability', 'image']]);
  assert.equal(runtime.getAIRuntimeStatus().imageLoaded, false);
  assert.equal(runtime.getAIRuntimeStatus().visionLoaded, true);
  assert.equal(runtime.getAIRuntimeStatus().loaded, true);
  await runtime.chatAIRuntime(messages, 32, 'reasoning');
  assert.equal(children.length, 1);
  assert.deepEqual(c.kills, []);
  await runtime.stopAIRuntime(0);
});

test('An image arriving before an idle retirement dispatch invalidates the old timeout and starts a new one', async () => {
  const { runtime, c, clock, advanceImageIdle } = await idleImageSetup();
  await runtime.loadCapability('image');
  const held = barrier();
  let counting!: Wire;
  let generating!: Wire;
  c.writes = [];
  c.respond = wire => {
    if (wire.op === 'count_tokens') { counting = wire; held.release(); }
    else if (wire.op === 'image') generating = wire;
    else queueMicrotask(() => c.reply(wire));
  };
  const count = runtime.countPromptTokens(messages);
  await held.promise;
  advanceImageIdle(); // No unload dispatch until counting settles.
  const next = runtime.imageAIRuntime('new image', '/synthetic/image');
  c.reply(counting);
  await count;
  await flush();
  assert.deepEqual(c.writes.map(w => w.op), ['count_tokens', 'image']);
  assert.equal(runtime.getAIRuntimeStatus().imageLoaded, true);
  assert.equal([...clock.timers.values()].filter(t => t.ms === IMAGE_IDLE_MS).length, 1, 'only the active image worker deadline');
  c.reply(generating);
  await next;
  advanceImageIdle();
  await flush();
  assert.deepEqual(c.writes.map(w => w.op), ['count_tokens', 'image', 'unload_capability']);
  await runtime.stopAIRuntime(0);
});

test('Imagine idle unload OFF cancels a dispatched timer waiting in the worker queue', async () => {
  const { runtime, c, clock, advanceImageIdle } = await idleImageSetup();
  await runtime.loadCapability('image');
  const held = barrier();
  let counting!: Wire;
  c.writes = [];
  c.respond = wire => {
    if (wire.op === 'count_tokens') { counting = wire; held.release(); }
    else queueMicrotask(() => c.reply(wire));
  };
  const count = runtime.countPromptTokens(messages);
  await held.promise;
  advanceImageIdle();
  runtime.setImageIdleUnloadEnabled(false);
  c.reply(counting);
  await count;
  await flush();
  assert.deepEqual(c.writes.map(w => w.op), ['count_tokens']);
  assert.equal(runtime.getAIRuntimeStatus().imageLoaded, true);
  assert.equal(clock.timers.size, 0);
  await runtime.stopAIRuntime(0);
});

test('Persisted Imagine idle unload OFF stays off until enabled, and turning it off clears the timer', async () => {
  const { runtime, c, clock } = await idleImageSetup(async () => false);
  await runtime.loadCapability('image');
  await flush();
  assert.equal(clock.timers.size, 0);
  runtime.setImageIdleUnloadEnabled(true);
  assert.deepEqual([...clock.timers.values()].map(timer => timer.ms), [IMAGE_IDLE_MS]);
  runtime.setImageIdleUnloadEnabled(false);
  assert.equal(clock.timers.size, 0);
  assert.deepEqual(c.writes.map(w => w.op), ['load_capability']);
  await runtime.stopAIRuntime(0);
});

function optionalRequest(provider: ReturnType<typeof createModelProvider>, capability: "vision" | "image") {
  return capability === "vision" ? provider.vision(messages, []) : provider.image("synthetic", "/synthetic/image");
}
for (const capability of ["vision", "image"] as const) {
  for (const explicit of [true, false]) {
    for (const policy of ["allow", "deny", "missing", "throws"] as const) {
      test(`R10 ${capability} ${explicit ? "explicit" : "implicit"} cold ${policy}`, async () => {
        const { r, c, provider } = await optionalSetup({ sampleOptionalPolicy: async () => {
          if (policy === "throws") throw new Error("synthetic telemetry failure");
          return evaluateRamAdmission(policy === "deny" ? 5 : 12, policy === "missing" ? null : 0, false, "normal", defaultRamLimits(24));
        } }).then(f => ({ ...f, r: f.runtime }));
        const operation = explicit ? provider.loadCapability(capability) : optionalRequest(provider, capability);
        if (policy === "allow") {
          await operation;
          assert.deepEqual(c.writes.map(w => w.op), explicit ? ["load_capability"] : ["load_capability", capability]);
          assert.equal(capability === "vision" ? r.getAIRuntimeStatus().visionLoaded : r.getAIRuntimeStatus().imageLoaded, true);
        } else {
          await assert.rejects(operation, /RAM Police denied|telemetry failure/);
          assert.deepEqual(c.writes, []);
        }
        await r.stopAIRuntime(0);
      });
    }
  }
  test(`R10 ${capability} resident generation owns queue against unload; next cold request resamples`, async () => {
    let allowed = true; let samples = 0;
    const { runtime: r, c, provider } = await optionalSetup({ sampleOptionalPolicy: async () => { samples++; return { heavyWorkAllowed: allowed, reason: "synthetic policy" }; } });
    await provider.loadCapability(capability); allowed = false; c.writes = [];
    await provider.loadCapability(capability);
    assert.equal(c.writes.length, 0);
    const entered = barrier(); let generation!: Wire;
    c.respond = w => { if (w.op === capability) { generation = w; entered.release(); } else queueMicrotask(() => c.reply(w)); };
    const running = optionalRequest(provider, capability); await entered.promise;
    const unloading = provider.unloadCapability(capability);
    const later = assert.rejects(optionalRequest(provider, capability), /RAM Police denied/);
    await flush(); assert.deepEqual(c.writes.map(w => w.op), [capability]);
    c.reply(generation); await running; await unloading; await later;
    assert.deepEqual(c.writes.map(w => w.op), [capability, "unload_capability"]);
    assert.equal(samples, 2); await r.stopAIRuntime(0);
  });
  for (const failure of ["load", "generation", "cancel", "unload"] as const) {
    test(`R10 ${capability} ${failure} failure retains truthful residency and releases ownership`, async () => {
      const { runtime: r, c, provider } = await optionalSetup();
      let resident = false; let failed = false;
      c.respond = w => queueMicrotask(() => {
        if (w.op === "health") { c.reply(w, { ...success(w), loaded: true, visionLoaded: capability === "vision" && resident, imageLoaded: capability === "image" && resident }); return; }
        if (w.op === "load_capability") resident = true;
        if (w.op === "unload_capability") resident = false;
        const failOp = failure === "load" ? "load_capability" : failure === "unload" ? "unload_capability" : capability;
        if (!failed && w.op === failOp) { failed = true; c.reply(w, { ok: false, error: "synthetic failure", ...(failure === "cancel" ? { cancelled: true } : {}) }); }
        else c.reply(w);
      });
      if (failure === "unload") await provider.loadCapability(capability);
      const failedOperation = failure === "unload" ? provider.unloadCapability(capability) : optionalRequest(provider, capability);
      await assert.rejects(failedOperation, error => {
        if (failure === "cancel") assert.equal((error as { cancelled?: boolean }).cancelled, true);
        return /synthetic failure/.test(String(error));
      });
      assert.equal(capability === "vision" ? r.getAIRuntimeStatus().visionLoaded : r.getAIRuntimeStatus().imageLoaded, resident);
      assert.match(r.getAIRuntimeStatus().error!, /synthetic failure/);
      assert.equal(r.getAIRuntimeStatus().activeMode, undefined);
      await optionalRequest(provider, capability);
      assert.equal(r.getAIRuntimeStatus().error, undefined);
      await r.stopAIRuntime(0);
    });
  }
  for (const change of ["lifecycle", "stop"] as const) {
    test(`R10 ${capability} ${change} while telemetry waits blocks load and queued work`, async () => {
      const entered = barrier(); const resume = barrier(); let accepting = true;
      const { runtime: r, c, provider } = await optionalSetup({ canAcceptOptionalWork: () => accepting, sampleOptionalPolicy: async () => { entered.release(); await resume.promise; return { heavyWorkAllowed: true, reason: "allow" }; } });
      const first = assert.rejects(optionalRequest(provider, capability)); await entered.promise;
      const second = assert.rejects(provider.loadCapability(capability));
      if (change === "stop") await r.stopAIRuntime(0); else accepting = false;
      resume.release(); await Promise.all([first, second]);
      assert.equal(c.writes.filter(w => w.op === "load_capability" || w.op === capability).length, 0);
      if (change === "lifecycle") { accepting = true; await optionalRequest(provider, capability); }
      await r.stopAIRuntime(0);
    });
  }
}
for (const same of [true, false]) test(`R10 concurrent ${same ? "same" : "different"} capabilities use current residency and capacity`, async () => {
  const entered = barrier(); const resume = barrier(); let samples = 0; let allowed = true;
  const { runtime: r, c, provider } = await optionalSetup({ sampleOptionalPolicy: async () => { samples++; entered.release(); await resume.promise; return { heavyWorkAllowed: allowed, reason: "capacity changed" }; } });
  const first = provider.vision(messages, []); await entered.promise;
  const second = optionalRequest(provider, same ? "vision" : "image");
  const outcome = second.then(() => "generated", () => "denied");
  c.respond = w => queueMicrotask(() => { if (w.op === "vision") allowed = false; c.reply(w); });
  resume.release(); await first;
  assert.equal(await outcome, same ? "generated" : "denied");
  assert.equal(samples, same ? 1 : 2);
  assert.equal(c.writes.filter(w => w.op === "load_capability").length, 1);
  await r.stopAIRuntime(0);
});

for (const capability of ["vision", "image"] as const) {
  test(`R10 ${capability} targeted cancellation releases generation and permits later work`, async () => {
    const { runtime: r, c, provider } = await optionalSetup();
    const entered = barrier(); let generation!: Wire;
    c.respond = w => {
      if (w.op === capability) { generation = w; entered.release(); }
      else queueMicrotask(() => c.reply(w));
    };
    const pending = optionalRequest(provider, capability);
    const cancelled = assert.rejects(pending, error => (error as { cancelled?: boolean }).cancelled === true);
    await entered.promise; assert.equal(provider.cancel().cancelled, true);
    const cancel = c.writes.at(-1)!; assert.equal(cancel.op, "cancel"); assert.equal(cancel.targetId, generation.id);
    c.reply(generation, { ok: false, error: "synthetic cancellation", cancelled: true });
    await cancelled;
    c.respond = w => queueMicrotask(() => c.reply(w));
    await optionalRequest(provider, capability); await r.stopAIRuntime(0);
  });
  test(`R10 ${capability} failed residency reconciliation remains unknown, never falsely released`, async () => {
    const { runtime: r, c, provider } = await optionalSetup();
    c.respond = w => queueMicrotask(() => c.reply(w, { ok: false, error: "synthetic failure" }));
    await assert.rejects(provider.loadCapability(capability), /synthetic failure/);
    assert.equal(capability === "vision" ? r.getAIRuntimeStatus().visionLoaded : r.getAIRuntimeStatus().imageLoaded, undefined);
    assert.equal(r.getAIRuntimeStatus().state, "error");
    c.respond = w => queueMicrotask(() => c.reply(w));
    await optionalRequest(provider, capability); await r.stopAIRuntime(0);
  });
}
for (const capability of ["vision", "image"] as const) {
  test(`R10 ${capability} lifecycle closing during load prevents generation but preserves completed residency`, async () => {
    let accepting = true;
    const { runtime: r, c, provider } = await optionalSetup({ canAcceptOptionalWork: () => accepting });
    c.respond = w => queueMicrotask(() => { if (w.op === "load_capability") accepting = false; c.reply(w); });
    await assert.rejects(optionalRequest(provider, capability), /unavailable/);
    assert.deepEqual(c.writes.map(w => w.op), ["load_capability"]);
    assert.equal(capability === "vision" ? r.getAIRuntimeStatus().visionLoaded : r.getAIRuntimeStatus().imageLoaded, true);
    accepting = true; await optionalRequest(provider, capability); await r.stopAIRuntime(0);
  });
  test(`R10 ${capability} capacity is sampled again after a cold health check without loading main weights`, async () => {
    let samples = 0;
    const { runtime: r, children } = setup({ sampleOptionalPolicy: async () => ({ heavyWorkAllowed: ++samples === 1, reason: "capacity changed during health check" }) });
    const provider = createModelProvider(r);
    const rejected = assert.rejects(optionalRequest(provider, capability), /RAM Police denied/);
    await flush(); const c = children[0]; c.reply(c.writes[0]); await rejected;
    assert.equal(samples, 2); assert.deepEqual(c.writes.map(w => w.op), ["health"]);
    await r.stopAIRuntime(0);
  });
}

test('R14 route admission flag survives provider and correlated worker request; other callers do not opt in', async () => {
  const {runtime, children} = setup();
  const provider = createModelProvider(runtime);
  const started = provider.load(); await flush();
  const child = children[0]; child.reply(child.writes[0]); await started;
  child.respond = wire => child.reply(wire);
  await provider.chat(messages, 100, 'chat', undefined, true);
  const protectedWire = child.writes.at(-1)!;
  assert.equal(protectedWire.requireContextAdmission, true);
  assert.equal(protectedWire.protocol, 1); assert.ok(protectedWire.id);
  await provider.chat(messages, 100, 'chat');
  assert.equal(child.writes.at(-1)!.requireContextAdmission, undefined);
  await runtime.stopAIRuntime(0);
});

test('Research checkpoint refuses stale source before the first source-bearing worker request', async () => {
  const {runtime, children} = setup();
  const provider = createModelProvider(runtime);
  const started = provider.start(); await flush(); const child = children[0]; child.reply(child.writes[0]); await started;
  let current = true, checks = 0;
  const pending = provider.chat(messages, 7, 'chat', undefined, true, undefined, undefined, () => {}, async () => {}, { beforeDispatch: async () => { checks++; if (!current) throw new Error('Research source stale'); }, settled: () => {} });
  const rejected = assert.rejects(pending, /Research source stale/);
  await flush(); assert.equal(child.writes.at(-1)!.op, 'load');
  current = false; child.respond = wire => queueMicrotask(() => child.reply(wire, wire.op === 'count_tokens' ? {ok:true,promptTokens:1,contextWindowTokens:100} : success(wire))); child.reply(child.writes.at(-1)!);
  await rejected; assert.equal(checks, 1); assert.equal(child.writes.filter(w => ['count_tokens','chat'].includes(w.op)).length, 0); await runtime.stopAIRuntime(0);
});

test('Research cancellation during model load prevents token dispatch', async () => {
  const {runtime, children} = setup(); const controller = new AbortController();
  const pending = runtime.chatAIRuntime(messages, 7, 'chat', undefined, true, controller.signal, undefined, () => {}, async () => {}, { beforeDispatch: async () => {}, settled: () => {} });
  const rejected = assert.rejects(pending); await flush(); const child = children[0]; controller.abort();
  child.respond = wire => queueMicrotask(() => child.reply(wire, wire.op === 'count_tokens' ? {ok:true,promptTokens:1,contextWindowTokens:100} : success(wire))); child.reply(child.writes[0]);
  await rejected; assert.equal(child.writes.filter(w => w.op === 'count_tokens').length, 0); await runtime.stopAIRuntime(0);
});

for (const confirmed of [true, false]) test(`Research token request ${confirmed ? 'confirmed refusal settles' : 'channel failure remains unconfirmed'}`, async () => {
  const {runtime, children} = setup(); let settlements = 0;
  const pending = runtime.chatAIRuntime(messages, 7, 'chat', undefined, true, undefined, undefined, () => {}, async () => {}, {beforeDispatch: async () => {}, settled: () => { settlements++; }});
  const rejected = assert.rejects(pending); await flush(); const child = children[0]; child.reply(child.writes[0]); await flush();
  const token = child.writes.at(-1)!; assert.equal(token.op, 'count_tokens');
  if (confirmed) child.reply(token, {ok:false,error:'confirmed token refusal'}); else child.exit();
  await rejected; assert.equal(settlements, confirmed ? 1 : 0); assert.equal(child.writes.some(w => w.op === 'chat'), false); await runtime.stopAIRuntime(0);
});

test('caller options serialize exact config on prepared worker wire without tuple substitution', async()=>{
 const {runtime:r,children}=setup();const start=r.startAIRuntime();await flush();const child=children[0];child.reply(child.writes[0]);await start;
 child.respond=wire=>queueMicrotask(()=>child.reply(wire,wire.op==='count_tokens'?{ok:true,promptTokens:3,contextWindowTokens:4096}:{...success(wire),model:r.getAIRuntimeStatus().model}));
 await r.loadAIRuntime();const provider=createModelProvider(r),selection={provider:provider.id,model:r.getAIRuntimeStatus().model,runtime:'mlx-lm',mode:'coding' as const,maxTokens:231,temperature:0.41};
 let prepared='';const hooks={inspectWire:(wire:string)=>{prepared=wire;},beforeDispatch:async()=>{},contextAdmission:{beforeDispatch:async()=>{},settled:()=>{}}};
 assert.equal(typeof provider.generateCaller,'function');const reply=await provider.generateCaller!(messages,selection,undefined,hooks);
 const wire=child.writes.filter(w=>w.op==='chat').at(-1)!;assert.equal(wire.maxTokens,231);assert.equal(wire.temperature,0.41);assert.equal(wire.mode,'coding');assert.equal(wire.callerResponseFormat,'json-object');assert.deepEqual(JSON.parse(prepared),wire);assert.equal(reply.model,selection.model);assert.equal((reply as unknown as {provider:string}).provider,selection.provider);
 assert.equal(typeof r.countCallerPromptTokens,'function');const tokens=await provider.countCallerTokens!(messages,selection);assert.equal(tokens.promptTokens,3);assert.equal(child.writes.at(-1)!.mode,selection.mode);
 const count=child.writes.length;await assert.rejects(provider.generateCaller!(messages,{...selection,model:'different'},undefined,hooks),/unavailable/i);assert.equal(child.writes.length,count);
 await assert.rejects(provider.generateCaller!(messages,{...selection,temperature:Infinity},undefined,hooks));assert.equal(child.writes.length,count);
 await assert.rejects(provider.generateCaller!(messages,{...selection,runtime:'cloud'},undefined,hooks));assert.equal(child.writes.length,count);await assert.rejects(provider.countCallerTokens!(messages,{...selection,model:'different'}),/unavailable/i);assert.equal(child.writes.length,count);
 const controller=new AbortController();controller.abort();await assert.rejects(provider.generateCaller!(messages,selection,controller.signal,hooks));assert.equal(child.writes.length,count);await assert.rejects(provider.countCallerTokens!(messages,selection,controller.signal));assert.equal(child.writes.length,count);
 await r.stopAIRuntime(0);
});

test('caller cancellation targets its correlated request and preserves the queued next caller',async()=>{
 const {runtime:r,children}=setup();const started=r.startAIRuntime();await flush();const child=children[0];child.reply(child.writes[0]);await started;
 child.respond=wire=>queueMicrotask(()=>{if(wire.op==='chat')return;child.reply(wire,wire.op==='count_tokens'?{ok:true,promptTokens:3,contextWindowTokens:4096}:success(wire));});await r.loadAIRuntime();
 let globalCancels=0;const provider=createModelProvider({...r,cancelCurrentGeneration:()=>{globalCancels++;return {ok:true as const,cancelled:false,reason:'synthetic global cancel forbidden'};}});
 const selection={provider:provider.id,model:r.getAIRuntimeStatus().model,runtime:'mlx-lm',mode:'coding' as const,maxTokens:30,temperature:0.6},hooks={inspectWire:()=>{},beforeDispatch:async()=>{},contextAdmission:{beforeDispatch:async()=>{},settled:()=>{}}};
 const control=new AbortController();const first=provider.generateCaller!(messages,selection,control.signal,hooks);const rejected=assert.rejects(first,/cancel/i);await flush();const original=child.writes.find(w=>w.op==='chat')!;assert.ok(original);
 const second=provider.generateCaller!(messages,selection,undefined,hooks);control.abort();await flush();const cancel=child.writes.find(w=>w.op==='cancel')!;assert.equal(cancel.targetId,original.id);
 child.reply(original,{ok:false,error:'cancelled',cancelled:true});await rejected;await flush();const next=child.writes.filter(w=>w.op==='chat').at(-1)!;assert.notEqual(next.id,original.id);child.reply(next,{...success(next),model:selection.model});assert.equal((await second).model,selection.model);assert.equal(globalCancels,0);await r.stopAIRuntime(0);
});


test('ordinary chat, coding chat and reasoning never opt into caller JSON masking', async()=>{
 const {runtime:r,children}=setup();const start=r.startAIRuntime();await flush();const child=children[0];child.reply(child.writes[0]);await start;
 child.respond=wire=>queueMicrotask(()=>child.reply(wire));await r.loadAIRuntime();
 for(const mode of ['chat','coding','reasoning'] as const){await r.chatAIRuntime(messages,32,mode);assert.equal(child.writes.filter(w=>w.op==='chat').at(-1)!.callerResponseFormat,undefined);}
 await r.stopAIRuntime(0);
});

// Counts-only diagnostics observe the existing request/worker, never settle it.
test('progress diagnostics strictly filter fragments, overflow and request/worker/mode correlation',async t=>{
 const logs:string[]=[];t.mock.method(console,'log',(...args:unknown[])=>{logs.push(args.join(' '));});
 const f=setup();const started=f.runtime.loadAIRuntime();await flush();const c=f.children[0];c.reply(c.writes[0],{...success(c.writes[0]),loaded:true,contextWindowTokens:131072});await started;
 const selection={provider:'local-mlx',model:fixtureModel.model,runtime:'mlx-lm',mode:'coding' as const,maxTokens:4096,temperature:0.2};
 c.respond=w=>{if(w.op==='count_tokens')c.reply(w,{ok:true,promptTokens:31,contextWindowTokens:131072});else if(w.op!=='chat')queueMicrotask(()=>c.reply(w));};
 const schema={anyOf:[{properties:{kind:{const:'zeroos.build-action'}}}]};
 const hooks={inspectWire:()=>{},beforeDispatch:async()=>{},contextAdmission:{beforeDispatch:async()=>{},settled:()=>{}},responseSchema:schema};
 const pending=f.runtime.chatCallerAIRuntime(messages,selection,undefined,hooks);for(let i=0;i<10;i++)await flush();const w=c.writes.find(w=>w.op==='chat')!;assert.ok(w);const [worker,op]=w.id.split(':');
 const line=(g:number,id=op)=>`[mlx-progress] op=${id} prompt=31 gen=${g} elapsedMs=${g}`;
 c.stderr.write(line(1).slice(0,24));c.stderr.write(line(1).slice(24)+'\n'+line(256)+'\n');
 c.stderr.write(line(256)+'\n'+line(512)+' EXTRA_PRIVATE_TEXT\n'+line(512,'999999999999')+'\n');
 for(const bad of [line(512).replace('gen=512','gen=-1'),line(512).replace('gen=512','gen=2'),line(512).replace('prompt=31','prompt=0000000031'),line(512).replace('elapsedMs=512','elapsedMs=-1'),line(512).replace('op='+op,'op=0'+op),'EXTRA '+line(512),line(512)+' '])c.stderr.write(bad+'\n');
 c.stderr.write('X'.repeat(9000)+line(512)+'\n');c.stderr.write('X'.repeat(9000));c.stderr.write(line(512)+'\n');
 c.stderr.write('[mlx-progress] op='+op+' prompt=PRIVATE gen=512 elapsedMs=3\n'+line(512)+'\r\n');
 const progress=logs.filter(s=>s.startsWith('[progress]'));assert.equal(progress.length,3);assert.ok(progress.every(s=>s.includes('worker='+worker)));
 assert.deepEqual(progress.map(s=>Number(/gen=(\d+)/.exec(s)![1])),[1,256,512]);assert.ok(!logs.join('\n').includes('PRIVATE'));assert.equal(f.clock.timers.size,1,'diagnostics do not clear the generation deadline');
 c.reply(w,{...success(w),model:selection.model});await pending;const settledCount=logs.length;c.stderr.write(line(768)+'\n');assert.equal(logs.length,settledCount);
 // Reviewer uses the same coding mode, but no Build response schema.
 const reviewer=f.runtime.chatCallerAIRuntime(messages,{...selection,maxTokens:2048},undefined,{...hooks,responseSchema:undefined});for(let i=0;i<10;i++)await flush();const rw=c.writes.filter(w=>w.op==='chat').at(-1)!;c.stderr.write(line(1,rw.id.split(':')[1])+'\n');assert.equal(logs.filter(s=>s.startsWith('[progress]')).length,3);c.reply(rw,{...success(rw),model:selection.model});await reviewer;
 for(const mode of ['chat','coding','reasoning'] as const){const ordinary=f.runtime.chatAIRuntime(messages,32,mode);for(let i=0;i<10;i++)await flush();const ow=c.writes.filter(w=>w.op==='chat').at(-1)!;c.stderr.write(line(1,ow.id.split(':')[1])+'\n');c.reply(ow);await ordinary;}
 assert.equal(logs.filter(s=>s.startsWith('[progress]')).length,3);
 const abort=new AbortController();const cancelled=f.runtime.chatCallerAIRuntime(messages,selection,abort.signal,hooks);const refused=assert.rejects(cancelled,/cancel/i);for(let i=0;i<10;i++)await flush();const cw=c.writes.filter(w=>w.op==='chat').at(-1)!;abort.abort();await flush();c.stderr.write(line(1,cw.id.split(':')[1])+'\n');assert.equal(logs.filter(s=>s.startsWith('[progress]')).length,3);c.reply(cw,{ok:false,cancelled:true,error:'cancelled'});await refused;
 await f.runtime.stopAIRuntime(0);
});
// int-1120 (B): the same validated counts feed the display-only live token hook; nothing else does.
test('live output tokens: only validated Build progress counts reach onOutputTokens, numbers only',async t=>{
 t.mock.method(console,'log',()=>{});
 const f=setup();const started=f.runtime.loadAIRuntime();await flush();const c=f.children[0];c.reply(c.writes[0],{...success(c.writes[0]),loaded:true,contextWindowTokens:131072});await started;
 const selection={provider:'local-mlx',model:fixtureModel.model,runtime:'mlx-lm',mode:'coding' as const,maxTokens:4096,temperature:0.2};
 c.respond=w=>{if(w.op==='count_tokens')c.reply(w,{ok:true,promptTokens:31,contextWindowTokens:131072});else if(w.op!=='chat')queueMicrotask(()=>c.reply(w));};
 const seen:unknown[]=[];const base={inspectWire:()=>{},beforeDispatch:async()=>{},contextAdmission:{beforeDispatch:async()=>{},settled:()=>{}},responseSchema:{anyOf:[{properties:{kind:{const:'zeroos.build-action'}}}]},onOutputTokens:(n:number)=>{seen.push(n);}};
 const pending=f.runtime.chatCallerAIRuntime(messages,selection,undefined,base);for(let i=0;i<10;i++)await flush();const w=c.writes.find(w=>w.op==='chat')!;const op=w.id.split(':')[1];
 assert.ok(!JSON.stringify(w).includes('onOutputTokens'),'the hook never reaches the wire');
 const line=(g:number,id=op)=>`[mlx-progress] op=${id} prompt=31 gen=${g} elapsedMs=${g}`;
 c.stderr.write(line(1)+'\n'+line(256)+'\n'+line(256)+'\n'+line(300)+'\n'+line(512)+' PRIVATE_TEXT\n'+line(512,'999999999999')+'\n'+line(512)+'\n');
 assert.deepEqual(seen,[1,256,512]);assert.ok(seen.every(n=>typeof n==='number'));
 c.reply(w,{...success(w),model:selection.model,text:'PRIVATE_REPLY_TEXT'});await pending;c.stderr.write(line(768)+'\n');assert.deepEqual(seen,[1,256,512],'nothing after the turn settles');
 // Reviewer (no Build schema) and ordinary chat never report live tokens.
 const reviewer=f.runtime.chatCallerAIRuntime(messages,{...selection,maxTokens:2048},undefined,{...base,responseSchema:undefined});for(let i=0;i<10;i++)await flush();const rw=c.writes.filter(w=>w.op==='chat').at(-1)!;c.stderr.write(line(1,rw.id.split(':')[1])+'\n');c.reply(rw,{...success(rw),model:selection.model});await reviewer;
 assert.deepEqual(seen,[1,256,512]);
 // A throwing display sink cannot alter the generation.
 const throwing=f.runtime.chatCallerAIRuntime(messages,selection,undefined,{...base,onOutputTokens:()=>{throw new Error('display sink failed');}});for(let i=0;i<10;i++)await flush();const tw=c.writes.filter(w=>w.op==='chat').at(-1)!;c.stderr.write(line(1,tw.id.split(':')[1])+'\n');c.reply(tw,{...success(tw),model:selection.model});assert.equal((await throwing).model,selection.model);
 await f.runtime.stopAIRuntime(0);
});
test('progress diagnostics stay bounded and never extend a timeout or rejoin a replaced worker',async t=>{
 const logs:string[]=[];t.mock.method(console,'log',(...args:unknown[])=>{logs.push(args.join(' '));});const f=setup();
 const start=f.runtime.loadAIRuntime();await flush();const old=f.children[0];old.reply(old.writes[0],{...success(old.writes[0]),loaded:true,contextWindowTokens:131072});await start;
 old.respond=w=>{if(w.op==='count_tokens')old.reply(w,{ok:true,promptTokens:31,contextWindowTokens:131072});};
 const selection={provider:'local-mlx',model:fixtureModel.model,runtime:'mlx-lm',mode:'coding' as const,maxTokens:4096,temperature:0.2};const hooks={inspectWire:()=>{},beforeDispatch:async()=>{},contextAdmission:{beforeDispatch:async()=>{},settled:()=>{}},responseSchema:{anyOf:[{properties:{kind:{const:'zeroos.build-action'}}}]}};
 const p=f.runtime.chatCallerAIRuntime(messages,selection,undefined,hooks);const rejected=assert.rejects(p,/timed out/);for(let i=0;i<10;i++)await flush();const wire=old.writes.find(w=>w.op==='chat')!;const op=wire.id.split(':')[1];
 for(const gen of [1,...Array.from({length:16},(_,i)=>(i+1)*256),4096,4352])old.stderr.write(`[mlx-progress] op=${op} prompt=31 gen=${gen} elapsedMs=${gen}\n`);
 assert.equal(logs.filter(s=>s.startsWith('[progress]')).length,17);f.clock.fire(240000);await rejected;await flush();
 const start2=f.runtime.loadAIRuntime();await flush();const fresh=f.children[1];fresh.reply(fresh.writes[0]);await start2;const n=logs.filter(s=>s.startsWith('[progress]')).length;
 old.stderr.emit('data',Buffer.from(`[mlx-progress] op=${op} prompt=31 gen=1 elapsedMs=1\n`));assert.equal(logs.filter(s=>s.startsWith('[progress]')).length,n);await f.runtime.stopAIRuntime(0);
});

test('Personal text prepares a cold selected worker once, then sends exact ordinary text wire',async()=>{
 const {runtime,children}=setup();assert.equal(typeof runtime.chatPersonalAIRuntime,'function','Personal ordinary runtime operation must exist');
 const model=runtime.getAIRuntimeStatus().model,seen:Wire[]=[], phases:(boolean|'waiting')[]=[];
 const cold=runtime.chatPersonalAIRuntime(messages,model,new AbortController().signal,()=>{},value=>phases.push(value));
 void cold.catch(()=>{});await flush();assert.equal(children.length,1,'cold Personal request starts the selected worker');
 const c=children[0];assert.deepEqual(c.writes.map(w=>w.op),['load']);assert.deepEqual(phases,[true]);
 c.respond=w=>queueMicrotask(()=>c.reply(w,w.op==='count_tokens'?{ok:true,promptTokens:4,contextWindowTokens:PERSONAL_WINDOW}:{...success(w),model,text:'cold answer'}));
 c.reply(c.writes[0]);assert.equal((await cold).text,'cold answer');assert.deepEqual(phases,[true,false]);
 c.respond=w=>{seen.push(w);queueMicrotask(()=>c.reply(w,w.op==='count_tokens'?{ok:true,promptTokens:4,contextWindowTokens:PERSONAL_WINDOW}:{...success(w),model,text:'final answer'}));};
 let checks=0;const result=await runtime.chatPersonalAIRuntime(messages,model,new AbortController().signal,()=>{checks++;});
 assert.equal(result.text,'final answer');assert.ok(checks>=2);assert.deepEqual(seen.map(w=>w.op),['count_tokens','chat']);
 const {id,protocol,...payload}=seen[1];assert.ok(id);assert.equal(protocol,1);assert.deepEqual(payload,{op:'chat',messages,maxTokens:2700,mode:'chat',requireContextAdmission:true,temperature:0.7,progressFrames:true},'parallel-gen-1: the reply asks for progress frames (stall limit)');await runtime.stopAIRuntime(0);
});

test('Personal successful reply stamps lastGenerationTps (exclusive path; batch shares checkPersonalReply)',async()=>{
 const {runtime,children}=setup();
 const loading=runtime.loadAIRuntime();await flush();const c=children[0];c.reply(c.writes[0]);await loading;
 const model=runtime.getAIRuntimeStatus().model;
 assert.equal(runtime.getAIRuntimeStatus().lastGenerationTps,undefined);
 c.respond=w=>queueMicrotask(()=>c.reply(w,w.op==='count_tokens'
  ? {ok:true,promptTokens:4,contextWindowTokens:PERSONAL_WINDOW}
  : {...success(w),model,text:'phone answer',generationTps:41.5,peakMemoryGb:12.25}));
 const reply=await runtime.chatPersonalAIRuntime(messages,model,new AbortController().signal,()=>{});
 assert.equal(reply.text,'phone answer');
 assert.equal(reply.generationTps,41.5);
 assert.equal(runtime.getAIRuntimeStatus().lastGenerationTps,41.5,'Overview must see Personal/phone samples');
 assert.equal(runtime.getAIRuntimeStatus().lastInferencePeakGb,12.25);
 const measuredAt=runtime.getAIRuntimeStatus().lastReplyAt;assert.equal(typeof measuredAt,'number');
 c.respond=w=>queueMicrotask(()=>c.reply(w,w.op==='count_tokens'
  ? {ok:true,promptTokens:4,contextWindowTokens:PERSONAL_WINDOW}
  : {...success(w),model,text:'unmeasured answer',peakMemoryGb:undefined,generationTps:undefined}));
 await runtime.chatPersonalAIRuntime(messages,model,new AbortController().signal,()=>{});
 assert.equal(runtime.getAIRuntimeStatus().lastInferencePeakGb,undefined,'a reply without its own peak clears the older figure');
 assert.equal(runtime.getAIRuntimeStatus().lastGenerationTps,undefined,'a reply without its own speed clears the older figure');
 assert.ok(runtime.getAIRuntimeStatus().lastReplyAt!>=measuredAt!,'and is recorded as the last completed reply');
 await runtime.stopAIRuntime(0);
});

test('Personal cancelled cold load stays owned and later requests reuse validated residency',async()=>{
 const {runtime,children}=setup(),selected=runtime.getAIRuntimeStatus().model,owner=new AbortController();
 const first=runtime.chatPersonalAIRuntime(messages,selected,owner.signal,()=>{}),refused=assert.rejects(first);
 await flush();const child=children[0];owner.abort();await refused;
 for(let i=0;i<4;i++){
  const cancel=new AbortController(),queued=runtime.chatPersonalAIRuntime(messages,selected,cancel.signal,()=>{}),done=assert.rejects(queued);
  cancel.abort();await done;
 }
 const later=runtime.chatPersonalAIRuntime(messages,selected,new AbortController().signal,()=>{});
 await flush();assert.equal(children.length,1);assert.deepEqual(child.writes.map(w=>w.op),['load']);assert.deepEqual(child.kills,[]);
 child.respond=w=>queueMicrotask(()=>child.reply(w,w.op==='count_tokens'?{ok:true,promptTokens:4,contextWindowTokens:PERSONAL_WINDOW}:{...success(w),model:selected}));
 child.reply(child.writes[0]);assert.equal((await later).text,'synthetic');
 assert.deepEqual(child.writes.map(w=>w.op),['load','count_tokens','chat']);assert.equal(children.length,1);
 await runtime.stopAIRuntime(0);
});
// parallel-gen-1 (Owner: waiting before admission does not count) replaces 'Personal deadline expires while queued and
// starts no replacement': the 600 s ceiling starts when a reply is admitted. Since parallel-gen-s2 D-3 (Owner, option A)
// a reply still waiting for admission is bounded by the 640 s HTTP deadline and then ends PERSONAL_TIMED_OUT.
test('Personal waiting in the queue has only the HTTP-deadline wait bound (D-3); the ceiling starts at admission and fails PERSONAL_TIMED_OUT',async()=>{
 const {runtime,children,clock}=setup(),selected=runtime.getAIRuntimeStatus().model;
 const local=runtime.loadAIRuntime();await flush();const child=children[0];
 const pending=runtime.chatPersonalAIRuntime(messages,selected,new AbortController().signal,()=>{});
 const refused=assert.rejects(pending,(error:unknown)=>(error as {code?:string}).code==='PERSONAL_TIMED_OUT');
 assert.deepEqual([...clock.timers.values()].map(t=>t.ms),[600000,PERSONAL_REPLY_LIMITS.httpMs],'only the Mac load deadline and the D-3 wait bound exist while the reply waits');
 child.respond=w=>{if(w.op==='count_tokens')queueMicrotask(()=>child.reply(w,{ok:true,promptTokens:1,contextWindowTokens:PERSONAL_WINDOW}));if(w.op==='cancel')queueMicrotask(()=>{child.reply(w);const chat=child.writes.find(x=>x.op==='chat')!;child.reply(chat,{ok:false,cancelled:true,error:'Generation cancelled',completionReason:'cancelled'});});};
 child.reply(child.writes[0]);await local;for(let i=0;i<5;i++)await flush();
 assert.deepEqual(child.writes.map(w=>w.op),['load','count_tokens','chat']);
 const ms=[...clock.timers.values()].map(t=>t.ms);assert.ok(ms.includes(PERSONAL_REPLY_LIMITS.ceilingMs)&&ms.includes(PERSONAL_REPLY_LIMITS.stallMs),'ceiling and stall run after admission');
 clock.fire(PERSONAL_REPLY_LIMITS.ceilingMs);await refused;assert.deepEqual(child.kills,[],'a confirmed cancel keeps the worker');
 await runtime.stopAIRuntime(0);
});
test('Personal Image checks health after policy without loading the text model',async()=>{
 let samples=0,swapRisingFast=true;
 const {runtime,children}=setup({sampleOptionalPolicy:async()=>{
  samples++;
  return evaluateRamAdmission(29.2,3.4,swapRisingFast,classifyRamPressure(29.2,36,3.4,swapRisingFast), defaultRamLimits(36));
 }});
 assert.equal(runtime.personalImageEligibility(),true);assert.equal(runtime.personalImageEngineState(),'idle');assert.equal(children.length,0);
 await assert.rejects(runtime.personalImageAIRuntime('denied',new AbortController().signal,()=>{}),/RAM Police/);
 assert.equal(runtime.personalImageEngineState(),'idle');assert.equal(children.length,0);swapRisingFast=false;
 const work=runtime.personalImageAIRuntime('cold worker then optional',new AbortController().signal,()=>{});
 await flush();const child=children[0];assert.equal(runtime.personalImageEngineState(),'starting');
 assert.deepEqual(child.writes.map(w=>w.op),['health']);child.reply(child.writes[0]);await flush();
 assert.equal(runtime.personalImageEngineState(),'starting');assert.equal(child.writes[1]?.op,'load_capability');
 child.reply(child.writes[1]);await flush();
 const pixels=Buffer.alloc(512*512*3,8);assert.equal(child.writes[2]?.op,'image');
 assert.equal(runtime.personalImageEngineState(),'ready');
 child.reply(child.writes[2],{ok:true,runtime:'mflux',mode:'image',rgb:pixels.toString('base64')});
 assert.deepEqual(await work,pixels);assert.equal(samples,3);await runtime.stopAIRuntime(0);
 assert.equal(runtime.personalImageEngineState(),'idle');
});

test('Personal runtime waits for pending local chat before count or generation',async t=>{
 const {runtime,children}=setup();const loading=runtime.loadAIRuntime();await flush();const c=children[0];c.reply(c.writes[0]);await loading;const model=runtime.getAIRuntimeStatus().model;
 let localWire:Wire|undefined;
 c.respond=w=>{if(w.op==='chat'&&Array.isArray(w.messages)&&w.messages[0]?.content==='LOCAL PENDING')localWire=w;else queueMicrotask(()=>c.reply(w,w.op==='count_tokens'?{ok:true,promptTokens:2,contextWindowTokens:PERSONAL_WINDOW}:{...success(w),model,text:'PERSONAL AFTER LOCAL'}));};
 const local=runtime.chatAIRuntime([{role:'user',content:'LOCAL PENDING'}],32,'chat');for(let i=0;i<10&&!localWire;i++)await flush();assert.ok(localWire,'real local runtime must own an outstanding chat');
 const start=c.writes.length,controller=new AbortController(),personal=runtime.chatPersonalAIRuntime([{role:'user',content:'PERSONAL WAITING'}],model,controller.signal,()=>{});
 void personal.catch(()=>{});
 // Always settle controlled work even when the queue-bypass mutant fails.
 t.after(async()=>{if(localWire)c.reply(localWire);await Promise.allSettled([local,personal]);await runtime.stopAIRuntime(0);});
 for(let i=0;i<10;i++)await flush();assert.deepEqual(c.writes.slice(start),[],'Personal count and chat must wait for local settlement');
 c.reply(localWire);await local;assert.equal((await personal).text,'PERSONAL AFTER LOCAL');assert.deepEqual(c.writes.slice(start).map(w=>w.op),['count_tokens','chat'],'Personal proceeds only after local settlement');assert.deepEqual(c.kills,[]);
});
test('Personal token overflow and late context drift refuse before generation',async()=>{
 const {runtime,children}=setup();assert.equal(typeof runtime.chatPersonalAIRuntime,'function');const loading=runtime.loadAIRuntime();await flush();const c=children[0];c.reply(c.writes[0]);await loading;const model=runtime.getAIRuntimeStatus().model;
 c.respond=w=>queueMicrotask(()=>c.reply(w,w.op==='count_tokens'?{ok:true,promptTokens:PERSONAL_WINDOW-PERSONAL_REPLY_LIMITS.maxTokens+1,contextWindowTokens:PERSONAL_WINDOW}:{...success(w),model}));
 await assert.rejects(runtime.chatPersonalAIRuntime(messages,model,new AbortController().signal,()=>{}),/context/i);assert.equal(c.writes.filter(w=>w.op==='chat').length,0);
 let live=true;c.respond=w=>queueMicrotask(()=>{if(w.op==='count_tokens'){live=false;c.reply(w,{ok:true,promptTokens:1,contextWindowTokens:PERSONAL_WINDOW});}else c.reply(w,{...success(w),model});});
 await assert.rejects(runtime.chatPersonalAIRuntime(messages,model,new AbortController().signal,()=>{if(!live)throw Error('scope drift');}),/scope drift/);assert.equal(c.writes.filter(w=>w.op==='count_tokens').length,2,'late drift happens after second token reply');assert.equal(c.writes.filter(w=>w.op==='chat').length,0,'late scope drift must prevent generation dispatch');await runtime.stopAIRuntime(0);
});
test('Personal ignored cancellation retains custody beyond acknowledgement and failed retirement',async()=>{
 const {runtime,children,clock}=setup();assert.equal(typeof runtime.chatPersonalAIRuntime,'function');const loading=runtime.loadAIRuntime();await flush();const c=children[0];c.reply(c.writes[0]);await loading;c.autoExit=false;
 c.respond=w=>{if(w.op==='count_tokens')queueMicrotask(()=>c.reply(w,{ok:true,promptTokens:1,contextWindowTokens:PERSONAL_WINDOW}));if(w.op==='cancel')queueMicrotask(()=>c.reply(w));};
 const controller=new AbortController();let settled=false;const work=runtime.chatPersonalAIRuntime(messages,runtime.getAIRuntimeStatus().model,controller.signal,()=>{});const result=work.then(()=>{settled=true;},()=>{settled=true;});await flush();
 assert.equal(c.writes.at(-1)!.op,'chat');assert.ok([...clock.timers.values()].some(t=>t.ms===PERSONAL_REPLY_LIMITS.stallMs)&&[...clock.timers.values()].some(t=>t.ms===PERSONAL_REPLY_LIMITS.ceilingMs),'parallel-gen-1: generation is bounded by the stall limit and the ceiling (was generationMs)');controller.abort();await flush();assert.equal(settled,false,'cancel acknowledgement is not settlement');
 clock.fire(1000);await flush();clock.fire(2000);await flush();clock.fire(1000);await flush();assert.deepEqual(c.kills,['SIGTERM','SIGKILL']);assert.equal(settled,false,'unconfirmed exit must retain original request custody');
 c.exit();await result;assert.equal(settled,true);assert.equal(runtime.getAIRuntimeStatus().loaded,false);
});

test('Personal token-count timeout retains custody until positive worker exit',async()=>{
 const {runtime,children,clock}=setup();const loading=runtime.loadAIRuntime();await flush();const c=children[0];c.reply(c.writes[0]);await loading;c.autoExit=false;
 let settled=false;const result=runtime.chatPersonalAIRuntime(messages,runtime.getAIRuntimeStatus().model,new AbortController().signal,()=>{}).then(()=>{settled=true;},()=>{settled=true;});await flush();assert.equal(c.writes.at(-1)!.op,'count_tokens');
 clock.fire(20000);await flush();clock.fire(2000);await flush();clock.fire(1000);await flush();assert.equal(settled,false,'count timeout cannot release unconfirmed custody');assert.equal(c.writes.filter(w=>w.op==='chat').length,0);c.exit();await result;
});
test('Personal cooperative cancellation settles without retiring a responsive worker',async()=>{
 const {runtime,children}=setup();const loading=runtime.loadAIRuntime();await flush();const c=children[0];c.reply(c.writes[0]);await loading;
 c.respond=w=>{if(w.op==='count_tokens')queueMicrotask(()=>c.reply(w,{ok:true,promptTokens:1,contextWindowTokens:PERSONAL_WINDOW}));};
 const controller=new AbortController(),work=runtime.chatPersonalAIRuntime(messages,runtime.getAIRuntimeStatus().model,controller.signal,()=>{}),rejected=assert.rejects(work,/cancelled/);await flush();const wire=c.writes.at(-1)!;controller.abort();c.reply(wire,{ok:false,cancelled:true,error:'cancelled'});await rejected;assert.deepEqual(c.kills,[]);assert.equal(runtime.getAIRuntimeStatus().loaded,true);await runtime.stopAIRuntime(0);
});
test('Supervisor runtime shutdown cannot release Personal custody before confirmed exit',async()=>{
 const {runtime,children,clock}=setup();const loading=runtime.loadAIRuntime();await flush();const c=children[0];c.reply(c.writes[0]);await loading;c.autoExit=false;
 c.respond=w=>{if(w.op==='count_tokens')queueMicrotask(()=>c.reply(w,{ok:true,promptTokens:1,contextWindowTokens:PERSONAL_WINDOW}));};
 let settled=false;const work=runtime.chatPersonalAIRuntime(messages,runtime.getAIRuntimeStatus().model,new AbortController().signal,()=>{}).catch(()=>{settled=true;});await flush();const stop=runtime.stopAIRuntime(0);await flush();clock.fire(2000);await flush();clock.fire(1000);await stop;assert.equal(settled,false,'early runtime invalidate cannot release Personal request');c.exit();await work;
});

test('Personal Image retains resident worker isolation and binds authority at dispatch and delivery',async()=>{
 const {runtime,c}=await optionalSetup(),signal=new AbortController().signal;
 await runtime.loadCapability('image');c.writes=[];
 let checks=0;
 await assert.rejects(runtime.personalImageAIRuntime('revoked before dispatch',signal,()=>{if(++checks===2)throw Error('grant changed');}),/grant changed/);
 assert.equal(c.writes.length,0);
 const expected=Buffer.alloc(512*512*3,91),good={ok:true,runtime:'mflux',mode:'image',rgb:expected.toString('base64')};
 c.respond=w=>queueMicrotask(()=>c.reply(w,good));
 assert.deepEqual(await runtime.personalImageAIRuntime('only this text',signal,()=>{}),expected);
 assert.deepEqual(Object.keys(c.writes[0]).sort(),['op','mode','personalRgb','prompt','width','height','steps','protocol','id'].sort());
 assert.equal(c.writes[0].personalRgb,true);assert.equal(c.writes[0].prompt,'only this text');
 let current=true;
 c.respond=w=>queueMicrotask(()=>{current=false;c.reply(w,good);});
 await assert.rejects(runtime.personalImageAIRuntime('late',signal,()=>{if(!current)throw Error('ended');}),/ended/);
 assert.equal(runtime.getAIRuntimeStatus().activeMode,undefined);
});

test('Personal Image cold optional admission with resident main loads the configured image once',async()=>{
 let samples=0;
 const {runtime,c}=await optionalSetup({sampleOptionalPolicy:async()=>{samples++;return {heavyWorkAllowed:true,reason:'allow'};}});
 const pixels=Buffer.alloc(512*512*3,71);
 c.respond=w=>queueMicrotask(()=>c.reply(w,w.op==='image'?{ok:true,runtime:'mflux',mode:'image',rgb:pixels.toString('base64')}:success(w)));
 for(let i=0;i<2;i++)assert.deepEqual(await runtime.personalImageAIRuntime('private synthetic tile',new AbortController().signal,()=>{}),pixels);
 assert.equal(samples,1);assert.deepEqual(c.writes.map(w=>w.op),['load_capability','image','image']);
 assert.equal(c.writes[0].capability,'image');assert.ok(c.writes.every(w=>w.outputPath===undefined));
 await runtime.stopAIRuntime(0);
 const stopped=setup({canAcceptOptionalWork:()=>false});await assert.rejects(stopped.runtime.personalImageAIRuntime('off',new AbortController().signal,()=>{}));assert.equal(stopped.children.length,0);
});
test('Personal Image rechecks authority, cancellation and lifecycle after cold capacity admission',async t=>{
 for(const reason of ['revoked','cancelled','shutdown','denied'] as const)await t.test(reason,async()=>{
  const entered=barrier(),resume=barrier(),abort=new AbortController();let valid=true,accepting=true;
  const {runtime,c}=await optionalSetup({canAcceptOptionalWork:()=>accepting,sampleOptionalPolicy:async()=>{entered.release();await resume.promise;return {heavyWorkAllowed:reason!=='denied',reason:'private policy detail'};}});
  const work=runtime.personalImageAIRuntime('never dispatch',abort.signal,()=>{if(!valid)throw Error('grant changed');});const refused=assert.rejects(work);
  await entered.promise;if(reason==='revoked')valid=false;if(reason==='cancelled')abort.abort();if(reason==='shutdown')accepting=false;resume.release();await refused;
  assert.equal(c.writes.length,0);await runtime.stopAIRuntime(0);
 });
});
test('Personal Image cancelled or revoked during load never dispatches an image and preserves physical custody',async t=>{
 for(const reason of ['revoked','cancelled','deadline'] as const)await t.test(reason,async()=>{
  const {runtime,c,clock}=await optionalSetup(),entered=barrier(),abort=new AbortController();let valid=true,settled=false;
  c.respond=w=>{if(w.op==='load_capability')entered.release();else if(w.op==='cancel')queueMicrotask(()=>c.reply(w));};
  const work=runtime.personalImageAIRuntime('never generate',abort.signal,()=>{if(!valid)throw Error('grant changed');});
  const refused=assert.rejects(work).then(()=>{settled=true;});await entered.promise;
  if(reason==='revoked')valid=false;else if(reason==='cancelled')abort.abort();else clock.fire(PERSONAL_REPLY_LIMITS.httpMs);
  await flush();assert.equal(settled,reason!=='revoked','cancel/deadline detaches caller; authority change is fenced at load settlement');
  assert.deepEqual(c.kills,[]);assert.equal(c.writes.some(w=>w.op==='cancel'),false);
  assert.equal([...clock.timers.values()].some(t=>t.ms===IMAGE_IDLE_MS),false,'detached load still owns the worker');
  c.reply(c.writes.find(w=>w.op==='load_capability')!);await refused;await flush();
  assert.equal([...clock.timers.values()].some(t=>t.ms===IMAGE_IDLE_MS),true,'idle timer starts at physical settlement');
  assert.equal(c.writes.filter(w=>w.op==='image').length,0);assert.equal(runtime.getAIRuntimeStatus().activeMode,undefined);await runtime.stopAIRuntime(0);
 });
});
test('Personal Image detached load remains owned and later request reuses it',async()=>{
 const {runtime,c}=await optionalSetup(),entered=barrier(),abort=new AbortController();
 c.respond=w=>{if(w.op==='load_capability')entered.release();};
 const work=runtime.personalImageAIRuntime('cancel slow loader',abort.signal,()=>{}),refused=assert.rejects(work);
 await entered.promise;abort.abort();await refused;
 const later=runtime.personalImageAIRuntime('later admitted image',new AbortController().signal,()=>{});
 await flush();assert.deepEqual(c.kills,[]);assert.deepEqual(c.writes.map(w=>w.op),['load_capability']);
 const pixels=Buffer.alloc(512*512*3,2);
 c.respond=w=>queueMicrotask(()=>c.reply(w,{ok:true,runtime:'mflux',mode:'image',rgb:pixels.toString('base64')}));
 c.reply(c.writes[0]);assert.deepEqual(await later,pixels);
 assert.deepEqual(c.writes.map(w=>w.op),['load_capability','image']);await runtime.stopAIRuntime(0);
});

test('Personal preparation cancellation detaches its caller without cancelling or replacing load',async()=>{
 const {runtime,children,clock}=setup(),abort=new AbortController(),model=runtime.getAIRuntimeStatus().model;
 let settled=false;const work=runtime.chatPersonalAIRuntime(messages,model,abort.signal,()=>{});
 const rejected=assert.rejects(work).then(()=>{settled=true;});await flush();const c=children[0];abort.abort();await flush();
 try {
  assert.equal(settled,true,'caller stops waiting while physical preparation remains owned');
  assert.deepEqual(c.writes.map(w=>w.op),['load']);assert.deepEqual(c.kills,[]);
  assert.ok([...clock.timers.values()].some(t=>t.ms===600000),'load retains independent runtime deadline');
  assert.equal([...clock.timers.values()].some(t=>[1000,30000,PERSONAL_REPLY_LIMITS.generationMs].includes(t.ms)),false,'no request cancel, retirement or generation deadline on load');
 } finally {c.reply(c.writes[0]);await rejected;await runtime.stopAIRuntime(0);}
});


// parallel-gen-1 replaces 'Personal cold deadline detaches at the overall deadline ...': a model load is preparation
// before admission, so no reply deadline runs during it (the caller's own Stop or connection loss still detaches it).
test('Personal cold load has no reply deadline (only the D-3 wait bound); a later caller waits for the same load and both are answered',async()=>{
 const {runtime,children,clock}=setup(),model=runtime.getAIRuntimeStatus().model;
 const work=runtime.chatPersonalAIRuntime(messages,model,new AbortController().signal,()=>{});
 await flush();const c=children[0];
 assert.deepEqual([...clock.timers.values()].map(t=>t.ms),[PERSONAL_REPLY_LIMITS.httpMs,600000],'only the D-3 wait bound and the load deadline run during the cold load');
 const later=runtime.chatPersonalAIRuntime(messages,model,new AbortController().signal,()=>{});await flush();
 assert.equal(children.length,1);assert.equal(c.writes.length,1);
 c.respond=w=>queueMicrotask(()=>c.reply(w,w.op==='count_tokens'?{ok:true,promptTokens:1,contextWindowTokens:PERSONAL_WINDOW}:{...success(w),model}));
 c.reply(c.writes[0]);await work;await later;assert.deepEqual(c.writes.map(w=>w.op),['load','count_tokens','chat','count_tokens','chat']);await runtime.stopAIRuntime(0);
});

test('Personal detached preparation timeout or Supervisor stop retains physical queue until worker exit',async t=>{
 for(const event of ['timeout','stop'] as const)await t.test(event,async()=>{
  const {runtime,children,clock}=setup(),model=runtime.getAIRuntimeStatus().model,abort=new AbortController();
  const first=runtime.chatPersonalAIRuntime(messages,model,abort.signal,()=>{}),cancelled=assert.rejects(first);
  await flush();const c=children[0];c.autoExit=false;abort.abort();await cancelled;
  let stopped:Promise<unknown>|undefined;
  if(event==='timeout')clock.fire(600000);else stopped=runtime.stopAIRuntime(0);
  await flush();clock.fire(2000);await flush();clock.fire(1000);await flush();
  if(stopped)await stopped;
  assert.deepEqual(c.kills,['SIGTERM','SIGKILL']);assert.equal(runtime.getAIRuntimeStatus().state,'error');
  const later=runtime.chatPersonalAIRuntime(messages,model,new AbortController().signal,()=>{});
  await flush();assert.equal(children.length,1,'replacement cannot overtake unconfirmed worker retirement');
  c.exit();await flush();assert.equal(children.length,2);const next=children[1];
  next.respond=w=>queueMicrotask(()=>next.reply(w,w.op==='count_tokens'?{ok:true,promptTokens:1,contextWindowTokens:PERSONAL_WINDOW}:{...success(w),model}));
  next.reply(next.writes[0]);await later;assert.equal(c.writes.some(w=>['count_tokens','chat'].includes(w.op)),false);await runtime.stopAIRuntime(0);
 });
});

test('Personal cold preparation records residency but refuses revoked authority before count',async()=>{
 const {runtime,children}=setup(),model=runtime.getAIRuntimeStatus().model;let valid=true;
 const work=runtime.chatPersonalAIRuntime(messages,model,new AbortController().signal,()=>{if(!valid)throw Error('revoked');}),refused=assert.rejects(work,/revoked/);
 await flush();const c=children[0];valid=false;c.reply(c.writes[0]);await refused;
 assert.equal(runtime.getAIRuntimeStatus().loaded,true);assert.deepEqual(c.writes.map(w=>w.op),['load']);assert.deepEqual(c.kills,[]);await runtime.stopAIRuntime(0);
});

test('Personal preparation distinguishes known missing dependencies from transient worker failure',async()=>{
 const unavailable=createAIRuntime({exists:()=>false,canAcceptOptionalWork:()=>true});
 await assert.rejects(unavailable.chatPersonalAIRuntime(messages,unavailable.getAIRuntimeStatus().model,new AbortController().signal,()=>{}),PersonalRuntimeUnavailableError);
 const {runtime,children}=setup(),model=runtime.getAIRuntimeStatus().model;
 const work=runtime.chatPersonalAIRuntime(messages,model,new AbortController().signal,()=>{});
 const refused=assert.rejects(work,error=>error instanceof Error&&error.message==='temporary load error'&&!(error instanceof PersonalRuntimeUnavailableError));
 await flush();const c=children[0];c.reply(c.writes[0],{ok:false,error:'temporary load error'});await refused;await runtime.stopAIRuntime(0);
});

test('Personal count cancellation still retires after1s and retains caller custody until exit',async()=>{
 const {runtime,children,clock}=setup(),loading=runtime.loadAIRuntime();await flush();const c=children[0];c.reply(c.writes[0]);await loading;c.autoExit=false;
 const abort=new AbortController();let settled=false;
 const work=runtime.chatPersonalAIRuntime(messages,runtime.getAIRuntimeStatus().model,abort.signal,()=>{}).then(()=>{settled=true;},()=>{settled=true;});
 await flush();assert.equal(c.writes.at(-1)?.op,'count_tokens');abort.abort();await flush();assert.equal(settled,false);
 assert.equal(c.writes.at(-1)?.op,'cancel');clock.fire(1000);await flush();clock.fire(2000);await flush();clock.fire(1000);await flush();
 assert.deepEqual(c.kills,['SIGTERM','SIGKILL']);assert.equal(settled,false);c.exit();await work;assert.equal(settled,true);
});

test('Desktop Imagine preparation protects both route awaits and a failed cold reload cannot interrupt a warm request', async t => {
  const {mkdtemp, mkdir, writeFile, rm} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const dataRoot = await mkdtemp(join(tmpdir(), 'imagine-preparation-'));
  t.after(() => rm(dataRoot, {recursive:true, force:true}));
  await mkdir(join(dataRoot,'assets','generated'), {recursive:true});
  let now=0, active=0, deny=false, stage='config', entered=barrier(), resume=barrier();
  const {runtime,c,clock}=await optionalSetup({
    imageIdleNow:()=>now, sampleOptionalPolicy:async()=>({heavyWorkAllowed:!deny,reason:'fixture'}),
  });
  t.after(()=>runtime.stopAIRuntime(0).then(()=>{}));
  let failConfig=false;
  const hold=async (name:string)=>{
    if(stage!==name)return;
    entered.release();await resume.promise;
    if(failConfig)throw Error('fixture config refused');
  };
  t.mock.module(new URL('./config.ts',import.meta.url).href,{namedExports:{
    ...await import('./config.js'),readConfig:async()=>{await hold('config');return {dataRoot};},
  }});
  t.mock.module(new URL('./assets.ts',import.meta.url).href,{namedExports:{
    ...await import('./assets.js'),assets:{
      assertGeneratedIdentityAvailable:()=>hold('asset'),
      recordGenerated:async(row:object,validate:()=>void)=>{validate();return {...row,createdAt:1,sha256:'fixture'};},
    },
  }});
  t.mock.module(new URL('./supervisor.ts',import.meta.url).href,{namedExports:{
    ...await import('./supervisor.js'),canAcceptAIRequests:()=>true,
    beginAIRequest:()=>{active++;return true;},endAIRequest:()=>{active--;},
  }});
  t.mock.module(new URL('./mlxRuntime.ts',import.meta.url).href,{namedExports:{...await import('./mlxRuntime.js'),...runtime}});
  // Re-evaluate the actual provider composition against this module's mocked MLX
  // singleton instead of injecting an unrelated hand-built provider into the route.
  const provider:typeof import('./modelProvider.js').localMlxProvider =
    (await import(new URL('./modelProvider.ts?image-preparation',import.meta.url).href)).localMlxProvider;
  t.mock.module(new URL('./modelProvider.ts',import.meta.url).href,{namedExports:{...await import('./modelProvider.js'),localMlxProvider:provider}});
  const {generate}=await import('./routes/aiRuntime.js');
  await runtime.loadCapability('image');
  assert.equal(provider.status().imageLoaded,true);
  deny=true;
  c.respond=w=>{
    if(w.op!=='image')return queueMicrotask(()=>c.reply(w));
    const file=String(w.outputPath);
    assert.equal(file.startsWith(join(dataRoot,'assets','generated')+'/'),true);
    void writeFile(file,'synthetic').then(()=>c.reply(w,{...success(w),imagePath:file}));
  };
  for (const wait of ['config','asset']) {
    stage=wait; entered=barrier();resume=barrier();c.writes=[];
    const timer=[...clock.timers.values()].find(row=>row.ms===IMAGE_IDLE_MS)!;
    assert.ok(timer);now+=IMAGE_IDLE_MS-1;
    let code=0;
    const request=generate({
      req:{method:'POST'},res:{},url:new URL('http://synthetic/ai-runtime/image'),
      readJson:async()=>({prompt:'synthetic',...(wait==='asset'?{imageContext:'conversation'}:{})}),sendJson:(_res:unknown,status:number)=>{code=status;},
    } as unknown as import('./routes/types.js').RouteContext);
    try {
      await Promise.race([entered.promise,request.then(()=>assert.fail('request did not reach '+wait))]);
      assert.equal(active,1);
      now++;
      timer.fn();await flush(); // include a late callback already dequeued by the clock
      assert.deepEqual(c.writes.map(w=>w.op),[]);
    } finally { resume.release();await request; }
    assert.equal(code,200);assert.equal(active,0);
    assert.deepEqual(c.writes.map(w=>w.op),['image']);
  }
  // Both refusal paths share the most recent physical deadline. No new image starts.
  now+=IMAGE_IDLE_MS-30;c.writes=[];
  for (const refusal of ['config','asset']) {
    stage=refusal;entered=barrier();resume=barrier();failConfig=refusal==='config';
    const abort=new AbortController();
    let code=0;
    const job=generate({
      req:{method:'POST'},res:{},url:new URL('http://synthetic/ai-runtime/image'),
      readJson:async()=>({prompt:'synthetic'}),sendJson:(_res:unknown,status:number)=>{code=status;},
    } as unknown as import('./routes/types.js').RouteContext,abort.signal);
    await Promise.race([entered.promise,job.then(()=>assert.fail('request bypassed '+refusal))]);
    if(!failConfig)abort.abort();
    now+=failConfig?10:20;
    await flush();assert.equal(c.writes.length,0);assert.equal(active,1);
    resume.release();await job;await flush();assert.equal(active,0);assert.ok(code>=400);
    if(failConfig)assert.deepEqual([...clock.timers.values()].map(t=>t.ms),[20]);
    else assert.deepEqual(c.writes.map(w=>w.op),['unload_capability']);
  }
});

test('Imagine preparation preserves the original deadline on refusal and one release cannot free another hold',async()=>{
  let now=0;
  const {runtime,c,clock}=await optionalSetup({imageIdleNow:()=>now});
  try {
    await runtime.loadCapability('image');c.writes=[];
    const stale=[...clock.timers.values()][0];
    now=IMAGE_IDLE_MS-30;
    const a=runtime.reserveImagePreparation(),b=runtime.reserveImagePreparation();
    a();a();stale.fn();await flush();
    assert.equal(clock.timers.size,0);assert.equal(c.writes.length,0);
    now+=10;b();b();
    assert.deepEqual([...clock.timers.values()].map(t=>t.ms),[20]);
    now+=20;stale.fn();await flush();assert.equal(c.writes.length,0);
    clock.fire(20);await flush();
    assert.deepEqual(c.writes.map(w=>w.op),['unload_capability']);
  } finally { await runtime.stopAIRuntime(0); }
});

test('Imagine preparation invalidates retirement already queued, final overdue release rechecks immediately',async()=>{
  const {runtime,c,advanceImageIdle}=await idleImageSetup();
  try {
    await runtime.loadCapability('image');c.writes=[];
    let counting!:Wire;
    const started=barrier();
    c.respond=w=>{
      if(w.op==='count_tokens'){counting=w;started.release();}
      else queueMicrotask(()=>c.reply(w));
    };
    const queued=runtime.countPromptTokens(messages);await started.promise;
    advanceImageIdle();
    const a=runtime.reserveImagePreparation();
    c.reply(counting);await queued;await flush();
    assert.deepEqual(c.writes.map(w=>w.op),['count_tokens']);
    a();
    const b=runtime.reserveImagePreparation(); // re-reserve before the queued release dispatches
    await flush();assert.deepEqual(c.writes.map(w=>w.op),['count_tokens']);
    b();b();await flush();
    assert.deepEqual(c.writes.map(w=>w.op),['count_tokens','unload_capability']);
  } finally {await runtime.stopAIRuntime(0);}
});

test('Imagine preparation uses the last physical completion even with publication and older preparations pending',async()=>{
  let now=0;
  const {runtime,c,clock}=await optionalSetup({imageIdleNow:()=>now});
  try {
    await runtime.loadCapability('image');c.writes=[];
    const a=runtime.reserveImagePreparation(),b=runtime.reserveImagePreparation();
    now=IMAGE_IDLE_MS;
    const dispatched=barrier();let image!:Wire;
    c.respond=w=>{if(w.op==='image'){image=w;dispatched.release();}else queueMicrotask(()=>c.reply(w));};
    const job=runtime.imageAIRuntime('synthetic','/synthetic/image');
    await dispatched.promise;
    now+=75;c.reply(image);await job;await flush();
    assert.equal(clock.timers.size,0);
    b();now+=100;assert.equal(clock.timers.size,0);
    a();assert.deepEqual([...clock.timers.values()].map(t=>t.ms),[IMAGE_IDLE_MS-100]);
    now+=IMAGE_IDLE_MS-100;clock.fire(IMAGE_IDLE_MS-100);await flush();
    assert.deepEqual(c.writes.map(w=>w.op),['image','unload_capability']);
  } finally {await runtime.stopAIRuntime(0);}
});

test('Imagine preparation cannot override an unresolved or disabled preference',async()=>{
  const wait=barrier();let now=0;
  const {runtime,c,clock}=await optionalSetup({imageIdleNow:()=>now,readImageIdleUnloadEnabled:async()=>{await wait.promise;return true;}});
  try {
    await runtime.loadCapability('image');c.writes=[];
    const a=runtime.reserveImagePreparation();now=IMAGE_IDLE_MS;
    a();await flush();assert.equal(clock.timers.size,0);assert.equal(c.writes.length,0);
    const b=runtime.reserveImagePreparation();
    runtime.setImageIdleUnloadEnabled(false);wait.release();await flush();
    b();await flush();assert.equal(clock.timers.size,0);assert.equal(c.writes.length,0);
    const d=runtime.reserveImagePreparation();runtime.setImageIdleUnloadEnabled(true);
    assert.equal(clock.timers.size,0);
    d();runtime.setImageIdleUnloadEnabled(false);await flush();
    assert.equal(clock.timers.size,0);assert.equal(c.writes.length,0);
  } finally {wait.release();await runtime.stopAIRuntime(0);}
});

for(const ending of ['stop','crash'])test('Imagine preparation cannot affect a replacement worker after '+ending,async()=>{
  let now=0;
  const {runtime,c,clock,children}=await optionalSetup({imageIdleNow:()=>now});
  try {
    await runtime.loadCapability('image');
    const stale=[...clock.timers.values()][0],release=runtime.reserveImagePreparation();
    if(ending==='stop')await runtime.stopAIRuntime(0);
    else {c.exit();await flush();}
    now=IMAGE_IDLE_MS;
    const start=runtime.startAIRuntime();await flush();
    const next=children[1];assert.ok(next);
    next.respond=w=>queueMicrotask(()=>next.reply(w));
    next.reply(next.writes[0]);await start;await runtime.loadAIRuntime();await runtime.loadCapability('image');
    next.writes=[];
    const fresh=runtime.reserveImagePreparation();
    release();release();stale.fn();await flush();
    assert.equal(next.writes.length,0);assert.equal(clock.timers.size,0);
    fresh();assert.deepEqual([...clock.timers.values()].map(t=>t.ms),[IMAGE_IDLE_MS]);
    now+=IMAGE_IDLE_MS;clock.fire(IMAGE_IDLE_MS);await flush();
    assert.deepEqual(next.writes.map(w=>w.op),['unload_capability']);
  }finally{await runtime.stopAIRuntime(0);}
});

test('Imagine preparation cannot cancel an already dispatched retirement or bypass a cold-load refusal',async()=>{
  let now=0,permitted=true;
  const {runtime,c,clock}=await optionalSetup({
    imageIdleNow:()=>now,sampleOptionalPolicy:async()=>({heavyWorkAllowed:permitted,reason:'fixture'}),
  });
  try {
    await runtime.loadCapability('image');c.writes=[];permitted=false;
    const sent=barrier();let unload!:Wire;
    c.respond=w=>{if(w.op==='unload_capability'){unload=w;sent.release();}else queueMicrotask(()=>c.reply(w));};
    now=IMAGE_IDLE_MS;clock.fire(IMAGE_IDLE_MS);await sent.promise;
    const release=runtime.reserveImagePreparation();
    const rejected=assert.rejects(runtime.imageAIRuntime('synthetic','/synthetic/image'),/RAM Police denied/);
    await flush();assert.deepEqual(c.writes.map(w=>w.op),['unload_capability']);
    c.reply(unload);await rejected;release();await flush();
    assert.deepEqual(c.writes.map(w=>w.op),['unload_capability']);
    assert.equal(runtime.getAIRuntimeStatus().imageLoaded,false);
    assert.equal(clock.timers.size,0);
  } finally {await runtime.stopAIRuntime(0);}
});
