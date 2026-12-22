/** SSE #7 remainder: a failed rename removes the writer's own temporary in telemetry, the session marker and Backup
 *  status. Routine-safe: private temporary HOME and roots, synthetic scripts; no sockets, providers or live data. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
// This file writes ~/.zeroos (session marker); take a private HOME before any module resolves it.
assert.notEqual(path.resolve(os.homedir()),path.resolve(os.userInfo().homedir),'run with a temporary HOME');
const privateHome=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-private-home-')));process.env.HOME=privateHome;
test.after(()=>fs.rm(privateHome,{recursive:true,force:true}));
const {ordinaryOperations}=await import('./ordinaryOperations.js');
const {createStorageTelemetry}=await import('./storageTelemetry.js');
const {markSessionRunning}=await import('./stateIntegrity.js');
const {createBackupService}=await import('./backup.js');

const temps=async(dir:string)=>(await fs.readdir(dir)).filter(n=>n.includes('.tmp-'));
function failRename(t:test.TestContext,target:string){
  const real=fs.rename.bind(fs);
  t.mock.method(fs,'rename',async(a:string,b:string)=>{if(path.resolve(String(b))===path.resolve(target))throw Object.assign(Error('Synthetic EIO'),{code:'EIO'});return real(a,b);});
}
async function scratch(t:test.TestContext,name:string){const d=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),name));t.after(()=>fs.rm(d,{recursive:true,force:true}));return d;}
function restoreOff(t:test.TestContext){t.after(()=>{ordinaryOperations.close();ordinaryOperations.open('off');});}

test('telemetry: failed rename leaves no temporary and still fails required persistence',async t=>{
  const root=await scratch(t,'zeroos-telemetry-tmp-'),file=path.join(root,'storage','telemetry.json');
  ordinaryOperations.openBackground();restoreOff(t);t.mock.method(ordinaryOperations,'failFinalization',()=>undefined);
  const telemetry=createStorageTelemetry({platform:'darwin',stateFile:file,resolveConfig:async()=>({dataRoot:root,layoutVersion:1}),volumeInventory:async()=>({available:true,source:'diskutil' as const,message:null,volumes:[]}),run:async()=>''});
  failRename(t,file);
  await assert.rejects(telemetry.refresh(true),/required persistence failed/);
  assert.deepEqual(await temps(path.dirname(file)),[]);
  telemetry.close();
});
test('session marker: failed rename leaves no temporary',async t=>{
  const dir=path.join(privateHome,'.zeroos');await fs.mkdir(dir,{recursive:true,mode:0o700});
  failRename(t,path.join(dir,'last-session.json'));
  await assert.rejects(markSessionRunning('Synthetic failed promotion.'),/Synthetic EIO/);
  assert.deepEqual(await temps(dir),[]);
});
test('backup status: failed rename leaves no temporary and still latches',async t=>{
  const root=await scratch(t,'zeroos-backup-tmp-');const scripts=['backup','verify','restore'].map(n=>path.join(root,`${n}.sh`));for(const s of scripts)await fs.writeFile(s,'#!/bin/bash\n');
  const stateFile=path.join(root,'state','backup-status.json');await fs.mkdir(path.dirname(stateFile));await fs.writeFile(stateFile,JSON.stringify({state:'running'}));
  ordinaryOperations.open('running');restoreOff(t);const latch=t.mock.method(ordinaryOperations,'failFinalization',()=>undefined);
  const service=createBackupService({homeDir:root,repoRoot:root,stateFile,backupScript:scripts[0],verifyScript:scripts[1],restoreScript:scripts[2],
    flushPersistentWrites:async()=>undefined,resolveConfig:async()=>({dataRoot:path.join(root,'data'),layoutVersion:1}),runner:async()=>({exitCode:0,stdout:'',stderr:''})});
  failRename(t,stateFile);
  await assert.rejects(service.status());
  assert.deepEqual(await temps(path.dirname(stateFile)),[]);assert.equal(latch.mock.callCount(),1,'a genuine failure still latches');
});
