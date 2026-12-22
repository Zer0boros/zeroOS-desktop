import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import type {ConversationWorkspace, StoredMessage} from './conversations.js';

mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const execute = promisify(execFile);
const {privateListenerFixture} = await import('./privateListener.fixture.js');
const {fullFixture,seedLocalStores} = await import('./contentLayout.fixture.js');
const {captureDataRoot} = await import('./backupCapture.js');
const {readContentLayout, createContentInventory, inspectPersonalStores, validateContentInventory} = await import('./contentLayout.js');
const {resolveContentPartition} = await import('./contentPartition.js');
const {createConversationOwner} = await import('./conversations.js');
const {PERSONAL_HISTORY_REPLY_FULL, PERSONAL_REPLY_LIMITS} = await import('../shared/contracts/personalReply.js');

const MiB = 1024 * 1024;
const limit = 64 * MiB;
const encode = (value:unknown) => JSON.stringify(value,null,2)+'\n';

function sizedWorkspace(bytes:number):ConversationWorkspace {
  const messages:StoredMessage[] = Array.from({length:Math.ceil(bytes / 220000)},(_,i)=>({id:'m'+i,role:'user',content:'',createdAt:1}));
  const row = {id:'long',title:'A'.repeat(100),createdAt:1,updatedAt:1,experience:'zeroos' as const,messages};
  const other = {...row,id:'other',messages:[{id:'other-q',role:'user' as const,content:'Short',createdAt:1}]};
  const store:ConversationWorkspace = {schemaVersion:5,revision:1,access:'user',currentId:'long',savedAt:1,conversations:[row,other]};
  let remaining = bytes - Buffer.byteLength(encode(store));
  for (const m of messages) {const n=Math.min(240000,remaining);m.content='X'.repeat(n);remaining-=n;}
  assert.equal(remaining,0);
  return store;
}

test('backup/restore after crossing 8 MiB by a real signed append and scripted reply',async t=>{
  const f=await privateListenerFixture(t,{},async()=>({ok:true,text:'R'.repeat(8192)})); await f.enroll();
  await seedLocalStores(f.root,f.personal,true);
  const file=path.join(f.personal,'conversations/user.json'),oldReader=process.env.ZEROOS_HISTORY_PREDECESSOR;
  await fs.writeFile(file,encode(sizedWorkspace(8*MiB-2500)));
  const request={access:'user',expectedRevision:1,conversationId:'long',edit:{kind:'append',title:'Title',messageId:'question',text:'X'.repeat(1200)}};
  const appended=await f.request('POST','/conversations/save',request,{},true); assert.equal(appended.status,200);
  const before=(await fs.stat(file)).size;assert.ok(before<8*MiB);
  assert.ok((await createContentInventory(readContentLayout(f.root,2))).version<8);
  const reply=await f.request('POST','/chat',{requestId:'accepted',conversationId:'long',userMessageId:'question'},{},true);
  assert.equal(reply.status,200);assert.equal(reply.value.data.status,'completed');
  const after=(await fs.stat(file)).size;assert.ok(after>8*MiB);
  const top=path.dirname(f.root),env={PATH:process.env.PATH,HOME:top,TMPDIR:top};
  const staged=await captureDataRoot(f.root,{temporaryRoot:top,captureIdentity:async work=>{const g=await f.identity.beginBackupCapture(f.root);try{await g.wait(work());}finally{g.release();}}});
  try {
    const backup=path.join(top,'backup'),restored=path.join(top,'restored');
    await execute('/bin/bash',['scripts/backup-zeroos-data.sh','--output',backup],{env:{...env,ZEROOS_DATA_ROOT:staged.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:f.root,ZEROOS_BACKUP_STAGING_ROOT:staged.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:staged.capturedAt}});
    await execute('python3',['-B','scripts/backup_inventory.py','verify',backup],{env});
    await execute('python3',['-B','scripts/backup_inventory.py','restore',backup,restored],{env});
    const restoredRoot=path.join(restored,'ZeroOS'),copy=path.join(restoredRoot,path.relative(f.root,file));
    assert.deepEqual(await fs.readFile(copy),await fs.readFile(file));
    const inv=path.join(restoredRoot,'CONTENT-INVENTORY.json'),manifest=JSON.parse(await fs.readFile(inv,'utf8'));
    assert.equal(manifest.version,8);
    await validateContentInventory(readContentLayout(restoredRoot,2));
    if(oldReader){
      const validate="const m=await import('./server/contentLayout.ts');await m.validateContentInventory(m.readContentLayout(process.argv[1],2));";
      await assert.rejects(execute(process.execPath,['--import','tsx','--input-type=module','--eval',validate,restoredRoot],{cwd:oldReader,env}),/inventory version|Unsafe content record/);
      await assert.rejects(execute('python3',['-B','scripts/backup_inventory.py','verify',backup],{cwd:oldReader,env}),/Invalid content inventory/);
    } else t.diagnostic('Set ZEROOS_HISTORY_PREDECESSOR to prove predecessor refusal.');
    await fs.writeFile(inv,JSON.stringify({...manifest,version:7}));
    await assert.rejects(validateContentInventory(readContentLayout(restoredRoot,2)),/inventory version/);
    const py="import sys;sys.path.insert(0,'scripts');from content_layout import validate_inventory;validate_inventory(sys.argv[1])";
    await assert.rejects(execute('python3',['-B','-c',py,restoredRoot],{env}),/Unsafe content record/);
    t.diagnostic(JSON.stringify({before,after,request:Buffer.byteLength(JSON.stringify(request)),inventoryVersion:manifest.version}));
  } finally {await staged.cleanup();}
});

