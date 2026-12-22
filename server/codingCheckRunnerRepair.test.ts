import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { runCodingCheck, sealCodingCheckJob, type ProcessIdentity } from './codingCheckRunner.ts';

const exec=promisify(execFile), here=path.dirname(fileURLToPath(import.meta.url));
const evidence=process.env.ZEROOS_CHECK_TEST_EVIDENCE;
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const native={skip:process.platform!=='darwin',concurrency:false,timeout:180_000};
async function save(name:string,data:unknown) {
  if(evidence){await fs.mkdir(evidence,{recursive:true});await fs.writeFile(path.join(evidence,name),JSON.stringify(data,null,2)+'\n');}
}
// Deterministic mocked-I/O evidence: execute the actual nested sampler body,
// stripped of types only. No alternate implementation or production test hook.
async function sample(port:unknown) {
  const source=await fs.readFile(path.join(here,'codingCheckWatchdog.ts'),'utf8');
  const start=source.indexOf('  async function generated() {');
  const end=source.indexOf('  let emptySamples=',start);
  assert.ok(start>=0&&end>start,'sampler source boundary');
  const body=stripTypeScriptTypes(source.slice(start,end));
  return new Function('fs','job','path',`return (async()=>{${body};return generated();})()`)(port,{scratch:'/scratch',output:'/output'},path);
}
const error=(code:string)=>Object.assign(new Error(code),{code});
const file={isDirectory:()=>false,isSymbolicLink:()=>false,isFile:()=>true,size:11};
const dir={isDirectory:()=>true,isSymbolicLink:()=>false,isFile:()=>false,size:0};
test('R3-01 deterministic vanished entries and discovered directories are tolerated',async()=>{
  for(const kind of ['lstat-ENOENT','readdir-ENOENT','readdir-ENOTDIR']) {
    const bytes=await sample({
      readdir:async(p:string)=>{if(p==='/scratch')return ['entry','kept'];if(p==='/output')return [];throw error(kind.split('-')[1]);},
      lstat:async(p:string)=>{if(p.endsWith('/kept'))return file;if(kind==='lstat-ENOENT')throw error('ENOENT');return dir;},
    });assert.equal(bytes,11,kind);
  }
});
test('R3-01 deterministic root loss, other errors and inventory bounds remain failures; links are skipped',async()=>{
  for(const root of ['/scratch','/output']) for(const code of ['ENOENT','ENOTDIR','EACCES','EIO','ELOOP']) {
    await assert.rejects(sample({readdir:async(p:string)=>{if(p===root)throw error(code);return [];}}),{code});
  }
  for(const operation of ['lstat','readdir']) for(const code of ['EACCES','EIO','ELOOP']) {
    await assert.rejects(sample({
      readdir:async(p:string)=>{if(p==='/scratch')return ['entry'];if(p==='/output')return [];throw error(code);},
      lstat:async()=>{if(operation==='lstat')throw error(code);return dir;},
    }),{code});
  }
  await assert.rejects(sample({readdir:async(p:string)=>p==='/scratch'?Array.from({length:10001},(_,i)=>String(i)):[],lstat:async()=>file}),/Generated inventory limit/);
  assert.equal(await sample({readdir:async(p:string)=>{assert.ok(['/scratch','/output'].includes(p));return ['link'];},lstat:async()=>({...dir,isSymbolicLink:()=>true})}),0);
  await assert.rejects(sample({readdir:async()=>['entry'],lstat:async()=>{throw error('ENOTDIR');}}),{code:'ENOTDIR'});
});
test('R3-02 deterministic root-handle guard respects exit races, failed signals and escalation',async()=>{
  const source=await fs.readFile(path.join(here,'codingCheckWatchdog.ts'),'utf8');
  const start=source.indexOf('  function signalRoot('),end=source.indexOf('  const output=',start);
  assert.ok(start>=0&&end>start);
  const body=stripTypeScriptTypes(source.slice(start,end));
  const invoke=new Function('child','rootExited','result','rootAttempts','const custody=undefined;'+body+';signalRoot(15);signalRoot(9);signalRoot(9);');
  for(const state of [{rootExited:true,exitCode:null,signalCode:null},{rootExited:false,exitCode:0,signalCode:null},{rootExited:false,exitCode:null,signalCode:'SIGTERM'}]) {
    let calls=0;const result={cleanup:{rootHandleAttempts:[],rootExitObserved:false}};
    invoke({...state,kill:()=>{calls++;}},state.rootExited,result,new Set());assert.equal(calls,0);assert.deepEqual(result.cleanup.rootHandleAttempts,[]);
  }
  for(const behavior of ['accepted','closed-handle','error']) {
    const signals:string[]=[],result={cleanup:{rootHandleAttempts:[] as any[],rootExitObserved:false}};
    invoke({exitCode:null,signalCode:null,killed:true,kill:(s:string)=>{signals.push(s);if(behavior==='error')throw error('ESRCH');return behavior==='accepted';}},false,result,new Set());
    assert.deepEqual(signals,['SIGTERM','SIGKILL']);assert.equal(result.cleanup.rootExitObserved,false);
    assert.deepEqual(result.cleanup.rootHandleAttempts.map(s=>s.accepted),[behavior==='accepted',behavior==='accepted']);
    if(behavior==='error')assert.match(result.cleanup.rootHandleAttempts[0].error,/ESRCH/);
  }
});

