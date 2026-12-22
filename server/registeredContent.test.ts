import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {admittedRegisteredFoundation,registeredFoundation} from './registeredPrincipals.fixture.js';
import {resolveContentPartition,conversationPartitionAccess} from './contentPartition.js';
import {createConversationOwner} from './conversations.js';
import {createPersonalProjects} from './personalProjects.js';
import {serializePersonalContent,withPersonalCapture} from './personalContentQueue.js';
import {readContentLayout,inspectPersonalStores} from './contentLayout.js';
import {parseIdentityStore} from './identity.js';
const execute=promisify(execFile);

test('Owner and two ordinary scopes keep same-ID text Projects and completion metadata isolated through fresh reader',async t=>{
 const f=await admittedRegisteredFoundation(t),scopes=await Promise.all(f.tickets.map(ticket=>resolveContentPartition(ticket,f.binding)));
 const local=await fs.readFile(path.join(f.root,'conversations/user.json'));
 for(let index=0;index<scopes.length;index++){
  const scope=scopes[index],projects=createPersonalProjects(scope);await projects.create({id:'same_project',name:'Project '+index,note:'private '+index},0);
  const owner=createConversationOwner(scope),loaded=(await owner.loadWorkspace('user')).workspace;
  const rows=[{id:'same',title:'Person '+index,createdAt:1,updatedAt:1,projectId:'same_project',messages:[{id:'question',role:'user',content:'Private question '+index,createdAt:1}]}];
  await owner.saveWorkspace('user',rows,'same',loaded.revision);
  const reservation=await owner.reserveTextReply('same','question');await reservation.publish({id:'answer',role:'assistant',content:'Private answer '+index,createdAt:2,completionReason:'length'});reservation.release();
  const current=(await owner.loadWorkspace('user')).workspace;assert.equal(current.schemaVersion,7);assert.equal(current.conversations[0].messages[1].completionReason,'length');
  assert.equal((await projects.members('same_project')).members[0].title,'Person '+index);
  await assert.rejects(owner.loadWorkspace('admin'));assert.throws(()=>conversationPartitionAccess({...scope}),/unavailable/);
 }
 for(let index=0;index<scopes.length;index++)assert.equal((await createConversationOwner(scopes[index]).loadWorkspace('user')).workspace.conversations[0].messages[1].content,'Private answer '+index);
 assert.deepEqual(await fs.readFile(path.join(f.root,'conversations/user.json')),local);
 const script="import('./server/contentLayout.ts').then(async m=>{const p=await m.inspectPersonalStores(m.readContentLayout(process.argv[1],2));console.log(JSON.stringify(p));})";
 const fresh=await execute(process.execPath,['--import','tsx','--input-type=module','--eval',script,f.root],{timeout:15000});const records=JSON.parse(fresh.stdout);assert.equal(records.length,3);assert.ok(records.every((p:{stores:Array<{schemaVersion:number}>})=>p.stores[0].schemaVersion===7));
 const store=JSON.parse(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8'));store.accounts[2].partitionId=store.accounts[3].partitionId;assert.throws(()=>parseIdentityStore(JSON.stringify(store)),/partition/);
});

test('capture fence drains ordinary partition work and refuses new ordinary writes',async t=>{
 const f=await admittedRegisteredFoundation(t),scope=await resolveContentPartition(f.tickets[2],f.binding);
 let release!:()=>void;const gate=new Promise<void>(r=>release=r);t.after(()=>release());let entered=false,captured=false;
 const writer=serializePersonalContent(scope,async()=>{entered=true;await gate;});while(!entered)await new Promise(r=>setTimeout(r,1));
 const capture=withPersonalCapture(f.root,async()=>{captured=true;});try{await new Promise(r=>setTimeout(r,10));assert.equal(captured,false,'ordinary writer must drain before capture');
 await assert.rejects(serializePersonalContent(scope,async()=>{}),/capture/);}finally{release();await writer;await capture;}assert.equal(captured,true);
});

test('registered readers refuse duplicate path symlink and missing stores without implicit creation',async t=>{
 const f=await registeredFoundation(t);const one=await f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Synthetic',expectedRevision:(await f.store()).revision});
 const file=path.join(f.root,'content-layout.json'),original=await fs.readFile(file,'utf8'),value=JSON.parse(original);
 for(const mutate of [(v:typeof value)=>v.partitions[1].relativePath='../outside',(v:typeof value)=>v.partitions[1].principal='studio',(v:typeof value)=>v.partitions[1].partitionId=v.partitions[0].partitionId,(v:typeof value)=>v.partitions.push(v.partitions[1])]){
  const bad=structuredClone(value);mutate(bad);await fs.writeFile(file,JSON.stringify(bad));assert.throws(()=>readContentLayout(f.root,2));await fs.writeFile(file,original);
 }
 const folder=path.join(f.root,'personal',one.partitionId),retained=folder+'-retained';await fs.rename(folder,retained);await fs.symlink(f.personal,folder);assert.throws(()=>readContentLayout(f.root,2));await fs.unlink(folder);await fs.rename(retained,folder);
 const missing=path.join(folder,'conversations/user.json');await fs.rename(missing,missing+'.retained');await assert.rejects(inspectPersonalStores(readContentLayout(f.root,2)));assert.equal(await fs.stat(missing).then(()=>true,()=>false),false);await fs.rename(missing+'.retained',missing);
});

test('registered storage is bounded by encoded resources rather than a four-account product ceiling',async t=>{
 const f=await registeredFoundation(t);
 for(let n=0;n<6;n++)await f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Synthetic '+n,expectedRevision:(await f.store()).revision});
 assert.equal((await f.store()).accounts.length,8);assert.equal(readContentLayout(f.root,2).partitions?.length,7);
 assert.throws(()=>parseIdentityStore(' '.repeat(8*1024*1024+1)),/budget/);
});
