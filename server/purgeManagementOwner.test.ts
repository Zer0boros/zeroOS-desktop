/** Audit F4: a purge never clears a management flag it did not set. Routine-safe: disposable roots, synthetic people,
 *  no sockets, providers or live data (privateListener.fixture). */
import assert from 'node:assert/strict';
import test from 'node:test';
import {cancelFixturePerson,privateListenerFixture} from './privateListener.fixture.js';

test('a management step that starts during the purge precheck keeps its flag and the purge defers',async t=>{
  t.mock.method(console,'error',()=>undefined);
  const f=await privateListenerFixture(t);
  const p=await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Synthetic cancelled',expectedRevision:f.identity.snapshot()!.revision});
  await cancelFixturePerson(f,p.id);
  assert.equal(f.identity.hiddenAccountPurgeCandidates(),true);
  const identity=f.identity as unknown as {managementChanging:boolean};
  const sweeping=f.identity.sweepHiddenAccounts();
  identity.managementChanging=true; // another operation took the flag while the sweep awaited its precheck I/O
  assert.equal(await sweeping,0,'the purge defers');
  assert.equal(identity.managementChanging,true,"the other operation's flag is intact");
  assert.ok(f.identity.snapshot()!.accounts.some(a=>a.id===p.id),'nothing removed');
  identity.managementChanging=false;
  assert.equal(await f.identity.sweepHiddenAccounts(),1,'the next sweep removes the row');
});
