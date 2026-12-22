import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {createServer, type AddressInfo} from 'node:net';
import {createServer as createHttpServer} from 'node:http';
import {createHmac} from 'node:crypto';
import {createCodingOmlxRuntime, OMLX_FIT_RECHECK_MS, OMLX_MAX_PRESSURE_HOLD_MS, OMLX_PRESSURE_HOLD_MS} from './runtime.js';
import {OMLX_VERSION} from './launcher.js';
import {classifyRamPressure, evaluateRamAdmission, type RamPoliceStatus} from '../ramPolice.js';
import {defaultRamLimits, type RamLimits} from '../../shared/contracts/runtimePreferences.js';
import {omlxWorkerMemoryGiB} from './memoryLimit.js';

type ReadEngine = NonNullable<NonNullable<Parameters<typeof createCodingOmlxRuntime>[0]>['readEngine']>;

const model = {
  model: 'synthetic/test',
  modelPath: '/synthetic/models--synthetic--test/snapshots/' + 'a'.repeat(40),
  modelSnapshot: 'a'.repeat(40),
  modelFingerprint: 'b'.repeat(64),
};

function fixture(idleMs = 1000, beforeExit = Promise.resolve(), workerMemoryGiB = () => 14, readEngine?: ReadEngine) {
  const states: string[] = [];
  let launches=0, retired=0;
  const preparedMemory: number[] = [];
  const runtime = createCodingOmlxRuntime({
    idleMs,
    workerMemoryGiB, readEngine,
    log: status => { states.push(status); },
    probe: async () => true,
    sample: async () => ({sampledAt:new Date().toISOString(),headroomGb:20,pressureLevel:'normal',swapRisingFast:false,
      policy:{heavyWorkAllowed:true,optionalLoadHeadroomGb:8,highHeadroomGb:6}} as RamPoliceStatus),
    prepare: async ({memoryGiB}) => {
      preparedMemory.push(memoryGiB);
      return {
        modelId: 'synthetic', weightsGiB: 5.5,
        launch() {
          launches++;
          let exit!: () => void;
          const exited = new Promise<void>(resolve => { exit = resolve; });
          return {
            ready: Promise.resolve({ host:'127.0.0.1', port: 36319, version:OMLX_VERSION }), exited,
            endInput() { retired++; void beforeExit.then(exit); }, signal() { throw new Error('Already stopped'); },
          };
        },
      };
    },
  });
  return {runtime, states, preparedMemory, launches:()=>launches, retired:()=>retired};
}

test('Stop settles during package preparation without admitting a model or starting a worker', async () => {
  let closePreparation!: () => void;
  const preparing = new Promise<undefined>(resolve => { closePreparation = () => resolve(undefined); });
  const runtime = createCodingOmlxRuntime({
    prepare: () => preparing,
    sample: async () => { throw new Error('Cancelled preparation reached memory admission.'); },
    log: () => {},
  });
  const controller = new AbortController();
  const loading = runtime.acquire(model, controller.signal);
  controller.abort();
  await assert.rejects(loading, {name: 'AbortError'});
  closePreparation();
  assert.equal(await runtime.stop(), true);
  assert.equal(runtime.doctor().port, null);
});


test('fallback retires only after the last exact active lease and is idempotent', async () => {
  const f = fixture();
  const acquire = () => f.runtime.acquire(model, new AbortController().signal);
  try {
    const first = await acquire(), second = await acquire();
    assert.ok(first && second);
    assert.equal(f.launches(),1);
    await first.release(true);
    await first.release(true);
    assert.equal(f.retired(),0);
    await second.release();
    assert.equal(f.retired(),1);
    assert.equal(f.runtime.doctor().status,'stopped');
    const next = await acquire();
    assert.ok(next);
    assert.equal(f.launches(),2);
    await first.release(true);
    assert.equal(f.runtime.doctor().status,'ready');
    await next.release(true);
    assert.equal(f.retired(),2);
  } finally { assert.equal(await f.runtime.stop(),true); }
});

test('idle timeout leaves an active generation alone and stops the exact worker after release', async () => {
  const f = fixture(15);
  try {
    const lease = await f.runtime.acquire(model, new AbortController().signal);
    assert.ok(lease);
    await wait(25);
    assert.equal(f.retired(),0);
    await lease.release();
    await wait(60);
    assert.equal(f.retired(),1);
    assert.deepEqual(f.states, ['starting','ready','retiring','stopped']);
  } finally { assert.equal(await f.runtime.stop(),true); }
});

test('a missing app reports a closed reason and preserves it during preparation backoff', async () => {
  const runtime = createCodingOmlxRuntime({
    prepare: async input => { input.onUnavailable?.('app-missing'); return undefined; },
    log: () => {},
  });
  const reasons: string[] = [];
  const acquire = () => runtime.acquire(model, new AbortController().signal, reason => reasons.push(reason));
  assert.equal(await acquire(),undefined);
  assert.equal(await acquire(),undefined);
  assert.deepEqual(reasons,['app-missing','app-missing']);
});


test('fallback on the last lease awaits an already-running exact stop', async () => {
  let finishExit!: () => void;
  const f = fixture(1000, new Promise<void>(resolve => { finishExit = resolve; }));
  const lease = await f.runtime.acquire(model, new AbortController().signal);
  assert.ok(lease);
  const stopping = f.runtime.stop();
  let released = false;
  const fallback = lease.release(true);
  void Promise.resolve(fallback).then(() => { released = true; });
  await wait(0);
  assert.equal(f.retired(), 1);
  assert.equal(released, false);
  finishExit();
  await fallback;
  assert.equal(await stopping, true);
  assert.equal(released, true);
});

