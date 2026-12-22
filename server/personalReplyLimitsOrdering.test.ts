// W47 / streaming slice S1: the Personal reply timeouts must stay ordered so each
// layer settles before the one outside it gives up:
//   count + generation + cancel grace + worker retirement  <  httpMs  <  clientMs  <  proxySeconds*1000
// Sources (all imported, never copied):
//   shared/contracts/personalReply.ts:2   countMs, generationMs, cancelGraceMs, httpMs, clientMs, proxySeconds
//   server/mlxRuntime.ts:555,560,564      count/generation dispatch timeouts and the cancel grace before retire
//   server/mlxWorkerChannel.ts:214-216    retire(): SIGTERM wait, then SIGKILL wait (measured below with a fake child)
//   server/privateListener.ts:44          httpMs deadline;  client/personalClient.ts:39  clientMs abort
//   server/privateTransport.ts:38         Caddy `write ${proxySeconds}s`
// parallel-gen-1 (contract: ceilingMs 600 s everywhere): a phone reply is bounded by its ceiling (from admission, which
// covers the token count) plus the batched Stop grace before retirement, so the ladder is now
//   ceilingMs + batchCancelGraceMs + worker retirement < httpMs (640 s) < clientMs (650 s) < proxySeconds (655 s);
// the old count + generationMs line still holds for the Personal image generation.
// S-2/S-3 (audit a724eb6): a batched Stop on a STUCK worker (no frame for stallMs) retires it after the ceiling plus a
// full stuck check, which may end after httpMs. That is safe because the HTTP deadline now DETACHES the reply (it
// keeps running, settles and stays readable by GET /chat/requests); batchBackstopMs bounds that path.
// Margins: MIN_SERVER_MARGIN_MS stays 1000 (the 145 s/144 s step of the 256-token build). better-chats-1 raised the
// limits (Owner's GO t696u) and parallel-gen-1 raised them again (ceiling 600 s): ceiling + batch cancel grace + worker
// retirement < httpMs 640 s < clientMs 650 s < proxySeconds 655 s (shared/contracts/personalReply.ts), so every margin
// here still holds. (batch-failure-1, CR 69183 L-5: was the stale 270/300/305 s line.)
// Deterministic: fake child, manual clock, no model, no network, no sleeps.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { PERSONAL_REPLY_LIMITS } from "../shared/contracts/personalReply.js";
import { WorkerChannel, type Clock } from "./mlxWorkerChannel.js";
import { privateCaddyfile } from "./privateTransport.js";

const MIN_SERVER_MARGIN_MS = 1000;
const MIN_CLIENT_MARGIN_MS = 5000;
const MIN_PROXY_MARGIN_MS = 5000;

class TestClock {
  next = 0; timers = new Map<number, { fn: () => void; ms: number }>();
  clock: Clock = { set: (fn, ms) => { const id = ++this.next; this.timers.set(id, { fn, ms }); return id as unknown as ReturnType<typeof setTimeout>; },
    clear: id => { this.timers.delete(id as unknown as number); } };
}
class StubbornChild extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); kills: string[] = [];
  stdin = new Writable({ write: (_c, _e, cb) => cb() });
  kill(signal: string) { this.kills.push(signal); return true; }
  asChild() { return this as unknown as ChildProcessWithoutNullStreams; }
}
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise<void>(r => setImmediate(r)); };

/** Worst-case wall time retire() waits for a worker that ignores SIGTERM and SIGKILL. */
async function measuredRetirementMs() {
  const time = new TestClock(), child = new StubbornChild();
  const channel = new WorkerChannel(child.asChild(), () => {}, time.clock);
  const done = channel.retire(new Error("ordering probe"));
  let total = 0;
  for (let step = 0; step < 10; step++) {
    await flush();
    const pending = [...time.timers];
    if (!pending.length) break;
    assert.equal(pending.length, 1, "retirement waits on one timer at a time");
    const [id, timer] = pending[0]; time.timers.delete(id); total += timer.ms; timer.fn();
  }
  assert.equal(await done, false, "stubborn worker is reported as not terminated");
  assert.deepEqual(child.kills, ["SIGTERM", "SIGKILL"]);
  return total;
}

