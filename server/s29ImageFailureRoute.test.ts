import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test,{mock} from 'node:test';
import {EventEmitter,once} from 'node:events';
import {PassThrough,Writable} from 'node:stream';
import {createHash} from 'node:crypto';
import * as childProcess from 'node:child_process';
import type {RouteContext} from './routes/types.js';
import type {RamPoliceStatus} from './ramPolice.js';

const root=await fs.mkdtemp(path.join(os.tmpdir(),'s29-route-'));
// Keep the live selection path in the switch test, with no interpreter or real worker.
mock.module('node:child_process',{namedExports:{...childProcess,spawn:()=>child}});
mock.module(new URL('./runtimePrerequisites.ts',import.meta.url).href,{namedExports:{supportsInstalledMedia:()=>true}});
mock.module(new URL('./config.ts',import.meta.url).href,{namedExports:{...await import('./config.js'),configFilePath:()=>path.join(root,'config.json'),readConfig:async()=>({dataRoot:root})}});
mock.module(new URL('./dataRoot.ts',import.meta.url).href,{namedExports:{acquireDataRootMutation:()=>()=>undefined}});
mock.module(new URL('./semanticRecall.ts',import.meta.url).href,{namedExports:{flushSemanticWrites:async()=>undefined}});
let accepting=true;
mock.module(new URL('./supervisor.ts',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>accepting,beginAIRequest:()=>accepting,endAIRequest:()=>undefined,status:()=>({lifecycle:'ready'})}});
const {createLifecycleAudit}=await import('./lifecycleAudit.js');
const audit=createLifecycleAudit(async()=>path.join(root,'audit'));
mock.module(new URL('./lifecycleAudit.ts',import.meta.url).href,{namedExports:{lifecycleAudit:audit}});
const {createAIRuntime}=await import('./mlxRuntime.js');
const {createModelProvider}=await import('./modelProvider.js');
type Wire=Record<string,unknown>&{id:string;op:string};
class Child extends EventEmitter {
 stdio=[null,null,null,new PassThrough()];
 stdout=new PassThrough();stderr=new PassThrough();wires:Wire[]=[];
 stdin=new Writable({autoDestroy:false,write:(c,_e,cb)=>{const w=JSON.parse(c.toString()) as Wire;this.wires.push(w);this.emit('wire',w);cb();if(w.op!=='image')queueMicrotask(()=>this.reply(w,w.op==='health'?{ok:true,device:'synthetic',loaded:false,reasoningAvailable:false,visionAvailable:false,imageAvailable:true}:w.op==='load'?{ok:true,loaded:true,loadSeconds:0,reasoningAvailable:true,visionAvailable:true,imageAvailable:true}:w.op==='cancel'?{ok:true,cancelled:true,targetId:w.targetId}:{ok:true,loaded:true,capability:'image',model:'synthetic'}));}});
 kill(){this.emit('exit',0,'SIGTERM');return true;}
 reply(w:Wire,r:Record<string,unknown>){this.stdout.write(JSON.stringify({...r,protocol:1,id:w.id,op:w.op,...(w.op==='unload_capability'?{loaded:false}:{})})+'\n');}
}
let child=new Child();
const timers=new Map<number,()=>void>();
let timer=0;
const clock={set:(fn:()=>void,_ms:number)=>{timers.set(++timer,fn);return timer as unknown as ReturnType<typeof setTimeout>;},clear:(id:ReturnType<typeof setTimeout>)=>{timers.delete(id as unknown as number);}};
const newRuntime=(sampleImageMemory?:()=>Promise<RamPoliceStatus>)=>createAIRuntime({sampleImageMemory,clock,fixtureOptionalModels:{image:'synthetic',vision:''},spawn:(()=>child) as never,exists:()=>true,canAcceptOptionalWork:()=>true,sampleOptionalPolicy:async()=>({heavyWorkAllowed:true,reason:'synthetic'})});
let runtime=newRuntime();
mock.module(new URL('./modelProvider.ts',import.meta.url).href,{namedExports:{localMlxProvider:{status:()=>runtime.getAIRuntimeStatus(),vision:(...args:Parameters<typeof runtime.visionAIRuntime>)=>createModelProvider(runtime).vision(...args),image:(...args:Parameters<typeof runtime.imageAIRuntime>)=>createModelProvider(runtime).image(...args)}}});
const conversations=await import('./conversations.js');
const {chatRequestSessionId,chatRequestSnapshots,cancelOwnedChatRequest}=await import('./chatRequests.js');
const {handle}=await import('./routes/aiRuntime.js');
const {handleStatus}=await import('./routes/lifecycle.js');
const {getLifecycleAudit}=await import('../src/lib/zeroos/lifecycleApi.ts');
let seq=0;
async function seed(prompt='SYNTHETIC_SECRET_PROMPT',capability:'vision'|'image'='image'){
 const images=capability==='vision'?[{id:'image',name:'synthetic.png',kind:'image' as const,dataUrl:'data:image/png;base64,iVBORw0KGgo='}]:undefined;
 const id=`s29-${++seq}`;const current={id,title:'synthetic',createdAt:1,updatedAt:1,messages:[{id:`u-${id}`,role:'user' as const,content:prompt,createdAt:1,...(images?{attachments:images}:{})}]};
 const old=await conversations.loadWorkspace('user');await conversations.saveWorkspace('user',[...old.workspace.conversations,current],id,old.workspace.revision);
 return {requestId:id,conversationId:id,userMessageId:`u-${id}`,access:'user',capability,...(images?{images}:{}),prompt,messages:current.messages.map(({id,role,content})=>({id,role,content})),imageOperation:{correlationId:'BROWSER_SECRET'},correlationId:'BROWSER_SECRET'};
}
async function send(body:Record<string,unknown>){let response:any;await handle({req:{method:'POST'},res:{},url:new URL('http://synthetic/ai-runtime/'+(body.capability==='vision'?'vision':'image')),sessionSecret:'synthetic',readJson:async()=>body,sendJson:(_r:unknown,status:number,b:unknown)=>{response={status,body:b};}} as unknown as RouteContext);return response;}
// Wait for the real event instead of a bounded number of event-loop turns: the route does real fs I/O
// (conversations, audit) on the threadpool, so a turn budget races host load (W59). If the request settles
// before the awaited state is reached, fail immediately with the original fixture message.
async function until(fn:()=>boolean,wake:()=>Promise<unknown>,settled?:Promise<unknown>){
 let done=false;void settled?.then(()=>{done=true;},()=>{done=true;});
 while(!fn()){
  if(done)assert.fail('bounded fixture did not reach dispatch');
  await (settled?Promise.race([wake(),settled.then(()=>undefined,()=>undefined)]):wake());
 }
}
const dispatched=(p:Promise<unknown>,from=0)=>until(()=>child.wires.slice(from).some(w=>w.op==='image'),()=>once(child,'wire'),p);

