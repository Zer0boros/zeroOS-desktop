// B1 seed lane: the optional per-request seed flows provider -> runtime -> the existing worker queue,
// and an unseeded caller request is identical to the base wire. No model, no worker process.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createModelProvider, verifyCallerWire } from "./modelProvider.js";
import { createAIRuntime } from "./mlxRuntime.js";
import { fixtureLoadIdentity, fixtureModel } from "./mlxBoundModel.fixture.js";
import { parseCallerSeed, CALLER_SEED_LIMIT } from "./callerContracts.js";
import type { Clock, Payload } from "./mlxWorkerChannel.js";

type Wire = Payload & { id: string; protocol: number };
const clock: Clock = { set: () => 0 as unknown as ReturnType<typeof setTimeout>, clear: () => {} };
class FakeChild extends EventEmitter {
  readonly control = new PassThrough();
  readonly stdio = [null, null, null, this.control];
  stdout = new PassThrough(); stderr = new PassThrough(); writes: Wire[] = []; exitCode: number | null = null;
  respond?: (wire: Wire) => void;
  stdin = new Writable({ write: (chunk, _e, cb) => { const w = JSON.parse(chunk.toString()) as Wire; this.writes.push(w); this.respond?.(w); cb(); } });
  kill() { queueMicrotask(() => { this.exitCode = 0; this.emit("exit", 0, "SIGTERM"); }); return true; }
  reply(wire: Wire, result: Record<string, unknown>) { this.stdout.write(JSON.stringify({ ...result, protocol: 1, id: wire.id, op: wire.op }) + "\n"); }
  asChild() { return this as unknown as ChildProcessWithoutNullStreams; }
}
const flush = async () => { await new Promise<void>(r => setImmediate(r)); };
const messages = [{ role: "user" as const, content: "synthetic question" }];
const schema = { anyOf: [{ properties: { kind: { const: "zeroos.build-action" } } }] };

async function setup(echo: (wire: Wire) => Record<string, unknown> = w => (w.seed !== undefined ? { seed: w.seed, temperature: w.temperature } : {})) {
  const children: FakeChild[] = [];
  const runtime = createAIRuntime({ approvedModel: fixtureModel, canAcceptOptionalWork: () => true, sampleOptionalPolicy: async () => ({ heavyWorkAllowed: true, reason: "synthetic" }), exists: () => true, clock,
    spawn: (() => { const c = new FakeChild(); children.push(c); return c.asChild(); }) as unknown as typeof spawn });
  const start = runtime.startAIRuntime(); await flush(); const child = children[0];
  child.reply(child.writes[0], { ok: true, device: "cpu", loaded: false, reasoningAvailable: true, visionAvailable: true, imageAvailable: true }); await start;
  child.respond = wire => queueMicrotask(() => {
    if (wire.op === "load") child.reply(wire, { ...fixtureLoadIdentity, ok: true, loaded: true, loadSeconds: 0, reasoningAvailable: true, visionAvailable: true, imageAvailable: true });
    else if (wire.op === "count_tokens") child.reply(wire, { ok: true, modelReceipt: fixtureModel.modelFingerprint, promptTokens: 3, contextWindowTokens: 4096 });
    else if (wire.op === "drop_coding_prompt_cache") child.reply(wire, { ok: true, codingPromptCacheId: wire.codingPromptCacheId, cleared: true });
    else if (wire.op === "chat") child.reply(wire, { ok: true, text: "{}", model: fixtureModel.model, modelReceipt: fixtureModel.modelFingerprint, runtime: "mlx-lm", mode: wire.mode, thinkingHidden: false,
      callerResponseFormat: "json-object", promptTps: 11.5, generationTps: 22.25, peakMemoryGb: 7.125, completionReason: "eos", ...echo(wire) });
  });
  const loaded = await runtime.loadAIRuntime();
  assert.equal(loaded.model, fixtureModel.model);
  assert.equal(loaded.modelSnapshot, fixtureModel.modelSnapshot);
  const provider = createModelProvider(runtime);
  const selection = { provider: provider.id, model: runtime.getAIRuntimeStatus().model, runtime: "mlx-lm", mode: "coding" as const, maxTokens: 64, temperature: 0.2 };
  const wires: string[] = [];
  const hooks = { responseSchema: schema, inspectWire: (w: string) => { wires.push(w); }, beforeDispatch: async () => {}, contextAdmission: { beforeDispatch: async () => {}, settled: () => {} } };
  return { runtime, provider, selection, hooks, child, wires, chats: () => child.writes.filter(w => w.op === "chat") };
}
// Node 26 returns one buffered chunk per read(); drain every buffered control line.
const readControl = (control: { read(): Buffer | null }) => { const parts: Buffer[] = []; for (let part = control.read(); part !== null; part = control.read()) parts.push(part); return Buffer.concat(parts); };