test('a changed capacity preserves the active exact lease and applies at the next idle acquisition', async () => {
  let limit = 14;
  const f = fixture(1000, Promise.resolve(), () => limit);
  const acquire = () => f.runtime.acquire(model, new AbortController().signal);
  try {
    const first = await acquire();
    assert.ok(first);
    limit = 22;
    assert.equal(await acquire(), undefined);
    assert.deepEqual(f.preparedMemory, [14]);
    assert.equal(f.retired(), 0);
    await first.release();
    const updated = await acquire();
    assert.ok(updated);
    assert.deepEqual(f.preparedMemory, [14, 22]);
    assert.equal(f.retired(), 1);
    await updated.release();
  } finally { await f.runtime.stop(); }
});

test('capacity updates can retry a prior native refusal without delaying for package backoff', async () => {
  let limit = 14;
  const attempted: number[] = [];
  const runtime = createCodingOmlxRuntime({
    log: () => {},
    workerMemoryGiB: () => limit,
    prepare: async ({memoryGiB}) => {attempted.push(memoryGiB);return undefined;},
  });
  const acquire = () => runtime.acquire(model, new AbortController().signal);
  await acquire();
  await acquire();
  limit = 22;
  await acquire();
  assert.deepEqual(attempted, [14, 22]);
});

test('dashboard reads do not prepare an engine or extend its idle lifetime', async () => {
  let observations = 0;
  const f = fixture(35, Promise.resolve(), () => 14, async () => {
    observations++;
    return {state: 'observed', weightsBytes: 0, ceilingBytes: 8 * 2 ** 30};
  });
  try {
    await f.runtime.refreshEngine();
    assert.equal(f.runtime.engine(), null);
    assert.equal(f.preparedMemory.length, 0);
    const lease = await f.runtime.acquire(model, new AbortController().signal);
    assert.ok(lease);
    await f.runtime.refreshEngine();
    const observed = f.runtime.engine();
    assert.deepEqual(observed?.slots, {reserved: 1, waiting: 0, limit: 3});
    await lease.release();
    const until = Date.now() + 500;
    while (Date.now() < until && f.runtime.doctor().status === 'ready') {
      await f.runtime.refreshEngine();
      await wait(5);
    }
    assert.equal(f.runtime.doctor().status, 'stopped');
    assert.equal(f.runtime.engine(), null);
    assert.equal(f.launches(), 1);
    assert.equal(observations, 1);
  } finally { await f.runtime.stop(); }
});

