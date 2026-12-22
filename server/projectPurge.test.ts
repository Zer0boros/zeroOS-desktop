import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PurgeClock } from './purgeClock.js';
import { commitExpiryPurge, recoverProjectArchive, assertProjectArchiveSettled } from './projectArchiveTransition.js';
const duration=30*24*60*60*1000, deadline=duration+1000;
const accesses=['user','advanced','admin'] as const;
async function fixture(){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'phase2d-purge-'));
 for(const dir of ['conversations','projects','memory'])await fs.mkdir(path.join(root,dir));
 const p={id:'p',name:'P',note:'',updatedAt:1,chats:0,files:0,memory:0,agents:0,tasks:0,state:'deleted',deletedAt:1000,purgeAfter:deadline,beforeDeleteState:'active',deletionReceipt:{members:accesses.map(access=>({access,id:'due',disposition:'pending'}))}};
 await fs.writeFile(path.join(root,'projects/index.json'),JSON.stringify({schemaVersion:3,savedAt:1,projects:[p]}));
 for(const access of accesses){
  const chat={id:'due',title:'synthetic',createdAt:1,updatedAt:1,projectId:'p',state:'deleted',deletedAt:1000,purgeAfter:deadline,beforeDeleteState:'active',messages:[{id:'m',role:'user',content:'synthetic',createdAt:1}]};
  await fs.writeFile(path.join(root,`conversations/${access}.json`),JSON.stringify({schemaVersion:3,access,revision:1,savedAt:1,currentId:'due',conversations:[chat,{id:'keep',title:'keep',createdAt:1,updatedAt:1,messages:chat.messages}]}));
 }
 const sample={wall:deadline,mono:0,continuous:true},clock=new PurgeClock(()=>({...sample}));
 const arm=async()=>{const r=await clock.review(root);await clock.confirm(root,r.token);};
 const load=async(file:string)=>JSON.parse(await fs.readFile(path.join(root,file),'utf8'));
 return {root,sample,clock,arm,load,clean:()=>fs.rm(root,{recursive:true,force:true})};
}
for(const offset of [-1,0,1])test(`purge at deadline offset ${offset}; retains unrelated records across all access stores`,async()=>{
 const f=await fixture();try{
  f.sample.wall+=offset;await f.arm();const before=await f.load('conversations/user.json');
  const result=await commitExpiryPurge(f.root,f.clock);
  assert.equal(result.chats,offset<0?0:3);
  for(const access of accesses){const w=await f.load(`conversations/${access}.json`);assert.deepEqual(w.conversations.find((c:{id:string})=>c.id==='keep'),before.conversations[1]);assert.equal(w.revision,offset<0?1:2);}
  assert.equal((await f.load('projects/index.json')).projects.length,offset<0?1:0);
  await recoverProjectArchive(f.root);await recoverProjectArchive(f.root);
 }finally{await f.clean();}
});
test('restart/forward wall time and temporary backup stores do not grant authority or rewrite deadlines',async()=>{
 const f=await fixture();try{
  const before=await f.load('conversations/user.json');f.sample.wall+=100000000;
  assert.deepEqual(await commitExpiryPurge(f.root,f.clock),{chats:0,projects:0,confirmationRequired:true});
  assert.deepEqual(await f.load('conversations/user.json'),before);
  await f.arm();f.clock.beginSession();assert.equal((await commitExpiryPurge(f.root,f.clock)).confirmationRequired,true);
  assert.deepEqual(await f.load('conversations/user.json'),before);
 }finally{await f.clean();}
});
for(const stop of ['intent',...Array.from({length:4},(_,i)=>[`write:${i}`,`progress:${i}`]).flat(),'completed'])test(`interrupted ${stop} fences canonical reads and replays exactly twice without a new confirmation`,async()=>{
 const f=await fixture();try{
  await f.arm();await assert.rejects(commitExpiryPurge(f.root,f.clock,async step=>{if(step===stop)throw new Error('injected');}),/injected/);
  if(stop!=='completed')await assert.rejects(assertProjectArchiveSettled(f.root),/incomplete/);
  f.clock.beginSession();await recoverProjectArchive(f.root);await recoverProjectArchive(f.root);
  for(const access of accesses){const w=await f.load(`conversations/${access}.json`);assert.deepEqual(w.conversations.map((c:{id:string})=>c.id),['keep']);assert.equal(w.revision,2);}
  await assertProjectArchiveSettled(f.root);
 }finally{await f.clean();}
});
test('malformed clock authorization prevents replay and any further canonical writes',async()=>{
 const f=await fixture();try{
  await f.arm();await assert.rejects(commitExpiryPurge(f.root,f.clock,async()=>{throw Error('injected');}));
  const file='projects/archive-transition.json',intent=await f.load(file);delete intent.clock;
  await fs.writeFile(path.join(f.root,file),JSON.stringify(intent));
  const before=await f.load('conversations/user.json');await assert.rejects(recoverProjectArchive(f.root));
  assert.deepEqual(await f.load('conversations/user.json'),before);
 }finally{await f.clean();}
});

