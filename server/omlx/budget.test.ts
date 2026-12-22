import assert from 'node:assert/strict';
import test from 'node:test';
import { OmlxMemoryBudget } from './budget.js';
import { classifyRamPressure, evaluateRamAdmission } from '../ramPolice.js';
import { defaultRamLimits } from '../../shared/contracts/runtimePreferences.js';

const normal = () => ({ sampledAt: new Date().toISOString(), headroomGb: 16, pressureLevel: 'normal' as const,
  swapRisingFast: false, policy: { heavyWorkAllowed: true, optionalLoadHeadroomGb: 8, highHeadroomGb: 6 } });
const signal = () => new AbortController().signal;
const claim = (requestGb: number, modelKey = 'model-1', weightsGb = 3) => ({ modelKey, requestGb, weightsGb });

test('one resident model charge plus separate request charges preserves FIFO', async () => {
  const budget = new OmlxMemoryBudget({ maxReservedGb: 6, sample: async () => normal() });
  try {
    const first = await budget.acquire(claim(2), signal(), 1000);
    const order: number[] = [];
    const second = budget.acquire(claim(2), signal(), 1000).then(lease => { order.push(2); return lease; });
    const third = budget.acquire(claim(1), signal(), 1000).then(lease => { order.push(3); return lease; });
    await Promise.resolve();
    assert.deepEqual(order, []);
    first.release();
    const grants = await Promise.all([second, third]);
    assert.deepEqual(order, [2, 3]);
    first.release();
    grants.forEach(lease => lease.release());
  } finally { budget.close(); }
});

test('a model remains reserved without requests until retirement is proven', async () => {
  const budget = new OmlxMemoryBudget({ maxReservedGb: 6, sample: async () => normal() });
  try {
    const first = await budget.acquire(claim(1), signal(), 1000);
    first.release();
    await assert.rejects(budget.acquire(claim(1, 'model-2'), signal(), 12), { kind: 'pressure' });
    const second = budget.acquire(claim(1, 'model-2'), signal(), 1000);
    first.retire();
    (await second).release();
  } finally { budget.close(); }
});

test('late cleanup cannot retire a replacement with the same identity', async () => {
  const budget = new OmlxMemoryBudget({ maxReservedGb: 6, maxConcurrent: 1, sample: async () => normal() });
  try {
    const old = await budget.acquire(claim(1), signal(), 1000);
    budget.retireModel('model-1');
    const replacement = await budget.acquire(claim(1), signal(), 1000);
    old.retire();
    old.release();
    await assert.rejects(budget.acquire(claim(1), signal(), 12), { kind: 'pressure' });
    const next = budget.acquire(claim(1), signal(), 1000);
    replacement.release();
    (await next).release();
  } finally { budget.close(); }
});

test('RAM Police policy, freshness and optional margin apply before a sidecar load', async () => {
  let observe: () => ReturnType<typeof normal> = () => ({ ...normal(), policy: { ...normal().policy, heavyWorkAllowed: false } });
  const budget = new OmlxMemoryBudget({ maxReservedGb: 8, pollMs: 1, sample: async () => observe() });
  try {
    await assert.rejects(budget.acquire(claim(2), signal(), 12), { kind: 'pressure', notStarted: true });
    observe = () => ({ ...normal(), headroomGb: 10 }); // 10 - (3 + 2) < 6, including the second model copy.
    await assert.rejects(budget.acquire(claim(2), signal(), 12), { kind: 'pressure', notStarted: true });
    observe = () => ({ ...normal(), sampledAt: '2000-01-01T00:00:00.000Z' });
    await assert.rejects(budget.acquire(claim(2), signal(), 12), { kind: 'pressure', notStarted: true });
    observe = () => ({ ...normal(), headroomGb: 11 });
    (await budget.acquire(claim(2), signal(), 1000)).release();
    observe = () => ({ ...normal(), headroomGb: 9 });
    // A previous grant does not prove the worker kept weights during idle time.
    await assert.rejects(budget.acquire(claim(1), signal(), 12), { kind: 'pressure', notStarted: true });
  } finally { budget.close(); }
});