test('canonical route/provider/runtime failure is recorded once, survives rejoin and reaches audit route/helper',async()=>{
 const body=await seed();const p=send(body);await dispatched(p);
 const duplicate=send(body);const wire=child.wires.find(w=>w.op==='image')!;
 child.reply(wire,{ok:false,error:'SYNTHETIC_SECRET_ERROR RAM Police denied image load'});
 const response=await p;const joined=await duplicate;
 assert.equal(response.body.request.status,'failed');assert.deepEqual(joined.body.request,response.body.request);
 assert.doesNotMatch(response.body.request.assistant.content, /free memory|using disk space|memory to disk|smaller size|close unused apps|try Imagine again/i, 'a worker message alone is not a typed memory refusal');
 await audit.flush();const events=await audit.list();assert.equal(events.length,1);
 const event=events[0];assert.equal(event.kind,'image_inference_failure');
 if(event.kind!=='image_inference_failure')assert.fail('missing variant');
 assert.equal(event.correlationId,createHash('sha256').update(chatRequestSessionId+':'+body.requestId).digest('hex'));
 assert.equal(child.wires.filter(w=>w.op==='image').length,1);
 assert.doesNotMatch(JSON.stringify(child.wires),/correlation|BROWSER/);
 assert.doesNotMatch(await fs.readFile(await audit.path(),'utf8'),/SECRET|prompt|model|outputPath|stack/);
 const loaded=await conversations.loadWorkspace('user');assert.equal(loaded.workspace.conversations.find(c=>c.id===body.conversationId)?.messages.length,2);
 const originalFetch=globalThis.fetch;
 try {
  globalThis.fetch=async()=>{let data:unknown;await handleStatus({req:{method:'GET'},res:{},url:new URL('http://synthetic/lifecycle/audit'),sendJson:(_r:unknown,_s:number,b:unknown)=>{data=b;}} as unknown as RouteContext);return Response.json(data);};
  assert.deepEqual((await getLifecycleAudit()).data,events);
 }finally{globalThis.fetch=originalFetch;}
 assert.equal(chatRequestSnapshots(body.requestId)[0].status,'failed');
});

