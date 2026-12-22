import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createLifecycleAudit,type ImageInferenceFailureEvent} from './lifecycleAudit.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import type { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import {createAIRuntime} from './mlxRuntime.js';
import type {Clock,Payload} from './mlxWorkerChannel.js';
type Wire=Payload&{id:string};
const pause=()=>new Promise<void>(r=>setImmediate(r));
async function until(fn:()=>boolean){for(let i=0;i<100;i++){if(fn())return;await pause();}throw Error('bounded fixture wait failed');}
class FC {
 n=0; timers=new Map<number,{fn:()=>void,ms:number}>();
 clock:Clock={set:(fn,ms)=>{this.timers.set(++this.n,{fn,ms});return this.n as any},clear:id=>{this.timers.delete(id as any)}};
 fire(ms:number){const found=[...this.timers].find(x=>x[1].ms===ms);assert.ok(found);this.timers.delete(found[0]);found[1].fn();}
}
// Exercise the current optional-model path with a cold, synthetic image worker.
const imageHealth = {ok:true,device:'synthetic',loaded:false,reasoningAvailable:false,visionAvailable:false,imageAvailable:true};
class Child extends EventEmitter {
 stdout=new PassThrough();stderr=new PassThrough();wires:Wire[]=[];killCount=0;
 onwire?:(w:Wire)=>void;
 stdin=new Writable({autoDestroy:false,write:(c,e,cb)=>{const w=JSON.parse(c.toString());this.wires.push(w);this.onwire?.(w);cb();}});
 kill(){this.killCount++;return true;}
 reply(w:Wire,r:Record<string,unknown>){this.stdout.write(JSON.stringify({...r,protocol:1,id:w.id,op:w.op})+'\n');}
 done(w:Wire){this.reply(w,w.op==='health'?imageHealth:w.op==='load'?{ok:true,loaded:true,loadSeconds:0,reasoningAvailable:true,visionAvailable:true,imageAvailable:true}:w.op==='cancel'?{ok:true,cancelled:true,targetId:w.targetId}:{ok:true,capability:w.capability,loaded:true,model:'fixture'});}
}
function setup(record?:(e:ImageInferenceFailureEvent)=>Promise<void>){const policy={allowed:true,admitted:true};const child=new Child(),time=new FC(),observations:any[]=[];

 const runtime=createAIRuntime({fixtureOptionalModels:{image:'fixture',vision:''},exists:()=>true,spawn:(()=>child as unknown as ChildProcessWithoutNullStreams) as unknown as typeof spawn,recordImageFailure:(e:any)=>{observations.push(e);return record?.(e) ?? Promise.resolve()},clock:time.clock,canAcceptOptionalWork:()=>policy.admitted,sampleOptionalPolicy:async()=>({heavyWorkAllowed:policy.allowed,reason:'synthetic'})});
 child.onwire=w=>{if(w.op!=='image')queueMicrotask(()=>child.done(w));};
 return {child,time,runtime,observations,policy};
}
const image=(child:Child)=>child.wires.find(w=>w.op==='image');
async function launch(s:ReturnType<typeof setup>,controller?:AbortController){
 const outcome=s.runtime.imageAIRuntime('synthetic','/not-written',{},controller?.signal,{correlationId:'a'.repeat(64)}).then(r=>({ok:true,error:''}),e=>({ok:false,error:e.message}));
 await until(()=>!!image(s.child));return {outcome};
}
async function cleanup(s:ReturnType<typeof setup>){s.child.emit('exit',0,'SIGTERM');await s.runtime.stopAIRuntime(0);}