const L = PERSONAL_REPLY_LIMITS;
const proxyMs = () => L.proxySeconds * 1000;

test("limits are positive integers", () => {
  for (const key of ["countMs", "generationMs", "cancelGraceMs", "batchCancelGraceMs", "stallMs", "ceilingMs", "batchBackstopMs", "httpMs", "clientMs", "proxySeconds"] as const)
    assert.ok(Number.isSafeInteger(L[key]) && L[key] > 0, `limits are positive integers: ${key}=${L[key]}`);
});

test("worker retirement overhead is measured, not copied", async () => {
  const retire = await measuredRetirementMs();
  assert.ok(retire > 0 && retire <= 10_000, `worker retirement overhead is measured, not copied: ${retire} ms`);
});

test("server run fits inside httpMs with margin", async () => {
  const run = L.countMs + L.generationMs + L.cancelGraceMs + await measuredRetirementMs();
  assert.ok(run < L.httpMs, `server run fits inside httpMs with margin: run ${run} ms must be < httpMs ${L.httpMs} ms`);
  assert.ok(L.httpMs - run >= MIN_SERVER_MARGIN_MS, `server run fits inside httpMs with margin: margin ${L.httpMs - run} ms must be >= ${MIN_SERVER_MARGIN_MS} ms`);
});

test("parallel-gen-1: a reply's ceiling, batched Stop grace and retirement fit inside httpMs with margin", async () => {
  const run = L.ceilingMs + Math.max(L.batchCancelGraceMs, L.cancelGraceMs) + await measuredRetirementMs();
  assert.equal(L.ceilingMs, 600000, "one ceiling value (approved contract)");
  assert.ok(L.stallMs < L.ceilingMs, "the stall limit is shorter than the ceiling");
  assert.ok(L.countMs < L.ceilingMs, "the token count fits inside the ceiling it is part of");
  assert.ok(run < L.httpMs && L.httpMs - run >= MIN_SERVER_MARGIN_MS, `ceiling run ${run} ms must end >= ${MIN_SERVER_MARGIN_MS} ms before httpMs ${L.httpMs}`);
});

test("S-2: the batched dispatch backstop comes after the ceiling and a full stuck check (stall + one re-check)", () => {
  assert.equal(L.batchBackstopMs, L.ceilingMs + L.stallMs + 2 * L.batchCancelGraceMs);
  assert.ok(L.batchBackstopMs > L.ceilingMs + L.stallMs + L.batchCancelGraceMs, "the stuck check finishes before the backstop");
  assert.ok(L.stallMs % L.batchCancelGraceMs === 0, "the stuck check counts whole re-check intervals");
});

test("httpMs precedes clientMs with margin", () => {
  assert.ok(L.httpMs < L.clientMs, `httpMs precedes clientMs with margin: httpMs ${L.httpMs} must be < clientMs ${L.clientMs}`);
  assert.ok(L.clientMs - L.httpMs >= MIN_CLIENT_MARGIN_MS, `httpMs precedes clientMs with margin: margin ${L.clientMs - L.httpMs} ms must be >= ${MIN_CLIENT_MARGIN_MS} ms`);
});

test("clientMs precedes proxySeconds with margin", () => {
  assert.ok(L.clientMs < proxyMs(), `clientMs precedes proxySeconds with margin: clientMs ${L.clientMs} must be < proxy ${proxyMs()} ms`);
  assert.ok(proxyMs() - L.clientMs >= MIN_PROXY_MARGIN_MS, `clientMs precedes proxySeconds with margin: margin ${proxyMs() - L.clientMs} ms must be >= ${MIN_PROXY_MARGIN_MS} ms`);
});

test("Caddy reply write deadline is proxySeconds", () => {
  const settings = { address: "127.0.0.1", socket: "/private/tmp/example/control/api.sock", caDirectory: "/private/tmp/example/tls" };
  const write = /^\s*write (\d+)s$/m.exec(privateCaddyfile({ ...settings, personalReplies: true }))?.[1];
  assert.equal(Number(write), L.proxySeconds, "Caddy reply write deadline is proxySeconds");
});
