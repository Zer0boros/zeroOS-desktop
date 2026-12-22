/** B2: opt-in bounded long-poll of the existing versioned GET /coding/build/task. */
import assert from 'node:assert/strict';
import http from 'node:http';
import {test,after} from 'node:test';
import {coding,fixture,fs,path,home,responses} from './codingBuild.fixture.js';
import * as wait from './codingBuildWait.js';
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
const timers=()=>process.getActiveResourcesInfo().filter(r=>r==='Timeout').length;
const page=(unchanged:boolean,revision='r1')=>({unchanged,revision});
const settle=()=>new Promise(r=>setImmediate(r));

test('wait parameter: absent is no wait, digits only, clamped to the server bound',()=>{
 assert.equal(wait.parseBuildTaskWait(null),0);assert.equal(wait.parseBuildTaskWait(''),0);assert.equal(wait.parseBuildTaskWait('0'),0);
 assert.equal(wait.parseBuildTaskWait('2500'),2500);assert.equal(wait.parseBuildTaskWait(String(wait.BUILD_TASK_WAIT_MAX_MS)),wait.BUILD_TASK_WAIT_MAX_MS);
 assert.equal(wait.parseBuildTaskWait('999999999'),wait.BUILD_TASK_WAIT_MAX_MS);
 for(const bad of ['-1','1.5','1e3',' 10','abc','0x10','1234567890'])assert.throws(()=>wait.parseBuildTaskWait(bad),/Invalid Build observation wait/);
 assert.ok(wait.BUILD_TASK_WAIT_MAX_MS<=10_000,'stays inside the existing 15 s client transport bound');
});

test('a changed first read returns at once without registering a waiter',async()=>{
 let reads=0;const out=await wait.waitForBuildTaskPage({read:async()=>{reads++;return page(false);},waitMs:5000,key:'k',signal:new AbortController().signal});
 assert.deepEqual(out,{kind:'page',page:page(false),waited:false});assert.equal(reads,1);assert.equal(wait.buildTaskWaiterCount(),0);
});

test('a notification wakes the waiter as soon as the revision changes (no recheck needed)',async()=>{
 let changed=false,reads=0;const before=timers(),start=Date.now();
 const p=wait.waitForBuildTaskPage({read:async()=>{reads++;return page(!changed,changed?'r2':'r1');},waitMs:5000,key:'k',signal:new AbortController().signal,recheckMs:60_000});
 await settle();assert.equal(wait.buildTaskWaiterCount('k'),1);
 wait.notifyBuildObservation();await settle();assert.equal(wait.buildTaskWaiterCount('k'),1,'an unchanged re-read keeps waiting');
 changed=true;wait.notifyBuildObservation();
 const out=await p;assert.equal(out.kind,'page');assert.equal(out.kind==='page'&&out.page.revision,'r2');assert.equal(out.kind==='page'&&out.waited,true);
 assert.ok(Date.now()-start<1000);assert.equal(reads,3);assert.equal(wait.buildTaskWaiterCount(),0);assert.equal(timers(),before,'no timer left behind');
});

test('timeout returns the ordinary unchanged page; the safety recheck still sees silent changes',async()=>{
 const before=timers(),start=Date.now();let reads=0;
 const out=await wait.waitForBuildTaskPage({read:async()=>{reads++;return page(true);},waitMs:250,key:'k',signal:new AbortController().signal,recheckMs:60});
 assert.deepEqual(out,{kind:'page',page:page(true),waited:true});assert.ok(Date.now()-start>=240);assert.ok(reads>=3,'re-read on the recheck interval');
 assert.equal(wait.buildTaskWaiterCount(),0);assert.equal(timers(),before);
 let n=0;const silent=await wait.waitForBuildTaskPage({read:async()=>page(++n<3,'r'+n),waitMs:5000,key:'k',signal:new AbortController().signal,recheckMs:20});
 assert.equal(silent.kind==='page'&&silent.page.revision,'r3');
 // Clamp: the clock jumps exactly the server bound; an unclamped deadline would still be in the future.
 const base=1_000_000;let calls=0;const t0=Date.now();
 const clamped=await wait.waitForBuildTaskPage({read:async()=>page(true),waitMs:10_000_000,key:'k',signal:new AbortController().signal,recheckMs:60_000,now:()=>calls++===0?base:base+wait.BUILD_TASK_WAIT_MAX_MS});
 assert.deepEqual(clamped,{kind:'page',page:page(true),waited:true});assert.ok(Date.now()-t0<1000);
});

