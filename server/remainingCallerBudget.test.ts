import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { mock, test } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RouteHandler } from './routes/types.js';
import { assembleActiveContext, type ContextMessage } from './context.js';
import { captureRequestClockSnapshot } from './requestGrounding.js';
import {createHealthAdmissionGate} from './healthAdmission.js';
const fixture = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'remaining-callers-')));
test.after(() => fs.rm(fixture, {recursive:true, force:true}));
const root = path.join(fixture, 'data');
const repo = path.join(fixture, 'repo');
const stub = (name: string, namedExports: Record<string,unknown>) => mock.module(new URL(`./${name}.js`,import.meta.url).href,{namedExports});
let active=0;let generated=0;let capacity: number|undefined=100000;let cost: unknown=10;let countFailure=false;
let admissionHold: (()=>Promise<void>) | undefined;
let prompts: ContextMessage[][]=[];let code='export const old = true;';let workouts: unknown[]=[];
const patchText='diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-old\n+newValue\n';
const exact=async(messages: ContextMessage[])=>{
 if(countFailure)throw Error('synthetic count failure');
 return cost==='length'?messages.reduce((sum,m)=>sum+m.content.length,0):cost as number;
};
stub('config',{configFilePath:()=>path.join(root,'config.json'),readConfig:async()=>({dataRoot:root,layoutVersion:1})});
const healthAdmissionGate=createHealthAdmissionGate({revision:'synthetic-preservation',manifestBytes:10000000,vaultBytes:10000000,metaBytes:10000000,dailyBytes:10000000,workoutsBytes:10000000,sourceBytes:10000000,materializedBytes:10000000,contextBytes:10000000,envelopeBytes:10000000,concurrent:2,deadlineMs:30000});
stub('supervisor',{canAcceptAIRequests:()=>true,beginAIRequest:()=>{active++;return true;},endAIRequest:()=>{active--;},healthAdmissionGate});
stub('ramPolice',{sample:async()=>({pressureLevel:'normal'})});
stub('continuity',{recordModelSeen:async()=>{}});
stub('modelProvider',{localMlxProvider:{
 status:()=>({loaded:true,model:'fake',contextWindowTokens:capacity}),
 countTokens:async(m:ContextMessage[])=>({promptTokens:await exact(m)}),
 chat:async(m:ContextMessage[],maxTokens:number,mode:'chat'|'coding'|'reasoning',_thinking?:unknown,_context?:unknown,_signal?:unknown,_preview?:unknown,inspectWire?:(wire:string)=>void,beforeDispatch?:()=>Promise<void>)=>{
  inspectWire?.(JSON.stringify({op:'chat',messages:m,maxTokens,mode,protocol:1,id:'synthetic:1'})+'\n');
  await beforeDispatch?.();
  prompts.push(structuredClone(m));
  // Fake inference; use the production decision on the real caller payload.
  // Worker-specific serialization/admission is independently tested in Python.
  await assembleActiveContext({baseSystemContext:m[0].content,messages:m.slice(1),mode,maxTokens,runtime:{model:'fake',contextWindowTokens:capacity},countTokens:exact});
  await admissionHold?.();
  generated++;return {ok:true,text:mode==='coding'?patchText:'Synthetic answer',model:'fake',runtime:'fake'};
 },
 vision:async()=>{throw Error('Vision is unavailable: multimodal context admission cannot be verified.');},
}});
const vaultData=()=>({body:{heightCm:180,weightKg:80},bmi:24,measurements:[],documents:[]});
stub('biovault',{bioVault:{status:async()=>vaultData(),preflightAnswer:async()=>({sourceBytes:0,materialize:async()=>({data:vaultData(),identity:'synthetic-vault',sourceBytes:0}),confirm:async()=>{}})}});
stub('appleHealth',{appleHealth:{status:async()=>({daily:[],workouts,import:null}),preflightAnswer:async()=>({sourceBytes:0,materialize:async()=>({data:{daily:[],workouts,import:null},identity:{generationId:null,manifestSha256:null,files:{}},sourceBytes:0}),confirm:async()=>{}})}});
stub('memory',{buildMemoryContext:async()=> 'Memory context'});
stub('knowledge',{resolveExplicitSources: async () => { throw new Error('Unexpected explicit Library resolution'); }, retrieve:async()=>({context:'Knowledge context',sources:[]})});
stub('conversations',{parseConversationAccess:()=> 'user'});
stub('conversationRecall',{declinesSavedMemory:()=>false, declinesHistory:()=>false, isExplicitRecallRequest:()=>false,isDeterministicRecallMiss:()=>false});
stub('assets',{assets:{}});
const commands:string[][]=[];
const fakeGit=async(args:string[])=>{
 commands.push(args);
 if(args.includes('worktree')&&args.includes('add')){
  const wt=args.at(-2)!;await fs.mkdir(path.join(wt,'src'),{recursive:true});
  for(let i=0;i<8;i++)await fs.writeFile(path.join(wt,'src',i===0?'a.js':`a${i}.js`),code);
 }
 return {stdout:args.includes('write-tree')?'2'.repeat(40):args.includes('rev-parse')?'0'.repeat(40):args.includes('--name-only')?'src/a.js':args.includes('--unified=3')?patchText:'',stderr:''};
};
// Allow real Node syntax checks on this fixture. No Git subprocess is needed.
mock.module('node:child_process',{namedExports:{execFile,execFileSync:()=>assert.fail('Unexpected synchronous child process'),spawn:()=>assert.fail('Unexpected child process')}});
const gitTools=await import('./codingGit.js');
stub('codingGit',{...gitTools,runCodingGit:async(_directory:string,args:string[])=>{
 const result=await fakeGit(args);
 return {stdout:Buffer.from(result.stdout),stderr:Buffer.from(result.stderr)};
}});
// This harness fakes Git/application to test context admission. Supply its
// post-application image explicitly; real capture/scanning is independently
// exercised by codingCandidate.test.ts and codingCandidateBoundary.test.ts.
const candidateTools = await import('./codingCandidate.js');
const fakeCandidate = Object.freeze({ fingerprint: '1'.repeat(64), review: patchText.replace('@@ -1 +1 @@','@@ -1,1 +1,1 @@'),
 entries: Object.freeze([Object.freeze({path:'src/a.js',before:Object.freeze({mode:'100644' as const,text:'old\n'}),after:Object.freeze({mode:'100644' as const,text:'newValue\n'})})]) });
