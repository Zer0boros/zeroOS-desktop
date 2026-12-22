/** Isolated deterministic write-frontier investigation. No real model/effect. */
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {mock} from 'node:test';
import {callerHash} from './callerContracts.js';
import {callerFixture} from './codingCallerFixture.js';
const [root,mode]=process.argv.slice(2);assert.match(path.basename(root),/^nf7-frontier-/);
const io=await import('./lifecycleStoreIO.js');
async function raw(){return {coding:JSON.parse(await fs.readFile(root+'/coding/store.json','utf8')),runtime:JSON.parse(await fs.readFile(root+'/agent-sessions/store.json','utf8')),pe:JSON.parse(await fs.readFile(root+'/permissions/store.json','utf8'))};}
async function hashes(){return Object.fromEntries(await Promise.all(['coding','agent-sessions','permissions'].map(async n=>[n,callerHash((await fs.readFile(root+'/'+n+'/store.json')).toString())])));}
let armed=false, sequence=0, emitted=false, returned=false, hit=false, stopping:Promise<unknown>|undefined;
const timeline:Array<{index:number;rel:string;kind:unknown}>=[];
const [action,number]=mode.split(':');const selected=Number(number);
async function trigger(){
 hit=true;const state=await raw();
 await fs.writeFile(root+'/frontier-proof.json',JSON.stringify({mode,pid:process.pid,hashes:await hashes(),timeline,execution:state.coding.caller.executions[0]}));
 if(action==='crash')process.exit(73);
 if(action==='fail-before'||action==='fail-after')throw new Error('NF7_INJECTED_WRITE_FAILURE');
 if(action==='stop'){
  const e=state.coding.caller.executions[0];stopping=backend.stop({executionId:e.id,sessionId:e.sessionId,incarnation:e.incarnation});
 }
}
const rename=fs.rename.bind(fs);mock.method(fs,'rename',async(from:Parameters<typeof fs.rename>[0],to:Parameters<typeof fs.rename>[1])=>{await rename(from,to);if(armed&&!hit&&sequence===selected&&action==='rename-after'&&String(to).startsWith(root+'/')){hit=true;throw Error('NF7_AFTER_RENAME_BEFORE_DIR_SYNC');}});
mock.module(new URL('./lifecycleStoreIO.ts',import.meta.url).href,{namedExports:{...io,durableWrite:async(r:string,rel:string,bytes:string)=>{
 let v:any;try{v=JSON.parse(bytes);}catch{v=null;}
 const begins=armed&&emitted;
 const tracked=armed&&(returned||begins);if(tracked){returned=true;sequence++;timeline.push({index:sequence,rel,kind:rel==='coding/store.json'?{phase:v.caller.executions[0].phase,access:v.caller.access.length,artifacts:v.artifacts.map((a:any)=>a.allocation?.state)}:rel==='agent-sessions/store.json'?{lifecycle:v.sessions[0].lifecycle,calls:v.sessions[0].calls.map((c:any)=>c.settlement)}:v?.outcome??v?.reason??v?.type});}
 if(tracked&&!hit&&sequence===selected&&action==='fail-before')await trigger();
 await io.durableWrite(r,rel,bytes);
 if(!armed)return;
 if(['runtime-only','both','settled-call','absent'].includes(mode)){
  const found=['runtime-only','settled-call'].includes(mode)?rel==='agent-sessions/store.json'&&v.sessions.some((s:any)=>s.calls.some((c:any)=>c.family==='ACCESS'&&(mode!=='settled-call'||c.settlement==='confirmed'))):rel==='coding/store.json'&&v.caller.access.length===1;
  if(found){await fs.writeFile(root+'/frontier-proof.json',JSON.stringify({mode,pid:process.pid,hashes:await hashes(),timeline}));process.exit(73);}
 }
 if(tracked&&!hit&&sequence===selected&&['crash','stop','fail-after'].includes(action))await trigger();
}}});
await fs.writeFile(root+'/fixture-config.json',JSON.stringify({dataRoot:root,layoutVersion:1}));
const config=await import('./config.js');mock.module(new URL('./config.ts',import.meta.url).href,{namedExports:{...config,configFilePath:()=>root+'/fixture-config.json',readConfig:async()=>({dataRoot:root,layoutVersion:1})}});
const supervisor=await import('./supervisor.js');mock.module(new URL('./supervisor.ts',import.meta.url).href,{namedExports:{...supervisor,canAcceptAIRequests:()=>true,prepareWorkspaceRecoveryPublication:async()=>{}}});
mock.module(new URL('./dataRoot.ts',import.meta.url).href,{namedExports:{acquireDataRootMutation:()=>()=>{}}});
const {ordinaryOperations}=await import('./ordinaryOperations.js');ordinaryOperations.open('running');
const {fileHash}=await import('./codingCheckRunner.js'),{initializeWorkspaceRecoveryObserver}=await import('./codingWorkspaceRecoveryObservation.js');
await initializeWorkspaceRecoveryObserver({path:process.env.ZEROOS_DJOB_HELPER!,sha256:await fileHash(process.env.ZEROOS_DJOB_HELPER!)});
const coding=await import('./codingAgent.js'),pe=await import('./permissions.js'),foundation=await import('./codingCallerFoundation.js'),settlement=await import('./codingCallerSettlement.js');
const {createCodingCallerBackend}=await import('./codingCaller.js');let generations=0,counters=0;let f:ReturnType<typeof callerFixture>;
if(mode!=='inspect'){
 await fs.mkdir(root+'-workspace/src',{recursive:true});if(mode!=='absent')await fs.writeFile(root+'-workspace/src/a.ts','export const n=1;');f=callerFixture(root);Object.assign(f.grant.root,await io.rootIdentity(root+'-workspace'));f.coding.threads[0].turns=[];f.coding.threads[0].revision=0;f.coding.caller.executions=[];f.coding.reservations=[];f.coding.recoverySlots=[];
 for(const d of ['coding/tasks/workspace-artifacts','permissions','agent-sessions'])await fs.mkdir(root+'/'+d,{recursive:true});
 await io.durableWrite(root,'coding/store.json',JSON.stringify(f.coding));await io.durableWrite(root,'permissions/store.json',JSON.stringify(f.pe));await io.durableWrite(root,'agent-sessions/store.json',JSON.stringify({schemaVersion:2,revision:0,sessions:[]}));await fs.writeFile(root+'/fixture.json',JSON.stringify({ids:f.ids,selection:f.execution.selection}));
}else f=callerFixture(root);
const meta=JSON.parse(await fs.readFile(root+'/fixture.json','utf8')),selection=meta.selection;
const provider:import('./codingCaller.js').CallerProvider={id:selection.provider,status:()=>({loaded:true,state:'ready',model:selection.model,runtime:selection.runtime} as import('./mlxRuntime.js').AIRuntimeStatus),countCallerTokens:async()=>{counters++;return{promptTokens:100,contextWindowTokens:131072};},generateCaller:async(messages,tuple,_signal,hooks)=>{generations++;hooks.inspectWire(JSON.stringify(messages));await hooks.contextAdmission.beforeDispatch();await hooks.beforeDispatch();const token=/Current generation token: ([^\n]+)/.exec(messages[0].content)![1],target=await(await import('./codingCallerEvidence.js')).observeCallerTarget((await coding.readCodingWorkspaceStore(root)).workspaces[0].root,'src/a.ts');emitted=true;return{ok:true,provider:tuple.provider,model:tuple.model,runtime:'mlx-lm',mode:tuple.mode,thinkingHidden:true,text:JSON.stringify(mode==='inspect'?{kind:'zer0.caller-response',version:1,type:'FINAL',text:'Explicit continuation only',evidenceIds:[]}:{kind:'zer0.caller-response',version:1,type:'CALL',token,request:{family:'ACCESS',op:'propose',target,extent:'file',operation:'read',profileId:null,reason:'Synthetic selected file'}})};}};
const writer=process.env.ZEROOS_WORKSPACE_TEST_WRITER!,backend=createCodingCallerBackend(root,provider,{writer:{path:writer,sha256:await fileHash(writer)},check:{} as never});
if(mode!=='inspect'){
 armed=true;const accepted=await backend.submit({threadId:meta.ids.thread,expectedRevision:0,idempotencyId:'frontier',requestText:'Synthetic ACCESS proposal',selection,grantIds:[meta.ids.grant],priorEvidenceIds:[],previousExecutionId:null});if(accepted.duplicate)throw new Error('fixture duplicate');const result=await backend.wait(accepted.executionId).catch(error=>{assert.ok(hit&&(action.startsWith('fail-')||action==='rename-after'));return{outcome:null,error:String(error)};});await stopping;assert.ok(['trace','accept'].includes(mode)||hit,'No frontier hit');if(mode==='accept'){const state=await raw(),a=state.coding.caller.access[0];await pe.decideCallerAccess(root,{requestId:a.id,decision:'accept',expectedRevision:state.pe.revision,grant:{...state.pe.callerGrants[0],id:(await import('./callerContracts.js')).callerId('cg'),operations:['read'],scopes:[{id:'selected',kind:'file',path:a.target.relative}],checkProfiles:[]}},async()=>a.target);}await fs.writeFile(root+'/timeline.json',JSON.stringify(timeline));await fs.writeFile(root+'/frontier-proof.json',JSON.stringify({mode,pid:process.pid,hashes:await hashes(),timeline,result,generations,counters}));console.log(JSON.stringify({mode,result:result.outcome,error:result.error,timeline}));
}
