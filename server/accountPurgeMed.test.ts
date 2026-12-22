/** 69169 CR MED-1/MED-2 for the hidden-account purge. Safe: disposable roots and synthetic people only; no sockets,
 *  providers, tailnet or live data. Every crash case restarts THROUGH open(). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {cancelFixturePerson,privateListenerFixture} from './privateListener.fixture.js';
import type {IdentityRuntimeOptions,RegisteredAccount} from './identity.js';
import {PURGE_MARKER,PURGE_MARKER_TEMP,PURGE_BACKOFF_MS} from './accountPurge.js';
import {InvitationKeyCleanup,INVITATION_KEY_CHECK_FAILED_LINE} from './identityMobileInvitations.js';
import {readContentLayout} from './contentLayout.js';
import {withPersonalCapture} from './personalContentQueue.js';

const device=(account:string)=>({account,credentialId:'synthetic-credential',name:'Windows PC',kind:'desktop',client:'Edge',lastSeenAt:1});
async function setup(t:test.TestContext,extra:Partial<IdentityRuntimeOptions>={}){
 const lines:string[]=[];
 t.mock.method(console,'error',(...a:unknown[])=>{lines.push(a.map(String).join(' '));});
 const f=await privateListenerFixture(t,extra);
 const add=async(name:string)=>f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:name,expectedRevision:f.identity.snapshot()!.revision});
 const addCancelled=async()=>{const p=await add('Synthetic cancelled');await cancelFixturePerson(f,p.id);return p;};
 const row=(id:string)=>f.identity.snapshot()!.accounts.find(a=>a.id===id) as RegisteredAccount|undefined;
 const folder=(partitionId:string)=>path.join(f.root,'personal',partitionId);
 const lastSeen=path.join(f.root,'devices','last-seen.json');
 const seed=async(...ids:string[])=>{await fs.mkdir(path.join(f.root,'devices'),{recursive:true});await fs.writeFile(lastSeen,JSON.stringify({version:1,devices:ids.map(device)}));};
 const seen=async()=>JSON.parse(await fs.readFile(lastSeen,'utf8')).devices.map((d:{account:string})=>d.account) as string[];
 const tick=()=>new InvitationKeyCleanup({candidates:()=>[],acquire:async()=>()=>{},sweep:{pending:()=>f.identity.hiddenAccountPurgeCandidates(),run:()=>f.identity.sweepHiddenAccounts()}}).runOnce();
 const purge=(match:string)=>lines.filter(l=>l.includes('hidden-account-purge')&&l.includes(match));
 return {f,lines,add,addCancelled,row,folder,lastSeen,seed,seen,tick,purge};
}

test('MED-1: a stray file over 3 ticks gives exactly one attempt and one failed line with its reason; the Owner is untouched',async t=>{
 const {f,add,addCancelled,row,folder,lastSeen,seed,tick,purge,lines}=await setup(t);
 const p=await addCancelled(),kept=await add('Synthetic pending');await fs.writeFile(path.join(folder(p.partitionId),'stray.txt'),'x');
 await seed(p.id,'studio');const seenBytes=await fs.readFile(lastSeen),seenStat=await fs.stat(lastSeen);
 for(let i=0;i<3;i++)await tick();
 assert.equal(purge('result=failed').length,1,'one attempt only');assert.match(purge('result=failed')[0],/ reason=folder-not-empty$/);
 assert.ok(!purge('result=failed')[0].includes(p.id)&&!purge('result=failed')[0].includes(p.partitionId),'no ids or paths');
 assert.ok(row(p.id),'kept');assert.equal(lines.some(l=>l.includes('writer-latched')),false);
 assert.deepEqual(await fs.readFile(lastSeen),seenBytes,'last-seen not rewritten');assert.equal((await fs.stat(lastSeen)).mtimeMs,seenStat.mtimeMs);
 assert.equal(await withPersonalCapture(f.root,async()=>'open'),'open','personal-content saving is not left closed');
 assert.ok(f.identity.hostUsersView(f.admin,f.binding).people.some(r=>r.id===kept.id),'the Owner session still works');
 assert.equal(f.identity.hiddenAccountPurgeCandidates(),false,'backed off');
});
test('MED-1: the backed-off row is retried once after the store changes, and once after the 10 min backoff',async t=>{
 let offset=0;const {f,add,addCancelled,row,folder,tick,purge}=await setup(t,{now:()=>Date.now()+offset});
 const q=await add('Synthetic other');
 const p=await addCancelled();await fs.writeFile(path.join(folder(p.partitionId),'stray.txt'),'x');
 await tick();await tick();assert.equal(purge('result=failed').length,1);
 await cancelFixturePerson(f,q.id); // the store revision changes
 await tick();assert.equal(purge('result=failed').length,2,'retried after the store changed');
 assert.equal(row(q.id),undefined,'a clean row still goes');assert.ok(row(p.id));
 await tick();await tick();assert.equal(purge('result=failed').length,2,'backed off again');
 offset=PURGE_BACKOFF_MS-60_000;await tick();assert.equal(purge('result=failed').length,2,'not before 10 min');
 offset=PURGE_BACKOFF_MS+60_000;await tick();assert.equal(purge('result=failed').length,3,'retried after the backoff');
 await fs.unlink(path.join(folder(p.partitionId),'stray.txt'));offset=2*PURGE_BACKOFF_MS+120_000;await tick();
 assert.equal(row(p.id),undefined,'goes once the folder is clean');
});
test('MED-1: unknown device history fails once with reason=device-history and changes nothing',async t=>{
 const {addCancelled,row,lastSeen,seed,tick,purge}=await setup(t);
 const p=await addCancelled();await seed(p.id,'studio');await fs.writeFile(path.join(path.dirname(lastSeen),'unknown.bin'),'x');
 const bytes=await fs.readFile(lastSeen);
 for(let i=0;i<3;i++)await tick();
 assert.equal(purge('result=failed').length,1);assert.match(purge('result=failed')[0],/ reason=device-history$/);
 assert.ok(row(p.id));assert.deepEqual(await fs.readFile(lastSeen),bytes);
});
test('MED-1: on success the last-seen row goes only with the commit, and the Owner row stays',async t=>{
 const {addCancelled,row,seed,seen,tick}=await setup(t);
 const p=await addCancelled();await seed(p.id,'studio');
 await tick();assert.equal(row(p.id),undefined);assert.deepEqual(await seen(),['studio']);
});

const POINTS:Record<string,{reason:string;marker:boolean;temp:boolean;identityWritten:boolean;replay:string|null}>={
 'before-marker':{reason:'marker-write',marker:false,temp:false,identityWritten:false,replay:null},
 'after-marker-temp':{reason:'marker-write',marker:false,temp:true,identityWritten:false,replay:'result=discarded'},
 'after-marker':{reason:'store-write',marker:true,temp:false,identityWritten:false,replay:'result=done'},
 'after-identity':{reason:'io',marker:true,temp:false,identityWritten:true,replay:'result=done'},
 'after-layout':{reason:'io',marker:true,temp:false,identityWritten:true,replay:'result=done'},
 'mid-folder':{reason:'io',marker:true,temp:false,identityWritten:true,replay:'result=done'},
 'after-folder':{reason:'io',marker:true,temp:false,identityWritten:true,replay:'result=done'},
 'before-marker-unlink':{reason:'io',marker:true,temp:false,identityWritten:true,replay:'result=done'},
};
for(const [point,want] of Object.entries(POINTS))test(`MED-2: a crash at ${point} restarts through open() to ready and a consistent root`,async t=>{
 let fault:string|null=point;
 const {f,addCancelled,row,folder,seed,seen,tick,purge,lines}=await setup(t,{purgeFault:p=>{if(p===fault)throw Error('synthetic crash');}});
 const p=await addCancelled();await seed(p.id,'studio');
 await tick();
 assert.equal(purge('result=failed').length,1);assert.match(purge('result=failed')[0],new RegExp(` reason=${want.reason}$`));
 assert.ok(lines.some(l=>l.includes('writer-latched')),'the writer latched (existing rule)');
 assert.equal(existsSync(path.join(f.root,PURGE_MARKER)),want.marker,'marker on disk');assert.equal(existsSync(path.join(f.root,PURGE_MARKER_TEMP)),want.temp,'temp on disk');
 const onDisk=JSON.parse(await fs.readFile(path.join(f.root,'identity','store.json'),'utf8'));
 assert.equal(onDisk.accounts.some((a:{id:string})=>a.id===p.id),!want.identityWritten);
 if(point==='mid-folder'){assert.ok(existsSync(folder(p.partitionId)),'partial folder left');}
 fault=null;const before=lines.length;
 const {state}=await f.reopen();
 assert.equal(state,'ready','open() is ready, not wedged');
 const replay=lines.slice(before).filter(l=>l.includes('stage=replay'));
 if(want.replay)assert.equal(replay.length,1,JSON.stringify(replay)),assert.match(replay[0],new RegExp(want.replay));else assert.equal(replay.length,0);
 assert.equal(existsSync(path.join(f.root,PURGE_MARKER)),false);assert.equal(existsSync(path.join(f.root,PURGE_MARKER_TEMP)),false);
 assert.doesNotThrow(()=>readContentLayout(f.root));
 if(want.identityWritten){
  // Completed by the replay before any reader.
  assert.equal(row(p.id),undefined);assert.equal(existsSync(folder(p.partitionId)),false);assert.deepEqual(await seen(),['studio'],'last-seen row of the person gone, Owner kept');
 }else{
  // Never committed: rolled back / discarded. A latched (unclean) stop puts the recovery hold on, so the purge waits
  // for the Owner's review and nothing else changed.
  assert.equal(f.identity.snapshot()!.accounts[0].hold?.kind,'recovery');assert.ok(row(p.id));assert.ok(existsSync(folder(p.partitionId)));assert.deepEqual(await seen(),[p.id,'studio']);
  assert.equal(f.identity.hiddenAccountPurgeCandidates(),false);
 }
});
for(const [name,bytes] of [['empty',''],['partial','{\n  "version": 1,\n  "kind": "zeroos-reg']] as const){
 test(`MED-2: a torn (${name}) purge temp file is discarded at open() and Identity is ready`,async t=>{
  const {f,addCancelled,row,purge}=await setup(t);const p=await addCancelled();
  await f.reopen(async()=>{await fs.writeFile(path.join(f.root,PURGE_MARKER_TEMP),bytes);await fs.writeFile(path.join(f.root,'identity','.keep-startup'),'');await fs.unlink(path.join(f.root,'identity','.keep-startup'));}).then(r=>assert.equal(r.state,'ready'));
  assert.equal(existsSync(path.join(f.root,PURGE_MARKER_TEMP)),false);assert.equal(purge('stage=replay result=discarded').length,1);assert.equal(row(p.id),undefined,'the startup purge then ran');
 });
 test(`MED-2: a torn (${name}) file at the marker name with a consistent root is treated as never started`,async t=>{
  const {f,add,purge}=await setup(t,{hiddenAccountPurge:false});await add('Synthetic pending');
  const r=await f.reopen(async()=>{await fs.writeFile(path.join(f.root,PURGE_MARKER),bytes);});
  assert.equal(r.state,'ready');assert.equal(existsSync(path.join(f.root,PURGE_MARKER)),false);assert.equal(purge('stage=replay result=discarded').length,1);
 });
}
test('MED-2: a torn marker with an inconsistent root keeps the fail-closed refusal (another writer may own it)',async t=>{
 const {f,add}=await setup(t,{hiddenAccountPurge:false});await add('Synthetic pending');
 const r=await f.reopen(async()=>{await fs.writeFile(path.join(f.root,PURGE_MARKER),'');await fs.mkdir(path.join(f.root,'personal','00000000-0000-4000-8000-000000000000'));});
 assert.equal(r.state,'unreadable');assert.ok(existsSync(path.join(f.root,PURGE_MARKER)),'marker kept');
});
test('LOW-4: a throwing key check logs one fixed line and skips the tick (the purge never runs ahead of keys)',async t=>{
 const lines:string[]=[];t.mock.method(console,'error',(...a:unknown[])=>{lines.push(a.map(String).join(' '));});
 let swept=0;const loop=new InvitationKeyCleanup({candidates:()=>{throw Error('synthetic secret-bearing text');},acquire:async()=>()=>{},sweep:{pending:()=>true,run:async()=>{swept++;}}});
 await loop.runOnce();assert.equal(swept,0);assert.deepEqual(lines,[INVITATION_KEY_CHECK_FAILED_LINE]);assert.equal(INVITATION_KEY_CHECK_FAILED_LINE,'[identity] invitation-key-cleanup check-failed');
});