test('cancelling or closing while a RAM sample is pending cannot grant the removed waiter', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(complete => { resolve = complete; });
    return { promise, resolve };
  }
  const cancellationReadStarted = deferred();
  const cancellationRead = deferred();
  const shutdownReadStarted = deferred();
  const shutdownRead = deferred();
  let reads = 0;
  const budget = new OmlxMemoryBudget({ maxReservedGb: 8, maxConcurrent: 1, sample: async () => {
    const sample = normal();
    reads++;
    if (reads === 1) {
      cancellationReadStarted.resolve();
      await cancellationRead.promise;
    }
    if (reads === 3) {
      shutdownReadStarted.resolve();
      await shutdownRead.promise;
    }
    return sample;
  } });
  const firstSignal = new AbortController();
  try {
    const first = budget.acquire(claim(1), firstSignal.signal, 1000);
    const second = budget.acquire(claim(1), signal(), 1000);
    await cancellationReadStarted.promise;
    firstSignal.abort();
    await assert.rejects(first, { kind: 'cancelled', notStarted: true });
    cancellationRead.resolve();
    // The replacement waiter must obtain a fresh reading instead of reusing this one.
    t.mock.timers.tick(1);
    const granted = await second;
    assert.equal(reads, 2);
    granted.release();

    const third = budget.acquire(claim(1), signal(), 1000);
    await shutdownReadStarted.promise;
    budget.close();
    await assert.rejects(third, { kind: 'closed', notStarted: true });
    shutdownRead.resolve();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(reads, 3);
    await assert.rejects(budget.acquire(claim(1), signal(), 1000), { kind: 'closed' });
    granted.retire();
  } finally {
    budget.close();
    cancellationRead.resolve();
    shutdownRead.resolve();
  }
});

test('failed telemetry fails closed and the queue is bounded', async () => {
  const budget = new OmlxMemoryBudget({ maxReservedGb: 5, maxQueued: 1, pollMs: 1,
    sample: async () => { throw new Error('Telemetry unavailable.'); } });
  try {
    const waiting = budget.acquire(claim(2), signal(), 15);
    await assert.rejects(budget.acquire(claim(1), signal(), 50), { kind: 'capacity' });
    await assert.rejects(budget.acquire(claim(4), signal(), 50), { kind: 'capacity' });
    await assert.rejects(waiting, { kind: 'pressure', notStarted: true });
  } finally { budget.close(); }
});

test('late telemetry does not grant a request before its overdue timer has run', async () => {
  const budget = new OmlxMemoryBudget({ maxReservedGb: 8, sample: async () => {
    // The microtask returns live headroom before the next timer phase, but the request has expired.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8);
    return normal();
  } });
  try {
    await assert.rejects(budget.acquire(claim(1), signal(), 1), { kind: 'pressure', notStarted: true });
  } finally { budget.close(); }
});

test('different weight claims for a queued model identity cannot replace its reservation', async () => {
  const budget = new OmlxMemoryBudget({ maxReservedGb: 8, sample: async () => normal() });
  try {
    const first = budget.acquire(claim(1), signal(), 1000);
    const conflict = budget.acquire(claim(1, 'model-1', 2), signal(), 1000);
    await assert.rejects(conflict, { kind: 'capacity' });
    const lease = await first;
    await assert.rejects(budget.acquire(claim(1, 'model-1', 2), signal(), 1000), { kind: 'capacity' });
    lease.release();
  } finally { budget.close(); }
});

test('at most three active inference requests share the resident model', async () => {
  const budget = new OmlxMemoryBudget({ maxReservedGb: 8, sample: async () => normal() });
  try {
    const firstThree = await Promise.all(Array.from({ length: 3 }, () => budget.acquire(claim(1), signal(), 1000)));
    let granted = false;
    const fourth = budget.acquire(claim(1), signal(), 1000).then(lease => { granted = true; return lease; });
    await Promise.resolve();
    assert.equal(granted, false);
    firstThree[0].release();
    (await fourth).release();
    firstThree.forEach(lease => lease.release());
  } finally { budget.close(); }
});