for (const kind of ['runtime_error','timeout','worker_channel','worker_exit']) test(`one safe event before ${kind} public rejection`,async()=>{
 const s=setup();const {outcome}=await launch(s);
 if(kind==='runtime_error')s.child.reply(image(s.child)!,{ok:false,error:'SECRET prompt/path/stack'});
 else if(kind==='timeout')s.time.fire(300000);
 else if(kind==='worker_channel')s.child.stdout.emit('error',new Error('SECRET stream'));
 else s.child.emit('exit',1,null);
 assert.equal((await outcome).ok,false);
 assert.equal(s.observations.length,1);
 assert.equal(s.observations[0].failureKind,kind);
 assert.equal(s.observations[0].termination,kind==='worker_exit'?'confirmed':kind==='runtime_error'?'not_applicable':'unconfirmed');
 assert.equal(JSON.stringify(s.observations).includes('SECRET'),false);
 assert.equal(JSON.stringify(s.child.wires).includes('correlationId'),false);
 s.child.reply(image(s.child)!,{ok:false,error:'late'});await pause();assert.equal(s.observations.length,1);
 await cleanup(s);
});

test('intentional stop, cancellation, queued non-dispatch and missing context cannot issue evidence',async()=>{
 for(const mode of ['stop','signal','cancel','missing','load','ram','admission','queued']) {
  const s=setup();
  if(mode==='load') s.child.onwire=w=>queueMicrotask(()=>s.child.reply(w,{ok:false,error:'load failed'}));
  if(mode==='ram' || mode==='admission') {
   s.policy.allowed = mode !== 'ram'; s.policy.admitted = mode !== 'admission';
  }
  const ctrl=new AbortController();
  const p=s.runtime.imageAIRuntime('synthetic','/not-written',{},ctrl.signal,mode==='missing'?undefined:{correlationId:'b'.repeat(64)}).catch(e=>e);
  if(['load','ram','admission'].includes(mode)){await p;assert.equal(s.observations.length,0);s.child.emit('exit',0,null);continue;}
  await until(()=>!!image(s.child));
  let queued:Promise<unknown>|undefined;
  if(mode==='queued') queued=s.runtime.imageAIRuntime('queued','/not-written',{},undefined,{correlationId:'c'.repeat(64)}).catch(e=>e);
  if(mode==='signal')ctrl.abort();
  if(mode==='cancel')s.runtime.cancelCurrentGeneration();
  let stopping:Promise<unknown>|undefined;
  if(mode==='stop'||mode==='queued')stopping=s.runtime.stopAIRuntime(0);
  else s.child.reply(image(s.child)!,{ok:false,error:'synthetic failure'});
  await p;await queued;assert.equal(s.observations.length,0);
  s.child.emit('exit',0,null);await stopping;await cleanup(s);
 }
});

test('early public rejection and flush cover the enqueued write without waiting for disk',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'s29-order-'));
 let release!:()=>void;const gate=new Promise<void>(r=>release=r);
 const audit=createLifecycleAudit(async()=>{await gate;return root;});
 const s=setup(audit.append); const p=await launch(s);
 s.time.fire(300000);await p.outcome;
 let flushed=false;const flushing=audit.flush().then(()=>{flushed=true;});await pause();assert.equal(flushed,false);
 s.child.emit('exit',0,null);release();await flushing;
 const events=await audit.list();assert.equal(events.length,1);assert.equal(events[0].kind,'image_inference_failure');
 assert.equal((events[0] as ImageInferenceFailureEvent).termination,'unconfirmed');
 assert.deepEqual(await createLifecycleAudit(async()=>root).list(),events);
 await cleanup(s);
});

test('failed writes retain flush failure but preserve inference outcome and later store recovery',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'s29-write-fail-'));
 const blocker=path.join(root,'blocker');await fs.writeFile(blocker,'synthetic');let allowed=false;
 const audit=createLifecycleAudit(async()=>allowed?root:blocker);
 const s=setup(audit.append);const p=await launch(s);
 s.child.reply(image(s.child)!,{ok:false,error:'original native failure'});
 assert.match((await p.outcome).error,/original native failure/);
 await assert.rejects(audit.flush());await assert.rejects(audit.list());
 allowed=true;await audit.append(event());await audit.flush();assert.equal((await audit.list()).length,1);await cleanup(s);
});

function event():ImageInferenceFailureEvent {return {kind:'image_inference_failure',schemaVersion:1,eventId:'d'.repeat(64),correlationId:'e'.repeat(64),at:'2026-09-20T01:02:03.000Z',source:'LOCAL_IMAGE_RUNTIME',capability:'image',outcome:'failed',durationMs:5,failureKind:'timeout',termination:'unconfirmed'};}