test('shared Asset references and bytes survive; Memory blocks only final Project removal',async()=>{
 const f=await fixture();try{
  const memory={id:'m',title:'synthetic',body:'synthetic',class:'A',kind:'fact',scope:'project',projectId:'p',status:'active',tags:[],createdAt:1,updatedAt:1,provenance:{sourceType:'manual',createdBy:'user'}};
  await fs.writeFile(path.join(f.root,'memory/memories.json'),JSON.stringify({schemaVersion:1,memories:[memory],savedAt:1}));
  await fs.mkdir(path.join(f.root,'assets'));await fs.writeFile(path.join(f.root,'assets/retained.bin'),'synthetic asset');
  for(const access of accesses){const file=`conversations/${access}.json`,w=await f.load(file);
   w.conversations[0].messages[0].assetId='asset_fixture';w.conversations[1].messages[0].assetId='asset_fixture';
   w.conversations.push({...w.conversations[1],id:'archive',state:'archived',archivedAt:7.5,archiveCause:{kind:'individual'}});
   await fs.writeFile(path.join(f.root,file),JSON.stringify(w));}
  await f.arm();const result=await commitExpiryPurge(f.root,f.clock);assert.deepEqual(result,{chats:3,projects:0,confirmationRequired:false});
  assert.equal((await f.load('projects/index.json')).projects[0].deletionReceipt.members.every((m:{disposition:string})=>m.disposition==='purged'),true);
  assert.equal(await fs.readFile(path.join(f.root,'assets/retained.bin'),'utf8'),'synthetic asset');
  for(const a of accesses)assert.deepEqual((await f.load(`conversations/${a}.json`)).conversations.map((c:{id:string})=>c.id),['keep','archive']);
 }finally{await f.clean();}
});
test('malformed deletion metadata creates no purge intent; active and archived entries never expire',async()=>{
 const f=await fixture();try{
  const w=await f.load('conversations/admin.json');w.conversations[0].purgeAfter--;
  await fs.writeFile(path.join(f.root,'conversations/admin.json'),JSON.stringify(w));await f.arm();
  await assert.rejects(commitExpiryPurge(f.root,f.clock));
  await assert.rejects(fs.stat(path.join(f.root,'projects/archive-transition.json')),{code:'ENOENT'});
  assert.equal((await f.load('conversations/user.json')).conversations.length,2);
 }finally{await f.clean();}
});
test('adopted backup root retains overdue data and deadlines until that root is confirmed',async()=>{
 const f=await fixture(),g=await fixture();try{
  await f.arm();const before=await g.load('conversations/user.json');
  assert.equal((await commitExpiryPurge(g.root,f.clock)).confirmationRequired,true);
  assert.deepEqual(await g.load('conversations/user.json'),before);
  const r=await f.clock.review(g.root);await f.clock.confirm(g.root,r.token);
  assert.equal((await commitExpiryPurge(g.root,f.clock)).chats,3);
  assert.equal((await f.load('conversations/user.json')).conversations.length,2);
 }finally{await f.clean();await g.clean();}
});
test('Restore rechecks time under the shared boundary and cannot race a due purge',async t=>{
 const f=await fixture();try{
  const {purgeClock}=await import('./purgeClock.js');
  const {reviewProjectLifecycle,commitProjectLifecycle}=await import('./projectArchiveTransition.js');
  const {withProjectArchiveBoundary}=await import('./projectArchiveBoundary.js');
  t.mock.method(purgeClock,'requireTime',()=>f.clock.requireTime(f.root));
  f.sample.wall=deadline-1;await f.arm();
  const r=await reviewProjectLifecycle(f.root,'p','project-restore');
  let release!:()=>void;let entered!:()=>void;const ready=new Promise<void>(r=>{entered=r;});
  const hold=withProjectArchiveBoundary(async()=>{entered();await new Promise<void>(r=>{release=r;});});await ready;
  const restore=commitProjectLifecycle(f.root,'p','project-restore',r.token,accesses.map(access=>({access,id:'due'})));
  const purge=commitExpiryPurge(f.root,f.clock);f.sample.wall++;f.sample.mono++;release();await hold;
  await assert.rejects(restore,/deadline/);assert.equal((await purge).chats,3);
 }finally{await f.clean();}
});
test('Restore that commits before expiry survives the later purge with stable transcript',async t=>{
 const f=await fixture();try{
  const {purgeClock}=await import('./purgeClock.js');
  const {reviewProjectLifecycle,commitProjectLifecycle}=await import('./projectArchiveTransition.js');
  t.mock.method(purgeClock,'requireTime',()=>f.clock.requireTime(f.root));
  f.sample.wall=deadline-1;await f.arm();const before=await f.load('conversations/user.json');
  const r=await reviewProjectLifecycle(f.root,'p','project-restore');
  await commitProjectLifecycle(f.root,'p','project-restore',r.token,accesses.map(access=>({access,id:'due'})));
  f.sample.wall+=2;f.sample.mono+=2;assert.equal((await commitExpiryPurge(f.root,f.clock)).chats,0);
  assert.deepEqual((await f.load('conversations/user.json')).conversations[0].messages,before.conversations[0].messages);
 }finally{await f.clean();}
});