test('a positively measured resident-only worker at 8.16 GiB reserves only its request', async () => {
  const connection = {};
  let headroomGb = 17;
  let bytes = 0;
  const budget = new OmlxMemoryBudget({ maxReservedGb: 14, pollMs: 1,
    sample: async () => ({ ...normal(), headroomGb }),
    observeResident: async () => bytes ? { connection, bytes } : undefined,
  });
  const request = claim(2, 'model-1', 5.5);
  try {
    (await budget.acquire(request, signal(), 100)).release();
    headroomGb = 8.16;
    await assert.rejects(budget.acquire(request, signal(), 15), { kind: 'pressure' });
    // The loaded language-only engine does not include the checkpoint's vision weights.
    bytes = Math.floor(4.7 * 1024 ** 3);
    const warm = await budget.acquire(request, signal(), 100);
    assert.equal(warm.residentConnection, connection);
    warm.release();
    headroomGb = 8.5;
    bytes = 9 * 1024 ** 3;
    await assert.rejects(budget.acquire(claim(3, 'model-1', 5.5), signal(), 15), { kind: 'pressure' });
  } finally { budget.close(); }
});

test('a changed worker, fresh pressure, or an active request cannot receive warm credit', async () => {
  const connection = {};
  let headroomGb = 18;
  let pressure = false;
  let replaceAcrossSample = false;
  let before = true;
  const budget = new OmlxMemoryBudget({ maxReservedGb: 14, pollMs: 1,
    sample: async () => {
      before = false;
      return { ...normal(), headroomGb, policy: { ...normal().policy, heavyWorkAllowed: !pressure } };
    },
    observeResident: async () => {
      const replacement = replaceAcrossSample && !before;
      before = true;
      return { connection: replacement ? {} : connection, bytes: 6 * 1024 ** 3 };
    },
  });
  const request = claim(2, 'model-1', 5.5);
  try {
    const active = await budget.acquire(request, signal(), 100);
    headroomGb = 11;
    await assert.rejects(budget.acquire(request, signal(), 15), { kind: 'pressure' });
    active.release();
    pressure = true;
    await assert.rejects(budget.acquire(request, signal(), 15), { kind: 'pressure' });
    pressure = false;
    replaceAcrossSample = true;
    before = true;
    await assert.rejects(budget.acquire(request, signal(), 15), { kind: 'pressure' });
  } finally { budget.close(); }
});


test('cold 9B reserves weights, requests and 6 GiB after allocation from at least 8 GiB present', async () => {
  let snapshot = { ...normal(), headroomGb: 13.2 };
  const budget = new OmlxMemoryBudget({ maxReservedGb: 14, pollMs: 1,
    sample: async () => ({ ...snapshot, sampledAt: new Date().toISOString() }),
  });
  const request = claim(2, 'local-9b', 5.542);
  try {
    await assert.rejects(budget.acquire(request, signal(), 15), { kind: 'pressure' });
    snapshot.headroomGb = 13.55;
    const cold = await budget.acquire(request, signal(), 100);
    assert.equal(cold.residentConnection, undefined);
    cold.release();
    snapshot = { ...snapshot, headroomGb: 20, swapRisingFast: true };
    await assert.rejects(budget.acquire(request, signal(), 15), { kind: 'pressure' });
    snapshot = { ...snapshot, headroomGb: 7.99, swapRisingFast: false };
    await assert.rejects(budget.acquire(claim(0.25, 'other', 0.25), signal(), 15), { kind: 'pressure' });
  } finally { budget.close(); }
});

test('69191: no policy-off bypass; critical pressure and rising swap refuse even an allow-looking policy', async () => {
  const budget = new OmlxMemoryBudget({maxReservedGb:8, sample:async () => ({
    ...normal(), headroomGb:0, swapRisingFast:true, pressureLevel:'critical',
    policy:{...normal().policy, enabled:false, heavyWorkAllowed:true} as never,
  })});
  try {
    await assert.rejects(budget.acquire(claim(2), signal(), 50), {kind:'pressure'});
  } finally { budget.close(); }
});

test('dashboard slot counts reflect anonymous reservations and waiters without mutating admission', async () => {
  const budget = new OmlxMemoryBudget({maxReservedGb: 12, maxConcurrent: 1, sample: async () => normal()});
  try {
    const first = await budget.acquire(claim(1), signal(), 1000);
    const controller = new AbortController();
    const queued = budget.acquire(claim(1), controller.signal, 1000);
    assert.deepEqual(budget.slotCounts(), {reserved: 1, waiting: 1, limit: 1});
    controller.abort();
    await assert.rejects(queued, {kind: 'cancelled'});
    first.release();
    assert.deepEqual(budget.slotCounts(), {reserved: 0, waiting: 0, limit: 1});
  } finally { budget.close(); }
});

