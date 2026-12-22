// Routine-safe: disposable canonical fixture only; no listeners, credentials,
// models, provider calls, installed data or live account deletion.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {registeredFoundation} from './registeredPrincipals.fixture.js';
import {createIdentityRuntime,durableIdentityIO,parseIdentityStore,type EffectConfirmationBinding} from './identity.js';
import {deletionIntent,DELETE_PENDING,DELETE_COMPLETE,AccountDeletionPending} from './accountDeletion.js';
import {OrdinaryOperations} from './ordinaryOperations.js';
import { deleteMedia,ensureMediaNamespace,inspectMedia,publishMedia,readMediaPayload } from './personalMediaFiles.js';
import { stagePersonalMedia } from './personalMediaStage.js';
import { inspectPersonalStores,readContentLayout } from './contentLayout.js';
import { personalPng } from './personalImagine.js';
import { PURGE_MARKER, removePartitionFolder } from './accountPurge.js';

test('Mac deletion asks for exact native confirmation and cancellation preserves every byte',async t=>{
 let confirmation:Readonly<EffectConfirmationBinding>|undefined;
 const f=await registeredFoundation(t,undefined,undefined,{nativeConfirmation:{confirm:async()=>null,confirmEffect:async b=>{confirmation=b;return null;}}});
 const before=await fs.readFile(path.join(f.root,'identity/store.json'),'utf8');
 const row=(await f.store()).accounts.find(a=>a.id===f.person!.id)!;
 assert.ok('remote' in row);
 await assert.rejects(f.runtime.hostManage(f.ticket,{action:'delete-user',targetId:row.id,accountRevision:row.revision,remoteRevision:row.remote.revision},f.binding));
 assert.equal(confirmation?.effect.target,`${row.id}: delete user`);
 assert.equal(confirmation?.effect.details,'This person and their chats, images, files, projects, Memory and BioVault data will be removed completely. Backups and exports you already made are kept. This can’t be undone.');
 assert.equal(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8'),before);
});

test('pending replay refuses changed canonical Identity before erasing Personal content',async t=>{
 const f=await registeredFoundation(t);f.ticket.release();assert.equal(await f.runtime.close({timeoutMs:2000}),'clean');
 const dir=path.join(f.root,'identity'),active=await durableIdentityIO.read(dir),pending=JSON.stringify(deletionIntent(parseIdentityStore(active!),f.person!.id));
 await durableIdentityIO.write(dir,pending,active);
 const content=path.join(f.personal,'conversations/user.json'),before=await fs.readFile(content,'utf8');
 const ordinary=new OrdinaryOperations();ordinary.open('running');
 const next=createIdentityRuntime({directory:dir,listenerAudience:'host-local',lifetimes:{admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}},ordinaryOperations:ordinary,io:{
  read:async directory=>{const read=await durableIdentityIO.read(directory);await durableIdentityIO.write(directory,active!,read);return read;},
  write:durableIdentityIO.write,
 }});
 const state=await next.open();assert.equal(state,'unreadable');assert.equal(await durableIdentityIO.read(dir),active);
 const after=await fs.readFile(content,'utf8');console.log('Replay stale-canonical proof:',JSON.stringify({state,canonicalStayedActive:await durableIdentityIO.read(dir)===active,contentUnchanged:after===before,remainingConversations:JSON.parse(after).conversations.length}));
 assert.equal(after,before,'Changed canonical Identity must refuse before destructive content cleanup');
});

test('delete user retains native proof validity through the destructive frontier',async t=>{
 let nativeValid=true,drains=0;const ordinary=new OrdinaryOperations();ordinary.open('running');
 const f=await registeredFoundation(t,undefined,undefined,{ordinaryOperations:ordinary,nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>({valid:()=>nativeValid})},deviceRegistry:{signedOut(){},async drainForDeletion(){drains++;nativeValid=false;},async purgeAccount(){}}});
 const row=(await f.store()).accounts.find(a=>a.id===f.person!.id)!;assert.ok('remote' in row);
 const file=path.join(f.personal,'conversations/user.json'),before=await fs.readFile(file,'utf8');let outcome:unknown,error:unknown;
 try{outcome=await f.runtime.hostManage(f.ticket,{action:'delete-user',targetId:row.id,accountRevision:row.revision,remoteRevision:row.remote.revision},f.binding);}catch(e){error=e;}
 console.log('Native frontier proof:',JSON.stringify({drains,nativeValid,outcome:outcome??null,error:error instanceof Error?error.message:null,contentUnchanged:await fs.readFile(file,'utf8')===before}));
 assert.ok(error,'A native proof that ended during preflight must refuse before retirement');assert.equal(await fs.readFile(file,'utf8'),before);
});

