// Opt-in: real Backup/Restore scripts on synthetic disposable roots; never an installed runtime.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection.js';
mock.module(new URL('./supervisor.js',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'})}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const {seedLocalStores}=await import('./contentLayout.fixture.js');
const {captureDataRoot}=await import('./backupCapture.js');
const {createContentInventory,validateContentInventory,readContentLayout,inspectPersonalStores}=await import('./contentLayout.js');
const {validatePersonalWorkspace,parseStoredWorkspace}=await import('./conversations.js');
const {personalPng,parsePersonalImagineStore,readPersonalImagineMedia,validatePersonalImageReferences}=await import('./personalImagine.js');
const exec=promisify(execFile),sha=(v:Buffer)=>createHash('sha256').update(v).digest('hex');

test('two-person Imagine chats, exact legacy rows and unbound gallery survive v10 Backup/Restore; previous readers refuse new representation',async t=>{
 const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true}},undefined,{ready:()=>true,generate:async()=>Buffer.alloc(512*512*3,23)});
 const clients=f.accounts.map(a=>f.client(a.id)),parts=f.accounts.map(a=>path.join(f.root,'personal',a.partitionId));
 const top=path.dirname(f.root),env={PATH:process.env.PATH,HOME:top,TMPDIR:top};
 await seedLocalStores(f.root,parts[0],true);
 const legacy={id:'legacy-archived',title:'Synthetic original',createdAt:1,updatedAt:1,state:'archived',archivedAt:2,archiveCause:{kind:'individual'},messages:[{id:'old',role:'user',content:'Retained old row',createdAt:1}]};
 for(const [i,c] of clients.entries()){
  const file=path.join(parts[i],'conversations/user.json');await fs.writeFile(file,JSON.stringify({schemaVersion:2,revision:0,access:'user',currentId:legacy.id,savedAt:1,conversations:[legacy]}));
  await c.enroll();await c.login();const r=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===c.principal)!;
  await f.identity.hostManage(f.admin,{action:'set-feature',feature:'imagine',targetId:r.id,on:true,rolesRevision:r.rolesRevision,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision},f.binding);
 }
 const olderPng=personalPng(Buffer.alloc(512*512*3,23));
 const oldRow={id:randomUUID(),requestId:randomUUID(),prompt:'Original gallery has no invented conversation',createdAt:1,contentBase64:olderPng.toString('base64')};
 await fs.writeFile(path.join(parts[0],'imagine.json'),JSON.stringify({schemaVersion:1,revision:1,images:[oldRow]}));
 const predecessor=process.env.ZEROOS_IMAGINE_CHAT_PREDECESSOR;
 const validate="const m=await import('./server/contentLayout.ts');await m.validateContentInventory(m.readContentLayout(process.argv[1],2));";
 const py="import sys;sys.path.insert(0,'scripts');from content_layout import validate_inventory;validate_inventory(sys.argv[1])";
 const legacyInventory=await createContentInventory(readContentLayout(f.root,2));assert.equal(legacyInventory.version,7);
 if(predecessor){await fs.writeFile(path.join(f.root,'CONTENT-INVENTORY.json'),JSON.stringify(legacyInventory));await exec(process.execPath,['--import','tsx','--input-type=module','--eval',validate,f.root],{cwd:predecessor,env});await exec('python3',['-B','-c',py,f.root],{cwd:predecessor,env});await fs.unlink(path.join(f.root,'CONTENT-INVENTORY.json'));}
 const conversationId=randomUUID(),userMessageId=randomUUID();
 for(const [i,c] of clients.entries()){
  const empty=await c.toolRequest('GET','/imagine/conversations');assert.deepEqual(empty.value.data.workspace.conversations,[]);
  const append=await c.toolRequest('POST','/imagine/conversations/save',{access:'user',conversationId,expectedRevision:empty.value.data.workspace.revision,edit:{kind:'append',messageId:userMessageId,text:'Synthetic person '+i+' snow ❄',title:'Person '+i,draft:{createdAt:1,projectId:null}}});assert.equal(append.status,200,append.text);
  const result=await c.toolRequest('POST','/imagine/generate',{requestId:userMessageId,conversationId,userMessageId});assert.equal(result.status,200,result.text);
  const next=randomUUID(),saved=await c.toolRequest('POST','/imagine/conversations/save',{access:'user',conversationId,expectedRevision:result.value.data.workspace.revision,edit:{kind:'append',messageId:next,text:'Make it bright',title:'Person '+i}});assert.equal(saved.status,200,saved.text);
  assert.equal((await c.toolRequest('POST','/imagine/generate',{requestId:next,conversationId,userMessageId:next})).status,200);
  const raw=JSON.parse(await fs.readFile(path.join(parts[i],'conversations/user.json'),'utf8'));
  assert.equal(raw.schemaVersion,9);assert.deepEqual(raw.conversations.find((row:{id:string})=>row.id===legacy.id),legacy);
  assert.throws(()=>parseStoredWorkspace('user',raw),'Studio parser remains closed');
 }
 const migrated=await readPersonalImagineMedia(parts[0]),oldMedia=migrated.find(row=>row.id===oldRow.id)!;
 assert.equal(oldMedia.requestId,oldRow.requestId);assert.equal(oldMedia.prompt,oldRow.prompt);
 assert.deepEqual(await fs.readFile(path.join(oldMedia.forward!.directory,'payload')),olderPng);
 await assert.rejects(fs.lstat(path.join(parts[0],'imagine.json')), {code:'ENOENT'});
 const firstBound=migrated.find(row=>row.binding?.userMessageId===userMessageId)!;
 const gallery=(await clients[0].toolRequest('GET','/imagine')).value.data;
 assert.equal((await clients[0].toolRequest('POST','/imagine/images/delete',{id:firstBound.id,expectedRevision:gallery.revision})).status,200);
 const doc=(await clients[0].toolRequest('POST','/library/upload',{name:'Synthetic.zip',contentBase64:Buffer.from('synthetic').toString('base64')})).value.data;
 assert.equal((await clients[0].toolRequest('POST','/library/delete',{id:doc.id})).status,200);
 assert.equal((await createContentInventory(readContentLayout(f.root,2))).version,10);
 await assert.rejects(inspectPersonalStores(readContentLayout(f.root,2),false,9),/Unknown Personal content/);
 const captured=await captureDataRoot(f.root,{temporaryRoot:top,captureIdentity:async work=>{const g=await f.identity.beginBackupCapture(f.root);try{await g.wait(work());}finally{g.release();}}});
 try{
  const backup=path.join(top,'backup'),restore=path.join(top,'restored');
  await exec('/bin/bash',['scripts/backup-zeroos-data.sh','--output',backup],{env:{...env,ZEROOS_DATA_ROOT:captured.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:f.root,ZEROOS_BACKUP_STAGING_ROOT:captured.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:captured.capturedAt}});
  await exec('python3',['-B','scripts/backup_inventory.py','verify',backup],{env});await exec('python3',['-B','scripts/backup_inventory.py','restore',backup,restore],{env});
  const root=path.join(restore,'ZeroOS'),inv=path.join(root,'CONTENT-INVENTORY.json'),manifest=JSON.parse(await fs.readFile(inv,'utf8'));
  assert.equal(manifest.version,10);await validateContentInventory(readContentLayout(root,2));await exec('python3',['-B','-c',py,root],{env});
  for(const part of parts)for(const file of ['conversations/user.json'])assert.equal(sha(await fs.readFile(path.join(root,path.relative(f.root,part),file))),sha(await fs.readFile(path.join(part,file))));
  const receipt=path.join(restore,'RESTORE-QUALIFICATION.json');await exec(process.execPath,['--import','tsx','scripts/qualify-zeroos-restore.ts','--temporary-path',restore,'--root',root,'--backup-name','backup','--backup-info',path.join(backup,'BACKUP-INFO.txt'),'--receipt',receipt],{env});
  const qualified=JSON.parse(await fs.readFile(receipt,'utf8'));assert.equal(qualified.overall,'PASS',JSON.stringify(qualified.services));assert.equal(qualified.services.length,20);assert.ok(qualified.services.every((s:{status:string})=>s.status==='PASS'));
  if(predecessor){
   const before=await fs.readFile(inv);await assert.rejects(exec(process.execPath,['--import','tsx','--input-type=module','--eval',validate,root],{cwd:predecessor,env}),/identity-format-newer|inventory version|plain text|schema/);
   await assert.rejects(exec('python3',['-B','scripts/backup_inventory.py','verify',backup],{cwd:predecessor,env}),/Invalid content inventory|Invalid Identity metadata/);assert.deepEqual(await fs.readFile(inv),before);
  }else t.diagnostic('Set ZEROOS_IMAGINE_CHAT_PREDECESSOR for exact old-reader refusal proof.');
  await fs.writeFile(inv,JSON.stringify({...manifest,version:8}));await assert.rejects(validateContentInventory(readContentLayout(root,2)),/inventory version/);await assert.rejects(exec('python3',['-B','-c',py,root],{env}),/inventory|Imagine|version/i);await fs.writeFile(inv,JSON.stringify(manifest));
  const part=path.join(root,path.relative(f.root,parts[0]));
  const replay=await readPersonalImagineMedia(part);
  assert.equal(replay.find(row=>row.id===firstBound.id)?.deleted,true);
  assert.deepEqual(await fs.readdir(path.join(part,'imagine-items-v1',firstBound.id)),['record.json']);
  assert.deepEqual(await fs.readdir(path.join(part,'library-items-v1',doc.id)),['record.json']);
  const workspace=validatePersonalWorkspace(JSON.parse(await fs.readFile(path.join(part,'conversations/user.json'),'utf8')));
  validatePersonalImageReferences(workspace,{images:replay});
  const file=path.join(part,'imagine-items-v1',firstBound.id,'record.json'),raw=JSON.parse(await fs.readFile(file,'utf8'));
  raw.binding.conversationId=randomUUID();await fs.writeFile(file,JSON.stringify(raw));
  await assert.rejects(createContentInventory(readContentLayout(root,2)),/reference/);await assert.rejects(exec('python3',['-B','-c',py,root],{env}),/reference|inventory/i);
  t.diagnostic('v10 two-person restored byte parity, matched v9 reader refusal; all 20 offline services PASS. No installed/model/Owner qualification.');
 }finally{await captured.cleanup();}
});

