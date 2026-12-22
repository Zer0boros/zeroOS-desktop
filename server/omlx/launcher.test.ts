import assert from 'node:assert/strict';
import test from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {OMLX_VERSION, OmlxSupervisor, type OmlxLaunchRequest} from './launcher.js';

function fake(port: number, host = '127.0.0.1', settleOn = 'end') {
  let exit!: () => void;
  const exited = new Promise<void>(resolve => { exit = resolve; });
  const signals: string[] = [];
  return {
    exit, exited, signals,
    ready: Promise.resolve({host, port, version: OMLX_VERSION}),
    endInput() { signals.push('end'); if (settleOn === 'end') exit(); },
    signal(signal: 'SIGTERM' | 'SIGKILL') { signals.push(signal); if (settleOn === signal) exit(); },
  };
}

test('uninstalled runtime is unavailable and never contacts a network service', async () => {
  let touched = false;
  const service = new OmlxSupervisor({probe: async () => { touched = true; return false; }});
  assert.deepEqual(service.doctor(), {version: OMLX_VERSION, status: 'unavailable', port: null});
  assert.equal(await service.getConnection(), undefined);
  assert.equal(touched, false);
  assert.equal(await service.close(), true);
});

test('one launch serves concurrent callers, doctor has no key, and Stop awaits the exact child', async () => {
  const calls: OmlxLaunchRequest[] = [];
  const child = fake(36311);
  const events: string[] = [];
  const service = new OmlxSupervisor({
    launch: input => { calls.push(input); return child; },
    probe: async connection => calls[0]!.apiKey === connection.apiKey,
    log: event => events.push(event),
  });
  const [first, second] = await Promise.all([service.getConnection(), service.getConnection()]);
  assert.ok(first);
  assert.equal(first, second);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.host, '127.0.0.1');
  assert.equal(calls[0]?.port, 0);
  assert.match(first.apiKey, /^[a-f0-9]{64}$/);
  assert.deepEqual(service.doctor(), {version: OMLX_VERSION, status: 'ready', port: 36311});
  assert.equal(JSON.stringify(first), '{"port":36311}');
  assert.equal(await service.close(), true);
  assert.deepEqual(child.signals, ['end']);
  assert.equal(await service.getConnection(), undefined);
  assert.deepEqual(events, ['starting', 'ready', 'retiring', 'stopped']);
});

test('crash retries with a fresh key on the next request and stale retirement cannot kill its replacement', async () => {
  let now = 10;
  const firstChild = fake(36312);
  const secondChild = fake(36313);
  const records: OmlxLaunchRequest[] = [];
  const service = new OmlxSupervisor({
    now: () => now, backoffMs: 25,
    launch: input => { records.push(input); return records.length === 1 ? firstChild : secondChild; },
    probe: async () => true,
  });
  const first = await service.getConnection();
  assert.ok(first);
  firstChild.exit();
  await firstChild.exited;
  assert.equal(service.doctor().status, 'backoff');
  assert.equal(await service.getConnection(), undefined);
  now += 25;
  const second = await service.getConnection();
  assert.ok(second);
  assert.notEqual(first.apiKey, second.apiKey);
  assert.equal(await service.retire(first), true);
  assert.deepEqual(secondChild.signals, []);
  assert.equal(await service.close(), true);
});

test('invalid binds and a conflicting launch are refused and the latter backs off', async () => {
  const child = fake(36314, '0.0.0.0');
  let probes = 0;
  const invalid = new OmlxSupervisor({launch: () => child, probe: async () => { probes++; return true; }});
  assert.equal(await invalid.getConnection(), undefined);
  assert.deepEqual(child.signals, ['end']);
  assert.equal(probes, 0);

  let launches = 0;
  const conflict = new OmlxSupervisor({launch: () => { launches++; throw Error('EADDRINUSE'); }});
  assert.equal(await conflict.getConnection(), undefined);
  assert.equal(await conflict.getConnection(), undefined);
  assert.equal(conflict.doctor().status, 'backoff');
  assert.equal(launches, 1);
});

test('unhealthy exact child is retired, and bounded escalation will not manufacture retirement', async () => {
  let healthy = true;
  const child = fake(36315, undefined, 'never');
  const service = new OmlxSupervisor({launch: () => child, probe: async () => healthy, retireMs: 8});
  const first = await service.getConnection();
  assert.ok(first);
  healthy = false;
  // AbortSignal timeout is unref'd by Node. Keep only this bounded fixture alive.
  const [retired] = await Promise.all([service.getConnection(), wait(40)]);
  assert.equal(retired, undefined);
  assert.deepEqual(child.signals, ['end', 'SIGTERM', 'SIGKILL']);
  assert.equal(service.doctor().status, 'retirement-unconfirmed');
  assert.equal(await service.retire(first), false);
  assert.equal(await service.getConnection(), undefined);
  child.exit();
  await child.exited;
  assert.equal(await service.retire(first), true);
  assert.equal(await service.close(), true);
});

test('bad authenticated health cannot publish a ready connection', async () => {
  const child = fake(36316);
  const service = new OmlxSupervisor({launch: () => child, startupMs: 15, probe: async () => false});
  const [connection] = await Promise.all([service.getConnection(), wait(35)]);
  assert.equal(connection, undefined);
  assert.equal(service.doctor().status, 'backoff');
  assert.deepEqual(child.signals, ['end']);
});