const lifetimes={admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}};
function deletionOptions(events:string[]=[]){
 const ordinaryOperations=new OrdinaryOperations();ordinaryOperations.open('running');
 return {ordinaryOperations,nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>({valid:()=>true})},deviceRegistry:{signedOut(){},async drainForDeletion(){events.push('drained');},async purgeAccount(account:string){events.push('purged:'+account);}}};
}
function requestFor(row:any){return {action:'delete-user',targetId:row.id,accountRevision:row.revision,remoteRevision:row.remote.revision};}

test('deletion keeps canonical Identity representation for the next invitation without restart',async t=>{
 const f=await registeredFoundation(t,undefined,undefined,{...deletionOptions(),remotePreview:true});
 const row=(await f.store()).accounts.find(a=>a.id===f.person!.id)!;
 await f.runtime.hostManage(f.ticket,requestFor(row),f.binding);
 assert.deepEqual(f.runtime.snapshot(),await f.store(),'The live writer and parsed canonical store must agree after deletion');
 const result=await f.runtime.hostManage(f.ticket,{action:'invite',displayName:'Synthetic next invite'},f.binding);
 assert.equal(result.status,'confirmed');assert.ok(result.invitation);
 const next=(await f.store()).accounts.find(a=>a.id===result.targetId)!;
 assert.equal(next.lifecycle,'pending-confirmation');assert.equal(next.displayName,'Synthetic next invite');
});

test('Mac deletion erases selected content and device history while preserving owner data and closed identity',async t=>{
 const events:string[]=[],f=await registeredFoundation(t,undefined,undefined,deletionOptions(events));
 const before=await f.store(),row=before.accounts.find(a=>a.id===f.person!.id)!;
 const ownerFiles=['conversations/admin.json','conversations/user.json','memory/memories.json'];
 const ownerBytes=await Promise.all(ownerFiles.map(file=>fs.readFile(path.join(f.root,file),'utf8')));
 await fs.mkdir(path.join(f.root,'devices'));
 const device=(account:string)=>({account,credentialId:'synthetic-credential',name:'Windows PC',kind:'desktop',client:'Edge',lastSeenAt:1});
 const ownerDevice=device('local-owner');
 await fs.writeFile(path.join(f.root,'devices/last-seen.json'),JSON.stringify({version:1,devices:[device(row.id),ownerDevice]}));
 assert.deepEqual(await f.runtime.hostManage(f.ticket,requestFor(row),f.binding),{status:'confirmed',targetId:row.id});
 const after=await f.store(),deleted=after.accounts.find(a=>a.id===row.id)!;
 assert.equal(deleted.lifecycle,'retired');assert.equal(deleted.reason,DELETE_COMPLETE);assert.equal(deleted.displayName,'Deleted user');
 assert.ok('remote' in deleted);assert.equal(deleted.remote.blocked,true);assert.deepEqual(deleted.remote.credentials,[]);assert.deepEqual(deleted.remote.invitations,[]);
 assert.deepEqual(after.accounts.filter(a=>a.id!==row.id),before.accounts.filter(a=>a.id!==row.id));
 assert.equal(after.roles?.some(r=>r.id===row.id)??false,false);
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8')).conversations,[]);
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.personal,'projects/index.json'),'utf8')).projects,[]);
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.root,'devices/last-seen.json'),'utf8')).devices,[ownerDevice]);
 assert.deepEqual(await Promise.all(ownerFiles.map(file=>fs.readFile(path.join(f.root,file),'utf8'))),ownerBytes);
 assert.deepEqual(events,['drained','purged:'+row.id]);
 await assert.rejects(f.runtime.hostManage(f.ticket,requestFor(deleted),f.binding),/Deletion target changed/);
 f.ticket.release();assert.equal(await f.runtime.close({timeoutMs:2000}),'clean');
 const next=createIdentityRuntime({...deletionOptions(),directory:path.join(f.root,'identity'),listenerAudience:'host-local',lifetimes});
 t.after(()=>next.close({timeoutMs:2000}));assert.equal(await next.open(),'ready');
 // 69169 purge: the completed shell is compacted at the next clean start (row, layout entry and folder gone).
 assert.equal(next.snapshot()!.accounts.some(a=>a.id===row.id),false,'deleted shell compacted at startup');
 assert.equal(JSON.parse(await fs.readFile(path.join(f.root,'content-layout.json'),'utf8')).partitions.some((p:{partitionId:string})=>p.partitionId===(row as {partitionId:string}).partitionId),false);
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.root,'devices/last-seen.json'),'utf8')).devices,[ownerDevice]);
});

