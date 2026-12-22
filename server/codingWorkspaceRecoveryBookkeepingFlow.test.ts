import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const exec=promisify(execFile);
const loader=process.execArgv[process.execArgv.indexOf('--import')+1],file=new URL('./codingWorkspaceRecoveryFlow.worker.ts',import.meta.url).pathname;
const args=['--experimental-test-module-mocks','--import',loader,file];
async function worker(mode:string,env:NodeJS.ProcessEnv) {
 const child=spawn(process.execPath,[...args,mode],{detached:true,stdio:['ignore','pipe','pipe'],env});let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);let forced=false;
 createInterface({input:child.stdout}).on('line',line=>{if(line.startsWith('{"kind":"R17_RETIREMENT_REFUSED"')){const record=JSON.parse(line);assert.equal(record.publisher.pid,child.pid);assert.equal(record.publisher.pgid,child.pid);forced=true;process.kill(-child.pid!,'SIGKILL');}});child.stderr.on('data',b=>stderr+=b);
 const timer=setTimeout(()=>child.kill('SIGKILL'),60000);
 const code=await new Promise<number|null>(r=>child.once('close',r));clearTimeout(timer);
 if(forced)assert.equal(child.signalCode,'SIGKILL');else assert.equal(code,0,stdout+'\n'+stderr);console.log(stdout);return stdout;
}
for(const mode of ['both-completed','completed-isolated','resolve','coding-completed','isolate','syncfail','beforepub','receipt-tampered','receipt-missing','unsettled-completed'])test(`actual authenticated ${mode}, retired sole-owner handoff, preserved history and permitted fresh work`,async()=>{
 const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'r17-flow-')));
 // The same native flock domain remains held through death, wait and fresh API.
 const lock=spawn('/usr/bin/python3',['-c','import fcntl,sys; f=open(sys.argv[1],"a"); fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB); print("LOCKED",flush=True); sys.stdin.read()',path.join(dir,'launcher.lock')],{stdio:['pipe','pipe','pipe']});
 const lockClosed=new Promise<void>(r=>lock.once('close',()=>r()));await new Promise<void>(r=>lock.stdout.once('data',()=>r()));
 await assert.rejects(exec('/usr/bin/python3',['-c','import fcntl,sys; f=open(sys.argv[1],"a"); fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)',path.join(dir,'launcher.lock')]));
 const frontier=mode==='completed-isolated'?'both-completed':['receipt-tampered','receipt-missing','unsettled-completed'].includes(mode)?'both-completed':['postpublish','coding-completed','both-completed','preauth-loss','revoked'].includes(mode)?mode:['isolate','off-syncfail'].includes(mode)?'unavailable':'allocation';
 const child=spawn(process.execPath,[...args,frontier],{detached:true,stdio:['ignore','pipe','pipe'],env:{...process.env,...(frontier==='both-completed'?{ZEROOS_R19_RELEASE_FAIL:'1'}:{})}});let stderr='';child.stderr.on('data',b=>stderr+=b);const closed=new Promise<void>(r=>child.once('close',()=>r()));
 try {
  const evidence=await new Promise<Record<string,any>>((r,j)=>{const timer=setTimeout(()=>j(new Error('frontier '+stderr)),20000);createInterface({input:child.stdout}).on('line',l=>{if(l.startsWith('{"kind":"R17_FRONTIER"')){clearTimeout(timer);r(JSON.parse(l));}else if(l.startsWith('{'))console.log(l);});child.once('exit',()=>{clearTimeout(timer);j(new Error('premature '+stderr));});});evidence.frontier=frontier;
  const slot=evidence.store.recoverySlots[0];assert.equal(slot.producer.pid,child.pid);assert.equal(slot.producer.pgid,child.pid);
  const incident=path.join(dir,'incident.json');await fs.writeFile(incident,JSON.stringify(evidence));
  const env={...process.env,ZEROOS_R17_SYNTHETIC_HOME:evidence.home,ZEROOS_R17_INCIDENT:incident,ZEROOS_R19_PROOF:mode==='both-completed'?'completion':mode==='resolve'?'capacity':'all'};
  if(mode==='resolve')await worker('live',env);
  const before=JSON.parse((await exec(slot.observer.path,['observe-complete',String(child.pid),String(child.pid)])).stdout);assert.ok(before.members.some((p:{pid:number,sec:number,usec:number})=>p.pid===child.pid&&p.sec===slot.producer.sec&&p.usec===slot.producer.usec));console.log(JSON.stringify({kind:'R17_OWNED_GROUP',producer:slot.producer,members:before.members,api:evidence.api,frontier}));
  if(mode==='preauth-loss') {
   const w=evidence.store.writes[0];assert.equal(w.state,'intended');assert.equal(w.helper,null);assert.equal(w.notStarted,undefined);assert.equal(slot.claims.length,1);
   for(let i=0;i<100;i++){if(await fs.stat(w.handoff).then(()=>true,()=>false))break;await new Promise(r=>setTimeout(r,10));}
   assert.equal(await fs.readFile(w.handoff,'utf8'),'prepared but unpublished');await assert.rejects(fs.stat(path.join(w.root.path,w.relative)));console.log(JSON.stringify({kind:'R17_PREAUTH_PREPARATION',handoff:w.handoff,target:'absent',recordedHelper:null,historyState:w.state}));
  }
  process.kill(-child.pid!,'SIGKILL');await closed;if(mode==='completed-isolated')await fs.rename(evidence.folder,evidence.folder+'-unavailable');const gone=JSON.parse((await exec(slot.observer.path,['observe-complete',String(child.pid),String(child.pid)])).stdout);assert.deepEqual(gone.members.filter((p:{status:number})=>p.status!==5),[]);
  await assert.rejects(fetch(evidence.api+'/coding/recovery/check',{method:'POST',body:'{}'}));
  if(mode==='off-syncfail'){const isolated=await worker('isolate',env);assert.match(isolated,/R17_FLOW/);}
  if(mode==='syncfail'||mode==='beforepub'||mode==='off-syncfail') {const failure=await worker(mode,env);assert.match(failure,/R17_PUBLICATION_FAILURE/);evidence.failureMode=mode;await fs.writeFile(incident,JSON.stringify(evidence));}
  const reopened=await worker(mode==='completed-isolated'?'isolate':['receipt-tampered','receipt-missing','unsettled-completed'].includes(mode)?mode:mode==='off-syncfail'?'off-retry':mode==='syncfail'||mode==='beforepub'?'retry':['postpublish','coding-completed','both-completed','preauth-loss','revoked'].includes(mode)?'resolve':mode,env);if(mode==='receipt-tampered'||mode==='unsettled-completed'){assert.match(reopened,/R19_TAMPERED_RECEIPT_INTERRUPTION/);return;}if(mode==='receipt-missing'){assert.match(reopened,/R19_RECEIPT_REFUSAL/);return;}assert.match(reopened,/R17_FLOW/);
  const row=JSON.parse(reopened.split('\n').find(l=>l.startsWith('{"kind":"R17_FLOW"'))!);assert.notEqual(row.credentialSha,evidence.credentialSha);assert.equal(row.decisions[0].publisher.pgid,row.decisions[0].publisher.pid);
  if(mode==='both-completed'){evidence.capture=row.capture;await fs.writeFile(incident,JSON.stringify(evidence));const parent=process.env.ZEROOS_R19_PARENT_EXPORT;assert.ok(parent);assert.match(parent,/^\/private\/tmp\/zer0-run1[67]\./);const reader=await exec(process.execPath,['--import',loader,new URL('./codingWorkspaceRecoveryBookkeepingReader.worker.ts',import.meta.url).pathname,parent,path.join(evidence.root,'coding/store.json')],{env});assert.match(reader.stdout,/R19_OLD_READER_REFUSAL/);console.log(reader.stdout);const reopened=await worker('completed-reopen',env);assert.match(reopened,/R19_COMPLETED_REOPEN/);}
  if(mode==='isolate'||mode==='completed-isolated'){evidence.capture=row.capture;await fs.writeFile(incident,JSON.stringify(evidence));await worker('later',env);}
 }finally{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await closed;}lock.stdin.end();await lockClosed;}
});