test('a pressure refusal reports whether a RAM sample denied it', async () => {
  let headroomGb = 16, telemetry = true;
  const budget = new OmlxMemoryBudget({ maxReservedGb: 8, pollMs: 1, sample: async () => {
    if (!telemetry) throw new Error('Telemetry unavailable.');
    return { ...normal(), headroomGb };
  } });
  try {
    const three = await Promise.all(Array.from({ length: 3 }, () => budget.acquire(claim(1), signal(), 1000)));
    await assert.rejects(budget.acquire(claim(1), signal(), 15), { kind: 'pressure', memoryDenied: false, waitReason: 'reservation-wait' });
    three.forEach(lease => lease.release());
    const large = await budget.acquire(claim(4), signal(), 1000);
    await assert.rejects(budget.acquire(claim(2), signal(), 15), { kind: 'pressure', memoryDenied: false, waitReason: 'reservation-wait' });
    large.release();
    telemetry = false;
    await assert.rejects(budget.acquire(claim(1), signal(), 15), { kind: 'pressure', memoryDenied: false });
    telemetry = true;
    headroomGb = 7.68;
    await assert.rejects(budget.acquire(claim(1), signal(), 15), { kind: 'pressure', memoryDenied: true });
    await assert.rejects(budget.acquire(claim(9), signal(), 15), { kind: 'capacity', memoryDenied: false });
  } finally { budget.close(); }
});

test('fallback evidence separates a queue wait, missing or stale readings, and a measured refusal', async () => {
  for (const source of ['throw', 'pending', 'stale', 'telemetry', 'invalid', 'limited'] as const) {
    const budget = new OmlxMemoryBudget({maxReservedGb: 8, pollMs: 2, sample: async () => {
      if (source === 'throw') throw new Error('Unavailable');
      if (source === 'pending') return new Promise<never>(() => {});
      const reading = normal();
      return {...reading, sampledAt:source === 'stale' ? new Date(0).toISOString() : reading.sampledAt,
        headroomGb:source === 'invalid' ? NaN : 7.68,
        policy: {...reading.policy, trigger:source === 'telemetry' ? 'telemetry' as const : 'none' as const}};
    }});
    try {
      await assert.rejects(budget.acquire(claim(1), signal(), 60), {kind:'pressure',
        waitReason: source === 'limited' ? 'memory-limit' : 'memory-unverified'}, source);
    } finally { budget.close(); }
  }
});

test('readings are reported for observation only: the cold admission, then every fresh resident reading', async () => {
  let headroomGb = 16, swapUsedGb: number | null = 1, stale = false, telemetry = true;
  const readings: unknown[] = [];
  const outcomes: string[] = [];
  const run = async (observeReading?: (reading: unknown) => void) => {
    const budget = new OmlxMemoryBudget({ maxReservedGb: 8, pollMs: 1, observeReading, sample: async () => {
      if (!telemetry) throw new Error('Telemetry unavailable.');
      return { ...normal(), sampledAt: stale ? new Date(Date.now() - 60_000).toISOString() : new Date().toISOString(),
        headroomGb, swap: { usedGb: swapUsedGb } };
    } });
    const attempt = async (wait = 15) => {
      try { (await budget.acquire(claim(1), signal(), wait)).release(); outcomes.push('granted'); }
      catch (error) { outcomes.push((error as { kind: string }).kind); }
    };
    try {
      headroomGb = 16; swapUsedGb = 1;
      await attempt(1000);
      headroomGb = 7.68; swapUsedGb = 1.5;
      await attempt();
      headroomGb = 12; swapUsedGb = null;
      await attempt(1000);
      stale = true; headroomGb = 11;
      await attempt();
      stale = false; telemetry = false;
      await attempt();
      telemetry = true;
      budget.retireModel('model-1');
      headroomGb = 9;
      await attempt();
      headroomGb = 15; swapUsedGb = 2;
      await attempt(1000);
    } finally { budget.close(); }
  };
  await run(reading => readings.push(reading));
  const observed = outcomes.splice(0);
  // Polling during a refused wait repeats the same reading. Stale and failed samples, and a refused
  // cold load at 9 GiB, report nothing.
  assert.deepEqual(readings.filter((reading, index) => JSON.stringify(reading) !== JSON.stringify(readings[index - 1])), [
    { modelKey: 'model-1', resident: false, headroomGb: 16, swapUsedGb: 1 },
    { modelKey: 'model-1', resident: true, headroomGb: 7.68, swapUsedGb: 1.5 },
    { modelKey: 'model-1', resident: true, headroomGb: 12, swapUsedGb: null },
    { modelKey: 'model-1', resident: false, headroomGb: 15, swapUsedGb: 2 },
  ]);
  // A throwing observer and no observer leave every admission outcome unchanged.
  await run(() => { throw new Error('Observer failed.'); });
  assert.deepEqual(outcomes.splice(0), observed);
  await run();
  assert.deepEqual(outcomes.splice(0), observed);
  assert.deepEqual(observed, ['granted', 'pressure', 'granted', 'pressure', 'pressure', 'pressure', 'granted']);
});