test('moving the external app retires the already ready child before returning to fallback', async () => {
  let available = true, probes = 0;
  const reasons: string[] = [];
  const child = {...fake(36317), sourceAvailable:(refuse?: (reason: 'app-root-changed') => void)=>{
    if (!available) refuse?.('app-root-changed');
    return available;
  }};
  const service = new OmlxSupervisor({launch:()=>child, probe:async()=>{probes++;return true;}});
  assert.ok(await service.getConnection());
  available = false;
  assert.equal(await service.getConnection(undefined, reason => reasons.push(reason)), undefined);
  assert.deepEqual(reasons, ['app-root-changed']);
  await child.exited;
  assert.equal(probes, 1);
  assert.deepEqual(child.signals, ['end']);
  assert.equal(service.doctor().status, 'backoff');
});

test('moving the app during a health check cannot lend the stale connection', async () => {
  let available = true, probes = 0;
  const child = {...fake(36318), sourceAvailable:()=>available};
  const service = new OmlxSupervisor({launch:()=>child, probe:async()=>{
    if (++probes === 2) available = false;
    return true;
  }});
  assert.ok(await service.getConnection());
  assert.equal(await service.getConnection(), undefined);
  assert.equal(probes, 2);
  assert.equal(service.doctor().status, 'backoff');
});


test('a discounted reservation cannot start or borrow a replacement worker', async () => {
  let now = 10;
  let launches = 0;
  const firstChild = fake(36320), secondChild = fake(36321);
  const service = new OmlxSupervisor({
    now: () => now, backoffMs: 25,
    launch: () => ++launches === 1 ? firstChild : secondChild,
    probe: async () => true,
  });
  const refused: string[] = [];
  const reason = (value: string) => refused.push(value);
  const first = await service.getConnection();
  assert.ok(first);
  assert.equal(await service.getConnection(undefined, reason, first), first);
  firstChild.exit();
  await firstChild.exited;
  now += 25;
  assert.equal(await service.getConnection(undefined, reason, first), undefined);
  assert.equal(launches, 1);
  const second = await service.getConnection();
  assert.ok(second);
  assert.equal(await service.getConnection(undefined, reason, first), undefined);
  assert.equal(await service.getConnection(undefined, reason, second), second);
  assert.deepEqual(refused, ['worker-changed', 'worker-changed']);
  assert.equal(await service.close(), true);
});

test('dashboard observations are passive, coalesced, source checked and confined to one generation', async () => {
  let now = 10_000, reads = 0, launches = 0, source = true;
  const child = fake(36319), replacement = fake(36319);
  let finish!: (result: {state: 'observed'; weightsBytes: number; ceilingBytes: number}) => void;
  const service = new OmlxSupervisor({
    now: () => now, backoffMs: 0,
    launch: () => ({...([child, replacement][launches++]!), sourceAvailable: () => source}),
    probe: async () => true,
    readEngine: () => { reads++; return new Promise(resolve => { finish = resolve; }); },
  });
  await service.refreshEngine();
  assert.equal(launches, 0);
  assert.equal(reads, 0);
  assert.ok(await service.getConnection());
  assert.equal(reads, 0);
  const a = service.refreshEngine(), b = service.refreshEngine();
  assert.equal(reads, 1);
  const measured = {state: 'observed' as const, weightsBytes: 123, ceilingBytes: 999};
  finish(measured);
  await Promise.all([a, b]);
  assert.deepEqual(service.engineReading(), {...measured, observedAt: now});
  await service.refreshEngine();
  assert.equal(reads, 1);
  source = false;
  assert.equal(service.engineReading(), null);
  await service.refreshEngine();
  assert.equal(reads, 1);
  source = true;
  now += 5_000;
  const pending = service.refreshEngine();
  assert.equal(reads, 2);
  child.exit();
  await child.exited;
  assert.ok(await service.getConnection());
  finish(measured);
  await pending;
  assert.equal(service.engineReading(), null, 'late response from the same port on a different worker');
  await service.close();
  await service.refreshEngine();
  assert.equal(reads, 2);
});

test('dashboard probe timeout and failed health suppress earlier readings and never retire a healthy worker', async () => {
  let now = 1000, reads = 0;
  const service = new OmlxSupervisor({
    launch: () => fake(36320), probe: async () => true, probeMs: 20, now: () => now,
    readEngine: async () => {
      reads++;
      if (reads === 1) return {state: 'observed', weightsBytes: 1, ceilingBytes: 4};
      if (reads === 2) throw new Error('private error should never be returned');
      return new Promise(() => {});
    },
  });
  try {
    await service.getConnection();
    await service.refreshEngine();
    assert.equal(service.engineReading()?.state, 'observed');
    now += 5000;
    await service.refreshEngine();
    assert.equal(service.engineReading(), null);
    assert.equal(service.doctor().status, 'ready');
    now += 5000;
    const deadlineKeepsTestAlive = wait(30);
    await service.refreshEngine();
    await deadlineKeepsTestAlive;
    assert.equal(service.engineReading(), null);
    assert.equal(service.doctor().status, 'ready');
  } finally { await service.close(); }
});