async function fixture(code:string,wrapped=false) {
  const root=await fs.mkdtemp('/private/tmp/zeroos-run4-check-');
  const jobRoot=path.join(root,'job');await fs.mkdir(jobRoot,{mode:0o700});
  const dirs=Object.fromEntries(['candidate','dependencies','runtime','scratch','output'].map(k=>[k,path.join(jobRoot,k)]));
  for(const p of Object.values(dirs))await fs.mkdir(p,{mode:0o700});
  const control=path.join(root,'control');await fs.mkdir(control,{mode:0o700});
  await fs.writeFile(path.join(dirs.candidate,'test.mjs'),code);
  await fs.writeFile(path.join(root,'external-dependency.mjs'),'export const answer=42;\n');
  await fs.copyFile(path.join(root,'external-dependency.mjs'),path.join(dirs.dependencies,'tiny.mjs'));
  assert.ok(process.env.ZEROOS_CHECK_TEST_NODE,'Use the already inspected standalone runtime');
  const executable=path.join(dirs.runtime,'node');await fs.copyFile(process.env.ZEROOS_CHECK_TEST_NODE!,executable);await fs.chmod(executable,0o755);
  const real=path.join(root,'real-helper');
  await exec('/usr/bin/clang',['-Wall','-Wextra','-Werror','-O2',path.join(here,'native/coding-check-helper.c'),'-o',real]);
  const helper=wrapped?path.join(root,'helper'):real, ack=path.join(root,'observed.json'),fault=path.join(root,'fail-observe');
  // All paths originate in this mkdtemp root. The wrapper is trusted harness
  // instrumentation, never fixture/model policy, and delegates real signals.
  const q=(s:string)=>`'${s.replaceAll("'","'\\''")}'`;
  const wrapper=`#!/bin/sh
if [ "$1" = observe ]; then
  if [ -f ${q(fault)} ]; then exit 71; fi
  ${q(real)} "$@" > ${q(ack+'.tmp')}
  status=$?
  if [ "$status" -eq 0 ]; then
    /bin/cat ${q(ack+'.tmp')}
    /bin/mv ${q(ack+'.tmp')} ${q(ack)}
  fi
  exit "$status"
fi
exec ${q(real)} "$@"
`;
  if(wrapped)await fs.writeFile(helper,wrapper,{mode:0o700});
  const job=await sealCodingCheckJob({version:1,jobId:path.basename(root),profileId:'synthetic-node-foreground/v1',draftDigest:'b'.repeat(64),jobRoot,...dirs,control,executable,helper,argv:[path.join(dirs.candidate,'test.mjs')],limits:{wallMs:8000,graceMs:150,drainMs:700}} as any);
  let receipt:any;let known:ProcessIdentity[]=[];
  const note:any={root,job,kind:wrapped?'native helper-fault injection':'native',wrapper:wrapped?wrapper:undefined};
  async function observe(ids=known) {
    if(!ids.length)return [];
    const raw=JSON.parse((await exec(real,['observe',String(ids[0].group),...ids.map(p=>String(p.pid))],{timeout:1500})).stdout) as ProcessIdentity[];
    return [...new Map(raw.map(p=>[p.pid,p])).values()].filter(p=>p.status!==5&&ids.some(k=>k.pid===p.pid&&k.sec===p.sec&&k.usec===p.usec));
  }
  return {root,dirs,control,job,real,helper,ack,fault,note,observe,
    know:(ids:ProcessIdentity[])=>{known=ids;},
    run:async()=>{receipt=await runCodingCheck(job);known=receipt.observed;note.receipt=receipt;await save(path.basename(root)+'.json',note);return receipt;},
    cleanup:async()=>{
      const live=await observe();note.harnessCleanup=[];
      for(const p of live){await exec(real,['signal',String(p.pid),String(p.sec),String(p.usec),'9']);note.harnessCleanup.push(p);}
      let remaining=await observe();for(let i=0;remaining.length&&i<100;i++){await pause(25);remaining=await observe();}
      note.afterHarnessCleanup=remaining;await save(path.basename(root)+'.json',note);
      assert.equal(remaining.length,0,'preserve root if positively owned work remains');
      await fs.chmod(dirs.scratch,0o700).catch(()=>{});
      await fs.chmod(path.join(dirs.scratch,'unreadable'),0o700).catch(()=>{});
      await fs.rm(root,{recursive:true,force:true});
    },
  };
}
function realistic(remove:boolean) {return `import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
for(let n=0;n<40;n++)test('temporary files '+n,async()=>{for(let i=0;i<5;i++){const d=fs.mkdtempSync(path.join(os.tmpdir(),'case-'));const f=path.join(d,'file');fs.writeFileSync(f,'x'.repeat(256));assert.equal(fs.readFileSync(f,'utf8').length,256);${remove?"fs.rmSync(d,{recursive:true});":""}}await new Promise(r=>setTimeout(r,15));});`;}
test('R3-01 native realistic mkdtemp/write/read/rm passes ten repetitions and no-deletion control',native,async()=>{
  const outcomes=[];
  for(let i=0;i<11;i++) {
    const f=await fixture(realistic(i!==0));
    try {const r=await f.run();outcomes.push({iteration:i,control:i===0,status:r.status,settlement:r.settlement,stdout:r.stdout.text});}
    finally{await f.cleanup();}
  }
  await save('realistic-outcomes.json',outcomes);
  for(const r of outcomes){assert.equal(r.status,'passed',JSON.stringify(outcomes.map(({stdout:_,...r})=>r)));assert.equal(r.settlement,'confirmed_foreground');assert.match(r.stdout,/pass 40/);}
});
test('R3-01 native missing scratch/output root and unreadable descendant stay UNKNOWN',native,async()=>{
  for(const target of ['scratch','output','unreadable']) {
    const code=target==='unreadable'?"fs.mkdirSync(new URL('../scratch/unreadable',import.meta.url),{mode:0});":`fs.rmdirSync(new URL('../${target}',import.meta.url));`;
    const f=await fixture(`import fs from 'node:fs';${code}setTimeout(()=>process.exit(0),12000);`);
    try{const r=await f.run();assert.equal(r.status,'unknown',JSON.stringify(r));assert.equal(r.settlement,'unknown');}
    finally{await f.cleanup();}
  }
});
const resistant=`import fs from 'node:fs';import {spawn} from 'node:child_process';
process.on('SIGTERM',()=>{});
const code="const fs=require('node:fs');process.on('SIGTERM',()=>{});fs.writeFileSync(process.argv[1],'ready');setTimeout(()=>process.exit(0),12000)";
const c=spawn(process.execPath,['-e',code,new URL('../scratch/child-ready',import.meta.url).pathname],{stdio:'ignore'});
fs.writeFileSync(new URL('../scratch/ready',import.meta.url),JSON.stringify({root:process.pid,child:c.pid}));setTimeout(()=>process.exit(0),12000);`;
for(const mode of ['observe-fails','helper-missing'])test(`R3-02 native ${mode} preserves UNKNOWN and cleans known work safely`,native,async()=>{
  const peer=spawn(process.execPath,['-e','console.log("ready");setTimeout(()=>{},20000)'],{stdio:['ignore','pipe','ignore']});await once(peer.stdout,'data');
  const f=await fixture(resistant,true);const pending=f.run();
  try {
    const peerInfo=JSON.parse((await exec(f.real,['observe',String(peer.pid),String(peer.pid)])).stdout)[0] as ProcessIdentity;
    assert.equal(peerInfo.pid,peer.pid);
    // Native identity-mismatch control: an incorrect start time must not signal
    // this positively owned peer. No PID reuse or real user process is induced.
    await assert.rejects(exec(f.real,['signal',String(peerInfo.pid),String(peerInfo.sec+1),String(peerInfo.usec),'9']),{code:75});
    f.note.peerIdentityMismatchRefused=peerInfo;
    let ids:ProcessIdentity[]=[];
    for(let i=0;i<240;i++) {
      const ready=await fs.stat(path.join(f.dirs.scratch,'child-ready')).then(()=>true,()=>false);
      ids=await fs.readFile(f.ack,'utf8').then(s=>JSON.parse(s) as ProcessIdentity[],()=>[]);
      if(ready&&new Set(ids.map(p=>p.pid)).size>=2)break;
      await pause(25);
    }
    ids=[...new Map(ids.map(p=>[p.pid,p])).values()];assert.equal(ids.length,2,'acknowledged successful native observation must include both processes');
    f.know(ids);f.note.acknowledged=ids;
    const root=JSON.parse(await fs.readFile(path.join(f.control,'started.json'),'utf8')).pid;
    if(mode==='observe-fails')await fs.writeFile(f.fault,'injected after successful observation');
    else await fs.rename(f.helper,f.helper+'.unavailable');
    f.note.injectionAt=Date.now();const r=await pending;
    f.know(ids);const live=await f.observe();f.note.atReceipt=live;f.note.auditAtReceipt=Date.now();
    assert.equal(r.status,'unknown');assert.equal(r.settlement,'unknown');
    assert.equal(r.cleanup.monitoringLost,true);
    assert.ok(r.finishedAt-f.note.injectionAt<2000,'cleanup remains bounded by grace/drain plus a pending observation');
    assert.equal(peer.exitCode,null);assert.equal(peer.signalCode,null);
    if(mode==='observe-fails') {
      assert.equal(live.length,0,'both identities must have exited by receipt, before harness cleanup');
      for(const p of ids)for(const signal of [15,9])assert.ok(r.signals.some((s:any)=>s.pid===p.pid&&s.sec===p.sec&&s.usec===p.usec&&s.signal===signal));
      assert.equal(r.cleanup.rootExitObserved,true);assert.deepEqual(r.cleanup.rootHandleAttempts,[]);
      assert.ok(r.cleanup.helperAttempts.every((a:any)=>a.outcome==='completed'));
    } else {
      assert.ok(!live.some(p=>p.pid===root),'runner root-handle fallback must settle the root');
      assert.ok(live.some(p=>p.pid!==root),'fixture child remains for separately attributed harness cleanup');
      assert.ok(r.cleanup.rootHandleAttempts.some((s:any)=>s.signal===9&&s.accepted));
      assert.ok(r.cleanup.helperAttempts.some((a:any)=>a.outcome==='unavailable'));
      assert.equal(r.cleanup.rootExitObserved,true);
      for(const p of live)assert.ok(r.cleanup.knownUnresolved.some((k:any)=>k.pid===p.pid&&k.sec===p.sec&&k.usec===p.usec));
    }
  } finally {
    await pending;await f.cleanup();
    const closed=once(peer,'close');peer.kill('SIGKILL');await closed;
  }
});