stub('codingCandidate',{...candidateTools,assertCodingClean:async()=>{},assertCodingPrimaryClean:async()=>{},materializeCodingBase:async()=>{},captureCodingCandidate:async()=>fakeCandidate,captureCodingPrimary:async()=>fakeCandidate,confirmCodingCandidate:async()=>{},codingRepositoryIdentity:async(directory:string)=>({path:directory,device:1,inode:1,commonPath:directory+"/.git",commonDevice:1,commonInode:2})});
const coding=await import('./codingAgent.js');
const {handle:bio}=await import('./routes/biovault.js');
const {generate:ai}=await import('./routes/aiRuntime.js');
const canonicalContext=Object.freeze({clockSnapshot:captureRequestClockSnapshot({now:()=>new Date('2026-09-19T12:34:56.789Z'),resolveTimeZone:()=> 'UTC'})});
const admittedAi:RouteHandler=(context)=>ai(context,undefined,canonicalContext);
const project={id:'fake',name:'fake',path:repo,realPath:repo,allowedRoots:['src'],registeredAt:1,baseBranch:'main'};
async function call(handler:RouteHandler,pathname:string,body:Record<string,unknown>){
 const sent:Array<{status:number;body:unknown}>=[];
 await handler({req:{method:'POST',headers:{'content-type':'application/json'}} as IncomingMessage,res:{} as ServerResponse,
 url:new URL('http://synthetic'+pathname),sessionSecret:'fake',streamUpload:async()=>0,readJson:async()=>body,sendJson:(_r,status,body)=>sent.push({status,body})});
 return sent;
}
async function task(prompt='Change synthetic code',targetPaths=['src/a.js']){
 const created=await coding.createTask({projectId:'fake',prompt,targetPaths});
 const deadline=Date.now()+3000;
 while((await coding.listStatus()).activeTaskId){assert.ok(Date.now()<deadline,'Coding operation settled');await new Promise<void>(r=>setImmediate(r));}
 return (await coding.listStatus()).tasks.find(t=>t.id===created.id)!;
}
test.before(async()=>{
 await fs.mkdir(root,{recursive:true});
 await fs.mkdir(path.join(repo,'src'),{recursive:true});
 for(let i=0;i<8;i++)await fs.writeFile(path.join(repo,'src',i===0?'a.js':`a${i}.js`),'export const old = true;');
 const {grantProject}=await import('./permissions.js');
 await grantProject({projectId:project.id,path:repo,allowedRoots:project.allowedRoots});
});
test.beforeEach(async()=>{
 admissionHold=undefined;active=0;generated=0;capacity=100000;cost=10;countFailure=false;prompts=[];workouts=[];commands.length=0;code='export const old = true;';
 await fs.mkdir(path.join(root,'coding'),{recursive:true});
 await fs.writeFile(path.join(root,'coding/store.json'),JSON.stringify({schemaVersion:1,projects:[project],tasks:[],savedAt:1}));
});
for(const mode of ['chat','coding'] as const)test(`normal and exact ${mode==='chat'?'BioVault/workout':'Coding Agent'} input completes`,async()=>{
 capacity=(mode==='chat'?768:1800)+10;
 if(mode==='chat')assert.equal((await call(bio,'/biovault/answer',{question:'Synthetic question'}))[0].status,200);
 else {const t=await task();assert.equal(t.status,'review_ready',t.error?.why);assert.ok(prompts[0][1].content.includes(code));}
 assert.equal(generated,1);assert.equal(active,0);
});
for(const failure of ['overflow','count','malformed','unknown','unusable'] as const)test(`direct callers ${failure} publish no success`,async()=>{
 if(failure==='overflow'){capacity=1809;cost=10;}
 if(failure==='count')countFailure=true;
 if(failure==='malformed')cost=NaN;
 if(failure==='unknown')capacity=undefined;
 if(failure==='unusable')capacity=0;
 const t=await task();assert.equal(t.status,'failed');assert.equal(t.review,undefined);assert.equal(t.diff,undefined);
 assert.equal(commands.some(a=>a.includes('apply')),false);
 await assert.rejects(fs.access(path.join(root,'coding/tasks',t.id,'candidate.patch')));
 if(failure==='overflow')capacity=777;
 await assert.rejects(call(bio,'/biovault/answer',{question:'Synthetic question'}),/too large|count|capacity/);
 assert.equal(generated,0);assert.equal(active,0);
});
test('large workout dataset is passed completely and refused, not silently shortened',async()=>{
 workouts=Array.from({length:1000},(_,i)=>({id:`workout-${i}`,data:'x'.repeat(100)}));cost='length';capacity=3000;
 await assert.rejects(call(bio,'/biovault/answer',{question:'Compare all synthetic workouts'}),/too large/);
 const system=prompts[0][0].content;assert.ok(system.includes('workout-0'));assert.ok(system.includes('workout-999'));assert.equal(generated,0);assert.equal(active,0);
});
test('oversized Coding file and aggregate targets fail before provider without dropping code',async()=>{
 code='x'.repeat(36001);let t=await task();assert.equal(t.status,'failed');assert.match(t.error!.why,/too large/);assert.equal(prompts.length,0);
 code='x'.repeat(36000);t=await task('Change all targets',['src/a.js',...Array.from({length:5},(_,i)=>`src/a${i+1}.js`)]);
 assert.equal(t.status,'failed');assert.equal(prompts.length,0);assert.equal(generated,0);
});
test('oversized task and excessive explicit targets are rejected instead of sliced',async()=>{
 await assert.rejects(coding.createTask({projectId:'fake',prompt:'x'.repeat(8001)}),/too large/);
 await new Promise<void>(r=>setImmediate(r));
 await assert.rejects(coding.createTask({projectId:'fake',prompt:'synthetic task',targetPaths:Array.from({length:9},(_,i)=>`src/a${i}.js`)}),/none were dropped/);
 assert.equal(generated,0);assert.equal((await coding.listStatus()).tasks.length,0);
});
test('conversational Coding retains full task/code and never compacts it to fit',async()=>{
 const body={capability:'coding',maxTokens:100,messages:[{id:'source',role:'user',content:'required source code'},{id:'owner',role:'user',content:'newest task'}]};
 cost=1;assert.equal((await call(admittedAi,'/ai-runtime/chat',body))[0].status,200);assert.equal(generated,1);
 generated=0;capacity=110;cost=11;assert.equal((await call(admittedAi,'/ai-runtime/chat',body))[0].status,413);assert.equal(generated,0);
});
test('Vision route reports unsupported admission without publishing an answer',async()=>{
 const response=await call(ai,'/ai-runtime/vision',{messages:[{role:'user',content:'synthetic image'}],images:[{dataUrl:'data:image/png;base64,iVBORw0KGgo='}]});
 assert.equal(response[0].status,409);assert.equal(generated,0);assert.equal(active,0);
});

test('Coding cancellation while admission is owned settles without a candidate',async()=>{
 let entered!:()=>void;let release!:()=>void;
 const arrived=new Promise<void>(r=>{entered=r;});const resume=new Promise<void>(r=>{release=r;});
 admissionHold=async()=>{entered();await resume;};
 const creating=task();
 await Promise.race([arrived, creating.then(t=>assert.fail(t.error?.why ?? 'Task ended before admission'))]);
 const current=(await coding.listStatus()).tasks[0];await coding.cancelTask(current.id);
 release();const result=await creating;
 assert.equal(result.status,'cancelled');assert.equal(result.review,undefined);
 assert.equal(commands.some(a=>a.includes('apply')),false);assert.equal(active,0);
 admissionHold=undefined;assert.equal((await task()).status,'review_ready');
});
