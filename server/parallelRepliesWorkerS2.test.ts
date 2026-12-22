// S-2 (BA audits a724eb6 and 815f9f2): one account's Stop during a long prompt read must not restart the shared
// worker for everyone. This runs the REAL worker process (mlxRuntimeWorker.py: protocol, batch scheduler, stdout
// framing) behind the real Node runtime and channel, with only mlx-lm's BatchGenerator faked
// (parallelRepliesWorkerFixture.py). The test holds each engine step (a held step = one long prompt-read chunk) and
// drives Node's timers with a manual clock. No model, no MLX, no network.
import { workerSnapshot } from "./fixtures/workerSnapshot.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn as realSpawn, type ChildProcess, type spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Writable } from "node:stream";
import { PERSONAL_REPLY_LIMITS as L } from "../shared/contracts/personalReply.js";
import { createAIRuntime } from "./mlxRuntime.js";
import type { Clock } from "./mlxWorkerChannel.js";

const FIXTURE = fileURLToPath(new URL("./parallelRepliesWorkerFixture.py", import.meta.url));
type Frame = { id: string; op: string; kind?: string; generationTokens?: number; ok?: boolean; cancelled?: boolean; text?: string };
class TestClock {
  next = 0; timers = new Map<number, { fn: () => void; ms: number }>();
  clock: Clock = { set: (fn, ms) => { const id = ++this.next; this.timers.set(id, { fn, ms }); return id as unknown as ReturnType<typeof setTimeout>; },
    clear: id => { this.timers.delete(id as unknown as number); } };
  fire(ms: number) { const found = [...this.timers].find(([, t]) => t.ms === ms); assert.ok(found, `Missing ${ms} timer`); this.timers.delete(found[0]); found[1].fn(); }
  count(ms: number) { return [...this.timers.values()].filter(t => t.ms === ms).length; }
}
const tick = () => new Promise<void>(r => setTimeout(r, 5));
async function until(what: string, ok: () => boolean, ms = 8000) { const end = Date.now() + ms; while (!ok()) { assert.ok(Date.now() < end, `timed out waiting: ${what}`); await tick(); } }
const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

