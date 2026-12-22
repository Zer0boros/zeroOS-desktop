import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {fullFixture} from './contentLayout.fixture.js';
import {resolveContentPartition} from './contentPartition.js';
import {createPersonalBioVault} from './personalBioVault.js';
import {createPersonalMemory} from './personalMemory.js';
import {createPersonalLibrary} from './personalLibrary.js';
import {createPersonalImagine} from './personalImagine.js';
import {captureDataRoot} from './backupCapture.js';
import {createContentInventory,validateContentInventory,readContentLayout} from './contentLayout.js';
const exec=promisify(execFile);
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');

test('all four private stores survive a real package and temporary restore, including a gallery beyond historic 8 MiB',async t=>{
  const f=await fullFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),noop=()=>{};
  await createPersonalLibrary(scope,noop).upload({name:'synthetic.txt',contentBase64:'eA=='});
  await createPersonalMemory(scope,noop).create({title:'fixture',body:'fixture',expectedRevision:0});
  await createPersonalBioVault(scope,noop).measurement({kg:72,date:'2024-02-29',expectedRevision:0});
  const env={PATH:process.env.PATH,HOME:f.top,TMPDIR:f.top};
  const validate="const l=await import('./server/contentLayout.ts');await l.validateContentInventory(l.readContentLayout(process.argv[1],2));";
  const frozen=process.env.ZEROOS_IMAGINE_PREDECESSOR,liveInventory=path.join(f.root,'CONTENT-INVENTORY.json');
  const prior=await createContentInventory(readContentLayout(f.root,2));assert.equal(prior.version,6);
  if(frozen){
    await fs.writeFile(liveInventory,JSON.stringify(prior));
    await exec(process.execPath,['--import','tsx','--input-type=module','--eval',validate,f.root],{cwd:frozen,env});
    await fs.unlink(liveInventory);
  }
  const gallery=createPersonalImagine(scope,noop,{ready:()=>true,generate:async()=>randomBytes(512*512*3)});
  await gallery.generate({prompt:'synthetic texture',requestId:randomUUID()},new AbortController().signal);
  const file=path.join(f.personal,'imagine.json'),single=JSON.parse(await fs.readFile(file,'utf8'));
  const images=Array.from({length:9},()=>({...single.images[0],id:randomUUID(),requestId:randomUUID()}));
  const canonical=Buffer.from(JSON.stringify({...single,revision:images.length,images}));
  assert.ok(canonical.length>8*1024*1024);
  await fs.writeFile(file,canonical);
  const abandoned=path.join(f.personal,'.imagine-stage-'+randomUUID());await fs.writeFile(abandoned,Buffer.alloc(2*1024*1024),{mode:0o600});
  const staged=await captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity});
  const backup=path.join(f.top,'checkpoint'),restored=path.join(f.top,'restored');
  await exec('/bin/bash',['scripts/backup-zeroos-data.sh','--output',backup],{env:{...env,ZEROOS_DATA_ROOT:staged.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:f.root,ZEROOS_BACKUP_STAGING_ROOT:staged.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:staged.capturedAt}});
  await exec('python3',['-B','scripts/backup_inventory.py','verify',backup],{env});
  await exec('python3',['-B','scripts/backup_inventory.py','restore',backup,restored],{env});
  const root=path.join(restored,'ZeroOS'),relative=path.relative(f.root,f.personal),part=path.join(root,relative),inv=path.join(root,'CONTENT-INVENTORY.json');
  const snapshot=JSON.parse(await fs.readFile(inv,'utf8'));
  assert.equal(snapshot.version,7);assert.deepEqual(snapshot.partitions[0].stores.at(-1),{path:'imagine.json',state:'present',sha256:hash(canonical),schemaVersion:1,revision:images.length});
  for(const basename of ['biovault.json','memory.json','imagine.json'])assert.equal(hash(await fs.readFile(path.join(part,basename))),hash(await fs.readFile(path.join(f.personal,basename))));
  await assert.rejects(fs.lstat(path.join(part,path.basename(abandoned))),{code:'ENOENT'});
  const info=await validateContentInventory(readContentLayout(root,2)),receipt=path.join(restored,'RESTORE-QUALIFICATION.json');
  await exec(process.execPath,['--import','tsx','scripts/qualify-zeroos-restore.ts','--temporary-path',restored,'--root',root,'--backup-name','checkpoint','--backup-info',path.join(backup,'BACKUP-INFO.txt'),'--receipt',receipt],{env});
  assert.equal(JSON.parse(await fs.readFile(receipt,'utf8')).offlinePromotion?.content.readerFingerprint,info.readerFingerprint);
  if(frozen){
    await assert.rejects(exec(process.execPath,['--import','tsx','--input-type=module','--eval',validate,root],{cwd:frozen,env}),/inventory version/);
    await assert.rejects(exec('python3',['-B','scripts/backup_inventory.py','verify',backup],{cwd:frozen,env}),/Invalid content inventory/);
  }else t.diagnostic('Set ZEROOS_IMAGINE_PREDECESSOR to check the frozen v6 reader.');
  await fs.writeFile(inv,JSON.stringify({...snapshot,version:6}));
  await assert.rejects(validateContentInventory(readContentLayout(root,2)),/inventory version/);
  const py="import sys;sys.path.insert(0,'scripts');from content_layout import validate_inventory;validate_inventory(sys.argv[1])";
  await assert.rejects(exec('python3',['-B','-c',py,root],{env}),/Unknown Personal content/);
  await fs.writeFile(inv,JSON.stringify(snapshot));
  const corrupt=Buffer.from(single.images[0].contentBase64,'base64');corrupt[0]=0;
  await fs.writeFile(path.join(part,'imagine.json'),JSON.stringify({...single,images:[{...single.images[0],contentBase64:corrupt.toString('base64')}]}));
  await assert.rejects(validateContentInventory(readContentLayout(root,2)));
  await assert.rejects(exec('python3',['-B','-c',py,root],{env}),/ValueError/);
  await staged.cleanup();
});

test('Image allowance cannot loosen the smaller Memory and BioVault file/stage limits',async t=>{
  const f=await fullFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);
  const stage=path.join(f.personal,'.memory-stage-'+randomUUID()),bytes=Buffer.alloc(1024*1024+1);
  await fs.writeFile(stage,bytes,{mode:0o600});
  await assert.rejects(createPersonalMemory(scope,()=>{}).create({title:'x',body:'y',expectedRevision:0}));
  await assert.rejects(captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity}));
  await fs.unlink(stage);
  await fs.writeFile(path.join(f.personal,'biovault.json'),bytes);
  await assert.rejects(createPersonalBioVault(scope,()=>{}).read());
});
