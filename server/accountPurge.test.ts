/** 69169 hidden-account purge. Safe: disposable roots and synthetic people only; no sockets, providers, tailnet or live data. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {cancelFixturePerson,privateListenerFixture} from './privateListener.fixture.js';
import {parseIdentityStore,type IdentityStore,type IdentityRuntimeOptions,type RegisteredAccount} from './identity.js';
import {INVITE_CANCELLED,DELETE_PENDING,DELETE_COMPLETE} from './accountDeletion.js';
import {purgeReason,purgeSelection,purgeIntent,receiptSettled,replayPurgeMarker,PURGE_MARKER,PURGE_RECEIPT_MIN_AGE_MS,type PurgeLiveness} from './accountPurge.js';
import {InvitationKeyCleanup,type MobileInvitationRecord} from './identityMobileInvitations.js';
import {readContentLayout} from './contentLayout.js';

const NOW=Date.parse('2026-11-12T12:00:00Z');
const live=(over:Partial<PurgeLiveness>={}):PurgeLiveness=>({now:NOW,busy:()=>false,revokedInMemory:()=>false,owned:()=>false,...over});
async function setup(t:test.TestContext,extra:Partial<IdentityRuntimeOptions>={}){
 const f=await privateListenerFixture(t,extra);
 const add=async(name:string)=>(await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:name,expectedRevision:f.identity.snapshot()!.revision}));
 const addCancelled=async(name:string)=>{const p=await add(name);await cancelFixturePerson(f,p.id);return p;};
 const row=(id:string)=>f.identity.snapshot()!.accounts.find(a=>a.id===id) as RegisteredAccount|undefined;
 const view=(id:string)=>f.identity.hostUsersView(f.admin,f.binding).people.find(a=>a.id===id)!;
 const invite=async(id:string)=>{const r=view(id);return (await f.identity.hostManage(f.admin,{action:'invite',targetId:id,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision},f.binding)).invitation!;};
 const cancel=async(id:string,invitationId:string)=>{const r=view(id);return f.identity.hostManage(f.admin,{action:'cancel',targetId:id,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision,invitationId},f.binding);};
 const layout=async()=>JSON.parse(await fs.readFile(path.join(f.root,'content-layout.json'),'utf8')) as {revision:number;partitions:{partitionId:string}[]};
 const folder=(partitionId:string)=>path.join(f.root,'personal',partitionId);
 return {f,add,addCancelled,row,invite,cancel,layout,folder};
}
function receipt(over:Partial<MobileInvitationRecord>):MobileInvitationRecord{
 return {version:1,operationId:randomUUID(),request:{} as never,requestHash:'0'.repeat(64),actor:{kind:'host'} as never,binding:{} as never,epoch:1,generation:1,
  admittedAt:NOW-PURGE_RECEIPT_MIN_AGE_MS,stage:'person-created',reason:'provider-uncertain',keyId:'synthetic-key',keyUntil:NOW+86_400_000,targetId:null,invitationId:null,expiresAt:null,cleanup:'revoked',...over} as MobileInvitationRecord;
}

test('purge 1: eligibility matrix keeps the Owner, active, blocked, held, busy, privileged, invited and deletion-pending rows',async t=>{
 const {f,add,invite}=await setup(t);
 const pending=await add('Synthetic pending'),invited=await add('Synthetic invited');await invite(invited.id);
 const s=f.identity.snapshot()!,base=s.accounts.find(a=>a.id===pending.id)! as RegisteredAccount;
 const reason=(edit:(row:RegisteredAccount,store:IdentityStore)=>void,l=live({now:Date.now()}))=>{const store=structuredClone(s),row=store.accounts.find(a=>a.id===pending.id) as RegisteredAccount;edit(row,store);return purgeReason(store,row,l);};
 assert.equal(reason(()=>{}),null,'never-invited person with nothing live');
 assert.equal(purgeReason(s,s.accounts.find(a=>a.id===invited.id)!,live({now:Date.now()})),null,'an unexpired prepared invite keeps the person');
 assert.equal(purgeReason(s,s.accounts[0],live({now:Date.now()})),null,'the Owner');
 assert.equal(reason(r=>{r.lifecycle='active' as never;}),null,'active');
 assert.equal(reason(r=>{r.lifecycle='blocked' as never;}),null,'blocked');
 assert.equal(reason(r=>{r.lifecycle='rejected' as never;}),null,'declined');
 assert.equal(reason(r=>{r.remote.blocked=true;}),null,'remote blocked');
 assert.equal(reason((r,st)=>{st.roles=[{id:r.id,super:false,canPower:false,canInvite:true} as never];}),null,'privileged');
 const cancelled=(r:RegisteredAccount)=>{r.lifecycle='retired';r.reason=INVITE_CANCELLED;};
 assert.equal(reason(cancelled),'cancelled');
 assert.equal(reason(r=>{r.lifecycle='retired';r.reason=DELETE_COMPLETE;}),'deleted');
 assert.equal(reason(r=>{cancelled(r);r.hold={kind:'recovery',reason:'synthetic',since:new Date().toISOString()};}),null,'held terminal row');
 assert.equal(reason(cancelled,live({busy:id=>id===pending.id})),null,'busy terminal row');
 assert.equal(reason((r,st)=>{cancelled(r);st.mobileInvitations=[receipt({targetId:r.id,cleanup:'unknown'})];}),null,'unsettled linked provider receipt');
 assert.equal(reason((r,st)=>{cancelled(r);st.mobileApprovals=[{state:'reserved',intent:{actor:{accountId:r.id},target:{targetId:r.id},expiresAt:NOW+1}} as never];},live()),null,'live reserved approval');
 assert.equal(reason(r=>{r.lifecycle='retired' as never;(r as {reason:string}).reason=DELETE_PENDING;}),null,'deletion still pending');
 assert.equal(reason(r=>{r.lifecycle='retired' as never;(r as {reason:string}).reason='synthetic-other';}),null,'unknown retirement');
 assert.equal(base.lifecycle,'pending-confirmation');
});
test('purge 2: a phone-invite receipt settles only once terminal, old enough and its key is absent or revoked',()=>{
 assert.equal(receiptSettled(receipt({}),live()),true,'revoked, aged');
 assert.equal(receiptSettled(receipt({cleanup:'none',reason:'none'}),live()),false,'key still valid and not revoked');
 assert.equal(receiptSettled(receipt({cleanup:'none',reason:'none'}),live({revokedInMemory:()=>true})),false,'person-created with cleanup none is not terminal');
 assert.equal(receiptSettled(receipt({stage:'not-created',cleanup:'none',keyUntil:NOW+1}),live({revokedInMemory:()=>true})),true,'revoked in memory');
 assert.equal(receiptSettled(receipt({stage:'prepared',cleanup:'none',keyUntil:NOW}),live()),false,'local expiry is not provider confirmation');
 assert.equal(receiptSettled(receipt({stage:'not-created',cleanup:'none',keyId:null,keyUntil:null}),live()),true,'no key');
 assert.equal(receiptSettled(receipt({stage:'unknown',cleanup:'none'}),live()),false,'stage unknown is kept');
 assert.equal(receiptSettled(receipt({stage:'not-created',cleanup:'unknown'}),live()),false,'cleanup unknown is kept');
 assert.equal(receiptSettled(receipt({admittedAt:NOW-PURGE_RECEIPT_MIN_AGE_MS+1}),live()),false,'still inside the replay window');
 assert.equal(receiptSettled(receipt({}),live({owned:()=>true})),false,'owned by this process');
});
test('purge 3: settled receipts with no person go; unsettled ones and those of a kept person stay',async t=>{
 const {f,add}=await setup(t);const kept=await add('Synthetic kept');
 const s=structuredClone(f.identity.snapshot()!);s.roles=[{id:kept.id,super:false,canPower:false,canInvite:true} as never];
 const orphan=receipt({}),unsettled=receipt({stage:'not-created',cleanup:'unknown'}),ofKept=receipt({targetId:kept.id}),missing=receipt({targetId:'person_'+'0'.repeat(32)});
 s.mobileInvitations=[orphan,unsettled,ofKept,missing];
 const sel=purgeSelection(s,live({now:Date.now()+86_400_000*2}));
 assert.deepEqual(sel.accounts.map(a=>a.id),[]);assert.deepEqual(sel.receipts.sort(),[orphan.operationId,missing.operationId].sort());
});
test('purge 4: the purged store round-trips through the closed parser and never drops the Owner',async t=>{
 const {f,addCancelled}=await setup(t);const a=await addCancelled('Synthetic A'),b=await addCancelled('Synthetic B');
 const s=f.identity.snapshot()!,sel=purgeSelection(s,live({now:Date.now()}));
 assert.deepEqual(sel.accounts.map(r=>r.id).sort(),[a.id,b.id].sort());
 const next=purgeIntent(s,sel),parsed=parseIdentityStore(JSON.stringify(next,null,2)+'\n');
 assert.equal(parsed.revision,s.revision+1);assert.deepEqual(parsed.accounts.map(r=>r.id),[s.accounts[0].id]);
 assert.ok(!JSON.stringify(parsed).includes(a.id)&&!JSON.stringify(parsed).includes(b.id),'no trace of either id');
 assert.throws(()=>purgeIntent(s,{accounts:[s.accounts[0] as RegisteredAccount],receipts:[]}),/Purge target changed/);
});
test('purge 5: the sweep removes row, layout entry and folder, and the layout reader still accepts the root',async t=>{
 const {f,add,addCancelled,row,layout,folder}=await setup(t);const keep=await add('Synthetic keep'),gone=await addCancelled('Synthetic gone');
 const s=f.identity.snapshot()!;const ownerBefore=JSON.stringify(s.accounts[0]);
 // keep one: give it an unexpired invite
 const r=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===keep.id)!;await f.identity.hostManage(f.admin,{action:'invite',targetId:keep.id,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision},f.binding);
 const before=await layout();assert.ok(existsSync(folder(gone.partitionId)));
 assert.equal(f.identity.hiddenAccountPurgeCandidates(),true);
 assert.equal(await f.identity.sweepHiddenAccounts(),1);
 assert.equal(row(gone.id),undefined);assert.ok(row(keep.id));assert.equal(JSON.stringify(f.identity.snapshot()!.accounts[0]),ownerBefore);
 const after=await layout();assert.equal(after.revision,before.revision+1);
 assert.deepEqual(after.partitions.map(p=>p.partitionId),before.partitions.map(p=>p.partitionId).filter(p=>p!==gone.partitionId));
 assert.equal(existsSync(folder(gone.partitionId)),false);assert.ok(existsSync(folder(keep.partitionId)));
 assert.equal(existsSync(path.join(f.root,PURGE_MARKER)),false);
 assert.doesNotThrow(()=>readContentLayout(f.root));
 assert.equal(f.identity.hiddenAccountPurgeCandidates(),false);assert.equal(await f.identity.sweepHiddenAccounts(),0,'idempotent');
 await f.restart();assert.equal(f.identity.state,'ready');assert.ok(f.identity.snapshot()!.accounts.some(a=>a.id===keep.id));
});
for(const point of ['after-marker','after-identity','after-layout','after-folder'])test(`purge 6: a crash ${point} is replayed (rolled back or completed) before any reader`,async t=>{
 let fault:string|null=point;
 const {f,addCancelled,folder}=await setup(t,{purgeFault:p=>{if(p===fault)throw Error('synthetic crash '+p);}});const gone=await addCancelled('Synthetic gone');
 assert.equal(await f.identity.sweepHiddenAccounts(),0,'the crash is reported as nothing removed');
 assert.ok(existsSync(path.join(f.root,PURGE_MARKER)),'marker left by the crash');
 await f.identity.close({timeoutMs:1000}).catch(()=>{});
 const result=await replayPurgeMarker(f.root);
 assert.equal(result,point==='after-marker'?'rolled-back':'completed');
 assert.equal(existsSync(path.join(f.root,PURGE_MARKER)),false);assert.doesNotThrow(()=>readContentLayout(f.root));
 const store=parseIdentityStore(await fs.readFile(path.join(f.root,'identity','store.json'),'utf8'));
 assert.equal(store.accounts.some(a=>a.id===gone.id),point==='after-marker');assert.equal(existsSync(folder(gone.partitionId)),point==='after-marker');
 fault=null;
});
test('purge 6b: a purge marker that matches neither side refuses (Identity stays unreadable)',async t=>{
 const {f,addCancelled}=await setup(t,{purgeFault:p=>{if(p==='after-marker')throw Error('synthetic crash');}});await addCancelled('Synthetic gone');
 await f.identity.sweepHiddenAccounts();await f.identity.close({timeoutMs:1000}).catch(()=>{});
 const file=path.join(f.root,PURGE_MARKER),m=JSON.parse(await fs.readFile(file,'utf8'));m.previousIdentitySha256='f'.repeat(64);await fs.writeFile(file,JSON.stringify(m));
 const storeFile=path.join(f.root,'identity','store.json'),bytes=await fs.readFile(storeFile);
 await assert.rejects(replayPurgeMarker(f.root));assert.ok(existsSync(file),'marker kept');assert.deepEqual(await fs.readFile(storeFile),bytes,'store unchanged');
});
test('purge 7: N2 and MED-1 — the purge never removes a tailnet node and never touches the Owner',async t=>{
 let nodes=0;const {f,add,addCancelled,row}=await setup(t,{removedPhoneNode:()=>{nodes++;}});
 const p=await addCancelled('Synthetic cancelled'),kept=await add('Synthetic pending');
 const owner=JSON.stringify(f.identity.snapshot()!.accounts[0]);
 assert.equal(await f.identity.sweepHiddenAccounts(),1);assert.equal(nodes,0,'removedPhoneNode is never called');
 assert.equal(JSON.stringify(f.identity.snapshot()!.accounts[0]),owner);assert.equal(row(p.id),undefined);assert.ok(row(kept.id));
});
test('purge 8: cancel, then one cleanup tick removes the row; a repeat cancel is refused as before',async t=>{
 const {f,add,invite,cancel,row}=await setup(t);const p=await add('Synthetic cancelled');const created=await invite(p.id);await cancel(p.id,created.id);
 assert.equal(row(p.id)!.reason,INVITE_CANCELLED);
 const tick=new InvitationKeyCleanup({candidates:()=>[],acquire:async()=>()=>{},sweep:{pending:()=>f.identity.hiddenAccountPurgeCandidates(),run:()=>f.identity.sweepHiddenAccounts()}});
 await tick.runOnce();assert.equal(row(p.id),undefined,'row absent after the tick');
 await assert.rejects(f.identity.hostManage(f.admin,{action:'cancel',targetId:p.id,accountRevision:2,remoteRevision:2,invitationId:created.id},f.binding));
});
test('purge 10: the cleanup loop revokes keys first, honours the lease and survives a failing check',async()=>{
 const calls:string[]=[];let lease=true;
 const tick=new InvitationKeyCleanup({candidates:()=>[{id:'k',revoke:async()=>{calls.push('revoke');return true;}}],acquire:async()=>lease?()=>{calls.push('release');}:null,sweep:{pending:()=>{calls.push('pending');return true;},run:async()=>{calls.push('sweep');}}});
 await tick.runOnce();assert.deepEqual(calls,['revoke','release'],'key work wins; the sweep is not even checked');
 calls.length=0;await tick.runOnce();assert.deepEqual(calls,['pending','sweep','release'],'no key work left: the sweep runs under the lease');
 calls.length=0;lease=false;await tick.runOnce();assert.deepEqual(calls,['pending'],'no lease: nothing runs');
 const broken=new InvitationKeyCleanup({candidates:()=>[],acquire:async()=>()=>{},sweep:{pending:()=>{throw Error('synthetic');},run:async()=>{throw Error('never');}}});
 await broken.runOnce();
});
test('purge 10b: a fenced runtime (backup capture, management change, restore hold) skips the purge',async t=>{
 const {f,addCancelled,row}=await setup(t);const p=await addCancelled('Synthetic cancelled');
 await f.identity.applyRestoreHold('Synthetic restore');
 assert.equal(f.identity.hiddenAccountPurgeCandidates(),false);assert.equal(await f.identity.sweepHiddenAccounts(),0);assert.ok(row(p.id));
});
test('purge 12: an unclean restart (recovery hold) keeps every row and skips the startup purge',async t=>{
 const {f,add,addCancelled,row}=await setup(t);const p=await add('Synthetic pending'),cancelled=await addCancelled('Synthetic cancelled');
 await f.restart(async file=>{const s=JSON.parse(await fs.readFile(file,'utf8'));s.authRun={...s.authRun,state:'open',closedAt:null};s.recovery=null;await fs.writeFile(file,JSON.stringify(s)+'\n');});
 assert.ok(f.identity.snapshot()!.recovery);assert.equal(row(p.id)!.hold?.kind,'recovery');
 assert.equal(f.identity.hiddenAccountPurgeCandidates(),false);assert.equal(await f.identity.sweepHiddenAccounts(),0);assert.ok(row(p.id));assert.ok(row(cancelled.id));
});
test('purge 12b: a clean restart compacts a cancelled person at startup, before any session',async t=>{
 const {f,addCancelled,row,folder}=await setup(t);const p=await addCancelled('Synthetic cancelled');
 await f.restart();assert.equal(row(p.id),undefined);assert.equal(existsSync(folder(p.partitionId)),false);assert.doesNotThrow(()=>readContentLayout(f.root));
});