test('invalid prompt and admission refusal do not dispatch or append',async()=>{
 const count=(await audit.list()).length;const calls=child.wires.length;
 const invalid=await seed('   ');await send(invalid);assert.equal(child.wires.length,calls);
 accepting=false;try{await send(await seed('valid prompt'));}finally{accepting=true;}
 assert.equal(child.wires.length,calls);assert.equal((await audit.list()).length,count);
});

test('canonical cancellation releases ownership without evidence or duplicate publication',async()=>{
 const before=(await audit.list()).length;const body=await seed();const calls=child.wires.length;const p=send(body);
 await dispatched(p,calls);
 const w=child.wires.slice(calls).find(w=>w.op==='image')!;
 const output=String(w.outputPath);
 await fs.mkdir(path.dirname(output),{recursive:true});
 const {assets}=await import('./assets.js');
 const initialCount=(await assets.list()).length;
 assert.equal(cancelOwnedChatRequest(body.requestId).cancelled,true);
 // The worker can finish its uninterruptible save following a Stop request.
 await fs.writeFile(output,Buffer.from([1,2,3]));
 child.reply(w,{ok:false,error:'cancelled',cancelled:true});
 assert.equal((await p).body.request.status,'cancelled');assert.equal((await audit.list()).length,before);
 await assert.rejects(fs.stat(output),{code:'ENOENT'});
 assert.equal((await assets.list()).length,initialCount);
 const c=(await conversations.loadWorkspace('user')).workspace.conversations.find(c=>c.id===body.conversationId)!;assert.equal(c.messages.length,1);
});

for (const when of ['before', 'after'] as const) {
 test(`Imagine Stop ${when} the image index commit decides both Library and transcript outcomes`, async t => {
  const { assets } = await import('./assets.js');
  const body = await seed();
  const original = assets.recordGenerated.bind(assets);
  let accepted: boolean | undefined;
  t.mock.method(assets, 'recordGenerated', (input: Parameters<typeof original>[0], check?: () => void) =>
   original(input, () => {
    if (when === 'before') accepted = cancelOwnedChatRequest(body.requestId).cancelled;
    check?.();
    if (when === 'after') accepted = cancelOwnedChatRequest(body.requestId).cancelled;
   }));
  const count = (await assets.list()).length;
  const calls = child.wires.length;
  const pending = send(body);
  await dispatched(pending, calls);
  const wire = child.wires.slice(calls).find(w => w.op === 'image')!;
  const output = String(wire.outputPath);
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, Buffer.from([1, 2, 3]));
  child.reply(wire, { ok: true, text: 'Generated image.', model: 'synthetic', runtime: 'mflux',
   mode: 'image', thinkingHidden: true, imagePath: output, seed: 1, width: 512, height: 512, steps: 4 });
  const result = await pending;
  const stopped = when === 'before';
  assert.equal(accepted, stopped);
  assert.equal(result.body.request.status, stopped ? 'cancelled' : 'completed');
  assert.equal((await assets.list()).length, count + (stopped ? 0 : 1));
  assert.equal((await fs.stat(output).catch(() => null)) !== null, !stopped);
  const conversation = (await conversations.loadWorkspace('user')).workspace.conversations.find(c => c.id === body.conversationId)!;
  assert.equal(conversation.messages.length, stopped ? 1 : 2);
  if (!stopped) assert.ok(conversation.messages[1].assetId);
 });
}

test('successful native inference followed by missing asset fails request without inference-failure event',async()=>{
 const before=(await audit.list()).length;const body=await seed();const calls=child.wires.length;const p=send(body);
 await dispatched(p,calls);
 const w=child.wires.slice(calls).find(w=>w.op==='image')!;
 child.reply(w,{ok:true,text:'synthetic',model:'synthetic',runtime:'mflux',mode:'image',thinkingHidden:true,imagePath:w.outputPath,seed:1,width:512,height:512,steps:4});
 assert.equal((await p).body.request.status,'failed');assert.equal((await audit.list()).length,before);
});