test('a capture waits through the image-first frontier and accepts the preserved orphan after a chat-write fault',async t=>{
 const {fullFixture}=await import('./contentLayout.fixture.js'),{resolveContentPartition}=await import('./contentPartition.js');
 const {createPersonalImagine}=await import('./personalImagine.js');
 const f=await fullFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),images=createPersonalImagine(scope,()=>{},{ready:()=>true,generate:async()=>Buffer.alloc(512*512*3,7)});
 const conversationId=randomUUID(),userMessageId=randomUUID();await images.conversations.editConversation({access:'user',conversationId,expectedRevision:0,edit:{kind:'append',messageId:userMessageId,text:'Synthetic capture frontier',title:'Frontier',draft:{createdAt:1,projectId:null}}});
 const original=fs.readFile;let arrived!:()=>void,release!:()=>void;const began=new Promise<void>(r=>arrived=r),wait=new Promise<void>(r=>release=r);t.after(()=>release());
 const hook=t.mock.method(fs,'readFile',async(...args:Parameters<typeof original>)=>{const result=await original(...args);if(String(args[0]).includes('/conversations/user.json.tmp-')){arrived();await wait;throw Error('Synthetic fault after durable image');}return result;});
 const pending=images.generateConversation({conversationId,userMessageId,requestId:userMessageId},new AbortController().signal);const refused=assert.rejects(pending,/Image saved/);await began;
 let captured=false;const staging=captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity}).then(value=>{captured=true;return value;});
 await new Promise<void>(r=>setImmediate(r));assert.equal(captured,false);release();await refused;hook.mock.restore();const snapshot=await staging;
 try{
  const part=path.join(snapshot.dataRoot,path.relative(f.root,f.personal)),workspace=validatePersonalWorkspace(JSON.parse(await fs.readFile(path.join(part,'conversations/user.json'),'utf8'))),gallery=parsePersonalImagineStore(JSON.parse(await fs.readFile(path.join(part,'imagine.json'),'utf8')));
  assert.equal(workspace.conversations.find(c=>c.id===conversationId)!.messages.length,1);assert.equal(gallery.images.length,1);assert.equal((await createContentInventory(readContentLayout(snapshot.dataRoot,2))).version,9);
  const before=await fs.readFile(path.join(part,'imagine.json'));await images.generateConversation({conversationId,userMessageId,requestId:userMessageId},new AbortController().signal);assert.deepEqual(await fs.readFile(path.join(part,'imagine.json')),before,'snapshot remains independent of a later live retry');
 }finally{await snapshot.cleanup();}
});
