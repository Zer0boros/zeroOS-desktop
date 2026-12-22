import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {fullFixture} from './contentLayout.fixture.js';
import {resolveContentPartition} from './contentPartition.js';
import {createPersonalBioVault,parsePersonalBioVaultStore,PersonalBioVaultConflictError,PersonalBioVaultCapacityError} from './personalBioVault.js';
import {createPersonalMemory} from './personalMemory.js';
import {createPersonalLibrary} from './personalLibrary.js';
import {captureDataRoot} from './backupCapture.js';
import {readContentLayout,createContentInventory,validateContentInventory} from './contentLayout.js';
import {serializePersonalContent,withPersonalCapture} from './personalContentQueue.js';
const exec=promisify(execFile);
const sample={kg:75.25,date:'2024-02-29',time:'13:17',expectedRevision:0};
const fresh={revision:0,heightCm:null,weightKg:null,measurements:[]};

test('manual profile and measurement use private scope and established weight selection, regardless of insertion order',async t=>{
  const a=await fullFixture(t),b=await fullFixture(t),scope=await resolveContentPartition(a.ticket,a.binding);
  assert.throws(()=>createPersonalBioVault({...scope},()=>{}));
  const vault=createPersonalBioVault(scope,()=>{}),other=createPersonalBioVault(await resolveContentPartition(b.ticket,b.binding),()=>{});
  const studio=path.join(a.root,'biovault','vault.json');
  const global=Buffer.from(JSON.stringify({schemaVersion:1,updatedAt:null,body:{heightCm:142,weightKg:46},documents:[],measurements:[]}));
  await fs.writeFile(studio,global);
  assert.deepEqual(await vault.read(),fresh);
  assert.deepEqual(await vault.profile({expectedRevision:0,heightCm:null}),fresh);
  await assert.rejects(fs.lstat(path.join(a.personal,'biovault.json')),{code:'ENOENT'});
  for(const d of ['2023-02-29','2024-02-30','2026-13-07','0000-01-01','23-01-01'])await assert.rejects(vault.measurement({...sample,date:d}));
  for(const time of ['24:00','7:30','00:60','10:00\n'])await assert.rejects(vault.measurement({...sample,time}));
  for(const kg of [0,-1,1001,'2',Infinity,null])await assert.rejects(vault.measurement({...sample,kg}));
  for(const extra of [{source:'apple_health'},{path:studio},{documents:[]},{id:randomUUID()}])await assert.rejects(vault.measurement({...sample,...extra}));
  await assert.rejects(vault.profile({heightCm:180,weightKg:50,expectedRevision:0}));
  const result=await Promise.allSettled([vault.measurement(sample),vault.measurement(sample)]);
  assert.ok(result[1].status==='rejected' && result[1].reason instanceof PersonalBioVaultConflictError);
  const first=await vault.read();assert.equal(first.weightKg,75.25);assert.equal(first.measurements.length,1);
  assert.deepEqual(Object.keys(first.measurements[0]).sort(),['createdAt','date','id','kg','time'].sort());
  assert.equal((await vault.profile({heightCm:180.5,expectedRevision:1})).heightCm,180.5);
  const earlier=await vault.measurement({kg:80,date:'2023-12-29',expectedRevision:2});
  assert.equal(earlier.weightKg,75.25);
  const latest=await vault.measurement({...sample,time:'14:00',kg:78,expectedRevision:3});
  assert.equal(latest.weightKg,78);
  assert.deepEqual(await createPersonalBioVault(scope,()=>{}).read(),latest);
  assert.deepEqual(await other.read(),fresh);
  assert.deepEqual(await fs.readFile(studio),global);
});
test('service fences queued and prepublication writes, capture, and read delivery',async t=>{
  const f=await fullFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),vault=createPersonalBioVault(scope,()=>{});
  let release!:()=>void,current=true;
  const held=new Promise<void>(r=>{release=r;}),busy=serializePersonalContent(scope,()=>held);
  const stale=createPersonalBioVault(scope,()=>{if(!current)throw Error('revoked');});
  const pending=stale.measurement(sample);current=false;release();await busy;await assert.rejects(pending,/revoked/);
  let n=0;
  await assert.rejects(createPersonalBioVault(scope,()=>{if(++n===5)throw Error('revoked');}).measurement(sample),/revoked/);
  assert.deepEqual(await vault.read(),fresh);
  await withPersonalCapture(f.root,async()=>{await assert.rejects(vault.measurement(sample),/capture/);});
  await vault.measurement(sample);n=0;
  await assert.rejects(createPersonalBioVault(scope,()=>{if(++n===3)throw Error('revoked');}).read(),/revoked/);
});
test('full store, links and unexpected provenance refuse; alternative height changes remain usable at quota',async t=>{
  const f=await fullFixture(t),vault=createPersonalBioVault(await resolveContentPartition(f.ticket,f.binding),()=>{});
  await vault.measurement(sample);const file=path.join(f.personal,'biovault.json'),outside=path.join(f.top,'external');
  const store=JSON.parse(await fs.readFile(file,'utf8'));const m=store.measurements[0];
  for(const foreign of [{...m,origin:'legacy'},{...m,sourceId:'remote'},{...m,date:'2025-04-31'},{...m,kg:NaN}]){
    assert.throws(()=>parsePersonalBioVaultStore({...store,measurements:[foreign]}));
  }
  const populated={...store,revision:512,measurements:Array.from({length:512},()=>({...m,id:randomUUID()}))};
  await fs.writeFile(file,JSON.stringify(populated));
  await assert.rejects(vault.measurement({...sample,expectedRevision:512}),PersonalBioVaultCapacityError);
  const height=await vault.profile({heightCm:155,expectedRevision:512});assert.equal(height.revision,513);
  await fs.rename(file,outside);await fs.symlink(outside,file);await assert.rejects(vault.read());await fs.unlink(file);
  await fs.link(outside,file);await assert.rejects(vault.read());await fs.unlink(file);
  const hostile=path.join(f.personal,'.biovault-stage-'+randomUUID());await fs.symlink(outside,hostile);
  await assert.rejects(vault.measurement(sample));await assert.rejects(fs.lstat(file),{code:'ENOENT'});
});
test('private BioVault, Memory and Library roundtrip together; v5 reader refuses v6',async t=>{
  const f=await fullFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),vault=createPersonalBioVault(scope,()=>{});
  const env={PATH:process.env.PATH,HOME:f.top,TMPDIR:f.top};
  const old=process.env.ZEROOS_BIOVAULT_PREDECESSOR;
  const validate="const l=await import('./server/contentLayout.ts');await l.validateContentInventory(l.readContentLayout(process.argv[1],2));";
  await createPersonalMemory(scope,()=>{}).create({title:'private',body:'test',expectedRevision:0});
  await createPersonalLibrary(scope,()=>{}).upload({name:'x.txt',contentBase64:'eA=='});
  const interim=await createContentInventory(readContentLayout(f.root,2));assert.equal(interim.version,5);
  if(old){
    const inv=path.join(f.root,'CONTENT-INVENTORY.json');await fs.writeFile(inv,JSON.stringify(interim));
    await exec(process.execPath,['--import','tsx','--input-type=module','--eval',validate,f.root],{cwd:old,env});
    await fs.unlink(inv);
  }
  await vault.profile({heightCm:175,expectedRevision:0});await vault.measurement({...sample,expectedRevision:1});
  const abandoned=path.join(f.personal,'.biovault-stage-'+randomUUID());await fs.writeFile(abandoned,'incomplete',{mode:0o600});
  const staged=await captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity});
  const backup=path.join(f.top,'checkpoint'),restored=path.join(f.top,'restored');
  await exec('/bin/bash',['scripts/backup-zeroos-data.sh','--output',backup],{env:{...env,ZEROOS_DATA_ROOT:staged.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:f.root,ZEROOS_BACKUP_STAGING_ROOT:staged.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:staged.capturedAt}});
  await exec('python3',['-B','scripts/backup_inventory.py','verify',backup],{env});await exec('python3',['-B','scripts/backup_inventory.py','restore',backup,restored],{env});
  const root=path.join(restored,'ZeroOS'),part=path.join(root,path.relative(f.root,f.personal)),file=path.join(part,'biovault.json');
  for(const record of ['memory.json','biovault.json'])assert.deepEqual(await fs.readFile(path.join(part,record)),await fs.readFile(path.join(f.personal,record)));
  await assert.rejects(fs.lstat(path.join(part,path.basename(abandoned))),{code:'ENOENT'});
  const inv=path.join(root,'CONTENT-INVENTORY.json'),snapshot=JSON.parse(await fs.readFile(inv,'utf8'));
  assert.equal(snapshot.version,6);assert.deepEqual(snapshot.partitions[0].stores.slice(-2).map((s:{path:string})=>s.path),['memory.json','biovault.json']);
  const info=await validateContentInventory(readContentLayout(root,2)),receipt=path.join(restored,'RESTORE-QUALIFICATION.json');
  await exec(process.execPath,['--import','tsx','scripts/qualify-zeroos-restore.ts','--temporary-path',restored,'--root',root,'--backup-name','checkpoint','--backup-info',path.join(backup,'BACKUP-INFO.txt'),'--receipt',receipt],{env});
  assert.equal(JSON.parse(await fs.readFile(receipt,'utf8')).offlinePromotion?.content.readerFingerprint,info.readerFingerprint);
  if(old){
    await assert.rejects(exec(process.execPath,['--import','tsx','--input-type=module','--eval',validate,root],{cwd:old,env}),/inventory version/);
    await assert.rejects(exec('python3',['-B','scripts/backup_inventory.py','verify',backup],{cwd:old,env}),/Invalid content inventory/);
  }else t.diagnostic('Set ZEROOS_BIOVAULT_PREDECESSOR to check the frozen v5 reader.');
  const py="import sys;sys.path.insert(0,'scripts');from content_layout import validate_inventory;validate_inventory(sys.argv[1])";
  await fs.writeFile(inv,JSON.stringify({...snapshot,version:5}));
  await assert.rejects(validateContentInventory(readContentLayout(root,2)),/inventory version/);
  await assert.rejects(exec('python3',['-B','-c',py,root],{env}),/Unknown Personal content/);
  await fs.writeFile(inv,JSON.stringify(snapshot));
  const original=JSON.parse(await fs.readFile(file,'utf8'));
  for(const extra of [{source:'apple_health'},{kg:null},{date:'2025-02-29'}]){
    await fs.writeFile(file,JSON.stringify({...original,measurements:[{...original.measurements[0],...extra}]}));
    await assert.rejects(validateContentInventory(readContentLayout(root,2)));
    await assert.rejects(exec('python3',['-B','-c',py,root],{env}),/ValueError/);
  }
  await vault.profile({heightCm:180,expectedRevision:2});await assert.rejects(fs.lstat(abandoned),{code:'ENOENT'});
  await staged.cleanup();
});
