// server-fix-1120 (Owner via Coordinator, 20 Nov 2026 17:40 CET): the Mac worker limit fits the Mac reply cap.
// b69187 let Mac chat write 2700 tokens (routes/aiRuntime.ts) while chatAIRuntime kept a fixed 180 s limit, after which
// the worker channel retires the worker. Synthetic workers only; no inference runs.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createAIRuntime, chatRuntimeTimeoutMs, MAC_CHAT_TIMEOUT } from "./mlxRuntime.js";
import { fixtureLoadIdentity, fixtureModel } from "./mlxBoundModel.fixture.js";
import type { Clock, Payload } from "./mlxWorkerChannel.js";
import { PERSONAL_REPLY_LIMITS } from "../shared/contracts/personalReply.js";

type Wire = Payload & { id: string; protocol: number };
class TestClock {
  next = 0; timers = new Map<number, { fn: () => void; ms: number }>();
  clock: Clock = {
    set: (fn, ms) => { const id = ++this.next; this.timers.set(id, { fn, ms }); return id as unknown as ReturnType<typeof setTimeout>; },
    clear: id => { this.timers.delete(id as unknown as number); },
  };
  has(ms: number) { return [...this.timers.values()].some(t => t.ms === ms); }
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
  asChild() { return this as unknown as ChildProcessWithoutNullStreams; }
}
function ok(p: Payload): Record<string, unknown> {
  if (p.op === "health") return { ok: true, device: "cpu", loaded: false, reasoningAvailable: true, visionAvailable: true, imageAvailable: true };
  if (p.op === "load") return { ...fixtureLoadIdentity, ok: true, loaded: true, loadSeconds: 0, reasoningAvailable: true, visionAvailable: true, imageAvailable: true };
  return { ok: true, text: "synthetic", model: fixtureModel.model, modelReceipt: fixtureModel.modelFingerprint, runtime: "mlx-lm", mode: p.mode, thinkingHidden: false, peakMemoryGb: 0, generationTps: 0, completionReason: "eos" };
}
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise<void>(r => setImmediate(r)); };
async function setup(approved = true) {
  const clock = new TestClock(), children: FakeChild[] = [];
  const runtime = createAIRuntime({ approvedModel: approved ? fixtureModel : undefined,
    canAcceptOptionalWork: () => true, sampleOptionalPolicy: async () => ({ heavyWorkAllowed: true, reason: "synthetic allow" }),
    exists: () => true, clock: clock.clock, spawn: (() => { const c = new FakeChild(); children.push(c); return c.asChild(); }) as unknown as typeof spawn });
  const started = runtime.startAIRuntime(); await flush();
  const c = children[0]; c.respond = wire => { if (wire.op !== "chat") queueMicrotask(() => c.reply(wire, ok(wire))); };
  c.reply(c.writes[0], ok(c.writes[0])); await started;
  return { runtime, c, clock };
}
const messages = [{ role: "user", content: "synthetic long question" }];