test('new audit values are copied before delayed persistence; invalid/sensitive fields cannot enter',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'s29-copy-'));let release!:()=>void;const gate=new Promise<void>(r=>release=r);
 const audit=createLifecycleAudit(async()=>{await gate;return root;});
 const submitted=event();const original=structuredClone(submitted);const pending=audit.append(submitted);
 submitted.at='2030-01-01T00:00:00.000Z';Object.assign(submitted,{prompt:'SECRET'});release();await pending;
 assert.deepEqual(await audit.list(),[original]);
 for(const changes of [{prompt:'SECRET'},{durationMs:Infinity},{failureKind:'raw error'},{termination:'confirmed',failureKind:'runtime_error'},{eventId:'browser'},{at:'bad'},{schemaVersion:2}])await assert.rejects(audit.append({...event(),...changes} as never));
 const file=await audit.path();await fs.appendFile(file,JSON.stringify({...event(),rawError:'SECRET'})+'\n');
 assert.deepEqual(await audit.list(),[original]);
});

test('legacy mixed records and source windows retain identity through a true fresh process',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'s29-restart-'));const audit=createLifecycleAudit(async()=>root);
 const legacy={at:'2026-09-20T00:00:00Z',capability:'image' as const,action:'load' as const,outcome:'completed' as const,durationMs:1,resident:true,message:'legacy'};
 await audit.append(legacy);await audit.append(event());await audit.flush();
 const expected=await audit.list();assert.equal((await audit.list(1)).length,1);
 const source=new URL('./lifecycleAudit.ts',import.meta.url).href;
 const script=`import {createLifecycleAudit} from ${JSON.stringify(source)}; console.log(JSON.stringify(await createLifecycleAudit(async()=>${JSON.stringify(root)}).list()));`;
 const result=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',script],{cwd:process.cwd(),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),expected);
});

test('synchronous pre-dispatch rejection emits nothing; asynchronous write failure after acceptance emits once',async()=>{
 for(const early of [true,false]){
  const s=setup();await s.runtime.loadCapability('image');
  const original=s.child.stdin.write.bind(s.child.stdin);
  s.child.stdin.write=((...args:unknown[])=>{
   if(early)throw Error('not dispatched');
   const accepted=original(...args as Parameters<typeof original>);
   setImmediate(()=>s.child.stdin.emit('error',new Error('after dispatch')));return accepted;
  }) as typeof s.child.stdin.write;
  await s.runtime.imageAIRuntime('synthetic','/not-written',{},undefined,{correlationId:'a'.repeat(64)}).catch(()=>undefined);
  assert.equal(s.observations.length,early?0:1);await cleanup(s);
 }
});

test('fault retirement records only the dispatched operation while queued calls reject without issuance',async()=>{
 const s=setup();const first=await launch(s);
 const second=s.runtime.imageAIRuntime('queued','/not-written',{},undefined,{correlationId:'f'.repeat(64)}).catch(e=>e);
 s.time.fire(300000);await first.outcome;await second;
 assert.equal(s.child.wires.filter(w=>w.op==='image').length,1);assert.equal(s.observations.length,1);
 await cleanup(s);
});

test('aborted pre-dispatch work and synchronous recording failures preserve original request behavior',async()=>{
 const s=setup(()=>{throw Error('recording unavailable');});
 const ctrl=new AbortController();ctrl.abort();
 await assert.rejects(s.runtime.imageAIRuntime('not sent','/not-written',{},ctrl.signal,{correlationId:'a'.repeat(64)}));
 assert.equal(s.child.wires.length,0);assert.equal(s.observations.length,0);
 const p=await launch(s);s.child.reply(image(s.child)!,{ok:false,error:'original failure',failureKind:'worker_exit',termination:'confirmed'});
 assert.match((await p.outcome).error,/original failure/);assert.equal(s.observations[0].failureKind,'runtime_error');assert.equal(s.observations[0].termination,'not_applicable');
 await cleanup(s);
});

