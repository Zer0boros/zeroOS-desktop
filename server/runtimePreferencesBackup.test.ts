// 69191: Runtime settings (runtime-preferences.json) travel with a configuration Backup, next to config.json,
// through the real Backup owner, packaging script, Python restore and TS qualification. A restored file is read
// through the same runtimePreferences.ts normalization (adaptive/manual mapping; a saved parallelReplies key is ignored).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fullFixture} from './contentLayout.fixture.js';
import {createBackupService} from './backup.js';
import {OrdinaryOperations} from './ordinaryOperations.js';
import {createRuntimePreferences} from './runtimePreferences.js';
import {captureBackupRuntimePreferences} from './backupConfiguration.js';

const execute=promisify(execFile),repo=process.cwd(),GIB=1024**3,MEMORY=24;
const python=(args:string[])=>execute('/usr/bin/python3',['-B',...args],{cwd:repo,env:process.env,timeout:15000,maxBuffer:2*1024*1024});
const owner=()=>{};
const store=(directory:string)=>createRuntimePreferences({directory:()=>directory,totalMemory:()=>MEMORY*GIB});

async function backupAndRestore(t:test.TestContext,prepare:(settings:string)=>Promise<void>){
 const f=await fullFixture(t);
 const settings=path.join(f.top,'.zeroos');
 await fs.mkdir(path.join(f.top,'Desktop'));await fs.mkdir(settings,{mode:0o700});
 const config=JSON.stringify({dataRoot:f.root,layoutVersion:2})+'\n';await fs.writeFile(path.join(settings,'config.json'),config,{mode:0o600});
 await prepare(settings);
 const operations=new OrdinaryOperations();operations.open('running');
 const env={...process.env,HOME:f.top,TMPDIR:f.top,PATH:path.dirname(process.execPath)+':'+process.env.PATH};
 const service=createBackupService({homeDir:f.top,repoRoot:repo,stateFile:path.join(f.top,'status.json'),identity:f.runtime,operationCoordinator:operations,
  resolveConfig:async()=>({dataRoot:f.root,layoutVersion:2}),flushPersistentWrites:async()=>{},audit:{append:async()=>{}},
  runner:async(command,args,options)=>{try{return {exitCode:0,...await execute(command,args,{cwd:options.cwd,env:{...options.env,...env},timeout:20000,maxBuffer:2*1024*1024})};}catch(e:any){return {exitCode:Number(e.code)||1,stdout:e.stdout??'',stderr:e.stderr??String(e)};}}
 });
 assert.equal((await service.start({includeConfiguration:true})).accepted,true);await service.waitForCurrentRun();
 const status=service.peek();assert.equal(status.state,'succeeded',status.error??undefined);assert.equal(status.verification,'passed');
 const backup=path.join(f.top,'Desktop',status.backupName!),restored=path.join(f.top,'restored');
 await python([path.join(repo,'scripts/backup_inventory.py'),'restore',backup,restored]);
 const qualification=await execute(process.execPath,['--import',path.join(repo,'node_modules/tsx/dist/loader.mjs'),path.join(repo,'scripts/qualify-zeroos-restore.ts'),'--temporary-path',restored,'--root',path.join(restored,'ZeroOS'),'--backup-name',status.backupName!,'--backup-info',path.join(backup,'BACKUP-INFO.txt'),'--receipt',path.join(restored,'RESTORE-QUALIFICATION.json')],{cwd:repo,env,timeout:20000,maxBuffer:2*1024*1024});
 assert.match(qualification.stdout,/qualification_overall=(PASS|DEGRADED)/);
 assert.equal(await fs.readFile(path.join(restored,'.zeroos/config.json'),'utf8'),config);
 const finish=async()=>{f.ticket.release();await f.runtime.close({timeoutMs:2000});};
 return {settings,backup,restored,finish};
}