function setup(dir: string) {
  const clock = new TestClock(), frames: Frame[] = [], wire: Record<string, unknown>[] = [], kills: string[] = [];
  let child: ChildProcess | undefined, buffer = "";
  const runtime = createAIRuntime({ approvedModel: workerSnapshot(dir), canAcceptOptionalWork: () => true, sampleOptionalPolicy: async () => ({ heavyWorkAllowed: true, reason: "synthetic allow" }), exists: () => true,
    clock: clock.clock, personalConcurrency: () => 4,
    spawn: ((_python: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
      assert.equal(child, undefined, "one worker for the whole test");
      const c = realSpawn("python3", ["-B", FIXTURE, "--private-model-channel"], { env: { ...options.env, PYTHONDONTWRITEBYTECODE: "1" }, stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"] });
      c.stdout!.on("data", (chunk: Buffer) => { buffer += chunk.toString(); let n; while ((n = buffer.indexOf("\n")) >= 0) { frames.push(JSON.parse(buffer.slice(0, n)) as Frame); buffer = buffer.slice(n + 1); } });
      c.stderr!.resume();
      const write = c.stdin!.write.bind(c.stdin!);
      c.stdin!.write = ((chunk: string, ...rest: unknown[]) => { for (const line of String(chunk).split("\n").filter(Boolean)) wire.push(JSON.parse(line) as Record<string, unknown>); return (write as (...a: unknown[]) => boolean)(chunk, ...rest); }) as typeof c.stdin.write;
      const kill = c.kill.bind(c); c.kill = ((signal?: NodeJS.Signals) => { kills.push(String(signal)); return kill(signal); }) as typeof c.kill;
      child = c; return c;
    }) as unknown as typeof spawn });
  const model = runtime.getAIRuntimeStatus().model;
  const ask = (content: string, signal = new AbortController().signal) => runtime.chatPersonalAIRuntime([{ role: "user", content }], model, signal, () => {});
  const idOf = (content: string) => wire.find(w => w.op === "chat" && (w.messages as { content: string }[])[0].content === content)?.id as string | undefined;
  const progressOf = (content: string) => frames.filter(f => f.kind === "progress" && f.id === idOf(content)).length;
  const finalOf = (id?: string) => frames.find(f => f.id === id && f.kind === undefined);
  const step = (n = 1) => (child!.stdio[4] as Writable).write(Buffer.alloc(n));
  const stop = async () => { (child?.stdio[4] as Writable | undefined)?.end(); await runtime.stopAIRuntime(0); if (child && child.exitCode === null && child.signalCode === null) await new Promise(r => child!.once("exit", r)); };
  return { runtime, clock, frames, wire, kills, ask, idOf, progressOf, finalOf, step, stop, child: () => child };
}

test("S-2 real worker: a Stop held up by a 50 s prompt-read step is applied after it, without restarting the worker; the other account's reply finishes", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "s2-worker-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = setup(dir);
  try {
    await f.runtime.loadAIRuntime();
    const b = f.ask("B"); // account 2: its 10-token prompt is read one token per step, then 'efghi' + EOS
    await until("B in the batch", () => f.progressOf("B") >= 1);
    f.step(12); await until("B is generating", () => f.frames.some(x => x.id === f.idOf("B") && x.kind === "progress" && (x.generationTokens ?? 0) >= 1));
    const stopA = new AbortController(), a = f.ask("L", stopA.signal); // account 1: a long prompt read
    const stopped = assert.rejects(a, (e: unknown) => (e as { cancelled?: boolean }).cancelled === true);
    await until("A joined", () => f.idOf("L") !== undefined);
    f.step(1); await until("A is reading its prompt", () => f.progressOf("L") >= 1);
    // The engine is now held inside next() (A's next prompt chunk): Stop arrives mid-step.
    const bFramesBefore = f.progressOf("B");
    stopA.abort();
    await until("the worker acknowledged the cancel", () => f.frames.some(x => x.op === "cancel" && x.ok === true));
    assert.equal(f.finalOf(f.idOf("L")), undefined, "A is not removed before the running step ends");
    for (let i = 1; i <= 5; i++) { f.clock.fire(L.batchCancelGraceMs); await tick(); }
    assert.deepEqual(f.kills, [], "50 s of one long step after a Stop: no restart (the 10 s grace before S-2 restarted it here)");
    assert.equal(f.progressOf("B"), bFramesBefore, "no step completed meanwhile");
    f.step(1); // the long step ends: B gets its liveness frame, then A is removed between steps
    await stopped;
    assert.equal(f.finalOf(f.idOf("L"))?.cancelled, true, "A settled cancelled by the worker itself");
    assert.ok(f.progressOf("B") > bFramesBefore);
    assert.equal(f.clock.count(L.batchCancelGraceMs), 0, "the settled Stop clears its stuck check");
    f.step(50);
    assert.equal((await b).text, "efghi", "the other account's reply completes normally");
    assert.deepEqual(f.kills, []); assert.equal(f.child()!.exitCode, null, "the same worker is still running");
  } finally { await f.stop(); }
});

test("S-2 real worker: a worker held in one step for the full stall limit after a Stop is stuck: it is retired and the other reply fails RESTARTED", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "s2-worker-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = setup(dir);
  try {
    await f.runtime.loadAIRuntime();
    const b = f.ask("B"), restarted = assert.rejects(b, code("PERSONAL_RUNTIME_RESTARTED"));
    await until("B in the batch", () => f.progressOf("B") >= 1);
    const stopA = new AbortController(), a = f.ask("L", stopA.signal), stopped = assert.rejects(a);
    await until("A joined", () => f.idOf("L") !== undefined);
    f.step(1); await until("A admitted", () => f.progressOf("L") >= 1);
    stopA.abort();
    await until("the worker acknowledged the cancel", () => f.frames.some(x => x.op === "cancel" && x.ok === true));
    const checks = L.stallMs / L.batchCancelGraceMs;
    for (let i = 1; i < checks; i++) { f.clock.fire(L.batchCancelGraceMs); await tick(); assert.deepEqual(f.kills, [], `not yet after check ${i}`); }
    f.clock.fire(L.batchCancelGraceMs);
    assert.deepEqual(f.kills, ["SIGTERM"], "D-1: the cancel acknowledgement is not engine progress; retired at exactly the stall limit");
    await stopped; await restarted;
  } finally { await f.stop(); }
});
