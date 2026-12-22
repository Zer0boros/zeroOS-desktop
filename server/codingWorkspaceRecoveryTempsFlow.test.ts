import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { workspaceHash, workspaceRecoveryRetainedBytes } from './codingWorkspaceForms.js';
const exec=promisify(execFile),loader=process.execArgv[process.execArgv.indexOf('--import')+1];
const file=new URL('./codingWorkspaceRecoveryFlow.worker.ts',import.meta.url).pathname;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const rows=(output:string)=>output.split('\n').filter(l=>l.startsWith('{')).map(l=>JSON.parse(l));
async function retained(root:string) {
 const names=(await fs.readdir(path.join(root,'coding'))).filter(n=>n.startsWith('store.json.tmp-')).sort();
 return Promise.all(names.map(async name=>{const file=path.join(root,'coding',name),s=await fs.lstat(file),bytes=await fs.readFile(file);assert.ok(s.isFile());assert.equal(s.mode&0o777,0o600);return {name,suffix:name.slice('store.json.tmp-'.length),dev:s.dev,ino:s.ino,bytes:s.size,sha:workspaceHash(bytes)};}));
}
async function gone(observer:string,pid:number) {
 const state=JSON.parse((await exec(observer,['observe-complete',String(pid),String(pid)])).stdout);assert.deepEqual(state.members.filter((p:{status:number})=>p.status!==5),[]);
 console.log(JSON.stringify({kind:'R18_RETIRED_GROUP',pid,members:state.members}));
}
async function worker(mode:string,env:NodeJS.ProcessEnv,observer:string) {
 const child=spawn(process.execPath,['--experimental-test-module-mocks','--import',loader,file,mode],{detached:true,stdio:['ignore','pipe','pipe'],env});let stdout='',stderr='',forced=false;
 child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
 createInterface({input:child.stdout}).on('line',line=>{if(line.startsWith('{"kind":"R17_RETIREMENT_REFUSED"')){const r=JSON.parse(line);assert.equal(r.publisher.pid,child.pid);assert.equal(r.publisher.pgid,child.pid);forced=true;process.kill(-child.pid!,'SIGKILL');}});
 const timer=setTimeout(()=>child.kill('SIGKILL'),60000),code=await new Promise<number|null>(r=>child.once('close',r));clearTimeout(timer);console.log(stdout);
 await gone(observer,child.pid!);if(forced)assert.equal(child.signalCode,'SIGKILL');else assert.equal(code,0,stdout+'\n'+stderr);
 return rows(stdout);
}
function bound(decision:Record<string,any>,temps:Awaited<ReturnType<typeof retained>>) {
 const facts=decision.facts.map((r:string)=>JSON.parse(r)),actual=facts.filter((f:any[])=>f[0]==='store-temp');assert.equal(actual.length,temps.length);
 for(const t of temps)assert.deepEqual(actual.find((f:any[])=>f[1]===t.suffix),['store-temp',t.suffix,t.dev,t.ino,t.bytes,t.sha]);
 assert.equal(decision.evidenceSha,workspaceHash(JSON.stringify(decision.facts)));
 assert.equal(decision.retainedBytes,facts.reduce((n:number,f:any[])=>n+(f[0]==='store-temp'?f[4]:f[0]==='temp'?f[5]:0),0));
}
for(const scenario of ['one cleaned recovery failure','one UUID recovery failure','two UUID recovery failures resolve','two UUID recovery failures isolate then resolve','actual legacy owner UUID writer','parent PID-timestamp plus candidate UUID'])test(scenario,async()=>{
 const cleanup=scenario.includes('cleaned'),legacy=scenario.includes('owner')||scenario.includes('parent'),parent=scenario.includes('parent'),isolate=scenario.includes('isolate'),count=legacy?(parent?1:0):scenario.startsWith('one')?1:2;
 const parentExport=process.env.ZEROOS_R18_PARENT_EXPORT;if(parent){assert.ok(parentExport,'Run18 proof requires unchanged-parent export');assert.match(parentExport,/^\/private\/tmp\/zer0-run1[67]\./);}
 const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'r18-temps-'))),incident=path.join(dir,'incident.json');
 const lock=spawn('/usr/bin/python3',['-c','import fcntl,sys; f=open(sys.argv[1],"a"); fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB); print("LOCKED",flush=True); sys.stdin.read()',path.join(dir,'launcher.lock')],{stdio:['pipe','pipe','pipe']});const lockClosed=new Promise<void>(r=>lock.once('close',()=>r()));await new Promise<void>(r=>lock.stdout.once('data',()=>r()));
 await assert.rejects(exec('/usr/bin/python3',['-c','import fcntl,sys; f=open(sys.argv[1],"a"); fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)',path.join(dir,'launcher.lock')]));
 const producerFile=parent?path.join(parentExport!,'server/codingWorkspaceRecoveryFlow.worker.ts'):file;
 const producer=spawn(process.execPath,['--experimental-test-module-mocks','--import',loader,producerFile,legacy?'legacy-save':isolate?'unavailable':'allocation'],{env:{...process.env,ZEROOS_TEST_RETAIN_TEMP:'1'},detached:true,stdio:['ignore','pipe','pipe']});let stderr='';const records:Record<string,any>[]=[];producer.stderr.on('data',b=>stderr+=b);const closed=new Promise<void>(r=>producer.once('close',()=>r()));
 try {
  const evidence=await new Promise<Record<string,any>>((r,j)=>{const timer=setTimeout(()=>j(new Error('frontier '+stderr)),30000);createInterface({input:producer.stdout}).on('line',l=>{if(l.startsWith('{')){const row=JSON.parse(l);records.push(row);if(row.kind==='R17_FRONTIER'){clearTimeout(timer);r(row);}}});producer.once('exit',()=>{clearTimeout(timer);j(new Error('premature '+stderr));});});
  evidence.frontier=legacy?'legacy-save':isolate?'unavailable':'allocation';await fs.writeFile(incident,JSON.stringify(evidence));const observer=evidence.store.recoverySlots[0].observer.path,identity=evidence.store.recoverySlots[0].producer;
  assert.equal(identity.pid,producer.pid);assert.equal(identity.pgid,producer.pid);
  const live=JSON.parse((await exec(observer,['observe-complete',String(producer.pid),String(producer.pid)])).stdout);assert.ok(live.members.some((p:any)=>p.pid===identity.pid&&p.sec===identity.sec&&p.usec===identity.usec));console.log(JSON.stringify({kind:'R18_OWNED_PRODUCER',scenario,identity,members:live.members,faults:records.filter(r=>r.kind==='R18_FAULT_CALL')}));
  process.kill(-producer.pid!,'SIGKILL');await closed;await gone(observer,producer.pid!);await assert.rejects(fetch(evidence.api+'/coding/recovery/check',{method:'POST',body:'{}'}));
  const canonical=await fs.readFile(path.join(evidence.root,'coding/store.json')),env={...process.env,ZEROOS_TEST_RETAIN_TEMP:cleanup?'0':'1',ZEROOS_R17_SYNTHETIC_HOME:evidence.home,ZEROOS_R17_INCIDENT:incident,ZEROOS_R18_VALIDATE:'1',...(isolate?{ZEROOS_R18_ACTION:'keep_workspace_isolated'}:{})};let temps=await retained(evidence.root);
  if(legacy){assert.equal(temps.length,1);const call=records.find(r=>r.kind==='R18_FAULT_CALL')!;assert.equal(call.frontier,'legacy-temp-sync-before-rename');assert.equal(call.flags,parent?'w':'wx');if(parent)assert.match(temps[0].suffix,/^[1-9][0-9]*-[1-9][0-9]*$/);else assert.match(temps[0].suffix,uuid);assert.equal(JSON.parse(canonical.toString()).tasks[0].status,'cancelled');}
  const credentials=new Set([evidence.credentialSha]);
  for(let n=0;n<count;n++) {
   const before=temps,result=await worker('tempsync',env,observer),call=result.find(r=>r.kind==='R18_FAULT_CALL')!,failure=result.find(r=>r.kind==='R17_PUBLICATION_FAILURE')!;
   assert.equal(call.flags,'wx');assert.equal(call.frontier,'recovery-temp-sync-before-rename');assert.ok(!credentials.has(failure.credentialSha));credentials.add(failure.credentialSha);assert.equal(failure.decisionCount,0);assert.equal(failure.storeSha,workspaceHash(canonical));assert.deepEqual(await fs.readFile(path.join(evidence.root,'coding/store.json')),canonical);
   temps=await retained(evidence.root);if(cleanup){assert.deepEqual(temps,before);continue;}assert.equal(temps.length,before.length+1);for(const t of before)assert.deepEqual(temps.find(x=>x.name===t.name),t);assert.match(temps.find(t=>!before.some(b=>b.name===t.name))!.suffix,uuid);
  }
  const complete=await worker(isolate?'isolate':'resolve',env,observer),flow=complete.find(r=>r.kind==='R17_FLOW')!;assert.ok(flow);assert.ok(complete.some(r=>r.kind==='R18_RESTORE_VALIDATION'));assert.ok(!credentials.has(flow.credentialSha));credentials.add(flow.credentialSha);
  bound(flow.decisions[0],temps);assert.deepEqual(await retained(evidence.root),temps);
  const captureTemps=await retained(flow.capture);assert.deepEqual(captureTemps.map(t=>[t.name,t.bytes,t.sha]),temps.map(t=>[t.name,t.bytes,t.sha]));
  const store=JSON.parse(await fs.readFile(path.join(evidence.root,'coding/store.json'),'utf8'));assert.ok(workspaceRecoveryRetainedBytes(store)>=temps.reduce((n,t)=>n+t.bytes,0));if(legacy)assert.equal(store.tasks[0].status,'cancelled','failed proposal never promoted');
  if(isolate){evidence.capture=flow.capture;await fs.writeFile(incident,JSON.stringify(evidence));const later=await worker('later',env,observer),final=later.find(r=>r.kind==='R17_FLOW')!;assert.equal(final.decisions.length,2);const restored=await retained(final.root);bound(final.decisions[1],restored);assert.deepEqual(restored.map(t=>[t.name,t.bytes,t.sha]),temps.map(t=>[t.name,t.bytes,t.sha]));assert.deepEqual(await retained(evidence.root),temps);}
  console.log(JSON.stringify({kind:'R18_TEMP_PROOF',scenario,temps,retainedStoreBytes:temps.reduce((n,t)=>n+t.bytes,0),sourceHistory:'preserved',canonicalBeforeSha:workspaceHash(canonical),lock:'held through all attempts'}));
 }finally{if(producer.exitCode===null&&producer.signalCode===null){producer.kill('SIGKILL');await closed;}lock.stdin.end();await lockClosed;}
});
