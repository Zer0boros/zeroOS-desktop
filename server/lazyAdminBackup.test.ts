import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fullFixture} from './contentLayout.fixture.js';
import {captureDataRoot} from './backupCapture.js';
import {readContentLayout,validateContentInventory} from './contentLayout.js';
import {qualifyRestoredRoot} from './restoreQualification.js';
import {createBackupService} from './backup.js';
import {OrdinaryOperations} from './ordinaryOperations.js';
import {createIdentityRuntime,initializeIdentityStore} from './identity.js';
const execute=promisify(execFile),repo=process.cwd();
const admin='conversations/admin.json';
const python=(args:string[],cwd=repo)=>execute('/usr/bin/python3',['-B',...args],{cwd,env:process.env,timeout:15000,maxBuffer:2*1024*1024});
const checkPython=(root:string)=>python(['-c',"import sys;sys.path.insert(0,sys.argv[1]);from content_layout import validate_inventory;validate_inventory(sys.argv[2])",path.join(repo,'scripts'),root]);
const point={backupSchemaVersion:'3',createdAt:new Date().toISOString(),includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true};

test('new inventory preserves absent Admin through capture and both owning restore readers',async t=>{
 const f=await fullFixture(t);await fs.unlink(path.join(f.root,admin));
 const before=await fs.readFile(path.join(f.root,'conversations/user.json'));
 const captured=await captureDataRoot(f.root,{captureIdentity:f.captureIdentity});t.after(captured.cleanup);
 const inventory=JSON.parse(await fs.readFile(path.join(captured.dataRoot,'CONTENT-INVENTORY.json'),'utf8'));
 assert.equal(inventory.version,3);assert.deepEqual(inventory.local.find((r:any)=>r.path===admin),{path:admin,state:'absent',reason:'absent-at-capture'});
 await validateContentInventory(readContentLayout(captured.dataRoot,2));await checkPython(captured.dataRoot);
 const qualified=await qualifyRestoredRoot({root:captured.dataRoot,temporaryPath:captured.stagingRoot,backupName:'synthetic',recoveryPoint:point});
 assert.notEqual(qualified.overall,'FAIL',JSON.stringify(qualified.services));
 await assert.rejects(fs.stat(path.join(f.root,admin)),{code:'ENOENT'});await assert.rejects(fs.stat(path.join(captured.dataRoot,admin)),{code:'ENOENT'});
 assert.deepEqual(await fs.readFile(path.join(f.root,'conversations/user.json')),before);
});

test('legacy inventory stays strict, unknown formats and post-capture file changes refuse',async t=>{
 const f=await fullFixture(t),capture=await captureDataRoot(f.root,{captureIdentity:f.captureIdentity});t.after(capture.cleanup);
 const file=path.join(capture.dataRoot,'CONTENT-INVENTORY.json'),bytes=await fs.readFile(file,'utf8'),v=JSON.parse(bytes);
 assert.equal(v.version,3);
 const validate=()=>validateContentInventory(readContentLayout(capture.dataRoot,2));
 const canonical=path.join(capture.dataRoot,admin),original=await fs.readFile(canonical);
 v.version=2;await fs.writeFile(file,JSON.stringify(v));await validate();await checkPython(capture.dataRoot);
 await fs.unlink(canonical);await assert.rejects(validate());await assert.rejects(checkPython(capture.dataRoot));
 await fs.writeFile(canonical,original);v.version=999;await fs.writeFile(file,JSON.stringify(v));await assert.rejects(validate());await assert.rejects(checkPython(capture.dataRoot));
 await fs.writeFile(file,bytes);await fs.unlink(canonical);await assert.rejects(validate());await assert.rejects(checkPython(capture.dataRoot));
});

test('an absent-at-capture row cannot conceal a later Admin file or a required-store loss',async t=>{
 const f=await fullFixture(t);await fs.unlink(path.join(f.root,admin));
 const capture=await captureDataRoot(f.root,{captureIdentity:f.captureIdentity});t.after(capture.cleanup);
 const file=path.join(capture.dataRoot,'CONTENT-INVENTORY.json'),v=JSON.parse(await fs.readFile(file,'utf8'));
 const validate=()=>validateContentInventory(readContentLayout(capture.dataRoot,2));
 const target=path.join(capture.dataRoot,admin);await fs.writeFile(target,'{}');await assert.rejects(validate());await assert.rejects(checkPython(capture.dataRoot));await fs.unlink(target);
 v.version=2;await fs.writeFile(file,JSON.stringify(v));await assert.rejects(validate());await assert.rejects(checkPython(capture.dataRoot));
 v.version=3;v.local.find((r:any)=>r.path===admin).reason='not-initialized';await fs.writeFile(file,JSON.stringify(v));await assert.rejects(validate());await assert.rejects(checkPython(capture.dataRoot));
});