test('Backup: runtime-preferences.json is in a configuration Backup and a restore keeps Manual values exactly; a saved parallelReplies key stays ignored',async t=>{
 let saved='';
 const run=await backupAndRestore(t,async settings=>{
  const live=store(settings);
  await live.update({ram:{adaptive:false}},owner);
  await live.update({ram:{thresholds:{emergencyReserveGb:5,sustainedSwapThresholdGb:0}}},owner);
  await live.update({imageIdleUnloadEnabled:false},owner);
  const file=path.join(settings,'runtime-preferences.json');
  // A file written by an a12937f/161fbae build still carries the removed parallel-replies mode.
  saved=JSON.stringify({...JSON.parse(await fs.readFile(file,'utf8')),parallelReplies:'serial'});
  await fs.writeFile(file,saved,{mode:0o600});
 });
 try{
  assert.deepEqual((await fs.readdir(path.join(run.backup,'.zeroos'))).sort(),['config.json','runtime-preferences.json']);
  assert.equal(await fs.readFile(path.join(run.backup,'.zeroos/runtime-preferences.json'),'utf8'),saved);
  assert.match(await fs.readFile(path.join(run.backup,'MANIFEST.sha256'),'utf8'),/ {2}\.zeroos\/runtime-preferences\.json\n/);
  assert.equal(await fs.readFile(path.join(run.restored,'.zeroos/runtime-preferences.json'),'utf8'),saved);
  const before=await store(run.settings).get(),after=await store(path.join(run.restored,'.zeroos')).get();
  assert.deepEqual(after,before);
  assert.equal(after.ram.adaptive,false);assert.equal(after.ram.limits.emergencyReserveGb,5);assert.equal(after.ram.limits.sustainedSwapThresholdGb,0);
  assert.equal(after.imageIdleUnloadEnabled,false);
  assert.equal(Object.hasOwn(after,'parallelReplies'),false);
 }finally{await run.finish();}
});

test('Backup: an Adaptive (ON) setting round-trips as Adaptive with the default limits',async t=>{
 const run=await backupAndRestore(t,async settings=>{const live=store(settings);await live.update({ram:{adaptive:false}},owner);await live.update({ram:{adaptive:true}},owner);});
 try{
  const after=await store(path.join(run.restored,'.zeroos')).get();
  assert.equal(after.ram.adaptive,true);assert.deepEqual(after.ram.limits,after.ram.defaults);
  assert.deepEqual(after,await store(run.settings).get());
 }finally{await run.finish();}
});

test('Backup: with no saved Runtime settings (and in older Backups) only config.json is captured and a restore reads the defaults',async t=>{
 const run=await backupAndRestore(t,async()=>{});
 try{
  assert.deepEqual(await fs.readdir(path.join(run.backup,'.zeroos')),['config.json']);
  assert.deepEqual(await fs.readdir(path.join(run.restored,'.zeroos')),['config.json']);
  const after=await store(path.join(run.restored,'.zeroos')).get();
  assert.equal(after.ram.adaptive,true);assert.deepEqual(after.ram.limits,after.ram.defaults);assert.equal(after.imageIdleUnloadEnabled,true);
 }finally{await run.finish();}
});

test('Backup: unsafe Runtime settings custody is refused before packaging',async t=>{
 const f=await fullFixture(t);
 try{
  const settings=path.join(f.top,'.zeroos-unsafe');await fs.mkdir(settings,{mode:0o700});const file=path.join(settings,'runtime-preferences.json');
  assert.equal(await captureBackupRuntimePreferences(file),undefined);
  await fs.writeFile(file,' '.repeat(4097),{mode:0o600});await assert.rejects(captureBackupRuntimePreferences(file),/runtime settings capture refused/);
  await fs.writeFile(file,'{}',{mode:0o600});await fs.link(file,file+'.link');await assert.rejects(captureBackupRuntimePreferences(file),/runtime settings capture refused/);
  await fs.unlink(file+'.link');await fs.rename(file,file+'.target');await fs.symlink(file+'.target',file);await assert.rejects(captureBackupRuntimePreferences(file),/runtime settings capture refused/);
 }finally{f.ticket.release();await f.runtime.close({timeoutMs:2000});}
});