test("the Mac chat limit scales with maxTokens at the 10 tok/s floor, is capped, and never drops below the old limits", () => {
  assert.deepEqual({ ...MAC_CHAT_TIMEOUT, minimumMs: { ...MAC_CHAT_TIMEOUT.minimumMs } },
    { baseMs: 60_000, floorTokensPerSecond: 10, ceilingMs: 300_000, minimumMs: { chat: 180_000, coding: 240_000, reasoning: 300_000 } });
  // Short requests keep the old limit (or more).
  for (const n of [1, 7, 768, 1200]) assert.equal(chatRuntimeTimeoutMs("chat", n), 180_000, `chat ${n}`);
  assert.equal(chatRuntimeTimeoutMs("coding", 768), 240_000);
  assert.equal(chatRuntimeTimeoutMs("reasoning", 768), 300_000);
  // Scales between: base 60 s + maxTokens / 10 tok/s.
  assert.equal(chatRuntimeTimeoutMs("chat", 1500), 210_000);
  assert.equal(chatRuntimeTimeoutMs("chat", 2048), 264_800);
  // The b69187 Mac cap (2700, the same as the phone's) reaches the ceiling; larger requests stay capped.
  assert.equal(chatRuntimeTimeoutMs("chat", PERSONAL_REPLY_LIMITS.maxTokens), 300_000);
  assert.equal(chatRuntimeTimeoutMs("chat", 1_000_000), 300_000);
  // Reasoning and Coding keep their fixed limits (the ZER0 caller's 4096-token coding run stays at 240 s).
  for (const n of [1, 768, 2700, 4096, 100_000]) { assert.equal(chatRuntimeTimeoutMs("coding", n), 240_000); assert.equal(chatRuntimeTimeoutMs("reasoning", n), 300_000); }
  // Monotonic, and a 2700-token reply at the measured worst case (15 tok/s = 180 s decode) plus prefill fits.
  let last = 0; for (let n = 1; n <= 5000; n += 37) { const v = chatRuntimeTimeoutMs("chat", n); assert.ok(v >= last); last = v; }
  assert.ok(chatRuntimeTimeoutMs("chat", 2700) > 2700 / 15 * 1000 + 60_000);
  // Nonsense maxTokens never shortens the limit.
  for (const n of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(chatRuntimeTimeoutMs("chat", n), 180_000);
});

test("the Mac ceiling stays inside the phone's D-3A wait, so a phone reply queued behind a long Mac reply is not cut short by it", () => {
  // A phone reply waiting for admission ends PERSONAL_TIMED_OUT at httpMs (D-3A). The longest Mac reply must end first.
  assert.ok(MAC_CHAT_TIMEOUT.ceilingMs < PERSONAL_REPLY_LIMITS.httpMs);
  // The phone's own ceiling and stall limit are separate from the Mac limit and unchanged.
  assert.equal(PERSONAL_REPLY_LIMITS.ceilingMs, 600_000); assert.equal(PERSONAL_REPLY_LIMITS.stallMs, 60_000);
});

test("unbound Mac chat is refused before dispatch or a reply timeout", async () => {
  const { runtime, c, clock } = await setup(false);
  try {
    await assert.rejects(runtime.chatAIRuntime(messages, 2700, "chat"), /A current bound model operation is required/);
    assert.deepEqual(c.writes.map(w => w.op), ["health"]);
    assert.ok(!clock.has(180_000) && !clock.has(300_000));
  } finally {
    await runtime.stopAIRuntime(0);
  }
});

for (const [maxTokens, expected] of [[768, 180_000], [2700, 300_000]] as const) {
  test(`chatAIRuntime dispatches a ${maxTokens}-token Mac chat with a ${expected / 1000} s worker limit`, async () => {
    const { runtime, c, clock } = await setup();
    const reply = runtime.chatAIRuntime(messages, maxTokens, "chat"); await flush();
    const chat = c.writes.find(w => w.op === "chat"); assert.ok(chat, "the chat reached the worker");
    assert.equal(chat.maxTokens, maxTokens);
    assert.ok(clock.has(expected), `a ${expected} ms limit is armed`);
    if (expected !== 180_000) assert.ok(!clock.has(180_000), "the old fixed 180 s limit is gone for long replies");
    c.reply(chat, ok(chat)); assert.equal((await reply).text, "synthetic");
    await runtime.stopAIRuntime(0);
  });
}

test("a long Mac reply that is still running at 180 s is not retired; the scaled limit still ends a stuck one", async () => {
  const { runtime, c, clock } = await setup();
  const reply = runtime.chatAIRuntime(messages, 2700, "chat"); const settled = assert.rejects(reply, /timed out/); await flush();
  assert.equal(c.kills.length, 0);
  clock.fire(300_000); await settled; assert.ok(c.kills.length >= 1, "a stuck worker is still retired at the scaled limit");
  await runtime.stopAIRuntime(0).catch(() => undefined);
});

test("source: chatAIRuntime derives its limit from chatRuntimeTimeoutMs (no fixed per-mode literal)", () => {
  const source = readFileSync(new URL("./mlxRuntime.ts", import.meta.url), "utf8");
  assert.match(source, /const timeout = chatRuntimeTimeoutMs\(mode, maxTokens\);/);
  assert.doesNotMatch(source, /mode === "reasoning" \? 300_000 : mode === "coding" \? 240_000 : 180_000/);
});
