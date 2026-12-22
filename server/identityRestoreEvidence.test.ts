import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createIdentityRuntime, durableIdentityIO, initializeIdentityStore, parseIdentityStore, serializeIdentityStore } from './identity.js';
import { registeredFoundation } from './registeredPrincipals.fixture.js';
import { syntheticHostEntryAuthority } from './identity.fixture.js';
const lifetimes = { admin: { idleMs: 60000, absoluteMs: 600000 }, personal: { idleMs: 60000, absoluteMs: 600000 } };
for (const afterReplace of [false, true]) test(`B3 durable promotion intent survives hold write rejection ${afterReplace ? 'after' : 'before'} replacement`, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'identity-restore-evidence-'));
  const initial = await initializeIdentityStore(directory);
  await fs.writeFile(path.join(directory, 'restore-promotion.json'), JSON.stringify({ schemaVersion: 1, kind: 'zeroos-identity-restore', storeId: initial.storeId, epoch: initial.epoch, operationId: '00000000-0000-4000-8000-000000000001' }));
  const first = createIdentityRuntime({ directory, lifetimes, listenerAudience: 'host-local', io: {
    read: durableIdentityIO.read, write: async (dir, bytes) => { if (afterReplace) await durableIdentityIO.write(dir, bytes); throw new Error('injected durable failure'); },
  }});
  await first.open();
  // Same baseline defect Run4 reproduced: a clean run cannot rely on an open auth-run marker.
  await first.applyRestoreHold('Synthetic offline restore').catch(() => undefined);
  const second = createIdentityRuntime({ directory, lifetimes, listenerAudience: 'host-local', hostEntryAuthority: syntheticHostEntryAuthority });
  await second.open();
  assert.ok(second.state !== 'ready' || second.snapshot()?.accounts.every(account => account.hold), 'restored clean store reopened unheld');
  if (second.state === 'ready') {
    const host = await second.issueHostSession({ description: 'synthetic recovery' });
    assert.equal(second.admit(host.token, 'personal'), null);
    second.admit(host.token, 'admin')?.release();
    await second.close({ timeoutMs: 100 });
    const third = createIdentityRuntime({ directory, lifetimes, listenerAudience: 'host-local' });
    await third.open(); assert.ok(third.snapshot()?.accounts.every(account => account.hold));
    assert.equal(third.snapshot()?.epoch, initial.epoch + 1, 'intent consumption must be idempotent');
  }
});

test('B3 interrupted explicit initialization never synthesizes origin or a canonical store on reopen',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'identity-init-interruption-'));
 await assert.rejects(initializeIdentityStore(directory,{io:{read:durableIdentityIO.read,write:async()=>{throw Error('injected before canonical write');}}}),/injected/);
 const evidence=await fs.readFile(path.join(directory,'restore-promotion.json'),'utf8');
 assert.equal(await durableIdentityIO.read(directory),null);
 const runtime=createIdentityRuntime({directory,lifetimes,listenerAudience:'host-local'});await runtime.open();assert.notEqual(runtime.state,'ready');
 await assert.rejects(initializeIdentityStore(directory),/evidence already exists/);
 assert.equal(await fs.readFile(path.join(directory,'restore-promotion.json'),'utf8'),evidence);assert.equal(await durableIdentityIO.read(directory),null);
 await runtime.close({timeoutMs:100});
});

// rb3-r5 (rulings 16/19): a fresh store holds only the Mac admin, so the held account is a provisioned registered person.
test('Run53 restore preserves prior hold provenance and blocked lifecycle through fresh startup',async t=>{
 const f=await registeredFoundation(t),directory=path.join(f.root,'identity');
 const person=await f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Synthetic Run53',expectedRevision:(await f.store()).revision});
 f.ticket.release();assert.equal(await f.runtime.close({timeoutMs:2000}),'clean');
 const before=(await durableIdentityIO.read(directory))!,initial=parseIdentityStore(before),held=()=>initial.accounts.findIndex(a=>a.id===person.id);
 const prior={kind:'recovery' as const,reason:'Prior security restriction',since:'2026-10-19T00:00:00.000Z'};
 initial.accounts[held()]={...initial.accounts[held()],lifecycle:'blocked',reason:'Checkpoint restriction',hold:prior} as never;
 await durableIdentityIO.write(directory,serializeIdentityStore(initial),before);
 await fs.writeFile(path.join(directory,'restore-promotion.json'),JSON.stringify({schemaVersion:1,kind:'zeroos-identity-restore',storeId:initial.storeId,epoch:initial.epoch,operationId:'00000000-0000-4000-8000-000000000053'}));
 const runtime=createIdentityRuntime({directory,lifetimes,listenerAudience:'host-local',hostEntryAuthority:syntheticHostEntryAuthority});
 await runtime.open();assert.equal(runtime.state,'ready');
 const restored=runtime.snapshot()!,row=(s:typeof restored)=>s.accounts.find(a=>a.id===person.id)!;
 assert.deepEqual(row(restored).hold,prior);
 assert.equal(row(restored).lifecycle,'blocked');assert.equal(row(restored).reason,'Checkpoint restriction');
 assert.equal(restored.accounts[0].hold?.kind,'restore');assert.equal(restored.epoch,initial.epoch+1);
 const host=await runtime.issueHostSession({description:'synthetic recovery'});assert.equal(runtime.admit(host.token,'personal'),null);
 await runtime.close({timeoutMs:100});
 const fresh=createIdentityRuntime({directory,lifetimes,listenerAudience:'host-local'});await fresh.open();
 assert.deepEqual(row(fresh.snapshot()!).hold,prior);assert.equal(fresh.snapshot()?.epoch,restored.epoch);await fresh.close({timeoutMs:100});
});