test('disconnect (abort) releases the waiter, its listener and its timer; nothing is returned',async()=>{
 const before=timers(),gone=new AbortController();let reads=0;
 const p=wait.waitForBuildTaskPage({read:async()=>{reads++;return page(true);},waitMs:10_000,key:'k',signal:gone.signal,recheckMs:60_000});
 await settle();assert.equal(wait.buildTaskWaiterCount(),1);assert.equal(timers(),before+1);
 gone.abort();assert.deepEqual(await p,{kind:'aborted'});assert.equal(reads,1,'no read after the client left');
 assert.equal(wait.buildTaskWaiterCount(),0);assert.equal(timers(),before);
 const pre=new AbortController();pre.abort();
 assert.deepEqual(await wait.waitForBuildTaskPage({read:async()=>page(true),waitMs:1000,key:'k',signal:pre.signal}),{kind:'aborted'});
});

test('read or admission failure during a wait propagates and cleans up',async()=>{
 const before=timers();let n=0;
 await assert.rejects(wait.waitForBuildTaskPage({read:async()=>{if(n++)throw new Error('Build observation authority unavailable.');return page(true);},waitMs:5000,key:'k',signal:new AbortController().signal,recheckMs:10}),/authority/);
 await assert.rejects(wait.waitForBuildTaskPage({read:async()=>page(true),waitMs:5000,key:'k',signal:new AbortController().signal,recheckMs:10,check:()=>{throw new Error('Upload admission ended.');}}),/admission ended/);
 assert.equal(wait.buildTaskWaiterCount(),0);assert.equal(timers(),before);
});

test('cap: per-session and total waiters; over-cap requests add no waiter and are paced by one recheck sleep',async()=>{
 const stop=new AbortController(),held:Promise<unknown>[]=[];
 const hold=(key:string)=>held.push(wait.waitForBuildTaskPage({read:async()=>page(true),waitMs:10_000,key,signal:stop.signal,recheckMs:60_000}));
 for(let i=0;i<wait.BUILD_TASK_WAITERS_PER_SESSION;i++)hold('s1');await settle();
 assert.equal(wait.buildTaskWaiterCount('s1'),wait.BUILD_TASK_WAITERS_PER_SESSION);
 // CR MED-1: over the cap the request registers no waiter but sleeps one recheck interval, then re-reads once.
 const timersAtCap=timers();let overReads=0;
 const start=Date.now(),over=await wait.waitForBuildTaskPage({read:async()=>{overReads++;return page(true);},waitMs:5000,key:'s1',signal:new AbortController().signal,recheckMs:150});
 const took=Date.now()-start;
 assert.deepEqual(over,{kind:'page',page:page(true),waited:true});assert.ok(took>=140&&took<1500,'paced by the recheck interval: '+took);
 assert.equal(overReads,2,'one read before and one after the sleep');assert.equal(wait.buildTaskWaiterCount('s1'),wait.BUILD_TASK_WAITERS_PER_SESSION,'no waiter registered');assert.equal(timers(),timersAtCap,'no timer left behind');
 const shortWait=Date.now();await wait.waitForBuildTaskPage({read:async()=>page(true),waitMs:30,key:'s1',signal:new AbortController().signal,recheckMs:5000});
 assert.ok(Date.now()-shortWait<1000,'the sleep never exceeds the requested wait');
 const gone=new AbortController(),abortedStart=Date.now();let abortedReads=0;
 const pending=wait.waitForBuildTaskPage({read:async()=>{abortedReads++;return page(true);},waitMs:5000,key:'s1',signal:gone.signal,recheckMs:60_000});
 await settle();assert.equal(timers(),timersAtCap+1,'one sleep timer while over the cap');assert.equal(wait.buildTaskWaiterCount('s1'),wait.BUILD_TASK_WAITERS_PER_SESSION);
 gone.abort();assert.deepEqual(await pending,{kind:'aborted'});assert.ok(Date.now()-abortedStart<1000);assert.equal(abortedReads,1,'no read after abort');assert.equal(timers(),timersAtCap,'sleep timer cleared on abort');
 await assert.rejects(wait.waitForBuildTaskPage({read:async()=>page(true),waitMs:5000,key:'s1',signal:new AbortController().signal,recheckMs:10,check:()=>{throw new Error('Upload admission ended.');}}),/admission ended/);
 assert.equal(timers(),timersAtCap);
 for(let i=1;wait.buildTaskWaiterCount()<wait.BUILD_TASK_WAITERS_TOTAL;i++){for(let j=0;j<wait.BUILD_TASK_WAITERS_PER_SESSION&&wait.buildTaskWaiterCount()<wait.BUILD_TASK_WAITERS_TOTAL;j++)hold('s'+(i+1));await settle();}
 assert.equal(wait.buildTaskWaiterCount(),wait.BUILD_TASK_WAITERS_TOTAL);
 assert.equal((await wait.waitForBuildTaskPage({read:async()=>page(true),waitMs:10_000,key:'fresh',signal:new AbortController().signal,recheckMs:20})).kind,'page');
 assert.equal(wait.buildTaskWaiterCount('fresh'),0,'total cap holds for a new session');
 stop.abort();await Promise.all(held);assert.equal(wait.buildTaskWaiterCount(),0);
});