test('required Memory and malformed or unsafe Admin never become an absence',async t=>{
 const f=await fullFixture(t),file=path.join(f.root,admin),original=await fs.readFile(file);
 for(const bad of ['', '{', '{"schemaVersion":1}']){
  await fs.writeFile(file,bad);
  // Capture already runs owning-parser qualification before publishing staging.
  await assert.rejects(captureDataRoot(f.root,{captureIdentity:f.captureIdentity}));
  assert.equal(await fs.readFile(file,'utf8'),bad);
 }
 await fs.unlink(file);await fs.symlink(path.join(f.root,'conversations/user.json'),file);await assert.rejects(captureDataRoot(f.root,{captureIdentity:f.captureIdentity}));
 await fs.unlink(file);await fs.writeFile(file,original);await fs.unlink(path.join(f.root,'memory/memories.json'));await assert.rejects(captureDataRoot(f.root,{captureIdentity:f.captureIdentity}));
});

test('normal Backup owner packages setup configuration and corrected Python restore preserves Admin absence',async t=>{
 const f=await fullFixture(t);await fs.unlink(path.join(f.root,admin));
 await fs.mkdir(path.join(f.top,'Desktop'));await fs.mkdir(path.join(f.top,'.zeroos'));
 const config=JSON.stringify({dataRoot:f.root,layoutVersion:2})+'\n';await fs.writeFile(path.join(f.top,'.zeroos/config.json'),config);
 const operations=new OrdinaryOperations();operations.open('running');
 const env={...process.env,HOME:f.top,TMPDIR:f.top,PATH:path.dirname(process.execPath)+':'+process.env.PATH};
 const service=createBackupService({homeDir:f.top,repoRoot:repo,stateFile:path.join(f.top,'status.json'),identity:f.runtime,operationCoordinator:operations,
  resolveConfig:async()=>({dataRoot:f.root,layoutVersion:2}),flushPersistentWrites:async()=>{},audit:{append:async()=>{}},
  runner:async(command,args,options)=>{try{return {exitCode:0,...await execute(command,args,{cwd:options.cwd,env:{...options.env,...env},timeout:20000,maxBuffer:2*1024*1024})};}catch(e:any){return {exitCode:Number(e.code)||1,stdout:e.stdout??'',stderr:e.stderr??String(e)};}}
 });
 assert.equal((await service.start({includeConfiguration:true})).accepted,true);await service.waitForCurrentRun();
 const status=service.peek();assert.equal(status.state,'succeeded',status.error??undefined);assert.equal(status.verification,'passed');
 const backup=path.join(f.top,'Desktop',status.backupName!),destination=path.join(f.top,'restored');
 await python([path.join(repo,'scripts/backup_inventory.py'),'restore',backup,destination]);
 await assert.rejects(fs.stat(path.join(destination,'ZeroOS',admin)),{code:'ENOENT'});await assert.rejects(fs.stat(path.join(f.root,admin)),{code:'ENOENT'});
 assert.equal(await fs.readFile(path.join(destination,'.zeroos/config.json'),'utf8'),config);
 const qualification=await execute(process.execPath,['--import',path.join(repo,'node_modules/tsx/dist/loader.mjs'),path.join(repo,'scripts/qualify-zeroos-restore.ts'),'--temporary-path',destination,'--root',path.join(destination,'ZeroOS'),'--backup-name',status.backupName!,'--backup-info',path.join(backup,'BACKUP-INFO.txt'),'--receipt',path.join(destination,'RESTORE-QUALIFICATION.json')],{cwd:repo,env,timeout:20000,maxBuffer:2*1024*1024});
 assert.match(qualification.stdout,/qualification_overall=(PASS|DEGRADED)/);
 const receipt=JSON.parse(await fs.readFile(path.join(destination,'RESTORE-QUALIFICATION.json'),'utf8'));
 assert.equal(receipt.offlinePromotion.contract,'zeroos-protected-checkpoint-v2');assert.equal(receipt.offlinePromotion.storeVersions[admin],undefined);
 await assert.rejects(fs.stat(path.join(destination,'ZeroOS',admin)),{code:'ENOENT'});
 const compatible=await python(['-c',"import json,sys;from pathlib import Path;sys.path.insert(0,sys.argv[1]);import content_layout as c,restore_promotion as r;p=Path(sys.argv[2]);v=json.loads((p/'RESTORE-QUALIFICATION.json').read_text());print(r.compatible_checkpoint(p/'ZeroOS',v,reader={'content':c.reader_capability(Path(sys.argv[1]).parent)},manifest_sha=v['recoveryPoint']['manifestSha256'])['contract'])",path.join(repo,'scripts'),destination]);
 assert.match(compatible.stdout,/zeroos-protected-checkpoint-v2/);
 const baseline=process.env.ZEROOS_LAZY_ADMIN_BASELINE;
 if(baseline){
  assert.ok(baseline.startsWith('/private/tmp/'));const refused=path.join(f.top,'old-refused');
  await assert.rejects(python([path.join(baseline,'scripts/backup_inventory.py'),'restore',backup,refused]));
  await assert.rejects(fs.stat(refused),{code:'ENOENT'});
  await assert.rejects(execute('/bin/bash',[path.join(baseline,'scripts/verify-zeroos-data-backup.sh'),backup],{env,timeout:15000}));
  await assert.rejects(python(['-c',"import json,sys;from pathlib import Path;sys.path.insert(0,sys.argv[1]);import content_layout as c,restore_promotion as r;p=Path(sys.argv[2]);v=json.loads((p/'RESTORE-QUALIFICATION.json').read_text());r.compatible_checkpoint(p/'ZeroOS',v,reader={'content':c.reader_capability(Path(sys.argv[3]))},manifest_sha=v['recoveryPoint']['manifestSha256'])",path.join(repo,'scripts'),destination,baseline]),(error:any)=>{assert.match(error.stderr,/not bound to the selected verified reader/);return true;});
  console.log('LAZY_ADMIN_OLD_69122_READER: script and restore refuse; destination absent');
 }
 console.log('LAZY_ADMIN_OWNER_CHAIN: Backup owner, shell, Python restore, TS qualification '+receipt.overall+', matched promotion reader; Admin absence preserved');
});

