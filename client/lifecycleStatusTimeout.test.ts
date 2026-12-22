import assert from 'node:assert/strict';
import test from 'node:test';
import {availabilityFixture, availabilityV2Fixture} from './runtimeAvailability.fixture';
import { STATUS_READ_TIMEOUT_MS, getRuntimeAvailability, getSupervisorStatus, startSupervisor } from '../src/lib/zeroos/lifecycleApi';

// X review L-2: a /lifecycle/status read that never answers must still fail, so the startup
// loop reaches its "Supervisor unavailable" deadline instead of hanging on the splash.
function hangingFetch(seen: { url: string; signal?: AbortSignal | null }[]) {
  return (async (url: string, init?: RequestInit) => {
    seen.push({ url: String(url), signal: init?.signal });
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')));
    });
  }) as typeof fetch;
}

for (const [name, read] of [['getSupervisorStatus', getSupervisorStatus], ['getRuntimeAvailability', getRuntimeAvailability]] as const) {
  test(`${name}: a hung read rejects once its timeout passes`, async () => {
    const realFetch = globalThis.fetch, seen: { url: string; signal?: AbortSignal | null }[] = [];
    globalThis.fetch = hangingFetch(seen);
    try {
      const started = performance.now();
      const outcome = await Promise.race([
        read(40).then(() => 'resolved', () => 'rejected'),
        new Promise(resolve => setTimeout(() => resolve('still hanging'), 2_000)),
      ]);
      assert.equal(outcome, 'rejected', 'the read must fail, not hang');
      assert.ok(performance.now() - started < 1_500);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].signal?.aborted, true);
    } finally { globalThis.fetch = realFetch; }
  });
}

test('status reads default to the 3 s bound; lifecycle commands get no read timeout', async () => {
  assert.equal(STATUS_READ_TIMEOUT_MS, 3_000);
  const realTimeout = AbortSignal.timeout, realFetch = globalThis.fetch;
  const asked: number[] = [], signals: (AbortSignal | null | undefined)[] = [];
  AbortSignal.timeout = (ms: number) => { asked.push(ms); return realTimeout.call(AbortSignal, 60_000); };
  globalThis.fetch = (async (_url: string, init?: RequestInit) => { signals.push(init?.signal); return Response.json({}); }) as typeof fetch;
  try {
    await getSupervisorStatus();
    await getRuntimeAvailability().catch(() => undefined); // body is not a valid availability; only the request matters
    await startSupervisor();
    assert.deepEqual(asked, [3_000, 3_000]);
    assert.ok(signals[0] && signals[1], 'both reads carry a signal');
    assert.equal(signals[2], undefined, 'start is not bounded by the read timeout');
  } finally { AbortSignal.timeout = realTimeout; globalThis.fetch = realFetch; }
});

test('browser summary opts into schema 2 and keeps Reasoning and separate Coding residency distinct', async () => {
  const prior = globalThis.fetch;
  const calls: URL[] = [];
  let body: unknown = {...availabilityV2Fixture, reasoning: 'unsupported', codingSharesChat: false,
    coding: {...availabilityV2Fixture.coding, model: 'separate Coding fixture'}};
  globalThis.fetch = async input => {
    calls.push(new URL(String(input), 'http://127.0.0.1'));
    return Response.json(body);
  };
  try {
    const status = await getRuntimeAvailability();
    assert.equal(calls[0].search, '?schema=2');
    assert.equal(status.lifecycle, 'ready');
    assert.equal(status.runtime.loaded, true);
    assert.equal(status.runtime.reasoningAvailable, false);
    assert.equal(status.runtime.codingLoaded, true);
    assert.equal(status.runtime.codingMatchesModel, false);
    assert.equal(status.chatSelection, 'assigned');
    body = {...availabilityV2Fixture, reasoning:'unknown', codingSharesChat:null,
      chat:{...availabilityV2Fixture.chat,model:null,selection:'unset',readiness:'waiting',residency:'cold'}};
    assert.equal((await getRuntimeAvailability()).chatSelection, 'unset');
    body = {...availabilityFixture, lifecycle: 'ready', acceptingAIRequests: true};
    await assert.rejects(getRuntimeAvailability(), /availability unavailable/);
  } finally { globalThis.fetch = prior; }
});