test.after(async()=>{await runtime.stopAIRuntime(0);await conversations.flushConversationWrites();await audit.flush();});


for(const kind of ['timeout','worker_channel','worker_exit']) test(`canonical ${kind} finalization enqueues before public completion and flush`,async()=>{
 await runtime.stopAIRuntime(0);child=new Child();runtime=newRuntime();
 const before=(await audit.list()).length;const body=await seed();const p=send(body);
 await dispatched(p);
 if(kind==='timeout'){const fire=[...timers.values()][0];assert.ok(fire);fire();}
 else if(kind==='worker_channel')child.stdout.emit('error',new Error('SECRET'));
 else child.emit('exit',1,null);
 const result=await p;assert.equal(result.body.request.status,'failed');
 await audit.flush();const events=await audit.list();assert.equal(events.length,before+1);
 const event=events[0];assert.equal(event.kind,'image_inference_failure');
 if(event.kind==='image_inference_failure'){
  assert.equal(event.failureKind,kind);assert.equal(event.termination,kind==='worker_exit'?'confirmed':'unconfirmed');
 }
 assert.equal((await send(body)).body.request.status,'failed');assert.equal((await audit.list()).length,before+1);
});

for (const state of ['destroyed', 'ended'] as const) test(`canonical native ${state} input fails without transport delivery or an inference record`, async () => {
 await runtime.stopAIRuntime(0); child = new Child(); runtime = newRuntime(); await runtime.loadCapability('image');
 const body = await seed();
 if (state === 'destroyed') { child.stdin.destroy(); await until(() => child.stdin.closed, () => once(child.stdin, 'close')); }
 else { child.stdin.end(); await until(() => child.stdin.writableFinished, () => once(child.stdin, 'finish')); assert.equal(child.stdin.destroyed, false); }
 const before = (await audit.list()).length; const wireCount = child.wires.length;
 const result = await send(body); await audit.flush();
 assert.equal(child.wires.length, wireCount, 'native _write received no operation');
 assert.equal(result.body.request.status, 'failed');
 assert.equal(chatRequestSnapshots(body.requestId)[0].status, 'failed');
 const canonical = (await conversations.loadWorkspace('user')).workspace.conversations.find(c => c.id === body.conversationId)!;
 assert.equal(canonical.messages.length, 2, 'existing failure publication and ownership finalization remain intact');
 assert.equal((await audit.list()).length, before);
 assert.equal((await send(body)).body.request.status, 'failed');
 assert.equal(child.wires.length, wireCount);
 assert.equal((await audit.list()).length, before);
});

for (const [capability, trigger, expected] of [
 ['image', 'swap-trend', /moving more data from memory to disk/i],
 ['vision', 'headroom', /enough free memory/i],
 ['image', 'telemetry', /confirm.*memory/i],
 ['vision', 'swap', /using disk space/i],
] as const) test(`Mac ${capability} explains ${trigger} and how to retry without dispatch or an inference failure`, async () => {
 await runtime.stopAIRuntime(0);
 child = new Child();
 runtime = createAIRuntime({
  clock, fixtureOptionalModels: { image: 'synthetic', vision: 'synthetic' },
  spawn: (() => child) as never, exists: () => true, canAcceptOptionalWork: () => true,
  sampleOptionalPolicy: async () => ({heavyWorkAllowed:false, trigger, reason:'synthetic private detail'}),
 });
 const before = (await audit.list()).length;
 const body = await seed('synthetic media prompt', capability);
 const response = await send(body);
 const request = response.body.request;
 assert.equal(request?.status, 'failed', JSON.stringify(response.body));
 const saved = (await conversations.loadWorkspace('user')).workspace.conversations.find(c => c.id === body.conversationId)!.messages.at(-1)!;
 assert.equal(saved.content, request.assistant.content);
 assert.equal(saved.error, saved.content);
 assert.equal(child.wires.length, 0);
 await audit.flush();
 assert.equal((await audit.list()).length, before);
 assert.match(saved.content, expected);
 assert.match(saved.content, capability === 'image' ? /Imagine/ : /Vision/);
 assert.match(saved.content, /try .*again/i);
 assert.doesNotMatch(JSON.stringify(request), /RAM Police|local-mlx|provider failed|synthetic private detail/);
});