// The idle Recall helper's measured RSS in the real offline run (414,416 KiB).
const RECALL_HELPER_GB = 414_416 / 1024 / 1024;

/** A Mac judged by the real RAM Police rules. An idle Recall helper holds its memory until a release confirms its exit. */
function macWithIdleHelper(totalGb: number, headroomWithHelperGb: number, { busy = false } = {}) {
  const limits = defaultRamLimits(totalGb);
  let helper = true, releases = 0, samples = 0, headroom = headroomWithHelperGb;
  let confirmExit: (() => void) | undefined;
  let exitGate: Promise<void> | undefined;
  const reading = (headroomGb: number) => {
    const pressureLevel = classifyRamPressure(headroomGb, totalGb, 0, false, limits);
    const { heavyWorkAllowed } = evaluateRamAdmission(headroomGb, 0, false, pressureLevel, limits);
    return { sampledAt: new Date().toISOString(), headroomGb, pressureLevel, swapRisingFast: false, policy: { ...limits, heavyWorkAllowed } };
  };
  return {
    sample: async () => { samples++; return reading(headroom + (helper ? 0 : RECALL_HELPER_GB)); },
    releaseIdle: async () => {
      releases++;
      if (busy || !helper) return false;
      await exitGate;
      helper = false;
      return true;
    },
    /** Holds the next release until its exit is confirmed. */
    holdExit() { exitGate = new Promise<void>(resolve => { confirmExit = resolve; }); return () => confirmExit?.(); },
    setHeadroom(gb: number) { headroom = gb; },
    releases: () => releases, samples: () => samples, helper: () => helper,
  };
}
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
// The reviewer's band: a cold load refused with the helper resident and admitted without it.
const omlxBand = [
  { mac: 'MacBook 24 GB', totalGb: 24, headroomGb: 14.2, weightsGb: 6.4 },
  { mac: 'Studio 256 GB', totalGb: 256, headroomGb: 150, weightsGb: 132.2 },
];

test('a cold load refused only because of an idle Recall helper is admitted from a fresh reading after its exit', async () => {
  for (const c of omlxBand) {
    const control = macWithIdleHelper(c.totalGb, c.headroomGb);
    const unchanged = new OmlxMemoryBudget({ maxReservedGb: 1024, pollMs: 1, sample: control.sample });
    try { await assert.rejects(unchanged.acquire(claim(2, 'cold', c.weightsGb), signal(), 15), { kind: 'pressure', memoryDenied: true }, c.mac); }
    finally { unchanged.close(); }
    const mac = macWithIdleHelper(c.totalGb, c.headroomGb);
    const budget = new OmlxMemoryBudget({ maxReservedGb: 1024, pollMs: 1, sample: mac.sample, releaseIdle: mac.releaseIdle });
    try {
      (await budget.acquire(claim(2, 'cold', c.weightsGb), signal(), 1000)).release();
      assert.deepEqual({ releases: mac.releases(), samples: mac.samples(), helper: mac.helper() },
        { releases: 1, samples: 2, helper: false }, c.mac + ': one release, then one fresh reading');
    } finally { budget.close(); }
  }
});