async function server(){
 const {handle}=await import('./routes/coding.js');
 const srv=http.createServer((req,res)=>{void handle({req,res,url:new URL(req.url!,'http://localhost'),sessionSecret:'x',readJson:async()=>({}),streamUpload:async()=>0,
  sendJson:(r:http.ServerResponse,status:number,body:unknown)=>{r.writeHead(status,{'content-type':'application/json'});r.end(JSON.stringify(body));}} as import('./routes/types.js').RouteContext).catch(()=>{res.destroy();});});
 await new Promise<void>(r=>srv.listen(0,'127.0.0.1',()=>r()));const port=(srv.address() as import('node:net').AddressInfo).port;
 const get=async(q:string,signal?:AbortSignal)=>{const r=await fetch(`http://127.0.0.1:${port}/coding/build/task?observationVersion=3&${q}`,{signal});return {status:r.status,body:await r.json() as {ok:boolean;data:Record<string,unknown>&{revision:string;unchanged:boolean};error?:{message:string}}};};
 const url=(q:string)=>`http://127.0.0.1:${port}/coding/build/task?${q}`;
 return {get,url,close:()=>new Promise<void>(r=>{srv.closeAllConnections();srv.close(()=>r());})};
}

test('route: no wait is byte-for-byte the existing behaviour; a waited timeout returns the same unchanged shape',async()=>{
 const f=await fixture();responses.push({action:'CREATE',path:'src/a.txt',text:'a\n'},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build long-poll shape'});const s=await server();
 try{
  const first=await s.get('id='+task.id);assert.equal(first.status,200);assert.equal(first.body.data.unchanged,false);
  const plain=await s.get(`id=${task.id}&revision=${first.body.data.revision}`),zero=await s.get(`id=${task.id}&revision=${first.body.data.revision}&wait=0`);
  assert.deepEqual(Object.keys(zero.body.data).sort(),Object.keys(plain.body.data).sort());assert.equal(plain.body.data.unchanged,true);
  const start=Date.now(),waited=await s.get(`id=${task.id}&revision=${first.body.data.revision}&wait=300`);
  assert.ok(Date.now()-start>=280);assert.equal(waited.status,200);assert.equal(waited.body.data.unchanged,true);assert.equal(waited.body.data.revision,first.body.data.revision);
  assert.deepEqual(Object.keys(waited.body.data).sort(),Object.keys(plain.body.data).sort(),'response shape unchanged');
  const quick=Date.now(),noRevision=await s.get(`id=${task.id}&wait=5000`);assert.equal(noRevision.body.data.unchanged,false);assert.ok(Date.now()-quick<1000,'a wait without revision is ignored');
  assert.equal((await s.get(`id=${task.id}&revision=x&wait=abc`)).status,400);
  // CR L-3 (Md): a cursor request never waits.
  // A valid continuation cursor for the current revision (offset 0). A cursor page is never `unchanged`, so even a
  // route that let cursors wait could not hold it; the route also skips the wait explicitly.
  const cursor=Buffer.from(JSON.stringify([task.id,first.body.data.revision,0])).toString('base64url');
  const cursorStart=Date.now(),withCursor=await s.get(`id=${task.id}&revision=${first.body.data.revision}&cursor=${cursor}&wait=5000`);
  assert.equal(withCursor.status,200);assert.equal(withCursor.body.data.unchanged,false);assert.ok(Date.now()-cursorStart<1000,'cursor + wait does not wait');
  assert.equal((await s.get(`id=${task.id}&revision=${first.body.data.revision}&cursor=AAAA&wait=5000`)).status,400,'an invalid cursor is refused at once');
  // CR L-4: a malformed observationVersion is refused before the wait.
  const versionStart=Date.now(),badVersion=await fetch(s.url(`id=${task.id}&revision=${first.body.data.revision}&wait=5000&observationVersion=9`));
  assert.equal(badVersion.status,400);assert.ok(Date.now()-versionStart<1000,'no wait before the version refusal');
  assert.equal(wait.buildTaskWaiterCount(),0);
 }finally{await s.close();}
});

test('route: a real store write wakes the long-poll before the safety recheck',async()=>{
 const f=await fixture();responses.push({action:'CREATE',path:'src/a.txt',text:'a\n'},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build long-poll wake'});const s=await server();
 try{
  const first=(await s.get('id='+task.id)).body.data;
  // Deterministic hook check: a waiter that never rechecks can only wake by notification.
  const direct=wait.waitForBuildTaskPage({read:()=>coding.getCodingBuildTaskPage(task.id,{revision:first.revision}),waitMs:8000,key:'direct',signal:new AbortController().signal,recheckMs:60_000});
  const pending=s.get(`id=${task.id}&revision=${first.revision}&wait=8000`);
  for(let i=0;i<100&&wait.buildTaskWaiterCount()<2;i++)await new Promise(r=>setTimeout(r,10));assert.equal(wait.buildTaskWaiterCount(),2);
  const start=Date.now();await coding.reviewTask(task.id,'approve','',task.binding!.digest);
  const woke=await direct;assert.equal(woke.kind==='page'&&woke.page.unchanged,false);
  const res=await pending;assert.equal(res.status,200);assert.equal(res.body.data.unchanged,false);assert.notEqual(res.body.data.revision,first.revision);
  assert.ok(Date.now()-start<5000);assert.equal(wait.buildTaskWaiterCount(),0);
 }finally{await s.close();}
});

test('route: client disconnect ends the wait with no leak; permission checks are unchanged',async()=>{
 const f=await fixture();responses.push({action:'CREATE',path:'src/a.txt',text:'a\n'},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build long-poll disconnect'});const s=await server();
 try{
  const first=(await s.get('id='+task.id)).body.data,before=timers(),gone=new AbortController();
  const pending=s.get(`id=${task.id}&revision=${first.revision}&wait=10000`,gone.signal).catch(e=>e as Error);
  for(let i=0;i<100&&wait.buildTaskWaiterCount()<1;i++)await new Promise(r=>setTimeout(r,10));assert.equal(wait.buildTaskWaiterCount(),1);
  gone.abort();assert.ok((await pending) instanceof Error);
  for(let i=0;i<100&&wait.buildTaskWaiterCount()>0;i++)await new Promise(r=>setTimeout(r,10));
  assert.equal(wait.buildTaskWaiterCount(),0,'waiter released on disconnect');
  for(let i=0;i<50&&timers()>before;i++)await new Promise(r=>setTimeout(r,10));assert.ok(timers()<=before,'no wait timer left behind');
  // CR L-3: a grant revoked during the wait ends it with the ordinary refusal at the next re-read.
  const during=s.get(`id=${task.id}&revision=${first.revision}&wait=8000`);
  for(let i=0;i<100&&wait.buildTaskWaiterCount()<1;i++)await new Promise(r=>setTimeout(r,10));assert.equal(wait.buildTaskWaiterCount(),1);
  const permissions=await import('./permissions.js');const revokedAt=Date.now();await permissions.revokeProject(f.project.id);
  const revoked=await during;assert.equal(revoked.status,403);assert.ok(Date.now()-revokedAt<3000,'refused within the recheck interval');assert.equal(revoked.body.data,undefined,'no page after revoke');
  assert.equal(wait.buildTaskWaiterCount(),0);
  const start=Date.now(),denied=await s.get(`id=${task.id}&revision=${first.revision}&wait=5000`);
  assert.equal(denied.status,403);assert.ok(Date.now()-start<1000,'no wait before the permission check');
  assert.equal(path.isAbsolute(f.root),true);
 }finally{await s.close();}
});

test('a mid-run step write wakes the waiter while the operation is still active (store-write hook)',async()=>{
 const {controls}=await import('./codingBuild.fixture.js');
 const f=await fixture();responses.push({action:'CREATE',path:'src/a.txt',text:'a\n'},{action:'FINAL',summary:'done'});
 let open1!:()=>void,open2!:()=>void,n=0;const gate1=new Promise<void>(r=>{open1=r;}),gate2=new Promise<void>(r=>{open2=r;});
 controls.hold=async()=>{n++;await (n===1?gate1:gate2);};
 let settled=false;const run=coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build long-poll mid-run'}).finally(()=>{settled=true;});
 try{
  for(let i=0;i<500&&n<1;i++)await new Promise(r=>setTimeout(r,10));assert.equal(n,1);
  const id=(await coding.getCodingBuildCatalog()).tasks.find(t=>t.title==='Build long-poll mid-run')!.id;
  const first=await coding.getCodingBuildTaskPage(id);
  const direct=wait.waitForBuildTaskPage({read:()=>coding.getCodingBuildTaskPage(id,{revision:first.revision}),waitMs:8000,key:'mid',signal:new AbortController().signal,recheckMs:60_000});
  await settle();const opened=Date.now();open1();
  const woke=await direct;assert.ok(Date.now()-opened<4000,'woken by notification, not by the 8 s deadline re-read');assert.equal(woke.kind==='page'&&woke.page.unchanged,false,'woken by the step write');assert.equal(settled,false,'the Build operation has not settled');
 }finally{open1();open2();controls.hold=undefined;await run.catch(()=>undefined);}
});
