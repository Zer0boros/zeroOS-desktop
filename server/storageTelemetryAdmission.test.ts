/** Routine-safe: disposable temp roots, synthetic keys and in-memory signed HTTP only; no sockets, ports, models, installed apps or owner state. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {registeredAdmissionFixture} from './registeredAdmission.fixture.js';
import {durableIdentityIO,type IdentityIO} from './identity.js';
import {ordinaryOperations,OrdinaryOperations} from './ordinaryOperations.js';
import {assertSelectedContentLayout} from './contentLayout.js';
import {createStorageTelemetry} from './storageTelemetry.js';

function barrier(){
  let release!:()=>void;
  const promise=new Promise<void>(resolve=>{release=resolve;});
  return {promise,release};
}
// The shared coordinator starts OFF with background admission closed. Restore exactly that,
// so a later test in this process never inherits a closed or RUNNING singleton.
function restoreOrdinaryOff(t:test.TestContext){
  t.after(()=>{
    ordinaryOperations.close();
    ordinaryOperations.open('off');
  });
}
const empty={available:true,source:'diskutil' as const,message:null,volumes:[]};

// Runs first: it must not depend on the singleton state left by the race regression.
test('a telemetry filesystem failure still trips required finalization',async t=>{
  const top=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'zeroos-telemetry-latch-'));
  t.after(()=>fs.rm(top,{recursive:true,force:true}));
  ordinaryOperations.open('running');
  restoreOrdinaryOff(t);
  const finalization=new OrdinaryOperations();
  finalization.open('running');
  const latch=t.mock.method(ordinaryOperations,'failFinalization',(message:string)=>finalization.failFinalization(message));
  const blocked=path.join(top,'storage-blocked-by-file');
  await fs.writeFile(blocked,'fixture');
  const telemetry=createStorageTelemetry({
    platform:'darwin',stateFile:path.join(blocked,'telemetry.json'),
    resolveConfig:async()=>({dataRoot:top,layoutVersion:2}),
    volumeInventory:async()=>empty,
    run:async()=>'',
  });
  await assert.rejects(telemetry.refresh(),/Storage telemetry required persistence failed/);
  await assert.rejects(telemetry.stop(),/Storage telemetry required persistence failed/);
  assert.equal(latch.mock.callCount(),1);
  assert.equal(finalization.acquire(),null);
  assert.equal(await fs.readFile(blocked,'utf8'),'fixture');
});

test('background telemetry overlapping registered account publication leaves sign-in and guarded deletion available',async t=>{
  ordinaryOperations.open('running');
  ordinaryOperations.openBackground();
  restoreOrdinaryOff(t);
  const writing=barrier(),resumeWrite=barrier();
  const probing=barrier(),resumeProbe=barrier();
  let holdProbe=false,holdWrite=false,layoutReadRefused=false,marker='';
  const io:IdentityIO={
    ...durableIdentityIO,
    async write(directory,bytes,expected){
      // Hold Identity's checked publication with the real incomplete-layout marker present.
      if(holdWrite&&existsSync(marker)){
        holdWrite=false;
        writing.release();
        await resumeWrite.promise;
      }
      return durableIdentityIO.write(directory,bytes,expected);
    },
  };
  const f=await registeredAdmissionFixture(t,undefined,{io});
  marker=path.join(f.root,'.zeroos-layout-incomplete.json');
  const file=path.join(f.root,'storage','telemetry.json');
  const telemetry=createStorageTelemetry({
    platform:'darwin',stateFile:file,
    resolveConfig:async()=>{
      try{assertSelectedContentLayout(f.root,2);}
      catch(error){layoutReadRefused=true;throw error;}
      return {dataRoot:f.root,layoutVersion:2};
    },
    volumeInventory:async()=>{
      if(holdProbe){probing.release();await resumeProbe.promise;}
      return empty;
    },
    run:async()=>'',
  });
  t.after(()=>telemetry.close());
  assert.equal((await telemetry.refresh(true)).available,true);
  const before=await fs.readFile(file),beforeIno=(await fs.stat(file)).ino;
  holdProbe=true;
  const refreshing=telemetry.refresh(true);
  let provisioning:ReturnType<typeof f.identity.provisionRegisteredAccount>|undefined;
  try{
    await Promise.race([probing.promise,refreshing.then(()=>assert.fail('Telemetry never reached the probe.'))]);
    holdWrite=true;
    provisioning=f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Synthetic overlapping person',expectedRevision:f.identity.snapshot()!.revision});
    await Promise.race([writing.promise,provisioning.then(()=>assert.fail('Provisioning never reached publication.'))]);
    await fs.lstat(marker);
    resumeProbe.release();
    const paused=await refreshing;
    assert.equal(paused.available,false);
    assert.match(paused.message??'',/paused/);
    assert.equal(layoutReadRefused,true);
    assert.deepEqual(await fs.readFile(file),before);
    assert.equal((await fs.stat(file)).ino,beforeIno,'no replacement file was published');
    const admitted=ordinaryOperations.acquireBackground();
    assert.ok(admitted,'no required-finalization latch');
    admitted.release();
  }finally{
    resumeProbe.release();
    resumeWrite.release();
    await Promise.allSettled([refreshing,provisioning]);
  }
  const created=await provisioning!;
  await assert.rejects(fs.lstat(marker),{code:'ENOENT'});
  // Fresh signed sign-in for the new person through the actual private admission.
  const person=f.client(created.id);
  await person.enroll();
  const signedIn=await person.login();
  assert.equal(signedIn.status,200);
  // Guarded Mac Admin deletion obtains ordinary admission and confirms.
  const row=f.identity.hostUsersView(f.admin,f.binding).people.find(person=>person.id===created.id)!;
  const deletion=await f.identity.hostManage(f.admin,{action:'delete-user',targetId:row.id,
    accountRevision:row.accountRevision,remoteRevision:row.remoteRevision},f.binding);
  assert.equal(deletion.status,'confirmed');
  assert.equal(f.identity.snapshot()!.accounts.some(account=>account.id===row.id),false);
  holdProbe=false;
  const later=await telemetry.refresh(true);
  assert.equal(later.available,true);
  assert.notEqual((await fs.stat(file)).ino,beforeIno,'a later sample persists');
});

test('config faults remain visible before hydration and as unavailable status after probing',async t=>{
  const top=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'zeroos-telemetry-config-'));
  t.after(()=>fs.rm(top,{recursive:true,force:true}));
  ordinaryOperations.open('running');
  restoreOrdinaryOff(t);
  let broken=true,breakAfterProbe=false;
  const file=path.join(top,'telemetry.json');
  const telemetry=createStorageTelemetry({
    platform:'darwin',stateFile:file,
    resolveConfig:async()=>{
      if(broken)throw new Error('Synthetic configuration refusal');
      return {dataRoot:top,layoutVersion:2};
    },
    volumeInventory:async()=>{if(breakAfterProbe)broken=true;return empty;},
    run:async()=>'',
  });
  await assert.rejects(telemetry.refresh(),/Synthetic configuration refusal/);
  await assert.rejects(fs.lstat(file),{code:'ENOENT'});
  broken=false;
  assert.equal((await telemetry.refresh()).available,true);
  const before=await fs.readFile(file),beforeIno=(await fs.stat(file)).ino;
  breakAfterProbe=true;
  const paused=await telemetry.refresh();
  assert.equal(paused.available,false);
  assert.match(paused.message??'',/paused until the data root can be verified/);
  assert.deepEqual(await fs.readFile(file),before);
  assert.equal((await fs.stat(file)).ino,beforeIno);
  await telemetry.stop(); // No required-write latch for a pre-I/O configuration refusal.
  broken=false;breakAfterProbe=false;
  assert.equal((await telemetry.refresh()).available,true);
  await telemetry.stop();
});

test('hidden-account sweep marker also pauses a probed telemetry sample without a latch',async t=>{
  const {privateListenerFixture,cancelFixturePerson}=await import('./privateListener.fixture.js');
  const writing=barrier(),resumeWrite=barrier(),probing=barrier(),resumeProbe=barrier();
  let holdWrite=false,holdProbe=false,marker='';
  const f=await privateListenerFixture(t,{io:{...durableIdentityIO,async write(d,b,e){
    if(holdWrite&&existsSync(marker)){holdWrite=false;writing.release();await resumeWrite.promise;}
    return durableIdentityIO.write(d,b,e);
  }}});
  ordinaryOperations.openBackground();restoreOrdinaryOff(t);
  const person=await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Synthetic sweep person',expectedRevision:f.identity.snapshot()!.revision});
  await cancelFixturePerson(f,person.id);
  marker=path.join(f.root,'.zeroos-layout-incomplete.json');
  const file=path.join(f.root,'storage','telemetry.json');
  const telemetry=createStorageTelemetry({platform:'darwin',stateFile:file,
    resolveConfig:async()=>{assertSelectedContentLayout(f.root,2);return {dataRoot:f.root,layoutVersion:2};},
    volumeInventory:async()=>{if(holdProbe){probing.release();await resumeProbe.promise;}return empty;},run:async()=>''});
  assert.equal((await telemetry.refresh(true)).available,true);
  const before=await fs.readFile(file);
  holdProbe=true;const refreshing=telemetry.refresh(true);
  let sweeping:Promise<number>|undefined;
  try{
    await probing.promise;holdWrite=true;sweeping=f.identity.sweepHiddenAccounts();
    await Promise.race([writing.promise,sweeping.then(()=>assert.fail('Sweep never reached publication.'))]);
    await fs.lstat(marker);resumeProbe.release();
    assert.equal((await refreshing).available,false);
    assert.deepEqual(await fs.readFile(file),before);
  }finally{resumeProbe.release();resumeWrite.release();await Promise.allSettled([refreshing,sweeping]);}
  assert.equal(await sweeping,1);
  await assert.rejects(fs.lstat(marker),{code:'ENOENT'});
  holdProbe=false;assert.equal((await telemetry.refresh(true)).available,true);
  await telemetry.stop();
});

test('a refused first telemetry sample keeps a periodic retry and later persists',async t=>{
  const top=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'zeroos-telemetry-start-'));
  t.after(()=>fs.rm(top,{recursive:true,force:true}));
  ordinaryOperations.openBackground();restoreOrdinaryOff(t);
  let refused=true,probes=0;
  const file=path.join(top,'telemetry.json');
  const telemetry=createStorageTelemetry({platform:'darwin',stateFile:file,sampleIntervalMs:10,
    resolveConfig:async()=>{if(refused)throw Error('Synthetic fenced config');return {dataRoot:top,layoutVersion:2};},
    volumeInventory:async()=>{probes++;return empty;},run:async()=>''});
  t.after(()=>telemetry.close());
  await assert.rejects(telemetry.start(),/Synthetic fenced config/);
  assert.equal(probes,0);refused=false;
  for(let i=0;i<200&&!existsSync(file);i++)await new Promise(r=>setTimeout(r,10));
  await telemetry.stop();
  assert.ok(probes>=1,'the retained timer sampled again');assert.ok(existsSync(file),'and persisted');
});

test('telemetry follows the verified data-root move rather than its hydrated path',async t=>{
  const top=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'zeroos-telemetry-move-'));
  t.after(()=>fs.rm(top,{recursive:true,force:true}));ordinaryOperations.openBackground();restoreOrdinaryOff(t);
  let root=path.join(top,'old');
  await fs.mkdir(path.join(top,'old'));await fs.mkdir(path.join(top,'new'));
  const telemetry=createStorageTelemetry({platform:'darwin',resolveConfig:async()=>({dataRoot:root,layoutVersion:2}),volumeInventory:async()=>empty,run:async()=>''});
  const first=await telemetry.refresh(true);assert.equal(first.available,true,String(first.message));
  const old=path.join(root,'storage','telemetry.json'),before=await fs.stat(old),bytes=await fs.readFile(old);
  root=path.join(top,'new');
  const status=await telemetry.refresh(true);
  assert.equal(status.available,true);assert.equal(status.stateFile,path.join(root,'storage','telemetry.json'));
  assert.ok(await fs.stat(status.stateFile!));
  assert.deepEqual(await fs.readFile(old),bytes);assert.equal((await fs.stat(old)).ino,before.ino);
  await telemetry.stop();
});