test('Imagine offers a smaller size when the extra memory check prevents generation', async () => {
 await runtime.stopAIRuntime(0);
 child = new Child();
 runtime = newRuntime(async () => ({policy:{heavyWorkAllowed:false,reason:'synthetic private detail'}} as RamPoliceStatus));
 const before = (await audit.list()).length;
 const body = {...await seed(), width:1536, height:1024};
 const response = await send(body);
 assert.equal(response.body.request?.status, 'failed', JSON.stringify(response.body));
 assert.match(response.body.request.assistant.content, /Imagine.*smaller size.*try again/);
 assert.doesNotMatch(JSON.stringify(response.body.request), /local-mlx|synthetic private detail/);
 assert.equal(child.wires.some(w => w.op === 'image'), false);
 await audit.flush();
 assert.equal((await audit.list()).length, before);
});

test('Imagine model switch reports the previous resident through a memory refusal until explicit unload', async () => {
 await runtime.stopAIRuntime(0);
 child=new Child();
 const a={id:'a',name:'Same label',profile:'flux2-klein-4b-4bit-mlx' as const,available:true};
 const b={...a,id:'b',profile:'flux2-klein-9b-8bit-mlx' as const};
 let image: typeof a | typeof b = a;
 let revision = 1;
 let assigned=true,workspace=true;
 const {bindMediaModelLibrary}=await import('./mediaModelBindings.js');
 bindMediaModelLibrary({
  getSelectedMediaModels:()=>assigned ? {image} : {},refreshMediaAvailability:async()=>assigned ? {image} : {},
  captureMediaRequest:()=>({profile:image.profile,check:()=>{}}),
  resolveMediaSelection:async()=>{
   const current=revision;
   return {...image,modelFingerprint:image.id+current,modelPath:'/synthetic/'+image.id,
    checkWorkspace:()=>{if(!workspace)throw Error('workspace')},
    check:()=>{if(!workspace||!assigned||current!==revision)throw Error('changed')},publish:commit=>commit()};
  },
 });
 let headroomGb=1;
 runtime=createAIRuntime({clock,exists:()=>true,canAcceptOptionalWork:()=>true,
  sampleOptionalPolicy:async()=>({heavyWorkAllowed:true,reason:'synthetic'}),
  sampleImageMemory:async()=>({headroomGb,policy:{heavyWorkAllowed:true,emergencyReserveGb:2}} as RamPoliceStatus)});
 await runtime.loadCapability('image');
 const status=runtime.getAIRuntimeStatus;
 assert.equal(status().imageLoaded,true);
 assert.ok(!status().previousImageLoaded);
 image=b;
 const response=await send(await seed());
 assert.equal(response.body.request.status,'failed');
 assert.equal(status().imageLoaded,false);
 assert.equal(status().previousImageLoaded,true);
 assert.match(response.body.request.assistant.content,/Imagine.*model.*Models.*Unload.*try again/i);
 assert.doesNotMatch(response.body.request.assistant.content,/image size|provider failed|synthetic/i);
 assert.deepEqual(child.wires.map(w=>w.op),['health','load_capability']);
 await runtime.unloadCapability('image');
 assert.ok(!status().previousImageLoaded);
 assert.equal(status().imageLoaded,false);
 headroomGb=128;
 await runtime.loadCapability('image');
 assert.equal(status().imageLoaded,true);
 assert.ok(!status().previousImageLoaded);
 assert.deepEqual(child.wires.map(w=>w.op),['health','load_capability','unload_capability','load_capability']);
 // Same folder, label and ID. Only new bytes were approved.
 revision++;
 headroomGb=1;
 await assert.rejects(runtime.loadCapability('image'));
 assert.equal(status().imageLoaded,false);
 assert.equal(status().previousImageLoaded,true);
 headroomGb=128;
 await runtime.loadCapability('image');
 assert.equal(status().imageLoaded,true);
 assert.equal(status().previousImageLoaded,false);
 assigned=false;
 assert.equal(status().imageLoaded,false);
 assert.equal(status().previousImageLoaded,true);
 assert.equal(status().imageModel,undefined);
 workspace=false;
 assert.equal(status().previousImageLoaded,false);
 workspace=true;
 await runtime.unloadCapability('image');
 assert.equal(status().previousImageLoaded,false);
});
