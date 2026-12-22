import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {fullFixture} from './contentLayout.fixture.js';
import {resolveContentPartition} from './contentPartition.js';
import {createPersonalMemory, parsePersonalMemoryStore, PersonalMemoryCapacityError, PersonalMemoryConflictError} from './personalMemory.js';
import {createPersonalLibrary} from './personalLibrary.js';
import {readContentLayout,createContentInventory,validateContentInventory} from './contentLayout.js';
import {captureDataRoot} from './backupCapture.js';
import {serializePersonalContent,withPersonalCapture} from './personalContentQueue.js';
const exec=promisify(execFile);
const input={title:' Personal note ',body:'hello',expectedRevision:0};

test('reads never initialize Memory; writes are scoped, optimistic, and manual only',async t=>{
  const f=await fullFixture(t),g=await fullFixture(t);
  const scope=await resolveContentPartition(f.ticket,f.binding);
  assert.throws(()=>createPersonalMemory({...scope},()=>{}));
  const a=createPersonalMemory(scope,()=>{}),b=createPersonalMemory(await resolveContentPartition(g.ticket,g.binding),()=>{});
  assert.deepEqual(await a.list(),{revision:0,memories:[]});
  await assert.rejects(fs.lstat(path.join(f.personal,'memory.json')),{code:'ENOENT'});
  for(const extra of [{scope:'project'},{sourceId:'membership'},{owner:'studio'},{status:'archived'}])await assert.rejects(a.create({...input,...extra}));
  for(const title of [' ','a'.repeat(241),'\ud800'])await assert.rejects(a.create({...input,title}));
  const race=await Promise.allSettled([a.create(input),a.create(input)]);
  assert.ok(race[1].status==='rejected' && race[1].reason instanceof PersonalMemoryConflictError);
  const {revision,memories:[note]}=await a.list();
  assert.equal(revision,1);assert.equal(note.title,'Personal note');assert.deepEqual(Object.keys(note).sort(),['id','title','body','status','createdAt','updatedAt'].sort());
  assert.deepEqual(await b.list(),{revision:0,memories:[]});
  await assert.rejects(b.archive({id:note.id,expectedRevision:0}));
  const updated=await a.update({id:note.id,title:'renamed',body:'new text',expectedRevision:1});
  assert.equal(updated.memory.id,note.id);assert.equal(updated.memory.createdAt,note.createdAt);assert.equal(updated.revision,2);
  const archived=await a.archive({id:note.id,expectedRevision:2});
  assert.equal(archived.memory.status,'archived');assert.equal(archived.revision,3);
  await assert.rejects(a.update({id:note.id,title:'hidden',body:'hidden',expectedRevision:3}));
  assert.deepEqual((await createPersonalMemory(scope,()=>{}).list()).memories,[archived.memory]);
  const canonical=JSON.parse(await fs.readFile(path.join(f.personal,'memory.json'),'utf8'));
  for(const field of [{provenance:{sourceType:'conversation',createdBy:'user'}},{projectId:'host'},{tags:['auto']},{title:'x'.repeat(241)}]){
    assert.throws(()=>parsePersonalMemoryStore({...canonical,memories:[{...canonical.memories[0],...field}]}));
  }
});
test('revocation on a queued write, final publication check and read delivery all deny; capture excludes mutations',async t=>{
  const f=await fullFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);
  let release!:()=>void;
  const blocked=new Promise<void>(r=>{release=r;});
  const first=serializePersonalContent(scope,()=>blocked);
  let current=true;
  const revoked=createPersonalMemory(scope,()=>{if(!current)throw Error('revoked');});
  const queued=revoked.create(input);current=false;release();await first;
  await assert.rejects(queued,/revoked/);
  const memory=createPersonalMemory(scope,()=>{}),row=await memory.create(input);
  let n=0;
  const fenced=createPersonalMemory(scope,()=>{if(++n===5)throw Error('revoked');});
  await assert.rejects(fenced.archive({id:row.memory.id,expectedRevision:1}),/revoked/);
  assert.equal((await memory.list()).revision,1);
  n=0;await assert.rejects(createPersonalMemory(scope,()=>{if(++n===3)throw Error('revoked');}).list(),/revoked/);
  await withPersonalCapture(f.root,()=>assert.rejects(memory.archive({id:row.memory.id,expectedRevision:1}),/capture/));
});
test('storage cap refuses without changing existing notes and refuses unsafe files',async t=>{
  const f=await fullFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),memory=createPersonalMemory(scope,()=>{});
  const file=path.join(f.personal,'memory.json'),outside=path.join(f.top,'elsewhere');
  await memory.create(input);
  const base=JSON.parse(await fs.readFile(file,'utf8'));
  const notes=Array.from({length:256},()=>({...base.memories[0],id:randomUUID()}));
  await fs.writeFile(file,JSON.stringify({...base,revision:256,memories:notes}));
  await assert.rejects(memory.create({...input,expectedRevision:256}),PersonalMemoryCapacityError);
  const large=notes.slice(0,17).map(n=>({...n,body:'界'.repeat(20000)}));
  await fs.writeFile(file,JSON.stringify({...base,revision:17,memories:large}));
  await assert.rejects(memory.create({...input,body:'界'.repeat(20000),expectedRevision:17}),PersonalMemoryCapacityError);
  assert.equal((await memory.list()).revision,17);
  await fs.rename(file,outside);await fs.symlink(outside,file);await assert.rejects(memory.list());await assert.rejects(memory.create(input));await fs.unlink(file);
  await fs.link(outside,file);await assert.rejects(memory.list());await fs.unlink(file);
  const hostile=path.join(f.personal,'.memory-stage-'+randomUUID());await fs.symlink(outside,hostile);
  await assert.rejects(memory.create(input));await assert.rejects(fs.lstat(file),{code:'ENOENT'});
});
test('v5 checkpoint round trips through TS, Python, and qualification; predecessor handles v4, rejects v5',async t=>{
  const f=await fullFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),memory=createPersonalMemory(scope,()=>{});
  const env={PATH:process.env.PATH,HOME:f.top,TMPDIR:f.top};
  assert.equal((await createContentInventory(readContentLayout(f.root,2))).version,3);
  await createPersonalLibrary(scope,()=>{}).upload({name:'x.txt',contentBase64:'eA=='});
  const old=await createContentInventory(readContentLayout(f.root,2));
  assert.equal(old.version,4);const inv=path.join(f.root,'CONTENT-INVENTORY.json');
  const oldScript="const l=await import('./server/contentLayout.ts');await l.validateContentInventory(l.readContentLayout(process.argv[1],2));";
  const predecessor=process.env.ZEROOS_MEMORY_PREDECESSOR;
  if(predecessor){
    await fs.writeFile(inv,JSON.stringify(old));
    await exec(process.execPath,['--import','tsx','--input-type=module','--eval',oldScript,f.root],{cwd:predecessor,env});
    await fs.unlink(inv);
  }
  const a=await memory.create(input);await memory.archive({id:a.memory.id,expectedRevision:1});
  const stage=path.join(f.personal,'.memory-stage-'+randomUUID());await fs.writeFile(stage,'partial',{mode:0o600});
  const staged=await captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity});
  const backup=path.join(f.top,'package'),restored=path.join(f.top,'restored');
  await exec('/bin/bash',['scripts/backup-zeroos-data.sh','--output',backup],{env:{...env,ZEROOS_DATA_ROOT:staged.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:f.root,ZEROOS_BACKUP_STAGING_ROOT:staged.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:staged.capturedAt}});
  await exec('python3',['-B','scripts/backup_inventory.py','verify',backup],{env});
  await exec('python3',['-B','scripts/backup_inventory.py','restore',backup,restored],{env});
  const root=path.join(restored,'ZeroOS'),personal=path.join(root,path.relative(f.root,f.personal)),file=path.join(personal,'memory.json');
  assert.deepEqual(await fs.readFile(file),await fs.readFile(path.join(f.personal,'memory.json')));
  await assert.rejects(fs.lstat(path.join(personal,path.basename(stage))),{code:'ENOENT'});
  const snapshot=JSON.parse(await fs.readFile(path.join(root,'CONTENT-INVENTORY.json'),'utf8'));
  assert.equal(snapshot.version,5);assert.equal(snapshot.partitions[0].stores.at(-1).revision,2);
  const info=await validateContentInventory(readContentLayout(root,2)),receipt=path.join(restored,'RESTORE-QUALIFICATION.json');
  await exec(process.execPath,['--import','tsx','scripts/qualify-zeroos-restore.ts','--temporary-path',restored,'--root',root,'--backup-name','package','--backup-info',path.join(backup,'BACKUP-INFO.txt'),'--receipt',receipt],{env});
  assert.equal(JSON.parse(await fs.readFile(receipt,'utf8')).offlinePromotion?.content.readerFingerprint,info.readerFingerprint);
  if(predecessor){
    await assert.rejects(exec(process.execPath,['--import','tsx','--input-type=module','--eval',oldScript,root],{cwd:predecessor,env}),/inventory version/);
    await assert.rejects(exec('python3',['-B','scripts/backup_inventory.py','verify',backup],{cwd:predecessor,env}),/Invalid content inventory/);
  } else t.diagnostic('Set ZEROOS_MEMORY_PREDECESSOR to run frozen v4 target checks.');
  const restoredInventory=path.join(root,'CONTENT-INVENTORY.json');
  await fs.writeFile(restoredInventory,JSON.stringify({...snapshot,version:4}));
  await assert.rejects(validateContentInventory(readContentLayout(root,2)),/inventory version/);
  const py="import sys;sys.path.insert(0,'scripts');from content_layout import validate_inventory;validate_inventory(sys.argv[1])";
  await assert.rejects(exec('python3',['-B','-c',py,root],{env}),/Unknown Personal content/);
  await fs.writeFile(restoredInventory,JSON.stringify(snapshot));
  const original=JSON.parse(await fs.readFile(file,'utf8'));
  for(const extra of [{provenance:{sourceType:'manual',createdBy:'user',sourceId:'never expose'}},{status:'superseded'},{title:' '}]){
    await fs.writeFile(file,JSON.stringify({...original,memories:[{...original.memories[0],...extra}]}));
    await assert.rejects(validateContentInventory(readContentLayout(root,2)));
    await assert.rejects(exec('python3',['-B','-c',py,root],{env}),/Invalid Personal Memory note/);
  }
  await memory.create({...input,expectedRevision:2});await assert.rejects(fs.lstat(stage),{code:'ENOENT'});
  await staged.cleanup();
});