const strip = (w: Wire) => { const { id: _id, ...rest } = w; return rest; };

test("seed validation: integer 0 <= seed < 2^32, everything else refused", () => {
  for (const ok of [0, 1, 42, CALLER_SEED_LIMIT - 1]) assert.equal(parseCallerSeed(ok), ok);
  for (const bad of [-1, CALLER_SEED_LIMIT, 1.5, NaN, Infinity, -0.5, "1", null, true, 2 ** 53, [1], {}]) assert.throws(() => parseCallerSeed(bad), /CALLER_INVALID_SEED/, String(bad));
});

test("unseeded caller wire is identical to the base shape (no seed key) and worker metrics pass through", async () => {
  const f = await setup();
  const reply = await f.provider.generateCaller!(messages, f.selection, undefined, f.hooks);
  const wire = f.chats().at(-1)!;
  assert.deepEqual(Object.keys(strip(wire)).sort(), ["callerResponseFormat", "callerResponseSchema", "maxTokens", "messages", "mode", "op", "protocol", "requireContextAdmission", "temperature"].sort());
  assert.equal(wire.seed, undefined); assert.equal(wire.temperature, 0.2);
  // The selection and per-operation grants belong on the separate control channel.
  const control = readControl(f.child.control) as Buffer;
  const grants = control.toString("utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
  assert.deepEqual(grants[0].model, fixtureModel);
  assert.ok(grants.some(grant => grant.op === "load" && grant.id === f.child.writes.find(w => w.op === "load")?.id));
  assert.ok(grants.some(grant => grant.op === "chat" && grant.mode === "coding" && grant.id === wire.id));
  assert.deepEqual(JSON.parse(f.wires.at(-1)!), wire, "inspected wire is the dispatched wire");
  assert.equal(reply.promptTps, 11.5); assert.equal(reply.generationTps, 22.25); assert.equal(reply.peakMemoryGb, 7.125);
  await f.runtime.stopAIRuntime(0);
});

test("seed plumbs to the worker request on the same queue; seeded wire = base wire + seed only", async () => {
  const f = await setup();
  await f.provider.generateCaller!(messages, f.selection, undefined, f.hooks);
  const base = strip(f.chats().at(-1)!);
  await f.provider.generateCaller!(messages, f.selection, undefined, { ...f.hooks, seed: 123456789 });
  const seeded = f.chats().at(-1)!;
  assert.equal(seeded.seed, 123456789);
  const { seed: _seed, ...rest } = strip(seeded);
  assert.deepEqual(rest, base, "only the seed key is added; temperature stays 0.2");
  assert.equal(seeded.temperature, 0.2);
  await f.provider.generateCaller!(messages, f.selection, undefined, { ...f.hooks, seed: 0 });
  assert.equal(f.chats().at(-1)!.seed, 0, "seed 0 is a seed, not absent");
  // one worker process, one channel: every request went to the same child
  assert.equal(new Set(f.chats().map(w => w.id.split(":")[0])).size, 1);
  await f.runtime.stopAIRuntime(0);
});

test("invalid seeds are refused before any worker write", async () => {
  const f = await setup();
  const count = f.child.writes.length;
  for (const seed of [-1, 2 ** 32, 0.5, Number.NaN]) {
    await assert.rejects(f.provider.generateCaller!(messages, f.selection, undefined, { ...f.hooks, seed }), /SEED|unavailable|invalid/i);
    await assert.rejects(f.runtime.chatCallerAIRuntime(messages, f.selection, undefined, { ...f.hooks, seed }), /SEED/);
  }
  assert.equal(f.child.writes.length, count);
  await f.runtime.stopAIRuntime(0);
});

test("a seeded reply without the matching seed/temperature echo is refused (never silently unseeded)", async () => {
  for (const echo of [() => ({}), (w: Wire) => ({ seed: Number(w.seed) + 1, temperature: w.temperature }), (w: Wire) => ({ seed: w.seed, temperature: 0.7 })]) {
    const f = await setup(echo);
    await assert.rejects(f.provider.generateCaller!(messages, f.selection, undefined, { ...f.hooks, seed: 7 }), /seed/i);
    await f.runtime.stopAIRuntime(0);
  }
});

test("verifyCallerWire: seed key is required exactly when a seed is given", () => {
  const selection = { provider: "local-mlx", model: "m", runtime: "mlx-lm", mode: "coding" as const, maxTokens: 64, temperature: 0.2 };
  const base = { op: "chat", messages, maxTokens: 64, mode: "coding", requireContextAdmission: true, temperature: 0.2, protocol: 1, id: "w:1", callerResponseFormat: "json-object" };
  verifyCallerWire(JSON.stringify(base), messages, selection);
  verifyCallerWire(JSON.stringify({ ...base, seed: 5 }), messages, selection, undefined, 5);
  assert.throws(() => verifyCallerWire(JSON.stringify({ ...base, seed: 5 }), messages, selection), /KEYS/);
  assert.throws(() => verifyCallerWire(JSON.stringify(base), messages, selection, undefined, 5), /KEYS/);
  assert.throws(() => verifyCallerWire(JSON.stringify({ ...base, seed: 6 }), messages, selection, undefined, 5), /WIRE_SEED/);
});

test('prompt-cache wire is available only to the scoped seeded Build benchmark', async () => {
  const bench = { id: '10aa5678-1234-4234-8234-000000000001', mode: 'reuse' as const };
  const metrics = { fullTokens: 2400, reusedTokens: 2048, prefillMs: 720, retainedBytes: 1024 };
  const f = await setup(wire => ({ seed: wire.seed, temperature: wire.temperature, benchPromptMetrics: metrics }));
  const prior = process.env.ZEROOS_CODING_CACHE_BENCH_ID;
  try {
    delete process.env.ZEROOS_CODING_CACHE_BENCH_ID;
    const opts = { ...f.hooks, seed: 11, benchPromptCache: bench };
    const before = f.child.writes.length;
    await assert.rejects(f.provider.generateCaller!(messages, f.selection, undefined, opts), /experiment is unavailable/);
    assert.equal(f.child.writes.length, before);
    process.env.ZEROOS_CODING_CACHE_BENCH_ID = bench.id;
    await assert.rejects(f.provider.generateCaller!(messages, f.selection, undefined, { ...opts, seed: undefined }), /BENCH_CACHE_CALL/);
    await assert.rejects(f.provider.generateCaller!(messages, f.selection, undefined, { ...opts, responseSchema: {} }), /experiment is unavailable/);
    assert.equal(f.child.writes.length, before);
    const reply = await f.provider.generateCaller!(messages, f.selection, undefined, opts);
    const wire = f.chats().at(-1)!;
    assert.deepEqual(wire.benchPromptCache, bench);
    assert.deepEqual(reply.benchPromptMetrics, metrics);
    assert.throws(() => verifyCallerWire(JSON.stringify(wire), messages, f.selection, schema, 11), /KEYS/);
    assert.throws(() => verifyCallerWire(JSON.stringify(wire), messages, f.selection, schema, 11, { ...bench, mode: 'fresh' }), /WIRE_BENCH_CACHE/);
  } finally {
    if (prior === undefined) delete process.env.ZEROOS_CODING_CACHE_BENCH_ID;
    else process.env.ZEROOS_CODING_CACHE_BENCH_ID = prior;
    await f.runtime.stopAIRuntime(0);
  }
});

test('a normal Coding Build keeps one cache lease on its worker and clears it by exact ID', async () => {
  const f = await setup();
  try {
    const lease = f.provider.openCodingPromptCache!();
    assert.ok(lease);
    assert.equal(f.provider.openCodingPromptCache!(), undefined);
    const hooks = { ...f.hooks, codingPromptCacheId: lease.id };
    const before = f.child.writes.length;
    await assert.rejects(f.provider.generateCaller!(messages, f.selection, undefined, { ...hooks, responseSchema:{}}), /cache scope/);
    assert.equal(f.child.writes.length, before);
    await f.provider.generateCaller!(messages, f.selection, undefined, hooks);
    await f.provider.generateCaller!(messages, f.selection, undefined, f.hooks);
    assert.deepEqual(f.chats().map(wire => wire.codingPromptCacheId), [lease.id, undefined]);
    await Promise.all([lease.close(), lease.close()]);
    assert.deepEqual(f.child.writes.filter(w => w.op === 'drop_coding_prompt_cache').map(w => w.codingPromptCacheId), [lease.id]);
    await assert.rejects(f.provider.generateCaller!(messages, f.selection, undefined, hooks), /cache scope/);
    const next = f.provider.openCodingPromptCache!();
    assert.ok(next && next.id !== lease.id);
    await next.close();
  } finally {
    await f.runtime.stopAIRuntime(0);
  }
});

test('cache cleanup can settle while an unrelated unscoped generation is still active', async () => {
  const f = await setup();
  try {
    const lease = f.provider.openCodingPromptCache!()!;
    await f.provider.generateCaller!(messages, f.selection, undefined, { ...f.hooks, codingPromptCacheId: lease.id });
    const respond = f.child.respond!;
    let held: Wire | undefined;
    f.child.respond = wire => {
      if (wire.op === 'chat' && wire.codingPromptCacheId === undefined) held = wire;
      else respond(wire);
    };
    const unrelated = f.provider.generateCaller!(messages, f.selection, undefined, f.hooks);
    for (let poll=0; !held && poll<20; poll++) await flush();
    assert.ok(held);
    await lease.close();
    assert.equal(f.child.exitCode, null);
    assert.equal(f.child.writes.some(w => w.op === 'cancel'), false);
    assert.equal(f.child.writes.at(-1)?.op, 'drop_coding_prompt_cache');
    respond(held);
    await unrelated;
  } finally {
    await f.runtime.stopAIRuntime(0);
  }
});

test('a cache scope closed during final admission never dispatches that generation', async () => {
  const f = await setup();
  try {
    const lease = f.provider.openCodingPromptCache!()!;
    let resume!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const boundary = new Promise<void>(resolve => { entered = resolve; });
    const attempt = f.provider.generateCaller!(messages, f.selection, undefined, {
      ...f.hooks, codingPromptCacheId: lease.id, beforeDispatch: async () => { entered(); await gate; },
    });
    await boundary;
    await lease.close();
    resume();
    await assert.rejects(attempt, /closed before dispatch/);
    assert.equal(f.chats().length, 0);
  } finally {
    await f.runtime.stopAIRuntime(0);
  }
});

test('a closed cache lease still fences a successor until its scoped call settles', async () => {
  const f = await setup();
  try {
    const lease = f.provider.openCodingPromptCache!()!;
    const respond = f.child.respond!;
    let held: Wire | undefined;
    f.child.respond = wire => {
      if (wire.op === 'chat') held = wire;
      else respond(wire);
    };
    const generating = f.provider.generateCaller!(messages, f.selection, undefined, { ...f.hooks, codingPromptCacheId: lease.id });
    for (let poll=0; !held && poll<20; poll++) await flush();
    assert.ok(held);
    await lease.close();
    assert.equal(f.provider.openCodingPromptCache!(), undefined);
    respond(held);
    await generating;
    const next = f.provider.openCodingPromptCache!();
    assert.ok(next && next.id !== lease.id);
    await next.close();
  } finally {
    await f.runtime.stopAIRuntime(0);
  }
});
