import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

const events: string[] = [];
let confirmed = false;
const owner = { prepare: async () => { events.push('prepare'); }, release: () => { events.push('owner:release'); } };
const stub = (name: string, namedExports: Record<string, unknown>) =>
  mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
stub('ordinaryOperations', { ordinaryOperations: {
  acquireBackground: () => { events.push('owner:acquire'); return owner; },
  beginCapture: () => { events.push('capture'); return {
    drain: async () => { events.push('drain'); }, release: () => { events.push('capture:release'); },
  }; },
} });
stub('dataRoot', { acquireDataRootMutation: () => { events.push('root:acquire'); return () => { events.push('root:release'); }; } });
stub('config', { readConfig: async () => ({ dataRoot: '/synthetic/phase2d',layoutVersion:2 }) });
stub('purgeClock', { purgeClock: {
  status: async () => { events.push('clock'); return { confirmationRequired: !confirmed }; },
  beginSession: () => { events.push('clock:reset'); },
} });
stub('projectPurge', { commitExpiryPurge: async () => { events.push('purge'); return { chats: 0, projects: 0, confirmationRequired: false }; } });
stub('projects', { projects: { flush: async () => { events.push('projects:flush'); } } });
const layout={root:'/synthetic/phase2d',layoutVersion:2,storeId:'synthetic',epoch:1,descriptorDigest:'synthetic'};const captureToken={};
stub('contentLayout',{readContentLayout:()=>layout});
stub('personalContentQueue',{withPersonalCapture:async(root:string,work:(token:object)=>Promise<void>)=>{assert.equal(root,layout.root);events.push('personal:capture');await work(captureToken);events.push('personal:release');}});
stub('conversations', { expirePersonalChats:async(token:object,selected:object,start:number,guard:()=>void)=>{assert.equal(token,captureToken);assert.equal(selected,layout);assert.equal(start,0);guard();events.push('personal:purge');return {chats:0,next:0};},flushConversationWrites: async () => { events.push('conversations:flush'); } });
stub('memory', { flushMemoryWrites: async () => { events.push('memory:flush'); } });
const { startPurgeMaintenance, closePurgeMaintenance, purgeMaintenanceFault } = await import('./purgeMaintenance.js');

test('injected Supervisor maintenance waits for READY and clock confirmation, then runs a bounded owned pass', async t => {
  let tick: (() => void) | undefined;
  let cleared = false;
  t.mock.method(globalThis, 'setInterval', (callback: () => void, milliseconds: number) => {
    assert.equal(milliseconds, 1000);
    tick = callback;
    return { unref() {} } as ReturnType<typeof setInterval>;
  });
  t.mock.method(globalThis, 'clearInterval', () => { cleared = true; });
  let running = false;
  let ready = false;
  const next = async () => {
    assert.ok(tick);
    const releases = events.filter(item => item === 'owner:release').length;
    tick();
    for (let i = 0; i < 20 && events.filter(item => item === 'owner:release').length === releases; i++)
      await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(events.filter(item => item === 'owner:release').length, releases + 1);
  };
  try {
    startPurgeMaintenance(() => running, () => ready);
    assert.ok(tick);
    tick();
    assert.equal(events.length, 0);
    running = true;
    await next();
    assert.equal(events.includes('capture'), false);
    assert.equal(events.includes('purge'), false);
    confirmed = true;
    ready = true;
    for (let i = 0; i < 59; i++) await next();
    assert.equal(events.includes('capture'), false);
    await next();
    assert.equal(events.filter(item => item === 'purge').length, 1);
    const capture = events.indexOf('capture');
    assert.ok(events.indexOf('clock') < capture);
    assert.ok(events.indexOf('drain') > capture);
    assert.ok(events.indexOf('purge') > events.indexOf('memory:flush'));
    assert.ok(events.indexOf('capture:release') > events.indexOf('purge'));
    assert.ok(events.indexOf('personal:capture')>events.indexOf('drain'));assert.ok(events.indexOf('personal:purge')>events.indexOf('purge'));assert.ok(events.indexOf('personal:release')<events.indexOf('capture:release'));
    assert.equal(purgeMaintenanceFault(), null);
  } finally { closePurgeMaintenance(); }
  assert.equal(cleared, true);
  assert.equal(events.at(-1), 'clock:reset');
});
