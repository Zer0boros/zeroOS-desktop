// 69167: Astra cancelled-visibility probe (verbatim, imports re-rooted). Characterization of CURRENT behaviour; FIX-PROMPT §4 change deferred (follow-up).
/** Disposable real identity/host projection; no sockets, SDK or live data. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {privateListenerFixture} from './privateListener.fixture.js';
import {LISTED_STATUSES} from '../src/lib/zeroos/usersAccessClient.js';

test('cancelled pending account (ios1112 4(a)): retired at cancel, never listed, never held',async t=>{
 const f=await privateListenerFixture(t);
 const account=await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Synthetic cancelled attempt',expectedRevision:f.identity.snapshot()!.revision});
 let admin=f.admin;
 const view=()=>f.identity.hostUsersView(admin,f.binding).people.find(a=>a.id===account.id)!;
 const visible=()=>LISTED_STATUSES.some(s=>s===view().status);
 let row=view();
 const created=await f.identity.hostManage(f.admin,{action:'invite',targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision},f.binding);
 row=view();
 await f.identity.hostManage(f.admin,{action:'cancel',targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,invitationId:created.invitation!.id},f.binding);
 // ios1112 4(a) PREPARE-ONLY changes the characterized behaviour: the cancelled pending person is retired at cancel,
 // is no longer listed, and is not held (so it can never reappear as 'held') after a restore/recovery hold.
 const row4a=()=>f.identity.hostUsersView(admin,f.binding).people.find(a=>a.id===account.id);
 const cancelled={listed:row4a()!==undefined};
 await f.identity.applyRestoreHold('Synthetic recovery visibility equivalent');
 admin.release();
 const reentry=await f.identity.issueHostSession({description:'synthetic reentry after hold'});
 admin=f.identity.admit(reentry.token,'admin')!;
 const held={listed:row4a()!==undefined};
 const target=f.identity.snapshot()!.accounts.find(a=>a.id===account.id)!;
 console.log(JSON.stringify({probe:'cancelled-hold-visibility-4a',cancelled,held,lifecycle:target.lifecycle,reason:target.reason,hold:target.hold}));
 assert.deepEqual(cancelled,{listed:false});assert.deepEqual(held,{listed:false});
 assert.equal(target.lifecycle,'retired');assert.equal(target.reason,'invite-cancelled-v1');assert.equal(target.hold,null);
 // 69169 purge: once the restore review is released, a sweep makes the cancelled attempt absent (not merely hidden).
 const review={kind:'review-hold' as const,targetId:'studio',expectedRevision:f.identity.snapshot()!.accounts[0].revision};
 const ready=f.identity.review(admin,review);assert.equal(ready.status,'ready');assert.equal((await f.identity.commit(admin,review,(ready as {effect:{operationId:string}}).effect.operationId)).status,'confirmed');
 assert.equal(f.identity.snapshot()!.accounts[0].hold,null);assert.equal(await f.identity.sweepHiddenAccounts(),1);assert.equal(f.identity.snapshot()!.accounts.some(a=>a.id===account.id),false,'absent');
 void visible;
 admin.release();
});
