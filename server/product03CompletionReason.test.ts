// PRODUCT-03: explicit, validated completionReason (eos|length|cancelled|failed) from the
// worker envelope through the Personal runtime and provider. Deterministic: fake child,
// manual clock, no model, no sleeps. The 1 s cancel grace is asserted unchanged; the reply cap is pinned at 2700 tokens (better-chats-1, was 256).
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createModelProvider } from "./modelProvider.js";
import { fixtureLoadIdentity, fixtureModel } from "./mlxBoundModel.fixture.js";
import { createAIRuntime } from "./mlxRuntime.js";
import { validResult, type Clock, type Payload } from "./mlxWorkerChannel.js";
import { PERSONAL_REPLY_LIMITS, COMPLETION_REASONS, isCompletionReason } from "../shared/contracts/personalReply.js";

type Wire = Payload & { id: string; protocol: number };
class TestClock {
  next = 0; timers = new Map<number, { fn: () => void; ms: number }>();
  clock: Clock = { set: (fn, ms) => { const id = ++this.next; this.timers.set(id, { fn, ms }); return id as unknown as ReturnType<typeof setTimeout>; },
    clear: id => { this.timers.delete(id as unknown as number); } };
  has(ms: number) { return [...this.timers.values()].some(t => t.ms === ms); }
  fire(ms: number) { const found = [...this.timers].find(([, t]) => t.ms === ms); assert.ok(found, `Missing ${ms} timer`); this.timers.delete(found[0]); found[1].fn(); }
}
class FakeChild extends EventEmitter {
  stdio = [null, null, null, new Writable({ write(_chunk, _encoding, done) { done(); } })];
  stdout = new PassThrough(); stderr = new PassThrough(); writes: Wire[] = []; kills: string[] = []; exitCode: number | null = null; autoExit = true;
  respond?: (wire: Wire) => void;
  stdin = new Writable({ write: (chunk, _e, cb) => { const w = JSON.parse(chunk.toString()) as Wire; this.writes.push(w); this.respond?.(w); cb(); } });
  kill(signal: string) { this.kills.push(signal); if (this.autoExit) queueMicrotask(() => this.exit()); return true; }
  exit() { this.exitCode = 0; this.emit("exit", 0, "SIGTERM"); }
  reply(w: Wire, r: Record<string, unknown>) { this.stdout.write(JSON.stringify({
    ...(w.op === "load" ? fixtureLoadIdentity : {}),
    ...(w.op === "chat" || w.op === "count_tokens" ? { modelReceipt: fixtureModel.modelFingerprint } : {}),
    ...r, protocol: 1, id: w.id, op: w.op }) + "\n"); }
  asChild() { return this as unknown as ChildProcessWithoutNullStreams; }
}
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise<void>(r => setImmediate(r)); };
const messages = [{ role: "user" as const, content: "PERSONAL" }];
async function ready() {
  const clock = new TestClock(), children: FakeChild[] = [];
  const runtime = createAIRuntime({ approvedModel: fixtureModel, personalConcurrency: () => 1, canAcceptOptionalWork: () => true, sampleOptionalPolicy: async () => ({ heavyWorkAllowed: true, reason: "synthetic" }), exists: () => true, clock: clock.clock,
    spawn: (() => { const c = new FakeChild(); children.push(c); return c.asChild(); }) as unknown as typeof spawn });
  const loading = runtime.loadAIRuntime(); await flush(); const c = children[0];
  c.reply(c.writes[0], { ok: true, loaded: true, loadSeconds: 0, reasoningAvailable: true, visionAvailable: true, imageAvailable: true }); await loading;
  const model = runtime.getAIRuntimeStatus().model;
  const chat = (w: Wire, extra: Record<string, unknown>) => ({ ok: true, text: "final", model, runtime: "mlx-lm", mode: "chat", thinkingHidden: false, ...extra });
  return { runtime, c, clock, model, chat };
}
function answer(f: Awaited<ReturnType<typeof ready>>, chatReply: (w: Wire) => Record<string, unknown> | undefined) {
  f.c.respond = w => queueMicrotask(() => { if (w.op === "count_tokens") f.c.reply(w, { ok: true, promptTokens: 4, contextWindowTokens: 4096 });
    else if (w.op === "chat") { const r = chatReply(w); if (r) f.c.reply(w, r); } });
}

test("product03 contract: closed set and unchanged grace/cap", () => {
  assert.deepEqual([...COMPLETION_REASONS], ["eos", "length", "cancelled", "failed"]);
  for (const v of ["", "stop", "truncated", "EOS", 1, null, undefined]) assert.equal(isCompletionReason(v), false, String(v));
  assert.equal(PERSONAL_REPLY_LIMITS.cancelGraceMs, 1000); assert.equal(PERSONAL_REPLY_LIMITS.maxTokens, 2700);
});

