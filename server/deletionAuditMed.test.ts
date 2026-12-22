/** 69169 CR MED-1 (REVIEW-69169-AUDIT-ONDELETE): an audit record of an attempt that did not complete never suppresses
 *  the true record. The last record per account id is authoritative. Safe: disposable roots and configuration
 *  directories, synthetic display names only; no sockets, providers, tailnet or live data. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {cancelFixturePerson,privateListenerFixture} from './privateListener.fixture.js';
import type {IdentityRuntimeOptions,RegisteredAccount,Operation} from './identity.js';
import {InvitationKeyCleanup} from './identityMobileInvitations.js';
import {OrdinaryOperations} from './ordinaryOperations.js';
import {DELETION_AUDIT_FILE} from './deletionAudit.js';

async function setup(t:test.TestContext,extra:Partial<IdentityRuntimeOptions>={}){
 const lines:string[]=[];
 t.mock.method(console,'error',(...a:unknown[])=>{lines.push(a.map(String).join(' '));});
 const ordinaryOperations=new OrdinaryOperations();ordinaryOperations.open('running');
 const f=await privateListenerFixture(t,{ordinaryOperations,...extra});
 const audit=path.join(f.binding.selection.configurationDirectory,DELETION_AUDIT_FILE);
 let admin=f.admin;
 const freshAdmin=async()=>{const host=await f.identity.issueHostSession({description:'synthetic native fixture'});admin=f.identity.admit(host.token,'admin')!;assert.ok(admin);};
 const add=async(name:string)=>f.identity.provisionRegisteredAccount(admin,f.binding,{displayName:name,expectedRevision:f.identity.snapshot()!.revision});
 const addCancelled=async(name:string)=>{const p=await add(name);await cancelFixturePerson(f,p.id,admin);return p;};
 const row=(id:string)=>f.identity.snapshot()!.accounts.find(a=>a.id===id) as RegisteredAccount|undefined;
 const del=(id:string)=>{const r=row(id)!;return f.identity.hostManage(admin,{action:'delete-user',targetId:id,accountRevision:r.revision,remoteRevision:r.remote.revision},f.binding);};
 const tick=()=>new InvitationKeyCleanup({candidates:()=>[],acquire:async()=>()=>{},sweep:{pending:()=>f.identity.hiddenAccountPurgeCandidates(),run:()=>f.identity.sweepHiddenAccounts()}}).runOnce();
 const records=async(id?:string)=>(await fs.readFile(audit,'utf8')).split('\n').filter(Boolean).map(l=>JSON.parse(l)).filter(r=>id===undefined||r.accountId===id);
 /** Review and release every hold (the Owner's recovery hold first), as the Owner does after an unclean stop. */
 const reviewHolds=async()=>{
  for(const a of [...f.identity.snapshot()!.accounts].sort((x,y)=>x.id==='studio'?-1:y.id==='studio'?1:0)){
   const current=f.identity.snapshot()!.accounts.find(x=>x.id===a.id)!;if(!current.hold)continue;
   const operation:Operation={kind:'review-hold',targetId:a.id,expectedRevision:current.revision};
   const review=f.identity.review(admin,operation);assert.equal(review.status,'ready',JSON.stringify(review));if(review.status!=='ready')return;
   assert.equal((await f.identity.commit(admin,operation,review.effect.operationId)).status,'confirmed');
  }
  assert.equal(f.identity.snapshot()!.recovery??null,null,'recovery decision recorded');
 };
 return {f,lines,audit,add,addCancelled,row,del,tick,records,reviewHolds,freshAdmin};
}

test('audit MED (1): a purge that fails before its marker, then reopen, hold review and sweep: two records, the last one after the restart',async t=>{
 let fault:string|null='before-marker';
 const {f,addCancelled,row,tick,records,reviewHolds,freshAdmin}=await setup(t,{purgeFault:p=>{if(p===fault)throw Error('synthetic crash');}});
 const p=await addCancelled('Synthetic Cancel');
 await tick();
 assert.ok(row(p.id),'not removed');const first=await records(p.id);assert.equal(first.length,1,'record written before the failed commit');
 fault=null;const restarted=Date.now();
 assert.equal((await f.reopen()).state,'ready');await freshAdmin();
 assert.ok(f.identity.snapshot()!.accounts[0].hold,'Owner held after the unclean stop');assert.ok(row(p.id),'cancelled row remains');
 await reviewHolds();
 await tick();
 assert.equal(row(p.id),undefined,'removed now');
 const all=await records(p.id);assert.equal(all.length,2,'the true removal is recorded again');
 assert.equal(all[1].kind,'system-purge');assert.ok(Date.parse(all[1].at)>=restarted-1000,'the last record is after the restart');
});
test('audit MED (2): a Delete user refused after the append, then a successful re-Delete: two manual-delete records',async t=>{
 let fault:string|null='delete-after-audit';
 const {add,row,del,records}=await setup(t,{purgeFault:p=>{if(p===fault){fault=null;throw Error('synthetic refusal after the audit append');}}});
 const p=await add('Synthetic Delete');
 await assert.rejects(del(p.id));
 assert.equal(row(p.id)?.lifecycle,'pending-confirmation','not deleted');assert.equal((await records(p.id)).length,1);
 await del(p.id);
 const all=await records(p.id);assert.deepEqual(all.map(r=>r.kind),['manual-delete','manual-delete']);
 assert.equal(row(p.id),undefined,'removed (shell purged on delete)');
});
test('audit MED (3): Delete user then the shell purge: exactly one record (unchanged)',async t=>{
 const {add,row,del,tick,records}=await setup(t);
 const p=await add('Synthetic Delete');
 await del(p.id);await tick();
 assert.equal(row(p.id),undefined);assert.deepEqual((await records(p.id)).map(r=>r.kind),['manual-delete']);
});
test('audit MED (4): a restore from backup that brings back a purged id, then a re-purge: a new record',async t=>{
 const {f,addCancelled,row,tick,records,reviewHolds,freshAdmin}=await setup(t);
 const p=await addCancelled('Synthetic Restored');
 const saved={store:await fs.readFile(path.join(f.root,'identity','store.json')),layout:await fs.readFile(path.join(f.root,'content-layout.json'))};
 const folder=path.join(f.root,'personal',p.partitionId),backup=path.join(path.dirname(f.root),'synthetic-backup-folder');
 await fs.cp(folder,backup,{recursive:true});
 await tick();
 assert.equal(row(p.id),undefined);assert.equal((await records(p.id)).length,1);
 // Restore from backup (stopped): the identity store, the layout and the person's folder come back.
 const {state}=await f.reopen(async file=>{
  await fs.writeFile(file,saved.store);await fs.writeFile(path.join(f.root,'content-layout.json'),saved.layout);await fs.cp(backup,folder,{recursive:true});
 });
 assert.equal(state,'ready');await freshAdmin();
 assert.ok(row(p.id),'the purged id is back');
 if(row(p.id)!.hold||f.identity.snapshot()!.recovery)await reviewHolds();
 await tick();
 assert.equal(row(p.id),undefined,'purged again');
 const all=await records(p.id);assert.equal(all.length,2,'a new record for the second removal');assert.deepEqual(all.map(r=>r.kind),['system-purge','system-purge']);
});
