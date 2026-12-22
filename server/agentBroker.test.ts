import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test, { mock } from 'node:test';
const lane=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'runtime-broker-'))), data=path.join(lane,'data');
mock.method(os,'homedir',()=>lane);
const stub=(name:string,namedExports:Record<string,unknown>)=>mock.module(new URL(`./${name}.ts`,import.meta.url).href,{namedExports});
const config=await import('./config.js');
stub('config',{...config,readConfig:async()=>({dataRoot:data})});
stub('supervisor',{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'})});
const coding=await import('./codingAgent.js');
let scopeHook: (()=>Promise<void>) | undefined;
let calls=0;let readHook:((input:Parameters<typeof coding.listProjectTree>[0])=>Promise<unknown>)|undefined;
stub('codingAgent',{...coding,inspectProjectTreeScope:async(input:Parameters<typeof coding.inspectProjectTreeScope>[0])=>{const value=await coding.inspectProjectTreeScope(input);await scopeHook?.();return value;},listProjectTree:async(input:Parameters<typeof coding.listProjectTree>[0])=>{calls++;return readHook?readHook(input):coding.listProjectTree(input);}});
const permissions=await import('./permissions.js');
const {openAgentSessions,validateAgentSessions,recoverAgentSessions}=await import('./agentSessions.js');
const {parseAgentSessionStore,parseEnvelope,envelopeSubset}=await import('./agentSessionContracts.js');
const {durableWrite}=await import('./lifecycleStoreIO.js');
const {createTreeBroker,treeCapability,modelTreeDefinition,decodeRuntimeReply,runRuntimeTurn}=await import('./agentBroker.js');
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const exec=promisify(execFile);
async function fixture(granted=true,write?:typeof durableWrite, provider: {provider:string;model:string;runtime:string}|null=null, extraGrants: import('./agentSessionContracts.js').TreeGrant[]=[]){
 calls=0;readHook=undefined;scopeHook=undefined;
 const repo=await fs.mkdtemp(path.join(lane,'repo-'));await fs.mkdir(path.join(repo,'src'));await fs.mkdir(path.join(repo,'other'));await fs.writeFile(path.join(repo,'src/a.ts'),'synthetic');
 await exec('/usr/bin/git',['-C',repo,'init','-b','main']);
 await exec('/usr/bin/git',['-C',repo,'add','--','src/a.ts']);
 await exec('/usr/bin/git',['-C',repo,'-c','user.name=synthetic','-c','user.email=synthetic@invalid','commit','--allow-empty','-m','fixture']);
 const project=await coding.registerProject({path:repo,allowedRoots:['src']});
 const approval=await permissions.grantProject({projectId:project.id,path:repo,allowedRoots:['src']});
 const tree=await coding.listProjectTree({projectId:project.id,directory:'src'});
 const root=await fs.mkdtemp(path.join(lane,'root-'));await fs.mkdir(path.join(root,'conversations'));
 const workspace={schemaVersion:1,access:'admin',revision:1,savedAt:1,currentId:'c',conversations:[{id:'c',title:'fixture',createdAt:1,updatedAt:1,messages:[{id:'u',role:'user',content:'list source files',createdAt:1}]}]};
 await fs.writeFile(path.join(root,'conversations/admin.json'),JSON.stringify(workspace));
 const owner=await openAgentSessions(root,{write});
 const grant={capability:'coding.project.tree' as const,version:1 as const,operation:'list' as const,projectId:project.id,roots:[path.join(repo,'src')],approvalScope:tree.scope,grantedAt:approval.grantedAt,policyRef:'coding.task.create'};
 const s=await owner.admit({origin:{access:'admin',conversationId:'c',messageId:'u',sha256:hash('list source files')},envelope:{principal:'local-owner',approval:'unenabled',capabilities:granted?[grant,...extraGrants]:[]},provider});await owner.start(s.id);
 const broker=createTreeBroker(owner,s.id);const slot=broker.reserve();
 const request={type:'CALL',callId:slot,capability:'coding.project.tree',version:1,operation:'list',arguments:{projectId:project.id,directory:'src'}};
 return {repo,root,project,owner,s,broker,slot,request,grant};
}
test('single authoritative definition projects no executor; real scoped read has ordered durable evidence and no payload persistence',async()=>{
 const f=await fixture();assert.equal(treeCapability.network,'none');assert.equal(treeCapability.effect,'read-only');
 assert.equal(JSON.stringify(modelTreeDefinition()).includes('execute'),false);
 const result=await f.broker.dispatch(f.slot,f.request);assert.equal(result.outcome,'completed');assert.equal(calls,1);
 assert.deepEqual(result.result?.entries.map(e=>e.path),['src/a.ts']);
 const session=(await f.owner.snapshot())!.sessions[0];assert.deepEqual(session.events.map(e=>e.kind),['ENVELOPE_ADMITTED','RUNNING','REQUESTED','ATTEMPTED','COMPLETED']);
 assert.equal(JSON.stringify(session).includes('src/a.ts'),false);
 assert.deepEqual({capability:session.calls[0].capability,operation:session.calls[0].operation,grantIndex:session.calls[0].grantIndex},{capability:'coding.project.tree',operation:'list',grantIndex:0});
 assert.deepEqual(await f.broker.dispatch(f.slot,f.request),result);assert.equal(calls,1);
 assert.equal((await f.broker.dispatch(f.slot,{...f.request,arguments:{...f.request.arguments,directory:'other'}})).outcome,'denied');assert.equal(calls,1);
});
for(const variation of ['unlisted','operation','version','network','missing','type','identity','traversal','absolute','sibling','prefix','case','normalization','project','roots'])test(`refuse ${variation} with zero executor calls`,async()=>{
 const f=await fixture();const r:Record<string,unknown>=structuredClone(f.request);const args=r.arguments as Record<string,unknown>;
 if(variation==='unlisted')r.capability='shell';if(variation==='operation')r.operation='write';if(variation==='version')r.version=2;
 if(variation==='network')r.network='fetch';if(variation==='missing')delete args.directory;if(variation==='type')args.directory=7;
 if(variation==='identity')r.callId='wrong';if(variation==='traversal')args.directory='src/../other';if(variation==='absolute')args.directory=path.join(f.repo,'src');
 if(variation==='sibling')args.directory='other';if(variation==='prefix')args.directory='src-other';if(variation==='case')args.directory='SRC';
 if(variation==='normalization')args.directory='./src';if(variation==='project')args.projectId='other';if(variation==='roots')args.roots=['/'];
 const result=await f.broker.dispatch(f.slot,r);assert.equal(result.outcome,'denied');assert.equal(calls,0);
});
test('missing grant, revoked grant, other approved project, and symlink all deny without tree enumeration',async()=>{
 let f=await fixture(false);assert.equal((await f.broker.dispatch(f.slot,f.request)).outcome,'denied');assert.equal(calls,0);
 f=await fixture();await permissions.revokeProject(f.project.id);assert.equal((await f.broker.dispatch(f.slot,f.request)).outcome,'denied');assert.equal(calls,0);
 f=await fixture();const other=await fixture();calls=0;assert.equal((await f.broker.dispatch(f.slot,{...f.request,arguments:{projectId:other.project.id,directory:'src'}})).outcome,'denied');assert.equal(calls,0);
 f=await fixture();await fs.symlink(path.join(f.repo,'other'),path.join(f.repo,'src/link'));assert.equal((await f.broker.dispatch(f.slot,{...f.request,arguments:{...f.request.arguments,directory:'src/link'}})).outcome,'denied');assert.equal(calls,0);
});
for(const invalid of ['outside','absolute','duplicate','shape','excess','binary'])test(`invalid ${invalid} executor result is never success`,async()=>{
 const f=await fixture();const valid=await coding.listProjectTree(f.request.arguments);
 readHook=async()=>{
  if(invalid==='shape')return {ok:true};if(invalid==='binary')return Buffer.from('bad');
  if(invalid==='outside')return {...valid,entries:[{path:'other/secret.ts',name:'secret.ts',kind:'file'}]};
  if(invalid==='absolute')return {...valid,entries:[{path:'/etc/passwd',name:'passwd',kind:'file'}]};
  if(invalid==='duplicate')return {...valid,entries:[...valid.entries,...valid.entries]};
  return {...valid,entries:Array.from({length:201},(_,i)=>({path:`src/${i}.ts`,name:`${i}.ts`,kind:'file'}))};
 };
 const result=await f.broker.dispatch(f.slot,f.request);assert.equal(result.outcome,'failed');assert.equal(result.result,undefined);assert.equal((await f.owner.snapshot())!.sessions[0].calls[0].outcome,'failed');
});
function barrier(){let release!:()=>void;const promise=new Promise<void>(r=>{release=r;});return {promise,release};}
for(const cancel of [true,false])test(`during read ${cancel?'Stop':'revocation'} aborts and suppresses late results, queued calls never execute`,async()=>{
 const f=await fixture(),entered=barrier(),resume=barrier();let signal:AbortSignal|undefined;
 readHook=async input=>{signal=input.signal;entered.release();await resume.promise;return coding.listProjectTree(f.request.arguments);};
 const first=f.broker.dispatch(f.slot,f.request);await entered.promise;
 const slot=f.broker.reserve();const queued=f.broker.dispatch(slot,{...f.request,callId:slot});
 if(cancel)await f.owner.cancel(f.s.id);else await permissions.revokeProject(f.project.id);
 const aborted=signal?.aborted;resume.release();assert.equal(aborted,true);
 const outcome=await first;assert.notEqual(outcome.outcome,'completed');assert.equal(outcome.result,undefined);assert.notEqual((await queued).outcome,'completed');assert.equal(calls,1);
 assert.notEqual((await f.broker.dispatch(f.slot,f.request)).outcome,'completed');assert.equal(calls,1);
});
test('cancelled before dispatch and unavailable origin both cause zero executor calls',async()=>{
 let f=await fixture();await f.owner.cancel(f.s.id);assert.notEqual((await f.broker.dispatch(f.slot,f.request)).outcome,'completed');assert.equal(calls,0);
 f=await fixture();await fs.unlink(path.join(f.root,'conversations/admin.json'));assert.equal((await f.broker.dispatch(f.slot,f.request)).outcome,'denied');assert.equal(calls,0);
});
for(const failAt of ['REQUESTED','ATTEMPTED','COMPLETED'])test(`event write failure ${failAt} prevents successful publication`,async()=>{
 let armed=false;
 const f=await fixture(true,async(...args)=>{if(armed && JSON.parse(args[2]).sessions[0].events.at(-1).kind===failAt)throw new Error('synthetic event failure');await durableWrite(...args);});armed=true;
 const outcome=await f.broker.dispatch(f.slot,f.request);assert.notEqual(outcome.outcome,'completed');assert.equal(outcome.result,undefined);assert.equal(calls,failAt==='COMPLETED'?1:0);
 await assert.rejects(f.owner.flush());
 const disk=JSON.parse(await fs.readFile(path.join(f.root,'agent-sessions/store.json'),'utf8'));assert.notEqual(disk.sessions[0].calls[0]?.outcome,'completed');
});
test('strict whole-response decoder; no code fences/prose/extra authority; bounded calls and immutable metadata',async()=>{
 const f=await fixture();assert.deepEqual(decodeRuntimeReply(JSON.stringify(f.request)),f.request);
 for(const text of ['hello',`Here is JSON: ${JSON.stringify(f.request)}`,'```json\n'+JSON.stringify(f.request)+'\n```',JSON.stringify({...f.request,effect:'write'}),JSON.stringify({type:'FINAL',text:'ok',grant:true})])assert.throws(()=>decodeRuntimeReply(text));
 assert.throws(()=>Object.assign(treeCapability,{effect:'write'}));
 f.broker.reserve();f.broker.reserve();f.broker.reserve();assert.throws(()=>f.broker.reserve(),/limit/);assert.equal(calls,0);
});
function fakeProvider(reply:(messages:import('./modelProvider.js').AIRuntimeMessage[],signal?:AbortSignal)=>Promise<string>){
 const requests:import('./modelProvider.js').AIRuntimeMessage[][]=[];let counts=0;
 const provider={id:'synthetic',status:()=>({state:'ready' as const,loaded:true,model:'synthetic',runtime:'mlx-lm' as const,reasoningAvailable:true,visionAvailable:false,imageAvailable:false,contextWindowTokens:8192}),
 countTokens:async()=>{counts++;return {promptTokens:500,contextWindowTokens:8192};},
 chat:async(messages:import('./modelProvider.js').AIRuntimeMessage[],_max?:number,_mode?:import('./modelProvider.js').AIRuntimeMode,_thinking?:number,_require?:boolean,signal?:AbortSignal)=>{requests.push(structuredClone(messages));return {ok:true as const,text:await reply(messages,signal),model:'synthetic',runtime:'mlx-lm' as const,mode:'chat' as const,thinkingHidden:true};}};
 return {provider,requests,get counts(){return counts;}};
}
const providerIdentity={provider:'synthetic',model:'synthetic',runtime:'mlx-lm'};
test('explicit Runtime turn reuses original task and validated result, counts full context, never completes Conversation itself',async()=>{
 const f=await fixture(true,undefined,providerIdentity);let steps=0;
 const fake=fakeProvider(async messages=>{steps++;if(steps===2)return JSON.stringify({type:'FINAL',text:'one file'});
  const slot=JSON.parse(messages.at(-1)!.content).callId;return JSON.stringify({...f.request,callId:slot});});
 const result=await runRuntimeTurn(f.owner,f.s.id,fake.provider);
 assert.deepEqual(result,{outcome:'answer_proposed',text:'one file'});assert.equal(calls,1);assert.equal(fake.counts,2);
 assert.match(JSON.stringify(fake.requests[1]),/TOOL_RESULT/);assert.match(JSON.stringify(fake.requests[1]),/list source files/);
 assert.equal(JSON.stringify(fake.requests).includes(f.repo),false);
 assert.equal((await f.owner.snapshot())!.sessions[0].lifecycle,'running');
 await assert.rejects(runRuntimeTurn(f.owner,f.s.id,fake.provider),/already used/);
});
test('provider prose, context overflow, unavailable origin and cancellation never cause tool execution or reinsertion',async()=>{
 let f=await fixture(true,undefined,providerIdentity);const prose=fakeProvider(async()=>`I might call ${JSON.stringify(f.request)}`);
 await assert.rejects(runRuntimeTurn(f.owner,f.s.id,prose.provider));assert.equal(calls,0);
 f=await fixture(true,undefined,providerIdentity);const overflow=fakeProvider(async()=>'{"type":"FINAL","text":"no"}');overflow.provider.countTokens=async()=>({promptTokens:9000,contextWindowTokens:8192});
 await assert.rejects(runRuntimeTurn(f.owner,f.s.id,overflow.provider),/context/);assert.equal(overflow.requests.length,0);
 f=await fixture(true,undefined,providerIdentity);await fs.unlink(path.join(f.root,'conversations/admin.json'));const unavailable=fakeProvider(async()=>'{"type":"FINAL","text":"no"}');
 await assert.rejects(runRuntimeTurn(f.owner,f.s.id,unavailable.provider));assert.equal(unavailable.requests.length,0);assert.equal(calls,0);
 f=await fixture(true,undefined,providerIdentity);const late=fakeProvider(async messages=>{await f.owner.cancel(f.s.id);return JSON.stringify({...f.request,callId:JSON.parse(messages.at(-1)!.content).callId});});
 await assert.rejects(runRuntimeTurn(f.owner,f.s.id,late.provider));assert.equal(late.requests.length,1);assert.equal(calls,0);
});
test('revoked after executor result never reinserts or asks model again',async()=>{
 const f=await fixture(true,undefined,providerIdentity);
 readHook=async()=>{const tree=await coding.listProjectTree(f.request.arguments);await permissions.revokeProject(f.project.id);return tree;};
 const fake=fakeProvider(async messages=>JSON.stringify({...f.request,callId:JSON.parse(messages.at(-1)!.content).callId}));
 assert.equal((await runRuntimeTurn(f.owner,f.s.id,fake.provider)).outcome,'failed');assert.equal(fake.requests.length,1);assert.equal(calls,1);
});
test('ordinary Chat has no broker import or Runtime protocol branch',async()=>{
 const ordinary=await fs.readFile(new URL('./routes/aiRuntime.ts',import.meta.url),'utf8');
 assert.equal(/agentBroker|runRuntimeTurn|decodeRuntimeReply/.test(ordinary),false);
});
test('revocation during final asynchronous scope preflight invokes no executor',async()=>{
 const f=await fixture();let checks=0;
 scopeHook=async()=>{if(++checks===3)await permissions.revokeProject(f.project.id);};
 assert.notEqual((await f.broker.dispatch(f.slot,f.request)).outcome,'completed');assert.equal(calls,0);assert.equal(checks,3);
});
test('all retained result authorities are checked, including an earlier different project',async()=>{
 const earlier=await fixture();const f=await fixture(true,undefined,providerIdentity,[earlier.grant]);let step=0;
 const fake=fakeProvider(async messages=>{step++;return JSON.stringify({...f.request,callId:JSON.parse(messages.at(-1)!.content).callId,arguments:{projectId:step===1?earlier.project.id:f.project.id,directory:'src'}});});
 let counts=0;fake.provider.countTokens=async()=>{if(++counts===3)await permissions.revokeProject(earlier.project.id);return {promptTokens:500,contextWindowTokens:8192};};
 await assert.rejects(runRuntimeTurn(f.owner,f.s.id,fake.provider));assert.equal(fake.requests.length,2);assert.equal(calls,2);
});
for(const stop of [true,false])test(`authority changes during COMPLETED persistence: ${stop?'Stop':'revoke'} prevents publication and reinsertion`,async()=>{
 let armed=false;
 const f:Awaited<ReturnType<typeof fixture>>=await fixture(true,async(...args)=>{
  if(armed && JSON.parse(args[2]).sessions[0].events.at(-1).kind==='COMPLETED') {
   // Stop's synchronous fence takes effect before its queued event can persist.
   if(stop)void f.owner.cancel(f.s.id);else await permissions.revokeProject(f.project.id);
  }
  await durableWrite(...args);
 },providerIdentity);armed=true;
 const fake=fakeProvider(async messages=>JSON.stringify({...f.request,callId:JSON.parse(messages.at(-1)!.content).callId}));
 if(stop)await assert.rejects(runRuntimeTurn(f.owner,f.s.id,fake.provider));
 else assert.notEqual((await runRuntimeTurn(f.owner,f.s.id,fake.provider)).outcome,'completed');
 assert.equal(fake.requests.length,1);assert.equal(calls,1);
 assert.equal(fake.requests.some(messages=>messages.some(m=>m.content.includes('TOOL_RESULT'))),false);
});
test('missing or changed provider identity refuses without fallback or executor',async()=>{
 for(const unavailable of ['stopped','wrong-model','missing-binding']) {
  const f=await fixture(true,undefined,unavailable==='missing-binding'?null:providerIdentity);
  const fake=fakeProvider(async()=>'{"type":"FINAL","text":"no"}');const status=fake.provider.status();
  if(unavailable==='stopped')fake.provider.status=()=>({...status,loaded:false});
  if(unavailable==='wrong-model')fake.provider.status=()=>({...status,model:'different'});
  await assert.rejects(runRuntimeTurn(f.owner,f.s.id,fake.provider),/provider unavailable/);assert.equal(fake.requests.length,0);assert.equal(calls,0);
 }
});

test('audit: fabricated shell/exec remains truthful denied evidence across reload without replay',async()=>{
 const f=await fixture();const envelope=structuredClone(f.s.envelope);
 assert.equal((await f.broker.dispatch(f.slot,{...f.request,capability:'shell',operation:'exec'})).outcome,'denied');
 assert.equal(calls,0);
 const disk=(await validateAgentSessions(f.root))!;const s=disk.sessions[0];
 assert.deepEqual({capability:s.calls[0].capability,operation:s.calls[0].operation,grantIndex:s.calls[0].grantIndex,outcome:s.calls[0].outcome},{capability:'shell',operation:'exec',grantIndex:null,outcome:'denied'});
 assert.deepEqual(s.events.slice(-2).map(e=>[e.kind,e.callId]),[['REQUESTED',f.slot],['DENIED',f.slot]]);
 assert.deepEqual(s.envelope,envelope);
 const recovery=await recoverAgentSessions(f.root);assert.equal(recovery[0].runnable,false);assert.deepEqual(recovery[0].effectiveCapabilities,[]);assert.equal(calls,0);
 await f.owner.close();
 const reloaded=await exec(process.execPath,['--import','tsx','--input-type=module','-e',`
  import os from 'node:os';import {mock} from 'node:test';import assert from 'node:assert/strict';
  mock.method(os,'homedir',()=>process.argv[2]);
  const {openAgentSessions,validateAgentSessions}=await import('./server/agentSessions.ts');
  const {createTreeBroker}=await import('./server/agentBroker.ts');
  const owner=await openAgentSessions(process.argv[1]);const session=(await validateAgentSessions(process.argv[1])).sessions[0];
  await assert.rejects(owner.requireRunnable(session.id));
  const broker=createTreeBroker(owner,session.id),slot=broker.reserve();
  const outcome=await broker.dispatch(slot,{type:'CALL',callId:slot,capability:'shell',version:1,operation:'exec',arguments:{projectId:'historical',directory:'src'}});
  assert.equal(outcome.outcome,'denied');assert.equal(session.calls[0].capability,'shell');
  assert.deepEqual((await validateAgentSessions(process.argv[1])).sessions[0],session);
  await owner.close();console.log('historical evidence retained; fresh process refuses execution');
 `,f.root,lane]);
 assert.match(reloaded.stdout,/fresh process refuses execution/);
 assert.deepEqual((await validateAgentSessions(f.root))!.sessions[0].calls,s.calls);assert.equal(calls,0);
});
test('audit: unsupported tree/write is recorded as write with no granted binding',async()=>{
 const f=await fixture();assert.equal((await f.broker.dispatch(f.slot,{...f.request,operation:'write'})).outcome,'denied');
 const c=(await validateAgentSessions(f.root))!.sessions[0].calls[0];
 assert.equal(c.capability,'coding.project.tree');assert.equal(c.operation,'write');assert.equal(c.grantIndex,null);assert.equal(c.outcome,'denied');assert.equal(calls,0);
});
test('audit: unsupported version is bound by complete request digest without schema expansion',async()=>{
 const f=await fixture();const request={...f.request,version:2};
 assert.equal((await f.broker.dispatch(f.slot,request)).outcome,'denied');
 const disk=(await validateAgentSessions(f.root))!,c=disk.sessions[0].calls[0];
 assert.equal(c.capability,'coding.project.tree');assert.equal(c.operation,'list');assert.equal(c.grantIndex,null);assert.equal(calls,0);
 assert.equal(c.targetDigest,hash(JSON.stringify(decodeRuntimeReply(JSON.stringify(request)))));
 assert.notEqual(c.targetDigest,hash(JSON.stringify(decodeRuntimeReply(JSON.stringify(f.request)))));
 assert.equal(disk.schemaVersion,1);assert.deepEqual(Object.keys(c).sort(),['capability','executor','grantIndex','id','operation','outcome','result','targetDigest'].sort());
});
test('audit: historical unknown identity is evidence only; grant and subset parsers stay closed',async()=>{
 const f=await fixture();await f.broker.dispatch(f.slot,{...f.request,capability:'shell',operation:'exec'});
 const disk=(await validateAgentSessions(f.root))!;const s=disk.sessions[0];
 const parsedCall=parseAgentSessionStore(disk).sessions[0].calls[0];assert.ok('capability' in parsedCall);assert.equal(parsedCall.capability,'shell');
 assert.equal(modelTreeDefinition().capability,'coding.project.tree');assert.equal(modelTreeDefinition().operation,'list');
 assert.deepEqual(s.envelope.capabilities,[f.grant]);
 const forged=structuredClone(disk);forged.sessions[0].calls[0].grantIndex=0;
 assert.throws(()=>parseAgentSessionStore(forged));
 const unknown={...s.envelope,capabilities:[{...f.grant,capability:'shell',operation:'exec'}]};
 assert.throws(()=>parseEnvelope(unknown));
 assert.throws(()=>envelopeSubset(unknown as typeof s.envelope,s.envelope));
 assert.equal(envelopeSubset({...s.envelope,capabilities:[]},s.envelope),true);
 assert.equal(envelopeSubset(s.envelope,{...s.envelope,capabilities:[]}),false);assert.equal(calls,0);
});
test('audit: malformed identity is refused without sanitized or injected evidence',async()=>{
 const f=await fixture();
 for(const field of ['capability','operation'] as const) {
  for(const value of ['', 'shell\n', 'shell\r', 'shell\u0000', 'shell\u007f', 'shell exec', 'shell"exec', 'é', 'x'.repeat(field==='capability'?81:41)]) {
   const request={...f.request,[field]:value};
   assert.equal((await f.broker.dispatch(f.slot,request)).outcome,'denied');
   assert.equal((await validateAgentSessions(f.root))!.sessions[0].calls.length,0);
   assert.throws(()=>decodeRuntimeReply(JSON.stringify(request)));
  }
 }
 assert.equal(calls,0);
});

const stopTarget=(f:Awaited<ReturnType<typeof fixture>>)=>({sessionId:f.s.id,incarnation:f.s.incarnation});
const tick=()=>new Promise<void>(r=>setImmediate(r));
test('1D Stop before dispatch settles durably, double Stop is idempotent and stale incarnation cannot hit work',async()=>{
 const f=await fixture();
 await assert.rejects(f.owner.stop({...stopTarget(f),incarnation:'ai_00000000-0000-4000-8000-000000000000'}));
 assert.equal(f.owner.executionSignal(f.s.id).aborted,false);
 const stopped=await f.owner.stop(stopTarget(f));assert.equal(stopped.lifecycle,'cancelled');
 const bytes=await fs.readFile(path.join(f.root,'agent-sessions/store.json'),'utf8');
 assert.equal((await f.owner.stop(stopTarget(f))).lifecycle,'cancelled');
 assert.equal(await fs.readFile(path.join(f.root,'agent-sessions/store.json'),'utf8'),bytes);
 assert.notEqual((await f.broker.dispatch(f.slot,f.request)).outcome,'completed');assert.equal(calls,0);
});
test('1D Stop waits for observed active exit and queued work cannot start',async()=>{
 const f=await fixture(),entered=barrier(),resume=barrier();let signal:AbortSignal|undefined;
 readHook=async input=>{signal=input.signal;entered.release();await resume.promise;return coding.listProjectTree(f.request.arguments);};
 const active=f.broker.dispatch(f.slot,f.request);await entered.promise;
 const slot=f.broker.reserve(),queued=f.broker.dispatch(slot,{...f.request,callId:slot});
 let settled=false;const stopped=f.owner.stop(stopTarget(f)).then(s=>{settled=true;return s;});
 await tick();assert.equal(signal?.aborted,true);assert.equal(settled,false);
 await f.owner.flush();assert.equal((await f.owner.snapshot())!.sessions[0].lifecycle,'cancelling');
 resume.release();assert.notEqual((await active).outcome,'completed');assert.notEqual((await queued).outcome,'completed');
 assert.equal((await stopped).lifecycle,'cancelled');assert.equal(calls,1);
 const s=(await validateAgentSessions(f.root))!.sessions[0];assert.equal(s.calls[0].outcome,'completed');assert.equal(s.events.at(-1)!.kind,'CANCEL_SETTLED');
 assert.equal(s.events.some(e=>e.kind==='SESSION_COMPLETED'),false);
});
test('1D client detach/rejoin observes one backend execution and later explicit Stop cancels that session',async()=>{
 const f=await fixture(),entered=barrier(),resume=barrier();let signal:AbortSignal|undefined;
 readHook=async input=>{signal=input.signal;entered.release();await resume.promise;return coding.listProjectTree(f.request.arguments);};
 let client:typeof f.broker|undefined=f.broker;const active=client.dispatch(f.slot,f.request);await entered.promise;
 client=undefined;await tick();assert.equal(signal?.aborted,false);
 const rejoined=createTreeBroker(f.owner,f.s.id);const duplicate=rejoined.dispatch(f.slot,f.request);assert.equal(calls,1);
 const stopped=f.owner.stop(stopTarget(f));await tick();assert.equal(signal?.aborted,true);resume.release();
 assert.notEqual((await active).outcome,'completed');assert.notEqual((await duplicate).outcome,'completed');await stopped;assert.equal(calls,1);
});
test('1D shutdown waits for owned work then records interruption instead of early clean settlement',async()=>{
 const f=await fixture(),entered=barrier(),resume=barrier();let signal:AbortSignal|undefined;
 readHook=async input=>{signal=input.signal;entered.release();await resume.promise;return coding.listProjectTree(f.request.arguments);};
 const active=f.broker.dispatch(f.slot,f.request);await entered.promise;
 let closed=false;const closing=f.owner.close().then(()=>{closed=true;});
 await tick();assert.equal(signal?.aborted,true);assert.equal(closed,false);
 await assert.rejects(f.owner.admit({origin:f.s.origin,envelope:f.s.envelope,provider:null}),/closed/);
 resume.release();assert.notEqual((await active).outcome,'completed');await closing;
 const s=(await validateAgentSessions(f.root))!.sessions[0];assert.equal(s.lifecycle,'interrupted');assert.equal(s.calls[0].outcome,'completed');
 assert.equal((await recoverAgentSessions(f.root))[0].runnable,false);
});
test('1D shutdown deadline preserves unsettled evidence and blocks clean close',async()=>{
 const f=await fixture(),entered=barrier(),resume=barrier();readHook=async()=>{entered.release();await resume.promise;return coding.listProjectTree(f.request.arguments);};
 const active=f.broker.dispatch(f.slot,f.request);await entered.promise;
 await assert.rejects(f.owner.close(10),/drain/);
 assert.equal((await validateAgentSessions(f.root))!.sessions[0].calls[0].outcome,'attempted');
 await assert.rejects(f.owner.flush());resume.release();await active;
 assert.equal((await recoverAgentSessions(f.root))[0].calls[0].outcome,'unknown');
});
test('1D provider Stop waits for correlated acknowledgement, competing turn cannot execute',async()=>{
 const f=await fixture(true,undefined,providerIdentity),entered=barrier(),resume=barrier();let signal:AbortSignal|undefined;
 const fake=fakeProvider(async(_messages,s)=>{signal=s;entered.release();await resume.promise;throw Object.assign(new Error('cancelled'),{cancelled:true});});
 const active=runRuntimeTurn(f.owner,f.s.id,fake.provider);const observed=assert.rejects(active,/cancelled/);await entered.promise;
 await assert.rejects(runRuntimeTurn(f.owner,f.s.id,fake.provider),/already used/);assert.equal(fake.requests.length,1);
 let settled=false;const stopping=f.owner.stop(stopTarget(f)).then(s=>{settled=true;return s;});await tick();assert.equal(signal?.aborted,true);assert.equal(settled,false);
 resume.release();await observed;assert.equal((await stopping).lifecycle,'cancelled');assert.equal(calls,0);
});
test('1D unconfirmed provider failure after Stop never claims cancellation settled or clean shutdown',async()=>{
 const f=await fixture(true,undefined,providerIdentity),entered=barrier(),resume=barrier();
 const fake=fakeProvider(async()=>{entered.release();await resume.promise;throw new Error('unconfirmed worker retirement');});
 const observed=assert.rejects(runRuntimeTurn(f.owner,f.s.id,fake.provider));await entered.promise;
 const stopping=assert.rejects(f.owner.stop(stopTarget(f)),/unconfirmed/);await tick();resume.release();await observed;await stopping;
 assert.equal((await validateAgentSessions(f.root))!.sessions[0].lifecycle,'cancelling');await assert.rejects(f.owner.close(),/unconfirmed/);
});

test('1D observed late tree completion remains a call receipt without successful session or publication',async()=>{
 const f=await fixture(),entered=barrier(),resume=barrier();
 readHook=async()=>{entered.release();await resume.promise;return coding.listProjectTree(f.request.arguments);};
 const active=f.broker.dispatch(f.slot,f.request);await entered.promise;
 const stopping=f.owner.stop(stopTarget(f));await tick();resume.release();
 const result=await active;assert.notEqual(result.outcome,'completed');assert.equal(result.result,undefined);await stopping;
 const s=(await validateAgentSessions(f.root))!.sessions[0];assert.equal(s.lifecycle,'cancelled');assert.equal(s.calls[0].outcome,'completed');assert.equal(s.terminalResult,null);
 assert.equal(s.calls[0].result && 'kind' in s.calls[0].result ? s.calls[0].result.kind : null,'tree-list');
});
test('1D token-count transport failure during Stop remains unconfirmed until process observation',async()=>{
 const f=await fixture(true,undefined,providerIdentity),entered=barrier(),resume=barrier();
 const fake=fakeProvider(async()=>JSON.stringify({type:'FINAL',text:'unused'}));
 fake.provider.countTokens=async()=>{entered.release();await resume.promise;throw new Error('unconfirmed counting worker retirement');};
 const observed=assert.rejects(runRuntimeTurn(f.owner,f.s.id,fake.provider));await entered.promise;
 const stopping=assert.rejects(f.owner.stop(stopTarget(f)),/unconfirmed/);await tick();resume.release();await observed;await stopping;
 assert.equal(fake.requests.length,0);assert.equal((await validateAgentSessions(f.root))!.sessions[0].lifecycle,'cancelling');await assert.rejects(f.owner.close());
});
test('1D Stop persistence failure fences effects and retains explicit unavailable state',async()=>{
 let armed=false;const f=await fixture(true,async(...args)=>{if(armed&&JSON.parse(args[2]).sessions[0].events.at(-1).kind==='CANCEL_REQUESTED')throw new Error('required Stop write failure');await durableWrite(...args);});armed=true;
 await assert.rejects(f.owner.stop(stopTarget(f)),/required Stop write/);assert.equal(f.owner.executionSignal(f.s.id).aborted,true);
 assert.notEqual((await f.broker.dispatch(f.slot,f.request)).outcome,'completed');assert.equal(calls,0);await assert.rejects(f.owner.flush());await assert.rejects(f.owner.close());
 const recovered=(await recoverAgentSessions(f.root))[0];assert.equal(recovered.lifecycle,'interrupted');assert.equal(recovered.runnable,false);
});