test('69169 purge 9: delete user, then one cleanup sweep compacts the shell without a restart',async t=>{
 const f=await registeredFoundation(t,undefined,undefined,deletionOptions());
 const row=(await f.store()).accounts.find(a=>a.id===f.person!.id)!,owner=JSON.stringify((await f.store()).accounts[0]);
 assert.deepEqual(await f.runtime.hostManage(f.ticket,requestFor(row),f.binding),{status:'confirmed',targetId:row.id});
 assert.equal((await f.store()).accounts.find(a=>a.id===row.id)!.reason,DELETE_COMPLETE);
 assert.equal(f.runtime.hiddenAccountPurgeCandidates(),true);assert.equal(await f.runtime.sweepHiddenAccounts(),1);
 const after=await f.store();assert.equal(after.accounts.some(a=>a.id===row.id),false);assert.equal(JSON.stringify(after.accounts[0]),owner);
 assert.equal(after.activity.some(a=>a.actor===row.id||a.target.includes(row.id)),false,'its activity rows go too');
});

test('completion-write failure retains pending denial and restart finishes deletion before ready',async t=>{
 let failCompletion=true;
 const io={read:durableIdentityIO.read,write:async(directory:string,bytes:string,expected:string|null)=>{
  if(failCompletion&&bytes.includes(DELETE_COMPLETE))throw Error('synthetic completion write failure');
  await durableIdentityIO.write(directory,bytes,expected);
 }};
 const options=deletionOptions(),f=await registeredFoundation(t,io,undefined,options),row=(await f.store()).accounts.find(a=>a.id===f.person!.id)!;
 await assert.rejects(f.runtime.hostManage(f.ticket,requestFor(row),f.binding),AccountDeletionPending);
 const pending=(await f.store()).accounts.find(a=>a.id===row.id)!;assert.equal(pending.reason,DELETE_PENDING);assert.equal(pending.lifecycle,'retired');
 assert.equal(options.ordinaryOperations.acquire(),null,'Pending cleanup must refuse ordinary content admission');
 await assert.rejects(f.runtime.issueHostSession({description:'synthetic pending deletion admission'}));
 f.ticket.release();await f.runtime.close({timeoutMs:2000});failCompletion=false;
 const events:string[]=[],next=createIdentityRuntime({...deletionOptions(events),directory:path.join(f.root,'identity'),listenerAudience:'host-local',lifetimes,io});
 t.after(()=>next.close({timeoutMs:2000}));assert.equal(await next.open(),'ready');
 assert.equal((await f.store()).accounts.find(a=>a.id===row.id)!.reason,DELETE_COMPLETE);
 assert.deepEqual(events,['drained','purged:'+row.id]);
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8')).conversations,[]);
});

test('owner and stale deletion requests refuse before native confirmation or data changes',async t=>{
 let prompts=0;const options=deletionOptions();options.nativeConfirmation.confirmEffect=async()=>{prompts++;return {valid:()=>true};};
 const f=await registeredFoundation(t,undefined,undefined,options),row=(await f.store()).accounts.find(a=>a.id===f.person!.id)!;
 const file=path.join(f.root,'identity/store.json'),before=await fs.readFile(file,'utf8');
 await assert.rejects(f.runtime.hostManage(f.ticket,{...requestFor(row),targetId:'studio'},f.binding));
 await assert.rejects(f.runtime.hostManage(f.ticket,{...requestFor(row),accountRevision:row.revision+1},f.binding));
 assert.equal(prompts,0);assert.equal(await fs.readFile(file,'utf8'),before);
});

