// RB3 L4 N-3b (integrator): the purge-side deviceRegistry.forget() is awaited, and runs only when a pass purged something.
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

const events: string[] = [];
let personal=false;
let result = { chats: 0, projects: 0, confirmationRequired: false };
const owner = { prepare: async () => {}, release: () => { events.push('owner:release'); } };
const stub = (name: string, namedExports: Record<string, unknown>) =>
  mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
stub('ordinaryOperations', { ordinaryOperations: {
  acquireBackground: () => owner,
  beginCapture: () => ({ drain: async () => {}, release: () => { events.push('capture:release'); } }),
} });
stub('dataRoot', { acquireDataRootMutation: () => () => {} });
stub('config', { readConfig: async () => ({ dataRoot: '/synthetic/n3b',layoutVersion:personal?2:1 }) });
stub('purgeClock', { purgeClock: { status: async () => ({ confirmationRequired: false }), beginSession: () => {} } });
stub('projectPurge', { commitExpiryPurge: async () => { events.push('purge'); return { ...result }; } });
stub('projects', { projects: { flush: async () => {} } });
stub('contentLayout',{readContentLayout:()=>{if(!personal)throw Error('Legacy root must not enter Personal layout');return {root:'/synthetic/n3b',storeId:'synthetic',epoch:1,descriptorDigest:'synthetic'};}});
stub('personalContentQueue',{withPersonalCapture:async(_root:string,work:(token:object)=>Promise<void>)=>{if(!personal)throw Error('Legacy root must not enter Personal capture');return work({});}});
stub('conversations', { expirePersonalChats:()=>{throw Error(personal?'Synthetic Personal expiry failure':'Legacy root must not enter Personal expiry');},flushConversationWrites: async () => {} });
stub('memory', { flushMemoryWrites: async () => {} });
const { deviceRegistry } = await import('./deviceDetails.js');
const { startPurgeMaintenance, closePurgeMaintenance, purgeMaintenanceFault } = await import('./purgeMaintenance.js');

test('purge maintenance awaits deviceRegistry.forget() only after a pass that purged chats or projects', async t => {
  let tick: (() => void) | undefined;
  t.mock.method(globalThis, 'setInterval', (callback: () => void) => { tick = callback; return { unref() {} } as ReturnType<typeof setInterval>; });
  t.mock.method(globalThis, 'clearInterval', () => {});
  t.mock.method(deviceRegistry, 'forget', async () => {
    events.push('forget:start');
    for (let i = 0; i < 5; i++) await new Promise<void>(resolve => setImmediate(resolve));
    events.push('forget:end');
  });
  const next = async () => {
    const releases = events.filter(e => e === 'owner:release').length;
    tick!();
    for (let i = 0; i < 50 && events.filter(e => e === 'owner:release').length === releases; i++)
      await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(events.filter(e => e === 'owner:release').length, releases + 1);
  };
  const pass = async () => { events.length = 0; for (let i = 0; i < 60; i++) await next(); assert.equal(events.filter(e => e === 'purge').length, 1); };
  try {
    startPurgeMaintenance(() => true, () => true);
    await pass();
    assert.equal(events.includes('forget:start'), false, 'nothing purged: no forget on the minute tick');
    for (const purged of [{ chats: 1, projects: 0 }, { chats: 0, projects: 2 }]) {
      result = { ...purged, confirmationRequired: false };
      await pass();
      assert.deepEqual(events.filter(e => e.startsWith('forget')), ['forget:start', 'forget:end']);
      assert.ok(events.indexOf('forget:start') > events.indexOf('purge'));
      assert.ok(events.indexOf('forget:end') < events.indexOf('capture:release'), 'forget is awaited before the pass ends');
      assert.equal(purgeMaintenanceFault(), null);
    }
    result = { chats: 0, projects: 0, confirmationRequired: false };
    await pass();
    assert.equal(events.includes('forget:start'), false);
    personal=true;result={chats:1,projects:0,confirmationRequired:false};await pass();
    assert.deepEqual(events.filter(e=>e.startsWith('forget')),['forget:start','forget:end'],'committed Studio purge retains its forget effect even if later Personal expiry refuses');assert.match(purgeMaintenanceFault()??'',/Synthetic Personal/);
  } finally { closePurgeMaintenance(); }
});