test('an admitted cold load or a refused warm request never releases the helper', async () => {
  const mac = macWithIdleHelper(24, 20);
  const budget = new OmlxMemoryBudget({ maxReservedGb: 1024, pollMs: 1, sample: mac.sample, releaseIdle: mac.releaseIdle });
  try {
    (await budget.acquire(claim(2, 'cold', 6.4), signal(), 1000)).release();
    mac.setHeadroom(14.2);
    await assert.rejects(budget.acquire(claim(2, 'cold', 6.4), signal(), 15), { kind: 'pressure', memoryDenied: true });
    assert.deepEqual({ releases: mac.releases(), helper: mac.helper() }, { releases: 0, helper: true });
  } finally { budget.close(); }
});

test('a busy helper is not released, and still-insufficient memory refuses after one release', async () => {
  for (const c of omlxBand) {
    const busy = macWithIdleHelper(c.totalGb, c.headroomGb, { busy: true });
    const waiting = new OmlxMemoryBudget({ maxReservedGb: 1024, pollMs: 1, sample: busy.sample, releaseIdle: busy.releaseIdle });
    try {
      await assert.rejects(waiting.acquire(claim(2, 'cold', c.weightsGb), signal(), 15), { kind: 'pressure', memoryDenied: true });
      assert.equal(busy.helper(), true, c.mac);
    } finally { waiting.close(); }
    const short = macWithIdleHelper(c.totalGb, c.headroomGb - 1);
    const refusing = new OmlxMemoryBudget({ maxReservedGb: 1024, pollMs: 1, sample: short.sample, releaseIdle: short.releaseIdle });
    try {
      await assert.rejects(refusing.acquire(claim(2, 'cold', c.weightsGb), signal(), 15), { kind: 'pressure', memoryDenied: true });
      assert.equal(short.releases(), 1, c.mac + ': the release is not repeated while the request waits');
      assert.ok(short.samples() >= 2);
    } finally { refusing.close(); }
  }
});

test('cancelling or closing while a helper is being released cannot grant the waiter', async () => {
  for (const end of ['cancelled', 'closed'] as const) {
    const mac = macWithIdleHelper(24, 14.2);
    const confirm = mac.holdExit();
    const budget = new OmlxMemoryBudget({ maxReservedGb: 1024, pollMs: 1, sample: mac.sample, releaseIdle: mac.releaseIdle });
    const controller = new AbortController();
    const request = budget.acquire(claim(2, 'cold', 6.4), controller.signal, 1000);
    await settle();
    assert.equal(mac.releases(), 1);
    if (end === 'cancelled') controller.abort(); else budget.close();
    confirm();
    await assert.rejects(request, { kind: end });
    await settle();
    assert.equal(mac.samples(), 1, end + ': no reading is taken for a removed waiter');
    budget.close();
  }
});

test('a failed or unconfirmed release cannot grant, and only the cold one of parallel requests releases', async () => {
  for (const releaseIdle of [async () => { throw new Error('Recall is unavailable.'); }, async () => false]) {
    const mac = macWithIdleHelper(24, 14.2);
    const budget = new OmlxMemoryBudget({ maxReservedGb: 1024, pollMs: 1, sample: mac.sample, releaseIdle });
    try { await assert.rejects(budget.acquire(claim(2, 'cold', 6.4), signal(), 15), { kind: 'pressure', memoryDenied: true }); }
    finally { budget.close(); }
  }
  const mac = macWithIdleHelper(256, 150);
  const budget = new OmlxMemoryBudget({ maxReservedGb: 1024, pollMs: 1, sample: mac.sample, releaseIdle: mac.releaseIdle });
  try {
    const [first, second] = [1, 2].map(() => budget.acquire(claim(2, 'cold', 132.2), signal(), 1000));
    const lease = await first;
    assert.equal(mac.releases(), 1);
    // The queued request is now warm. Only one request fits, so it waits for the first lease without a release.
    lease.release();
    (await second).release();
    assert.equal(mac.releases(), 1);
  } finally { budget.close(); }
});