test('existing inventory2 backup remains accepted by old and corrected readers with exact present Admin bytes',async t=>{
 const f=await fullFixture(t),capture=await captureDataRoot(f.root,{captureIdentity:f.captureIdentity});t.after(capture.cleanup);
 const file=path.join(capture.dataRoot,'CONTENT-INVENTORY.json'),v=JSON.parse(await fs.readFile(file,'utf8'));v.version=2;await fs.writeFile(file,JSON.stringify(v));
 const backup=path.join(f.top,'zeroOS-data-backup-20261102-000001');
 const env={...process.env,HOME:f.top,TMPDIR:f.top,PATH:path.dirname(process.execPath)+':'+process.env.PATH,ZEROOS_DATA_ROOT:capture.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:f.root,ZEROOS_BACKUP_STAGING_ROOT:capture.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:capture.capturedAt};
 await execute('/bin/bash',[path.join(repo,'scripts/backup-zeroos-data.sh'),'--output',backup],{env,timeout:20000,maxBuffer:2*1024*1024});
 const baseline=process.env.ZEROOS_LAZY_ADMIN_BASELINE;
 if(baseline)await execute('/bin/bash',[path.join(baseline,'scripts/verify-zeroos-data-backup.sh'),backup],{env,timeout:15000,maxBuffer:2*1024*1024});
 const destination=path.join(f.top,'legacy-restored');await python([path.join(repo,'scripts/backup_inventory.py'),'restore',backup,destination]);
 const original=await fs.readFile(path.join(f.root,admin));assert.deepEqual(await fs.readFile(path.join(destination,'ZeroOS',admin)),original);
 const q=await qualifyRestoredRoot({root:path.join(destination,'ZeroOS'),temporaryPath:destination,backupName:'synthetic',recoveryPoint:point});assert.notEqual(q.overall,'FAIL',JSON.stringify(q.services));
});

test('foundation descriptor and legacy inventory1 retain their strict read compatibility',async t=>{
 const f=await fullFixture(t);f.ticket.release();await f.runtime.close({timeoutMs:2000});
 await fs.rm(path.join(f.root,'personal'),{recursive:true});await fs.mkdir(path.join(f.root,'personal'));
 await fs.rm(path.join(f.root,'identity'),{recursive:true});const store=await initializeIdentityStore(path.join(f.root,'identity'));
 await fs.writeFile(path.join(f.root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId:store.storeId,revision:1,partitions:[]}));
 const runtime=createIdentityRuntime({directory:path.join(f.root,'identity'),listenerAudience:'host-local',lifetimes:{admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}}});await runtime.open();t.after(()=>runtime.close({timeoutMs:2000}));
 const capture=await captureDataRoot(f.root,{captureIdentity:async work=>{const fence=await runtime.beginBackupCapture(f.root);try{await fence.wait(work());}finally{fence.release();}}});t.after(capture.cleanup);
 const file=path.join(capture.dataRoot,'CONTENT-INVENTORY.json'),v=JSON.parse(await fs.readFile(file,'utf8'));assert.equal(v.version,3);v.version=1;await fs.writeFile(file,JSON.stringify(v));
 await validateContentInventory(readContentLayout(capture.dataRoot,2));await checkPython(capture.dataRoot);
 const baseline=process.env.ZEROOS_LAZY_ADMIN_BASELINE;
 if(baseline)await python(['-c',"import sys;sys.path.insert(0,sys.argv[1]);from content_layout import validate_inventory;validate_inventory(sys.argv[2])",path.join(baseline,'scripts'),capture.dataRoot]);
 await fs.unlink(path.join(capture.dataRoot,admin));await assert.rejects(validateContentInventory(readContentLayout(capture.dataRoot,2)));await assert.rejects(checkPython(capture.dataRoot));
});