test('64 MiB is exact for Personal chat, and unrelated files retain their own bounds',async t=>{
  const f=await fullFixture(t),file=path.join(f.personal,'conversations/user.json');
  const normal=await fs.readFile(file);
  // Whitespace is valid JSON. Exercise physical reader bounds without allocating a model history.
  const pad=Buffer.alloc(limit+1,32);normal.copy(pad);
  await fs.writeFile(file,pad.subarray(0,limit));
  const layout=()=>readContentLayout(f.root,2);
  assert.equal((await createContentInventory(layout())).version,8);
  await fs.appendFile(file,' ');
  await assert.rejects(inspectPersonalStores(layout()),/Unsafe content record/);
  await fs.writeFile(file,normal);
  const projects=path.join(f.personal,'projects/index.json'),projectRaw=await fs.readFile(projects);
  const tooLarge=Buffer.alloc(8*MiB+1,32);projectRaw.copy(tooLarge);
  await fs.writeFile(projects,tooLarge);
  await assert.rejects(inspectPersonalStores(layout()),/Unsafe content record/);
});

test('64 MiB edit and reply admission preserve committed bytes and hold bounded concurrent space',async t=>{
  const f=await fullFixture(t),file=path.join(f.personal,'conversations/user.json');
  const owner=createConversationOwner(await resolveContentPartition(f.ticket,f.binding));
  const edit=(rev:number,kind:Record<string,unknown>)=>owner.editConversation({access:'user',expectedRevision:rev,conversationId:'long',edit:kind});
  await fs.writeFile(file,encode(sizedWorkspace(limit)));
  await assert.rejects(edit(1,{kind:'rename',title:'L'.repeat(230)}),{code:'PERSONAL_HISTORY_FULL'});
  assert.equal((await fs.stat(file)).size,limit);
  await edit(1,{kind:'rename',title:'x'});
  assert.ok((await fs.stat(file)).size<limit,'rename may shrink a full store');
  let calls=0;
  const start=async()=>{const r=await owner.reserveTextReply('other','other-q');++calls;r.release();};
  await assert.rejects(start(),{code:'PERSONAL_HISTORY_FULL',message:PERSONAL_HISTORY_REPLY_FULL});assert.equal(calls,0);
  const room=6*PERSONAL_REPLY_LIMITS.maxOutputChars+1024;
  const before=sizedWorkspace(limit-room-200);
  await fs.writeFile(file,encode(before));
  const reservation=await owner.reserveTextReply('other','other-q');
  const last=before.conversations[0].messages.at(-1)!.id;
  await assert.rejects(owner.reserveTextReply('long',last),{code:'PERSONAL_HISTORY_FULL'});
  const update={kind:'append',messageId:'new',text:'N'.repeat(3200),title:'x'};
  await assert.rejects(edit(1,update),{code:'PERSONAL_HISTORY_FULL'});
  reservation.release();
  assert.equal((await edit(1,update)).revision,2,'release returns space; a refused reservation takes none');
});

test('signed near-full chat returns the specific reason and never dispatches to the provider',async t=>{
  let dispatches=0;
  const f=await privateListenerFixture(t,{},async()=>{++dispatches;return {ok:true,text:'unexpected'};});await f.enroll();
  const file=path.join(f.personal,'conversations/user.json');
  const raw=encode(sizedWorkspace(limit-1000));await fs.writeFile(file,raw);
  const reply=await f.request('POST','/chat',{requestId:'no-room',conversationId:'other',userMessageId:'other-q'},{},true);
  assert.equal(reply.status,200);assert.equal(reply.value.data.status,'failed');
  assert.equal(reply.value.data.message,PERSONAL_HISTORY_REPLY_FULL);assert.equal(dispatches,0);
  const edit=await f.request('POST','/conversations/save',{access:'user',expectedRevision:1,conversationId:'other',edit:{kind:'append',title:'x',text:'X'.repeat(5000),messageId:'too-large'}},{},true);
  assert.equal(edit.status,409);assert.equal(edit.value.error.code,'PERSONAL_HISTORY_FULL');
  assert.ok(!Object.hasOwn(edit.value,'data'));
  assert.equal((await fs.stat(file)).size,Buffer.byteLength(raw));
});