test('unknown owned-content path refuses before durable retirement',async t=>{
 const f=await registeredFoundation(t,undefined,undefined,deletionOptions()),row=(await f.store()).accounts.find(a=>a.id===f.person!.id)!;
 const file=path.join(f.root,'identity/store.json'),before=await fs.readFile(file,'utf8');
 await fs.writeFile(path.join(f.personal,'unowned-unknown.json'),'synthetic unknown content');
 await assert.rejects(f.runtime.hostManage(f.ticket,requestFor(row),f.binding));
 assert.equal(await fs.readFile(file,'utf8'),before);
 assert.equal(JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8')).conversations.length,1);
});

async function seedForwardMedia(partition: string, kinds: readonly ('library' | 'imagine')[]) {
 for (const kind of kinds) {
  const id = randomUUID();
  const namespace = ensureMediaNamespace(partition, kind);
  if (kind === 'library') {
   publishMedia(namespace, {kind,id,name:'synthetic.txt'}, Buffer.from('synthetic document'), () => {});
  } else {
   publishMedia(namespace, {kind,id,requestId:randomUUID(),prompt:'Synthetic PNG',createdAt:1,sequence:1},
    personalPng(Buffer.alloc(512*512*3,8)), () => {});
  }
 }
}

for (const kinds of [['library'], ['imagine'], ['library', 'imagine']] as const) {
 test(`Delete user compacts and reopens after ${kinds.join(' and ')} use`, async t => {
  const f = await registeredFoundation(t, undefined, undefined, deletionOptions());
  const row = (await f.store()).accounts.find(a => a.id === f.person!.id)!;
  const other = await f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Other person',expectedRevision:(await f.store()).revision});
  const otherFile = path.join(f.root,'personal',other.partitionId,'conversations/user.json');
  const otherBytes = await fs.readFile(otherFile);
  const ownerFile = path.join(f.root,'conversations/admin.json');
  const ownerBytes = await fs.readFile(ownerFile);
  await seedForwardMedia(f.personal, kinds);

  assert.equal((await f.runtime.hostManage(f.ticket,requestFor(row),f.binding)).status,'confirmed');
  await f.runtime.sweepHiddenAccounts();
  f.ticket.release();
  await f.runtime.close({timeoutMs:2000});
  const next = createIdentityRuntime({...deletionOptions(),directory:path.join(f.root,'identity'),listenerAudience:'host-local',lifetimes});
  t.after(() => next.close({timeoutMs:2000}));
  assert.equal(await next.open(),'ready');
  assert.equal(next.snapshot()!.accounts.some(a=>a.id===row.id),false);
  await assert.rejects(fs.lstat(f.personal), {code:'ENOENT'});
  await assert.rejects(fs.lstat(path.join(f.root,PURGE_MARKER)), {code:'ENOENT'});
  assert.deepEqual(await fs.readFile(otherFile),otherBytes);
  assert.deepEqual(await fs.readFile(ownerFile),ownerBytes);
 });
}

test('partition purge refuses a nonempty media namespace before removing anything', async t => {
 const f = await registeredFoundation(t);
 await seedForwardMedia(f.personal,['library']);
 const row = (await f.store()).accounts.find(a => a.id === f.person!.id)!;
 assert.ok('partitionId' in row);
 const manifest = await fs.readFile(path.join(f.personal,'partition.json'));
 await assert.rejects(removePartitionFolder(f.root,row.partitionId), /prevents purge/);
 assert.deepEqual(await fs.readFile(path.join(f.personal,'partition.json')),manifest);
});

test('Identity replays a committed purge with 69171 empty media folders before ready', async t => {
 let interrupt = true;
 const f = await registeredFoundation(t, undefined, undefined, {
  ...deletionOptions(),
  purgeFault: point => {
   if (interrupt && point === 'after-layout') throw Error('synthetic interruption after layout publication');
  },
 });
 const row = (await f.store()).accounts.find(a => a.id === f.person!.id)!;
 const ownerFile = path.join(f.root,'conversations/admin.json');
 const ownerBytes = await fs.readFile(ownerFile);
 await seedForwardMedia(f.personal,['library','imagine']);
 assert.equal((await f.runtime.hostManage(f.ticket,requestFor(row),f.binding)).status,'confirmed');
 await f.runtime.sweepHiddenAccounts();
 const marker = path.join(f.root,PURGE_MARKER);
 assert.equal((await fs.lstat(marker)).isFile(),true);
 assert.equal((await f.store()).accounts.some(a=>a.id===row.id),false);
 assert.ok(!JSON.parse(await fs.readFile(path.join(f.root,'content-layout.json'),'utf8')).partitions.some((p:{relativePath:string})=>path.join(f.root,p.relativePath)===f.personal));
 assert.deepEqual(await fs.readdir(path.join(f.personal,'library-items-v1')),[]);
 assert.deepEqual(await fs.readdir(path.join(f.personal,'imagine-items-v1')),[]);
 f.ticket.release();
 await f.runtime.close({timeoutMs:2000});
 interrupt = false;

 const next = createIdentityRuntime({...deletionOptions(),directory:path.join(f.root,'identity'),listenerAudience:'host-local',lifetimes});
 t.after(() => next.close({timeoutMs:2000}));
 assert.equal(await next.open(),'ready');
 assert.equal(next.snapshot()!.accounts.some(a=>a.id===row.id),false);
 await assert.rejects(fs.lstat(f.personal),{code:'ENOENT'});
 await assert.rejects(fs.lstat(marker),{code:'ENOENT'});
 assert.deepEqual(await fs.readFile(ownerFile),ownerBytes);
});

test('bound Identity startup settles witnessed media interruptions before strict capture', async t => {
 const f = await registeredFoundation(t,undefined,undefined,deletionOptions());
 await seedForwardMedia(f.personal,['library','imagine']);
 await seedForwardMedia(f.personal,['library','imagine']);
 for (const kind of ['library','imagine'] as const) {
  const [interrupted] = inspectMedia(f.personal,kind);
  assert.throws(() => deleteMedia(interrupted,()=>{},()=>{throw Error('synthetic power loss');},kind==='imagine'?2:undefined), /synthetic power loss/);
 }
 const untouched = inspectMedia(f.personal,'library').find(r=>r.record.state==='live')!;
 const original = readMediaPayload(untouched);
 const stage = stagePersonalMedia(f.personal,()=>{});
 stage.write('payload',Buffer.from('unpublished bytes'));
 await assert.rejects(inspectPersonalStores(readContentLayout(f.root,2)));
 f.ticket.release();
 assert.equal(await f.runtime.close({timeoutMs:2000}),'clean');

 const next = createIdentityRuntime({...deletionOptions(),directory:path.join(f.root,'identity'),listenerAudience:'host-local',lifetimes,assertStartupMediaScope:()=>f.binding.assertRoot(f.root)});
 t.after(() => next.close({timeoutMs:2000}));
 assert.equal(await next.open(),'ready');
 await assert.rejects(fs.lstat(stage.directory),{code:'ENOENT'});
 for (const kind of ['library','imagine'] as const) {
  const records=inspectMedia(f.personal,kind);
  assert.equal(records.filter(r=>r.record.state==='live').length,1);
  const removed=records.find(r=>r.record.state==='deleted')!;
  assert.ok(removed);
  await assert.rejects(fs.lstat(path.join(removed.directory,'payload')),{code:'ENOENT'});
  if(removed.record.kind==='imagine')assert.equal(removed.record.sequence,2);
 }
 assert.deepEqual(readMediaPayload(untouched),original);
 await inspectPersonalStores(readContentLayout(f.root,2));
});

test('bound Identity startup preserves unproved media bytes and strict inspection still refuses them', async t => {
 const f = await registeredFoundation(t,undefined,undefined,deletionOptions());
 const folder=path.join(f.personal,'.personal-media-stage-'+randomUUID());
 const payload=path.join(folder,'payload'),unproved=Buffer.from('unproved interrupted payload');
 await fs.mkdir(folder,{mode:0o700});
 await fs.writeFile(payload,unproved,{mode:0o600});
 f.ticket.release();
 assert.equal(await f.runtime.close({timeoutMs:2000}),'clean');

 const next = createIdentityRuntime({...deletionOptions(),directory:path.join(f.root,'identity'),listenerAudience:'host-local',lifetimes,assertStartupMediaScope:()=>f.binding.assertRoot(f.root)});
 t.after(() => next.close({timeoutMs:2000}));
 assert.equal(await next.open(),'ready');
 assert.deepEqual(await fs.readFile(payload),unproved);
 await assert.rejects(inspectPersonalStores(readContentLayout(f.root,2)));
});


test('startup media settlement leaves owned stage intact when bound authority ends', async t => {
 const f = await registeredFoundation(t,undefined,undefined,deletionOptions());
 const stage = stagePersonalMedia(f.personal,()=>{});
 const payload = Buffer.from('unpublished media');
 stage.write('payload',payload);
 f.ticket.release();
 assert.equal(await f.runtime.close({timeoutMs:2000}),'clean');
 let checks = 0;
 const next = createIdentityRuntime({...deletionOptions(),directory:path.join(f.root,'identity'),listenerAudience:'host-local',lifetimes,assertStartupMediaScope:()=>{
  f.binding.assertRoot(f.root);
  if (++checks>1) throw Error('synthetic startup authority ended');
 }});
 t.after(() => next.close({timeoutMs:2000}));
 assert.equal(await next.open(),'ready');
 assert.ok(checks>1);
 assert.deepEqual(await fs.readFile(path.join(stage.directory,'payload')),payload);
});