async function closedLoopbackPort() {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address() as AddressInfo;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

// Follows the 69201 preview recording on a 24 GiB Mac: about 18.4 GiB of headroom without the
// worker and 7.68 GiB with it resident, below the 8 GiB optional-load limit. The synthetic worker
// moves the reading itself, so its retirement frees the memory that would readmit it. `free` and
// `worker` let a test release memory or measure a different worker.
async function pressureFixture(idleMs = 1000) {
  const port = await closedLoopbackPort();
  let clock = 0, limit = 14, resident = false, launches = 0, retired = 0, samples = 0, free = 18.4, worker = 10.72;
  let memory: 'worker' | 'roomy' | 'tight' = 'worker';
  const reasons: string[] = [];
  const runtime = createCodingOmlxRuntime({
    idleMs, pressureWaitMs: 200, now: () => clock,
    workerMemoryGiB: () => limit, log: () => {}, probe: async () => true,
    sample: async () => {
      samples++;
      const headroomGb = memory === 'tight' ? 7.68 : memory === 'worker' && resident ? free - worker : free;
      const tight = headroomGb < 8;
      return {sampledAt: new Date().toISOString(), headroomGb,
        pressureLevel: tight ? 'elevated' : 'normal', swapRisingFast: false,
        policy: {heavyWorkAllowed: !tight, optionalLoadHeadroomGb: 8, highHeadroomGb: 6}} as RamPoliceStatus;
    },
    prepare: async () => ({
      modelId: 'synthetic', weightsGiB: 4.93,
      launch() {
        launches++;
        resident = true;
        let exit!: () => void;
        const exited = new Promise<void>(resolve => { exit = resolve; });
        return {
          ready: Promise.resolve({host: '127.0.0.1', port, version: OMLX_VERSION}), exited,
          endInput() { retired++; resident = false; exit(); }, signal() { throw new Error('Already stopped'); },
        };
      },
    }),
  });
  const acquire = (identity = model) => runtime.acquire(identity, new AbortController().signal, reason => reasons.push(reason));
  return {
    runtime, acquire, reasons, launches: () => launches, retired: () => retired, samples: () => samples,
    advance(ms: number) { clock += ms; },
    setLimit(value: number) { limit = value; },
    setMemory(value: typeof memory) { memory = value; },
    setFree(gb: number) { free = gb; },
    setWorker(gb: number) { worker = gb; },
    async serve() {
      const lease = await acquire();
      assert.ok(lease);
      await lease.release();
    },
  };
}

test('a worker retired for memory pressure is not reloaded into the memory its own exit freed', async () => {
  const f = await pressureFixture();
  try {
    await f.serve();
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.retired(), 1);
    assert.equal(f.runtime.doctor().status, 'stopped');
    const sampled = f.samples();
    for (let step = 0; step < 4; step++) assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
    assert.equal(f.samples(), sampled);
    assert.deepEqual(f.reasons, ['memory-limit', ...Array(4).fill('memory-recheck')]);
    // An explicit Stop during the hold neither clears nor extends it.
    assert.equal(await f.runtime.stop(), true);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    // Expiry alone is not evidence: the direct copy still leaves no room for the measured 10.72 GiB.
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
    f.setFree(19);
    f.advance(OMLX_FIT_RECHECK_MS);
    await f.serve();
    assert.equal(f.launches(), 2);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('the pressure hold is bounded: it expires, doubles after each repeat and stops at its cap', async () => {
  const f = await pressureFixture();
  f.setFree(18.5);
  try {
    let hold = OMLX_PRESSURE_HOLD_MS;
    for (let strike = 1; strike <= 6; strike++) {
      // Each repeat measures a larger worker after memory was released to fit the previous one, so
      // memory fits at every check below and only the time hold declines.
      f.setWorker(10 + 2 * strike);
      await f.serve();
      assert.equal(f.launches(), strike);
      assert.equal(await f.acquire(), undefined);
      f.setFree(16.5 + 2 * (strike + 1));
      f.advance(hold - 1);
      assert.equal(await f.acquire(), undefined);
      assert.equal(f.launches(), strike);
      f.advance(1);
      hold = Math.min(OMLX_MAX_PRESSURE_HOLD_MS, hold * 2);
    }
    assert.equal(hold, OMLX_MAX_PRESSURE_HOLD_MS);
    await f.serve();
    assert.equal(f.launches(), 7);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('reuse without pressure clears the count and idle retirement itself is never held', async () => {
  const f = await pressureFixture(15);
  try {
    await f.serve();
    assert.equal(await f.acquire(), undefined);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    f.setMemory('roomy');
    f.setFree(19);
    await f.serve();
    await f.serve();
    await wait(60);
    assert.equal(f.retired(), 2);
    assert.equal(f.runtime.doctor().status, 'stopped');
    await f.serve();
    assert.equal(f.launches(), 3);
    f.setMemory('worker');
    f.setFree(18.4);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.retired(), 3);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    // This generation was admitted at 19 GiB and refused at 7.68 GiB, but its exit freed 10.72 GiB
    // and nothing was missing afterward, so 10.72 GiB must fit.
    assert.equal(await f.acquire(), undefined);
    f.setFree(20);
    f.advance(OMLX_FIT_RECHECK_MS);
    await f.serve();
    assert.equal(f.launches(), 4);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('a generation that only served its cold-admitted request does not clear the count', async () => {
  const f = await pressureFixture(15);
  try {
    await f.serve();
    assert.equal(await f.acquire(), undefined);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    f.setFree(19);
    await f.serve();
    await wait(60);
    assert.equal(f.retired(), 2);
    await f.serve();
    assert.equal(f.launches(), 3);
    f.setFree(18.4);
    assert.equal(await f.acquire(), undefined);
    // Memory fits the measured 11.32 GiB, so the doubled time hold alone declines the next check.
    f.setFree(20);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 3);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    await f.serve();
    assert.equal(f.launches(), 4);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('a refusal that loaded nothing is not held, and a changed memory limit skips only the time hold', async () => {
  const f = await pressureFixture();
  try {
    f.setMemory('tight');
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 0);
    f.setMemory('worker');
    await f.serve();
    assert.equal(f.launches(), 1);
    assert.equal(await f.acquire(), undefined);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
    f.setLimit(22);
    // No time hold under the new ceiling, but the same model's measured cost still has to fit.
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
    f.advance(OMLX_FIT_RECHECK_MS);
    f.setFree(19);
    await f.serve();
    assert.equal(f.launches(), 2);
    assert.deepEqual(f.reasons, ['memory-limit', 'memory-limit', 'memory-recheck', 'memory-recheck']);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('the hold starts when the refused generation stops, after its last exact lease', async () => {
  const f = await pressureFixture();
  try {
    const active = await f.acquire();
    assert.ok(active);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.retired(), 0);
    assert.equal(f.runtime.doctor().status, 'ready');
    f.advance(OMLX_PRESSURE_HOLD_MS);
    await active.release();
    assert.equal(f.retired(), 1);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('overlapping turns share one hold, and only for the same model and limit', async () => {
  const f = await pressureFixture();
  const other = {...model, modelFingerprint: 'c'.repeat(64)};
  try {
    const active = await f.acquire();
    assert.ok(active);
    assert.deepEqual(await Promise.all([f.acquire(), f.acquire()]), [undefined, undefined]);
    assert.equal(f.retired(), 0);
    await active.release();
    assert.equal(f.retired(), 1);
    assert.deepEqual(await Promise.all([f.acquire(), f.acquire(), f.acquire()]), [undefined, undefined, undefined]);
    assert.equal(f.launches(), 1);
    const different = await f.acquire(other);
    assert.ok(different);
    assert.equal(f.launches(), 2);
    await different.release();
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.retired(), 1);
    assert.equal(f.runtime.doctor().status, 'ready');
    f.advance(OMLX_PRESSURE_HOLD_MS);
    // The other model's idle worker still holds the memory the measured cost needs, so the held
    // model neither loads nor retires it. Explicit Stop stands in for that worker's idle timer.
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.retired(), 1);
    assert.equal(f.runtime.doctor().status, 'ready');
    assert.equal(await f.runtime.stop(), true);
    assert.equal(f.retired(), 2);
    assert.equal(await f.acquire(), undefined);
    // It was refused beside an active request, so a restart needs room for two: 19 GiB is enough for
    // one request beside the measured 10.72 GiB, not for two.
    f.setFree(19);
    f.advance(OMLX_FIT_RECHECK_MS);
    assert.equal(await f.acquire(), undefined);
    f.setFree(26);
    f.advance(OMLX_FIT_RECHECK_MS);
    await f.serve();
    assert.equal(f.retired(), 2);
    assert.equal(f.launches(), 3);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('a wait behind three busy slots is not memory evidence and is never held', async () => {
  const f = await pressureFixture();
  try {
    f.setMemory('roomy');
    const active = await Promise.all([f.acquire(), f.acquire(), f.acquire()]);
    assert.equal(active.filter(Boolean).length, 3);
    assert.equal(await f.acquire(), undefined);
    assert.deepEqual(f.reasons, ['reservation-wait']);
    for (const lease of active) await lease?.release();
    assert.equal(f.retired(), 1);
    await f.serve();
    assert.equal(f.launches(), 2);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

// A loopback stand-in for the worker's authenticated health endpoint. It proves the per-launch key
// like the managed service and reports one resident model only while the synthetic worker is up.
async function residentHealthServer(state: {apiKey?: string; up: () => boolean}) {
  const server = createHttpServer((request, response) => {
    const {port} = server.address() as AddressInfo;
    if (request.url === '/zeroos/local-peer' && state.apiKey) {
      const nonce = String(request.headers['x-zeroos-omlx-nonce'] ?? '');
      const proof = createHmac('sha256', Buffer.from(state.apiKey, 'hex'))
        .update(`zeroos-omlx-peer-v1\n${OMLX_VERSION}\n${port}\n${nonce}`, 'ascii').digest('hex');
      response.writeHead(204, {'x-zeroos-omlx-proof': proof}).end();
      return;
    }
    if (request.url === '/health' && state.up() && request.headers.authorization === `Bearer ${state.apiKey}`) {
      response.writeHead(200, {'content-type': 'application/json', 'x-zeroos-omlx-version': OMLX_VERSION,
        'x-zeroos-omlx-allocated-bytes': '5293555302', 'x-zeroos-omlx-resident-only': '1'})
        .end(JSON.stringify({status: 'healthy', default_model: 'synthetic',
          engine_pool: {model_count: 1, loaded_count: 1, current_model_memory: 5293555302}}));
      return;
    }
    response.writeHead(503).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  return {port: (server.address() as AddressInfo).port, close: () => { server.closeAllConnections(); server.close(); }};
}

// Memory follows what is resident. `freeGb` is the reading with the direct MLX worker already
// holding the same model; a running oMLX worker removes its own `workerGb`; other use can grow or be
// released. The real RAM Police rules classify every reading from the Mac's installed size or from
// explicit limits, so no test encodes a device size of its own. Unless `residentProof` is false, the
// worker answers the authenticated resident-memory probe like a real one.
async function residencyFixture({totalGb, freeGb, workerGb, otherGb = 0, workerSwapGb = 0, cacheGb = 0, residentProof = true, limits = defaultRamLimits(totalGb), idleHelperGb = 0}:
  {totalGb: number; freeGb: number; workerGb: number; otherGb?: number; workerSwapGb?: number; cacheGb?: number; residentProof?: boolean; limits?: RamLimits; idleHelperGb?: number}) {
  const health: {apiKey?: string; up: () => boolean} = {up: () => resident};
  const stub = residentProof ? await residentHealthServer(health) : undefined;
  const port = stub?.port ?? await closedLoopbackPort();
  const prepared: number[] = [];
  let exitWorker: (() => void) | undefined;
  let clock = 0, resident = false, launches = 0, other = otherGb, policy = limits, worker = workerGb;
  let blocked: Promise<void> | undefined, unavailable = false, stale = false, cached = 0, blindAfterExit = false, blind = false, samples = 0;
  // An idle Recall helper of `idleHelperGb` holds memory until a release confirms its exit.
  let helper = idleHelperGb > 0, releases = 0;
  const reasons: string[] = [];
  // `cacheGb` of the worker's cost is file cache of its weights, which stays after it exits.
  const headroom = () => freeGb - other - (resident ? worker : cached) - (helper ? idleHelperGb : 0);
  // A worker that pushes others into swap keeps swap rising while it is resident.
  const swap = () => resident ? workerSwapGb : 0;
  const rising = () => resident && workerSwapGb > 0;
  const runtime = createCodingOmlxRuntime({
    idleMs: 1000, pressureWaitMs: 200, memorySampleMs: 100, now: () => clock,
    releaseIdle: idleHelperGb > 0 ? async () => { releases++; if (!helper) return false; helper = false; return true; } : undefined,
    // The worker ceiling follows the current limits, as omlxWorkerMemoryGiB does in production.
    workerMemoryGiB: () => omlxWorkerMemoryGiB({totalGb, limits: policy}), log: () => {}, probe: async () => true,
    sample: async () => {
      samples++;
      if (blocked) await blocked;
      if (unavailable || blind) throw new Error('Telemetry unavailable.');
      const headroomGb = headroom(), swapUsedGb = swap(), swapRisingFast = rising();
      const pressureLevel = classifyRamPressure(headroomGb, totalGb, swapUsedGb, swapRisingFast, policy);
      const {heavyWorkAllowed} = evaluateRamAdmission(headroomGb, swapUsedGb, swapRisingFast, pressureLevel, policy);
      const sampledAt = new Date(Date.now() - (stale ? 60_000 : 0)).toISOString();
      stale = false;
      return {sampledAt, headroomGb, pressureLevel, swapRisingFast,
        swap: {totalGb: 8, usedGb: swapUsedGb, freeGb: 8 - swapUsedGb, source: 'sysctl'}, policy: {...policy, heavyWorkAllowed}} as RamPoliceStatus;
    },
    prepare: async ({memoryGiB}) => {
      prepared.push(memoryGiB);
      return {
        modelId: 'synthetic', weightsGiB: 4.93,
        launch({apiKey}) {
          launches++;
          resident = true;
          health.apiKey = apiKey;
          let exit!: () => void;
          const exited = new Promise<void>(resolve => { exit = resolve; });
          const end = () => { if (!resident) return; resident = false; cached = cacheGb; blind = blindAfterExit; exit(); };
          exitWorker = end;
          return {
            ready: Promise.resolve({host: '127.0.0.1', port, version: OMLX_VERSION}), exited,
            endInput: end, signal() { throw new Error('Already stopped'); },
          };
        },
      };
    },
  });
  const acquire = (signal = new AbortController().signal) => runtime.acquire(model, signal, reason => reasons.push(reason));
  return {
    runtime, acquire, reasons, launches: () => launches, resident: () => resident, headroom, samples: () => samples,
    releases: () => releases, helper: () => helper,
    prepared: () => [...prepared],
    /** The worker exits on its own, before any Stop. */
    crash() { exitWorker?.(); },
    closeHealth() { stub?.close(); },
    advance(ms: number) { clock += ms; },
    setOther(gb: number) { other = gb; },
    setPolicy(value: RamLimits) { policy = value; },
    block() { let open!: () => void; blocked = new Promise<void>(resolve => { open = resolve; }); return () => { blocked = undefined; open(); }; },
    setUnavailable(value: boolean) { unavailable = value; },
    staleNext() { stale = true; },
    blindAfterNextExit() { blindAfterExit = true; },
    see() { blindAfterExit = blind = false; },
    setWorker(gb: number) { worker = gb; },
    reclaimCache() { cached = 0; },
    async serve() {
      const lease = await acquire();
      assert.ok(lease);
      await lease.release();
    },
    async strike() {
      await this.serve();
      assert.equal(await acquire(), undefined);
      assert.equal(resident, false);
    },
  };
}

// The 69202 qualification run on a 24 GiB MacBook: about 18.4 GiB of headroom with the direct
// worker resident and about 10.7 GiB more taken by a resident oMLX worker of the same model.
const MACBOOK_24 = {totalGb: 24, freeGb: 18.4, workerGb: 10.72};

test('residency: a pressure-retired worker is not reloaded beside the direct copy when its measured cost still does not fit', async () => {
  const f = await residencyFixture(MACBOOK_24);
  try {
    await f.strike();
    assert.equal(f.launches(), 1);
    // The direct worker still holds the model and nothing else changed. No hold expiry alone reloads it.
    for (let hold = OMLX_PRESSURE_HOLD_MS; hold <= 2 * OMLX_MAX_PRESSURE_HOLD_MS; hold *= 2) {
      f.advance(hold);
      assert.equal(await f.acquire(), undefined);
      assert.equal(f.resident(), false);
    }
    assert.equal(f.launches(), 1);
    assert.equal(f.headroom(), 18.4, 'the memory its retirement freed stays free beside the direct worker');
    assert.equal(f.reasons[0], 'memory-limit');
    assert.ok(f.reasons.slice(1).every(reason => reason === 'memory-recheck'));
  } finally { assert.equal(await f.runtime.stop(), true); }
});

// A 36 GiB Mac where another app held 12 GiB while oMLX ran beside the direct worker.
const STUDIO_36_BUSY = {totalGb: 36, freeGb: 30.4, workerGb: 10.72, otherGb: 12};

test('residency: oMLX recovers once released memory fits its measured cost, and pressure-free reuse clears the hold', async () => {
  const f = await residencyFixture(STUDIO_36_BUSY);
  try {
    await f.strike();
    f.setOther(0);
    assert.equal(await f.acquire(), undefined, 'the time hold still applies after memory is released');
    assert.equal(f.launches(), 1);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    await f.serve();
    await f.serve();
    assert.equal(f.launches(), 2);
    assert.equal(await f.runtime.stop(), true);
    // Reuse without pressure cleared the count, so a fresh generation is admitted by the ordinary rules.
    await f.serve();
    assert.equal(f.launches(), 3);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('residency: the same rule decides every Mac size from measured memory and its RAM limits', async () => {
  const outcomes: Record<number, string> = {};
  for (const totalGb of [16, 24, 36, 64, 128, 256]) {
    // About 5.6 GiB taken by macOS, zeroOS and the direct worker on every size.
    const f = await residencyFixture({totalGb, freeGb: totalGb - 5.6, workerGb: 10.72});
    try {
      const first = await f.acquire();
      if (!first) { outcomes[totalGb] = f.launches() ? 'unexpected' : 'never loaded'; continue; }
      await first.release();
      const second = await f.acquire();
      if (second) { await second.release(); outcomes[totalGb] = 'reused'; continue; }
      f.advance(OMLX_MAX_PRESSURE_HOLD_MS);
      outcomes[totalGb] = await f.acquire() ? 'reloaded' : 'held';
    } finally { assert.equal(await f.runtime.stop(), true); }
  }
  assert.deepEqual(outcomes, {16: 'never loaded', 24: 'held', 36: 'reused', 64: 'reused', 128: 'reused', 256: 'reused'});

  // A large Mac that strikes beside a transient load returns to oMLX when that load is released.
  const studio = await residencyFixture({totalGb: 256, freeGb: 250.4, workerGb: 10.72, otherGb: 225});
  try {
    await studio.strike();
    studio.advance(OMLX_PRESSURE_HOLD_MS);
    assert.equal(await studio.acquire(), undefined);
    studio.setOther(0);
    studio.advance(OMLX_FIT_RECHECK_MS);
    await studio.serve();
    assert.equal(studio.launches(), 2);
  } finally { assert.equal(await studio.runtime.stop(), true); }
});

test('residency: a load that arrived during the run and outlived the worker is charged at most as the worker\'s weight-file cache', async () => {
  // A 256 GiB server: another 225 GiB load arrives while oMLX runs and is still there at the exit.
  // The worker is charged what its exit freed (10.72 GiB) plus at most its weight files (4.93 GiB),
  // which may remain in cache, so it can restart once that load is released.
  const f = await residencyFixture({totalGb: 256, freeGb: 250.4, workerGb: 10.72});
  try {
    await f.serve();
    f.setOther(225);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.resident(), false);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    assert.equal(await f.acquire(), undefined);
    f.setOther(0);
    f.advance(OMLX_FIT_RECHECK_MS);
    await f.serve();
    assert.equal(f.launches(), 2);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('residency: saved Manual limits change the worker ceiling but keep the measured fit, judged by those limits', async () => {
  const f = await residencyFixture(MACBOOK_24);
  try {
    await f.strike();
    // The Owner saves Manual limits; the worker ceiling follows (14 -> 16 GiB). A new ceiling skips the
    // time hold, but the same model's measured 10.72 GiB must still fit. 7.68 GiB would remain: enough
    // for these limits, but not for the next 2 GiB request above a 6 GiB floor.
    f.setPolicy({emergencyReserveGb: 3, highHeadroomGb: 6, optionalLoadHeadroomGb: 6, sustainedSwapThresholdGb: 6, swapRiseThresholdGb: 0.5});
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
    f.advance(OMLX_FIT_RECHECK_MS);
    f.setPolicy({emergencyReserveGb: 3, highHeadroomGb: 5, optionalLoadHeadroomGb: 6, sustainedSwapThresholdGb: 6, swapRiseThresholdGb: 0.5});
    await f.serve();
    assert.equal(f.launches(), 2);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('residency: swap that grew while the worker was resident counts toward its measured cost', async () => {
  // 6 GiB of headroom and 3 GiB pushed to swap: 9 GiB must fit, not the 6 GiB the headroom alone
  // shows. At 16.5 GiB a 6 GiB worker would fit; a 9 GiB one would leave 7.5 GiB, below 8.
  const f = await residencyFixture({totalGb: 24, freeGb: 18.5, workerGb: 6, workerSwapGb: 3, otherGb: 2});
  try {
    await f.strike();
    f.advance(OMLX_PRESSURE_HOLD_MS);
    assert.equal(await f.acquire(), undefined);
    f.setOther(0);
    f.advance(OMLX_FIT_RECHECK_MS);
    await f.serve();
    assert.equal(f.launches(), 2);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('residency: the worker\'s heaviest measured point counts, not its lightest', async () => {
  // Loaded, it leaves 19.68 GiB and a second request is admitted; its cache then grows by 12 GiB and
  // the third request is refused at 7.68 GiB. A restart from the same 30.4 GiB would return there.
  // No reading after the exit, so only the resident readings can measure it.
  const f = await residencyFixture({totalGb: 36, freeGb: 30.4, workerGb: 10.72});
  try {
    await f.serve();
    await f.serve();
    f.setWorker(22.72);
    f.blindAfterNextExit();
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.resident(), false);
    f.see();
    f.setWorker(10.72);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('residency: weight-file cache that outlives the worker is still charged to it', async () => {
  // About half the recorded 10.72 GiB stays as file cache after exit and is reclaimed later.
  const f = await residencyFixture({...MACBOOK_24, cacheGb: 5});
  try {
    await f.strike();
    assert.ok(Math.abs(f.headroom() - 13.4) < 1e-9);
    f.reclaimCache();
    f.advance(OMLX_PRESSURE_HOLD_MS);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('residency: cancellation, missing or stale telemetry during the fit check loads nothing and keeps the hold', async () => {
  const f = await residencyFixture(STUDIO_36_BUSY);
  try {
    await f.strike();
    f.setOther(0);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    const open = f.block();
    const controller = new AbortController();
    const checking = f.acquire(controller.signal);
    await wait(10);
    controller.abort();
    await assert.rejects(checking, {name: 'AbortError'});
    open();
    assert.equal(f.launches(), 1);
    f.setUnavailable(true);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
    f.setUnavailable(false);
    f.advance(OMLX_FIT_RECHECK_MS);
    f.staleNext();
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
    f.advance(OMLX_FIT_RECHECK_MS);
    await f.serve();
    assert.equal(f.launches(), 2);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('residency: a Stop that settles during the fit check is not followed by a new worker', async () => {
  const f = await residencyFixture(STUDIO_36_BUSY);
  try {
    await f.strike();
    f.setOther(0);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    const open = f.block();
    const checking = f.acquire();
    await wait(10);
    assert.equal(await f.runtime.stop(), true);
    open();
    assert.equal(await checking, undefined);
    assert.equal(f.reasons.at(-1), 'engine-stopping');
    assert.equal(f.launches(), 1);
    assert.equal(f.resident(), false);
    // A request that starts after the Stop is admitted by the ordinary rules.
    await f.serve();
    assert.equal(f.launches(), 2);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('residency: the exit is measured against a reading just before it, not an older refusal', async () => {
  // 256 GiB: a 225 GiB load arrives while request A runs, a second request is refused, the load
  // leaves, then A finishes. Only the worker's 10.72 GiB is charged, so it may restart.
  const big = await residencyFixture({totalGb: 256, freeGb: 250.4, workerGb: 10.72});
  try {
    const active = await big.acquire();
    assert.ok(active);
    big.setOther(225);
    assert.equal(await big.acquire(), undefined);
    big.setOther(0);
    await active.release();
    assert.equal(big.resident(), false);
    big.advance(OMLX_PRESSURE_HOLD_MS);
    await big.serve();
    assert.equal(big.launches(), 2);
  } finally { assert.equal(await big.runtime.stop(), true); }

  // 36 GiB: other use grows 8 GiB after the refusal and is still there at the exit, then leaves.
  // The worker still cost 10.72 GiB, which does not fit beside a second request from 24.4 GiB.
  const mid = await residencyFixture({totalGb: 36, freeGb: 30.4, workerGb: 10.72, otherGb: 6});
  try {
    const active = await mid.acquire();
    assert.ok(active);
    assert.equal(await mid.acquire(), undefined);
    mid.setOther(14);
    await active.release();
    mid.setOther(6);
    mid.advance(OMLX_PRESSURE_HOLD_MS);
    assert.equal(await mid.acquire(), undefined);
    assert.equal(mid.launches(), 1);
  } finally { assert.equal(await mid.runtime.stop(), true); }
});

test('residency: a refusal beside an active request requires room for that many requests', async () => {
  // 36 GiB with 6.4 GiB of other use: one request fits beside the worker, a second concurrent one does not.
  const f = await residencyFixture({totalGb: 36, freeGb: 30.4, workerGb: 10.72, otherGb: 6.4});
  try {
    const active = await f.acquire();
    assert.ok(active);
    assert.equal(await f.acquire(), undefined);
    await active.release();
    f.advance(OMLX_PRESSURE_HOLD_MS);
    // 13.28 GiB would remain: enough for one request, not for two.
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
    f.advance(OMLX_FIT_RECHECK_MS);
    f.setOther(0);
    const both = await Promise.all([f.acquire(), f.acquire()]);
    assert.equal(both.filter(Boolean).length, 2);
    assert.equal(f.launches(), 2);
    for (const lease of both) await lease?.release();
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('residency: a fit check that cannot sample in time declines, and a failed check is not repeated every step', async () => {
  const f = await residencyFixture(MACBOOK_24);
  try {
    await f.strike();
    f.advance(OMLX_PRESSURE_HOLD_MS);
    const open = f.block();
    const checking = f.acquire();
    const settled = await Promise.race([checking.then(() => 'settled'), wait(1000).then(() => 'hung')]);
    open();
    assert.equal(settled, 'settled');
    assert.equal(await checking, undefined);
    const sampled = f.samples();
    for (let step = 0; step < 3; step++) assert.equal(await f.acquire(), undefined);
    assert.equal(f.samples(), sampled);
    f.advance(OMLX_FIT_RECHECK_MS);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.samples(), sampled + 1);
    assert.equal(f.launches(), 1);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('residency: a later strike\'s measurement replaces an earlier, mismeasured one', async () => {
  // 64 GiB. Strike 1 has no reading after exit and other use grew 16 GiB during the run, so it is
  // charged 26.72 GiB. Strike 2 is measured around its exit: 10.72 GiB freed plus up to 4.93 GiB of
  // weight files that may stay cached. From 30 GiB that worker fits; the first charge would not.
  const f = await residencyFixture({totalGb: 64, freeGb: 58.4, workerGb: 10.72, otherGb: 20});
  try {
    await f.serve();
    f.setOther(36);
    f.blindAfterNextExit();
    assert.equal(await f.acquire(), undefined);
    f.see();
    f.setOther(0);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    await f.serve();
    assert.equal(f.launches(), 2);
    f.setOther(37);
    assert.equal(await f.acquire(), undefined);
    f.setOther(28.4);
    f.advance(2 * OMLX_PRESSURE_HOLD_MS);
    await f.serve();
    assert.equal(f.launches(), 3);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('residency: other use that left during the run does not lower the charge below what the exit freed', async () => {
  // Admitted at 15.4 GiB while another app held 3 GiB; that app quits, then the next request is
  // refused at 7.68 GiB. The observed loss is only 7.72 GiB, but the exit frees 10.72 GiB.
  const f = await residencyFixture({...MACBOOK_24, otherGb: 3});
  try {
    await f.serve();
    f.setOther(0);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.resident(), false);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('residency: RAM limits saved while the fit reading is pending never launch the old worker ceiling', async () => {
  const f = await residencyFixture({...MACBOOK_24, freeGb: 21, otherGb: 2.6});
  try {
    await f.strike();
    f.setOther(0);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    const open = f.block();
    const checking = f.acquire();
    await wait(10);
    // Saved while the reading is pending: the ceiling follows, 14 -> 16 GiB.
    f.setPolicy({emergencyReserveGb: 3, highHeadroomGb: 5, optionalLoadHeadroomGb: 6, sustainedSwapThresholdGb: 6, swapRiseThresholdGb: 0.5});
    open();
    assert.equal(await checking, undefined);
    assert.equal(f.reasons.at(-1), 'memory-capacity');
    assert.deepEqual(f.prepared(), [14]);
    await f.serve();
    assert.deepEqual(f.prepared(), [14, 16]);
  } finally { assert.equal(await f.runtime.stop(), true); f.closeHealth(); }
});

test('residency: a worker that exited on its own before Stop\'s reading keeps its observed peak', async () => {
  // Refused beside request A at 7.68 GiB, then the worker exits by itself before A finishes. The
  // readings around Stop see no worker, so they cannot show what it held: 10.72 GiB still applies.
  // From 21 GiB, a charge of only its 4.93 GiB weights would wrongly fit two requests.
  const f = await residencyFixture({...MACBOOK_24, freeGb: 21, otherGb: 2.6});
  try {
    const active = await f.acquire();
    assert.ok(active);
    assert.equal(await f.acquire(), undefined);
    f.crash();
    await active.release();
    assert.equal(f.resident(), false);
    f.setOther(0);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
  } finally { assert.equal(await f.runtime.stop(), true); f.closeHealth(); }
});

test('residency: without a positive resident report before Stop\'s reading, the observed peak is kept', async () => {
  // As the 256 GiB transient-load case, but the worker cannot prove the model resident, so the
  // readings around Stop are not used and the whole observed loss stays charged.
  const f = await residencyFixture({totalGb: 256, freeGb: 250.4, workerGb: 10.72, residentProof: false});
  try {
    await f.serve();
    f.setOther(225);
    assert.equal(await f.acquire(), undefined);
    f.setOther(0);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('residency: a worker peak that shrinks before close is forgiven once and charged on a repeat', async () => {
  // 36 GiB. Beside request A the worker's cache grows to 22.72 GiB and a second request is refused at
  // 7.68 GiB; the cache shrinks before A finishes, so the exit frees only 10.72 GiB. In whole-Mac
  // readings that looks like another load that left, so the first strike is charged 10.72 GiB and
  // may restart. The same pattern again is charged its observed 22.72 GiB and stays held.
  const f = await residencyFixture({totalGb: 36, freeGb: 30.4, workerGb: 10.72});
  const cycle = async () => {
    const active = await f.acquire();
    assert.ok(active);
    f.setWorker(22.72);
    assert.equal(await f.acquire(), undefined);
    f.setWorker(10.72);
    await active.release();
    assert.equal(f.resident(), false);
  };
  try {
    await cycle();
    f.advance(OMLX_PRESSURE_HOLD_MS);
    await cycle();
    assert.equal(f.launches(), 2);
    f.advance(2 * OMLX_PRESSURE_HOLD_MS);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 2);
  } finally { assert.equal(await f.runtime.stop(), true); f.closeHealth(); }
});

test('residency: a worker that exits during Stop\'s reading keeps its observed peak', async () => {
  // As the case above, but the worker exits while the reading before close is being taken, so
  // that reading no longer shows it beside other use.
  const f = await residencyFixture({...MACBOOK_24, freeGb: 21, otherGb: 2.6});
  try {
    const active = await f.acquire();
    assert.ok(active);
    assert.equal(await f.acquire(), undefined);
    const sampled = f.samples();
    const open = f.block();
    const releasing = active.release();
    for (let tries = 0; f.samples() === sampled && tries < 500; tries++) await wait(1);
    assert.equal(f.samples(), sampled + 1);
    f.crash();
    open();
    await releasing;
    assert.equal(f.resident(), false);
    f.setOther(0);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    assert.equal(await f.acquire(), undefined);
    assert.equal(f.launches(), 1);
  } finally { assert.equal(await f.runtime.stop(), true); f.closeHealth(); }
});

test('residency: a one-off load that left before close is not charged on a strike after a clean one', async () => {
  // 256 GiB. Strike 1 is a plain refusal beside request A, with nothing returning before close. On
  // the restarted worker a 225 GiB load arrives, a second request is refused, and the load leaves
  // before A finishes. Strike 2 shows 225 GiB that strike 1 did not, so it is not a repeating
  // worker peak: only the 10.72 GiB its exit freed is charged and oMLX may restart.
  const f = await residencyFixture({totalGb: 256, freeGb: 250.4, workerGb: 10.72, otherGb: 215.18});
  try {
    const first = await f.acquire();
    assert.ok(first);
    assert.equal(await f.acquire(), undefined);
    await first.release();
    f.setOther(0);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    const second = await f.acquire();
    assert.ok(second);
    assert.equal(f.launches(), 2);
    f.setOther(225);
    assert.equal(await f.acquire(), undefined);
    f.setOther(0);
    await second.release();
    f.advance(2 * OMLX_PRESSURE_HOLD_MS);
    await f.serve();
    assert.equal(f.launches(), 3);
  } finally { assert.equal(await f.runtime.stop(), true); f.closeHealth(); }
});

// The idle Recall helper's measured RSS in the real offline run (414,416 KiB).
const RECALL_HELPER_GB = 414_416 / 1024 / 1024;

test('a cold oMLX load refused only because of an idle Recall helper starts once the helper has exited', async () => {
  // 24 GiB: the cold worker projects 4.93 + 2 GiB and must leave 6 GiB. 12.8 GiB with the helper is short; 13.2 fits.
  const unchanged = await residencyFixture({totalGb: 24, freeGb: 13.2 - RECALL_HELPER_GB, workerGb: 10.72});
  try {
    assert.equal(await unchanged.acquire(), undefined);
    assert.deepEqual({launches: unchanged.launches(), reasons: unchanged.reasons}, {launches: 0, reasons: ['memory-limit']});
  } finally { assert.equal(await unchanged.runtime.stop(), true); }
  const f = await residencyFixture({totalGb: 24, freeGb: 13.2, workerGb: 10.72, idleHelperGb: RECALL_HELPER_GB});
  try {
    await f.serve();
    assert.deepEqual({launches: f.launches(), releases: f.releases(), helper: f.helper(), reasons: f.reasons},
      {launches: 1, releases: 1, helper: false, reasons: []});
  } finally { assert.equal(await f.runtime.stop(), true); }
});

test('a pressure hold rechecks its measured fit once after an idle Recall helper gives way', async () => {
  // The struck worker's measured 10.72 GiB fits beside the direct copy only without the helper (18.9 - 10.72 >= 8).
  const unchanged = await residencyFixture({totalGb: 24, freeGb: 18.9 - RECALL_HELPER_GB, workerGb: 10.72});
  try {
    await unchanged.strike();
    unchanged.advance(OMLX_PRESSURE_HOLD_MS);
    assert.equal(await unchanged.acquire(), undefined);
    assert.equal(unchanged.launches(), 1);
  } finally { assert.equal(await unchanged.runtime.stop(), true); }
  const f = await residencyFixture({totalGb: 24, freeGb: 18.9, workerGb: 10.72, idleHelperGb: RECALL_HELPER_GB});
  try {
    await f.strike();
    assert.equal(f.releases(), 0, 'an admitted cold load and a warm refusal do not release the helper');
    assert.equal(await f.acquire(), undefined, 'the time hold is not a memory reading and releases nothing');
    assert.equal(f.releases(), 0);
    f.advance(OMLX_PRESSURE_HOLD_MS);
    await f.serve();
    assert.deepEqual({launches: f.launches(), releases: f.releases(), helper: f.helper()}, {launches: 2, releases: 1, helper: false});
  } finally { assert.equal(await f.runtime.stop(), true); }
});