test("product03 channel: completionReason is closed, chat-only and consistent with ok/cancelled", () => {
  const p = { op: "chat", mode: "chat" } as Payload, ok = { ok: true, text: "t", model: "m", runtime: "mlx-lm", mode: "chat", thinkingHidden: false };
  assert.equal(validResult({ ...ok, completionReason: "eos" }, p), true);
  assert.equal(validResult({ ...ok, completionReason: "length" }, p), true);
  assert.equal(validResult(ok, p), true, "absence tolerated at the channel; Personal runtime requires it");
  for (const bad of ["cancelled", "failed", "truncated", "stop", "", 0, null]) assert.equal(validResult({ ...ok, completionReason: bad }, p), false, `ok with ${String(bad)}`);
  assert.equal(validResult({ ok: false, error: "c", cancelled: true, completionReason: "cancelled" }, p), true);
  assert.equal(validResult({ ok: false, error: "f", completionReason: "failed" }, p), true);
  assert.equal(validResult({ ok: false, error: "c", cancelled: true, completionReason: "failed" }, p), false);
  assert.equal(validResult({ ok: false, error: "f", completionReason: "cancelled" }, p), false);
  assert.equal(validResult({ ok: false, error: "f", completionReason: "eos" }, p), false);
  assert.equal(validResult({ ok: false, error: "f", completionReason: "aborted" }, p), false);
  assert.equal(validResult({ ok: true, text: "t", model: "m", runtime: "mlx-vlm", mode: "chat", thinkingHidden: false, completionReason: "eos" }, { op: "vision", mode: "chat" } as Payload), false);
});

for (const reason of ["eos", "length"] as const) test(`product03 runtime+provider carry ${reason} end to end`, async () => {
  const f = await ready(); answer(f, w => f.chat(w, { completionReason: reason, generationTokens: 2700, finishReason: reason === "eos" ? "stop" : "length" }));
  const reply = await f.runtime.chatPersonalAIRuntime(messages, f.model, new AbortController().signal, () => {});
  assert.equal(reply.completionReason, reason);
  const sent = f.c.writes.find(w => w.op === "chat")!; assert.equal(sent.maxTokens, 2700);
  const provider = createModelProvider(f.runtime); answer(f, w => f.chat(w, { completionReason: reason }));
  assert.equal((await provider.personalText!(messages, new AbortController().signal, () => {})).completionReason, reason);
  assert.deepEqual(f.c.kills, []); await f.runtime.stopAIRuntime(0);
});

test("product03 runtime refuses a reply without a confirmed completion and retires on unknown values", async () => {
  const f = await ready(); answer(f, w => f.chat(w, {}));
  await assert.rejects(f.runtime.chatPersonalAIRuntime(messages, f.model, new AbortController().signal, () => {}), /completion unconfirmed/);
  assert.deepEqual(f.c.kills, [], "absent reason is a refusal, not a protocol fault");
  answer(f, w => f.chat(w, { completionReason: "truncated" }));
  await assert.rejects(f.runtime.chatPersonalAIRuntime(messages, f.model, new AbortController().signal, () => {}), /Invalid MLX response envelope/);
  await flush(); assert.ok(f.c.kills.length > 0, "unknown reason is a protocol fault: owned worker retired"); await f.runtime.stopAIRuntime(0);
});

test("product03 provider re-validates the runtime reply", async () => {
  const f = await ready(); const provider = createModelProvider(f.runtime);
  for (const completionReason of [undefined, "cancelled", "truncated"]) {
    f.runtime.chatPersonalAIRuntime = async (_m, model) => ({ ok: true, text: "x", model, runtime: "mlx-lm", mode: "chat", thinkingHidden: false, ...(completionReason ? { completionReason } : {}) } as never);
    await assert.rejects(provider.personalText!(messages, new AbortController().signal, () => {}), /completion unconfirmed/, String(completionReason));
  }
  await f.runtime.stopAIRuntime(0);
});

test("product03 cooperative cancel: worker's cancelled reply settles within the unchanged 1 s grace", async () => {
  const f = await ready(); let chatWire: Wire | undefined;
  f.c.respond = w => queueMicrotask(() => { if (w.op === "count_tokens") f.c.reply(w, { ok: true, promptTokens: 4, contextWindowTokens: 4096 });
    else if (w.op === "chat") chatWire = w; else if (w.op === "cancel") { f.c.reply(w, { ok: true, cancelled: true, targetId: w.targetId });
      f.c.reply(chatWire!, { ok: false, cancelled: true, error: "Generation cancelled", completionReason: "cancelled" }); } });
  const controller = new AbortController(); const work = f.runtime.chatPersonalAIRuntime(messages, f.model, controller.signal, () => {}); void work.catch(() => {});
  await flush(); assert.ok(chatWire); controller.abort(); assert.equal(f.clock.has(1000), true, "grace timer is exactly 1000 ms");
  await assert.rejects(work, (e: Error & { cancelled?: boolean }) => e.cancelled === true || /cancel|abort/i.test(e.message));
  assert.equal(f.clock.has(1000), false, "grace timer cleared on settlement"); assert.deepEqual(f.c.kills, [], "responsive worker kept");
  await f.runtime.stopAIRuntime(0);
});

test("product03 ignored cancel: owned worker replaced at the 1 s grace, settlement only after exit", async () => {
  const f = await ready(); f.c.autoExit = false; let settled = false;
  f.c.respond = w => queueMicrotask(() => { if (w.op === "count_tokens") f.c.reply(w, { ok: true, promptTokens: 4, contextWindowTokens: 4096 }); });
  const controller = new AbortController(); const work = f.runtime.chatPersonalAIRuntime(messages, f.model, controller.signal, () => {}); work.then(() => { settled = true; }, () => { settled = true; });
  await flush(); controller.abort(); await flush(); f.clock.fire(1000); await flush();
  assert.ok(f.c.kills.length > 0, "fallback kills the owned worker"); assert.equal(settled, false, "no settlement before positive exit");
  f.c.exit(); await flush(); assert.equal(settled, true); await assert.rejects(work);
  const late = f.c.writes.find(w => w.op === "chat")!; f.c.reply(late, f.chat(late, { completionReason: "eos" })); await flush();
  assert.equal(f.runtime.getAIRuntimeStatus().loaded, false, "late reply from a retired worker publishes nothing");
  await f.runtime.stopAIRuntime(0);
});