for (const state of ['destroyed', 'ended'] as const) test(`native ${state} stdin rejects without transport delivery or a durable inference event`, async () => {
 const root = await fs.mkdtemp(path.join(os.tmpdir(), 's29-native-rejected-'));
 const audit = createLifecycleAudit(async () => root);
 const s = setup(audit.append);
 await s.runtime.loadCapability('image');
 if (state === 'destroyed') { s.child.stdin.destroy(); await until(() => s.child.stdin.closed); }
 else { s.child.stdin.end(); await until(() => s.child.stdin.writableFinished); assert.equal(s.child.stdin.destroyed, false); }
 const before = s.child.wires.length;
 try {
  await assert.rejects(s.runtime.imageAIRuntime('synthetic', '/not-written', {}, undefined, { correlationId: 'a'.repeat(64) }));
  await audit.flush();
  assert.equal(s.child.wires.length, before, 'native _write received no operation');
  assert.equal((await audit.list()).length, 0);
  assert.equal(s.observations.length, 0);
 } finally { await cleanup(s); }
});

test('native accepted backpressure and a reply preceding the write callback retain exactly-once evidence', async () => {
 for (const replyBeforeCallback of [false, true]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 's29-native-pressure-'));
  const audit = createLifecycleAudit(async () => root);
  const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: Writable; kill: () => boolean };
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => { child.emit('exit', 0, 'SIGTERM'); return true; };
  const wires: Wire[] = []; let completeWrite: (() => void) | undefined; let imageWriteReturn: boolean | undefined;
  const reply = (w: Wire, result: Record<string, unknown>) => child.stdout.write(JSON.stringify({ ...result, protocol: 1, id: w.id, op: w.op }) + '\n');
  child.stdin = new Writable({ highWaterMark: 1, autoDestroy: false, write: (chunk, _encoding, done) => {
   const w = JSON.parse(chunk.toString()) as Wire; wires.push(w);
   if (w.op === 'image') {
    completeWrite = done;
    if (replyBeforeCallback) reply(w, { ok: false, error: 'synthetic inference failure' });
   } else {
    done(); queueMicrotask(() => reply(w, w.op === 'health' ? imageHealth : w.op === 'load'
     ? { ok: true, loaded: true, loadSeconds: 0, reasoningAvailable: true, visionAvailable: true, imageAvailable: true }
     : { ok: true, capability: 'image', loaded: true, model: 'synthetic' }));
   }
  } });
  const nativeWrite = child.stdin.write.bind(child.stdin);
  child.stdin.write = ((...args: Parameters<typeof nativeWrite>) => {
   const accepted = nativeWrite(...args);
   if (String(args[0]).includes('"op":"image"')) imageWriteReturn = accepted;
   return accepted;
  }) as typeof child.stdin.write;
  const runtime = createAIRuntime({ fixtureOptionalModels: { image: 'synthetic', vision: '' }, spawn: (() => child) as never, exists: () => true, canAcceptOptionalWork: () => true,
   sampleOptionalPolicy: async () => ({ heavyWorkAllowed: true, reason: 'synthetic' }), recordImageFailure: audit.append });
  const outcome = runtime.imageAIRuntime('synthetic', '/not-written', {}, undefined, { correlationId: 'b'.repeat(64) }).catch(e => e);
  await until(() => wires.some(w => w.op === 'image'));
  assert.equal(imageWriteReturn, false, 'native high-water mark produces accepted backpressure');
  assert.ok(completeWrite);
  const w = wires.find(w => w.op === 'image')!;
  if (!replyBeforeCallback) { completeWrite(); reply(w, { ok: false, error: 'synthetic inference failure' }); }
  assert.match((await outcome).message, /synthetic inference failure/);
  await audit.flush(); assert.equal((await audit.list()).length, 1);
  if (replyBeforeCallback) completeWrite();
  reply(w, { ok: false, error: 'duplicate' }); await pause(); await audit.flush();
  assert.equal((await audit.list()).length, 1);
  assert.equal(wires.filter(w => w.op === 'image').length, 1);
  await runtime.stopAIRuntime(0);
 }
});
