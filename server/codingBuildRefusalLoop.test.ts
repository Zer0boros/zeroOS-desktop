import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {runBuildLoop,newBuildProgress, newBuildProgressWithPlan,BuildTestsStalled,type BuildProgress,type BuildRun} from './codingBuild.js';
import {BuildRunRefusal,parseRunArgv,buildTestCommandKey,BUILD_TEST_REPORTER_SHA256} from './codingBuildRun.js';
import type {ModelProvider,AIRuntimeMessage} from './modelProvider.js';

const allowed=(p:string)=>p==='app'||p.startsWith('app/');
async function scenario(actions:Record<string,unknown>[],run?:Parameters<typeof runBuildLoop>[0]['run'],
  options:Partial<Parameters<typeof runBuildLoop>[0]>={}) {
 const worktree=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'coding-refusal-')));
 await fs.mkdir(path.join(worktree,'app'));
 const snapshots:BuildProgress[]=[],calls:AIRuntimeMessage[][]=[];
 const provider={id:'local-mlx',status:()=>({model:'fixture',runtime:'fixture',contextWindowTokens:131072}),
  countCallerTokens:async()=>({promptTokens:20,contextWindowTokens:131072}),
  generateCaller:async(...[messages,selection,signal,hooks]:Parameters<NonNullable<ModelProvider['generateCaller']>>)=>{
   calls.push(structuredClone(messages));hooks.inspectWire('{}');await hooks.beforeDispatch();signal?.throwIfAborted();
   const action=actions[calls.length-1];assert.ok(action,'Unexpected extra generation');
   return {text:JSON.stringify({kind:'zeroos.build-action',version:2,...action}),provider:selection.provider,model:selection.model,runtime:selection.runtime,mode:'coding',callerResponseFormat:'json-object'};
  }} as unknown as ModelProvider;
 const pending=runBuildLoop({progress:newBuildProgressWithPlan(),worktree,roots:['app'],freshScaffold:true,
  prompt:'Build a self-contained interactive HTML page.',allowed,checkpoint:async()=>{},signal:new AbortController().signal,
  persist:async value=>{snapshots.push(structuredClone(value));},provider,unconfirmed:()=>{},modelSeen:async()=>{},
  run:run??(async argv=>{parseRunArgv(argv,allowed);throw new Error('Unexpected valid RUN in refusal fixture');}),...options});
 return {worktree,snapshots,calls,pending};
}
const html={action:'WRITE',path:'app/index.html',text:'<!doctype html><button onclick="this.textContent=\'It works\'">Test</button>'};
const invalid={action:'RUN',argv:['--test','app/index.html']};
const final={action:'FINAL',summary:'HTML ready; browser behavior and automated tests were not run.'};

test('React import failure after a TypeScript edit guides FINAL and only skips an unchanged exact retry',async()=>{
 const check={action:'RUN',argv:['--test','test.test.mjs']};
 const write={action:'WRITE',path:'app/component.ts',text:'export const greeting = 1;'};
 const missingReact="Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'react' imported from the project";
 let count=0;
 const f=await scenario([write,check,check,{...write,text:'export const greeting = 2;'},check,final],
   async()=>({id:String(++count),state:'settled',result:{status:'failed',settlement:'confirmed_foreground',
     exitCode:1,exitSignal:null,stdout:missingReact,stderr:'',durationMs:2}} as BuildRun),
   {typeScriptFinalChecks:true,allowed:name=>allowed(name)||name==='test.test.mjs',checkFinal:async()=>({failures:[],repairable:true})});
 try{
  await f.pending;
  assert.equal(count,2);
  assert.match(f.calls[0][0].content,/FINAL.*TypeScript.*React/);
  const observed=JSON.parse(f.calls[2].at(-1)!.content);
  assert.equal(observed.result.stdout,missingReact);
  assert.equal(observed.result.status,'failed');
  assert.match(observed.result.next,/FINAL/);
  const retry=JSON.parse(f.calls[3].at(-1)!.content);
  assert.equal(retry.outcome,'refused');assert.match(retry.result.detail,/FINAL/);
 }finally{await fs.rm(f.worktree,{recursive:true,force:true});}
});

for(const [title,source,testFile,checker] of [
 ['JavaScript edit','app/main.js','test.test.mjs',true],
 ['different Node test','app/main.ts','app/other.test.mjs',true],
 ['unavailable TypeScript checker','app/main.ts','test.test.mjs',false],
] as const){
 test(`${title} keeps ordinary generic RUN feedback and retries`,async()=>{
  const check={action:'RUN',argv:['--test',testFile]};
  let count=0;
  const f=await scenario([{action:'WRITE',path:source,text:'export const value = 1;'},check,check,final],
    async()=>({id:String(++count),state:'settled',result:{status:'failed',settlement:'confirmed_foreground',exitCode:1,
      exitSignal:null,stdout:"Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'react' imported from the project",
      stderr:'',durationMs:2}} as BuildRun),
    {typeScriptFinalChecks:checker,allowed:name=>allowed(name)||name==='test.test.mjs',checkFinal:async()=>({failures:[],repairable:true})});
  try{
   await f.pending;assert.equal(count,2);
   assert.equal(JSON.parse(f.calls[2].at(-1)!.content).result.next,undefined);
  }finally{await fs.rm(f.worktree,{recursive:true,force:true});}
 });
}

test('HTML followed by repeated invalid RUN cannot consume the full Build budget or fabricate completion',async()=>{
 const f=await scenario([html,invalid,invalid,invalid,final]);
 await assert.rejects(f.pending,/BUILD_RUN_REPEATED_REFUSAL/);
 assert.equal(f.calls.length,4);
 const last=f.snapshots.at(-1)!;assert.equal(last.stopReason,'execution_failed');
 assert.deepEqual(last.steps.map(s=>s.outcome),['confirmed','refused','refused','refused']);
 assert.equal(last.runs,undefined);assert.equal(last.finalSummary,undefined);
 assert.equal(await fs.readFile(path.join(f.worktree,'app/index.html'),'utf8'),html.text);
});

test('HTML RUN refusal gives a concrete FINAL route without inventing execution evidence',async()=>{
 const f=await scenario([html,invalid,final]);await f.pending;
 const feedback=JSON.parse(f.calls[2].at(-1)!.content);
 assert.match(feedback.result.detail,/HTML.*not.*Node|Node.*not.*HTML/i);
 assert.match(feedback.result.detail,/FINAL/);
 assert.match(f.calls[0][0].content,/Do not RUN.*\.html/i);
 assert.equal(f.snapshots.at(-1)!.stopReason,'final');assert.equal(f.snapshots.at(-1)!.runs,undefined);
});

test('an invalid request may be corrected to a valid JS RUN; genuine failed RUN remains feedback',async()=>{
 let valid=0;
 const f=await scenario([invalid,{action:'WRITE',path:'app/check.js',text:'throw new Error("test failure");'},
  {action:'RUN',argv:['app/check.js']},{action:'WRITE',path:'app/check.js',text:'require("node:assert/strict").equal(2+2,4);'},
  {action:'RUN',argv:['app/check.js']},final],async argv=>{
   parseRunArgv(argv,allowed);valid++;
   return {id:'synthetic',state:'settled',result:{status:valid===1?'failed':'passed',exitCode:valid===1?1:0,exitSignal:null,stdout:'',stderr:'',durationMs:1,settlement:'confirmed_foreground'}} as BuildRun;
  });
 await f.pending;assert.equal(valid,2);assert.equal(f.calls.length,6);
 assert.equal(JSON.parse(f.calls[3].at(-1)!.content).result.status,'failed');
 assert.equal(f.snapshots.at(-1)!.stopReason,'final');
});

test('unknown execution is terminal and never converted into harmless grammar feedback',async()=>{
 const f=await scenario([{action:'RUN',argv:['app/check.js']},final],async()=>{throw new Error('BUILD_RUN_UNKNOWN');});
 await assert.rejects(f.pending,/BUILD_RUN_UNKNOWN/);assert.equal(f.calls.length,1);
 assert.equal(f.snapshots.at(-1)!.steps[0].outcome,'unknown');
});

test('other typed refusal is not counted as a malformed-argv correction',async()=>{
 const f=await scenario([{action:'RUN',argv:['app/check.js']},final],async()=>{throw new BuildRunRefusal('BUILD_RUN_UNAVAILABLE');});
 await f.pending;assert.equal(f.snapshots.at(-1)!.steps[0].summary,'BUILD_RUN_UNAVAILABLE');
});

test('read-only activity cannot reset repeated invalid RUN attempts',async()=>{
 const f=await scenario([html,invalid,{action:'READ',path:'app/index.html'},invalid,{action:'LIST',path:'app'},invalid,final]);
 await assert.rejects(f.pending,/BUILD_RUN_REPEATED_REFUSAL/);assert.equal(f.calls.length,6);assert.equal(f.snapshots.at(-1)!.runs,undefined);
});
test('refusal feedback remains within the canonical summary bound with long known paths',async()=>{
 const f=await scenario([{...html,path:'app/'+('a'.repeat(76))+'.mjs',text:'export const a=1;'},{...html,path:'app/'+('b'.repeat(76))+'.cjs',text:'module.exports=1;'},invalid,final]);
 await f.pending;const refused=f.snapshots.at(-1)!.steps.find(s=>s.outcome==='refused')!;assert.match(refused.summary,/Known approved paths/);assert.ok(Array.from(refused.summary).length<=500);assert.equal(f.snapshots.at(-1)!.stopReason,'final');
});

// Repeated test results (Model Tester To-do, 14f2067): 17 RUNs in a row reported 4 passed / 2 failed while the model
// rewrote assertions in the same tests, for 20 minutes. Improvement is measured per command against the best result
// so far; identical results only speed up the stop.
const testRun={action:'RUN',argv:['--test','app/todo.test.js']};
const otherRun={action:'RUN',argv:['--test','app/other.test.js']};
const testFile=(n:number)=>({action:'WRITE',path:'app/todo.test.js',text:`import test from 'node:test';\ntest('t${n}',()=>{});\n`});
type Failure={name:string;message:string};
type Status='failed'|'passed'|'did-not-complete';
function testResult(failing:Failure[],passed=4,status:Status=failing.length?'failed':'passed',reason:'complete'|'no_end_line'|'report_unsafe'|'run_not_settled'=status==='did-not-complete'?'no_end_line':'complete'){
 const finished=status!=='did-not-complete';
 return {version:1 as const,commandKey:'',status,reason,
  counts:{tests:finished?passed+failing.length:0,passed:finished?passed:0,failed:finished?failing.length:0,skipped:0,todo:0,cancelled:0},
  countsFrom:'summary' as const,firstFailure:failing[0]?{name:failing[0].name,file:'app/todo.test.js',line:10,failureType:'testCodeFailure',message:failing[0].message,code:'ERR_ASSERTION'}:null,
  moreFailures:failing.slice(1).map(f=>f.name),omittedFailures:0,malformedLines:0,reportBytes:200,reporterSha256:BUILD_TEST_REPORTER_SHA256};
}
type Scripted=ReturnType<typeof testResult>&{runStatus?:string};
/** A RUN the runner itself ended: the 90 s wall limit (a hanging test) or a ZER0-side status. */
const ended=(runStatus:string):Scripted=>({...testResult([],0,'did-not-complete','run_not_settled'),runStatus});
function scriptedRuns(results:Scripted[],onRun?:(n:number)=>void){
 let n=0;
 const run=async(argv:unknown)=>{const {runStatus,...scripted}=results[n++]??{};assert.ok(scripted.version,'Unexpected extra RUN');onRun?.(n);
  const tests={...scripted,commandKey:buildTestCommandKey(argv as string[])} as ReturnType<typeof testResult>;
  return {id:String(n),argv,state:'settled',result:{status:runStatus??(tests.status==='passed'?'passed':'failed'),settlement:'confirmed_foreground',
   exitCode:tests.status==='passed'?0:1,exitSignal:null,stdout:'',stderr:'',durationMs:2,tests}} as unknown as BuildRun;};
 return {run,count:()=>n};
}
const removeTask=(n:number)=>({name:'remove: deletes todo and returns removed item',message:`Expected values to be strictly equal:\n'Task ${n}' !== 'Task 3'`});
const outOfBounds={name:'remove: index out of bounds returns undefined',message:'Expected values to be strictly equal:\n4 !== 1'};
const turns=(n:number,run:Record<string,unknown>=testRun)=>Array.from({length:n},(_,i)=>[testFile(i),run]).flat();
const feedbackOf=(calls:AIRuntimeMessage[][],call:number)=>JSON.parse(calls[call].at(-1)!.content).result;
const stalled=(pattern:RegExp)=>(error:Error)=>error instanceof BuildTestsStalled && error.message==='BUILD_RUN_NO_PROGRESS' && pattern.test(error.reason);
async function expectStop(results:Scripted[],runs:number,pattern:RegExp,actions?:Record<string,unknown>[]){
 const scripted=scriptedRuns(results);
 const f=await scenario([html,...(actions??turns(results.length)),final],scripted.run);
 try{
  await assert.rejects(f.pending,stalled(pattern));
  assert.equal(scripted.count(),runs);
  const last=f.snapshots.at(-1)!;
  assert.equal(last.stopReason,'execution_failed');
  assert.ok(!last.steps.some(s=>s.action==='FINAL'),'no FINAL is recorded');
  assert.equal(await fs.readFile(path.join(f.worktree,'app/index.html'),'utf8'),html.text,'the draft is kept');
  return f;
 }finally{await fs.rm(f.worktree,{recursive:true,force:true});}
}

test('the same tests failing with changing assertion text stop with the draft kept after five runs without improvement',async()=>{
 const f=await expectStop(Array.from({length:6},(_,i)=>testResult([removeTask(i+1),outOfBounds])),5,
  /^Stopped after 5 runs with no improvement\. Still failing: remove: deletes todo and returns removed item · remove: index out of bounds returns undefined\. First failure: remove: deletes todo and returns removed item: Expected values to be strictly equal: 'Task 5' !== 'Task 3'$/);
 assert.equal(feedbackOf(f.calls,3).repeated,undefined,'the first RUN has nothing to repeat');
 const second=feedbackOf(f.calls,5).repeated;
 assert.deepEqual([second.identical,second.runsWithoutProgress],[false,2]);
 assert.match(second.next,/^The last run did not improve/);assert.match(feedbackOf(f.calls,7).repeated.next,/^The last 2 runs did not improve/);
 assert.match(second.next,/different change/);assert.match(second.next,/may stop after 3 more runs/);assert.doesNotMatch(second.next,/FINAL/);
});

for(const [title,result,pattern] of [
 ['an identical failing result',testResult([removeTask(1),outOfBounds]),/^Stopped after 3 runs with the same result\. Still failing: remove: deletes/],
 ['a run that repeatedly does not finish',testResult([],0,'did-not-complete'),/^Stopped after 3 runs with the same result\. Still failing: no result, the run did not finish\.$/],
 ['a test that repeatedly hangs until the RUN time limit',ended('timed_out'),/^Stopped after 3 runs with the same result\. Still failing: no result, the run did not finish\.$/],
] as const) test(`${title} stops after three identical runs`,async()=>{
 const f=await expectStop([result,result,result,result],3,pattern);
 assert.equal(feedbackOf(f.calls,5).repeated.identical,true);
 assert.match(feedbackOf(f.calls,5).repeated.next,/may stop after 1 more run without/);
});

test('renamed or swapped failing tests with equal counts are not identical, and still stop after five runs',async()=>{
 const named=(...names:string[])=>names.map(name=>({name,message:'x'}));
 const f=await expectStop([testResult(named('a','b')),testResult(named('c','d')),testResult(named('a','b')),testResult(named('c','d')),testResult(named('e','f'))],5,
  /^Stopped after 5 runs with no improvement\. Still failing: e · f\./);
 for(const call of [5,7,9])assert.equal(feedbackOf(f.calls,call).repeated.identical,false);
});

test('a run that does not finish in between does not reset the count',async()=>{
 const broken=testResult([],0,'did-not-complete');
 await expectStop([testResult([removeTask(1),outOfBounds]),broken,testResult([removeTask(2),outOfBounds]),broken,testResult([removeTask(3),outOfBounds])],5,/^Stopped after 5 runs with no improvement/);
});

test('a passing run of another command does not clear this command',async()=>{
 const results=[testResult([removeTask(1),outOfBounds]),testResult([]),testResult([removeTask(2),outOfBounds]),testResult([]),
  testResult([removeTask(3),outOfBounds]),testResult([removeTask(4),outOfBounds]),testResult([removeTask(5),outOfBounds])];
 await expectStop(results,7,/^Stopped after 5 runs with no improvement/,[testFile(0),testRun,testFile(1),otherRun,testFile(2),testRun,testFile(3),otherRun,
  testFile(4),testRun,testFile(5),testRun,testFile(6),testRun]);
});

test('runs that improve on the best result never stop early, even with renamed tests or ZER0 report faults',async()=>{
 const named=(...names:string[])=>names.map(name=>({name,message:'x'}));
 const fault=testResult([],0,'did-not-complete','report_unsafe');
 const runs=scriptedRuns([testResult(named('a','b','c','d'),1),testResult(named('b','c','d'),2),testResult(named('x','y','z'),2),fault,ended('unavailable'),fault,
  testResult(named('c','d'),3),testResult(named('p','q'),3),testResult(named('d'),4),testResult([],5)]);
 const f=await scenario([html,...turns(10),final],runs.run);
 try{
  await f.pending;
  assert.equal(runs.count(),10);
  assert.equal(feedbackOf(f.calls,5).repeated,undefined,'more passing tests are improvement');
  assert.equal(feedbackOf(f.calls,7).repeated.runsWithoutProgress,2,'renamed failures with equal counts are not');
  for(const call of [9,11,13])assert.equal(feedbackOf(f.calls,call).repeated,undefined,'a ZER0 report fault is not counted');
  assert.equal(f.snapshots.at(-1)!.stopReason,'final');
 }finally{await fs.rm(f.worktree,{recursive:true,force:true});}
});

test('a repair after repeated failures succeeds and the Build ends normally',async()=>{
 const runs=scriptedRuns([testResult([removeTask(1),outOfBounds]),testResult([removeTask(1),outOfBounds]),testResult([])]);
 const f=await scenario([html,...turns(3),final],runs.run);
 try{
  await f.pending;
  assert.equal(feedbackOf(f.calls,5).repeated.identical,true);
  assert.equal(feedbackOf(f.calls,7).repeated,undefined);
  assert.equal(feedbackOf(f.calls,7).tests.status,'passed');
  assert.equal(f.snapshots.at(-1)!.stopReason,'final');
 }finally{await fs.rm(f.worktree,{recursive:true,force:true});}
});

test('Stop on the run that would stop the task is a cancellation, not a no-progress stop',async()=>{
 const controller=new AbortController();
 const same=testResult([removeTask(1),outOfBounds]);
 const runs=scriptedRuns([same,same,same],n=>{if(n===3)controller.abort();});
 const f=await scenario([html,...turns(3),final],runs.run,{signal:controller.signal});
 try{
  await assert.rejects(f.pending,(error:Error)=>!(error instanceof BuildTestsStalled));
  assert.equal(runs.count(),3);
  assert.equal(f.snapshots.at(-1)!.stopReason,'cancelled');
  assert.ok(!f.snapshots.at(-1)!.steps.some(s=>s.action==='FINAL'));
 }finally{await fs.rm(f.worktree,{recursive:true,force:true});}
});

test('fewer failures with the same passes improve on the best pair, even after a run that does not finish',async()=>{
 const named=(...names:string[])=>names.map(name=>({name,message:'x'}));
 const runs=scriptedRuns([testResult(named('a','b'),4),testResult([],0,'did-not-complete'),testResult(named('b'),4),testResult([],5)]);
 const f=await scenario([html,...turns(4),final],runs.run);
 try{
  await f.pending;
  assert.equal(feedbackOf(f.calls,5).repeated.runsWithoutProgress,2,'a run that does not finish is not improvement');
  assert.equal(feedbackOf(f.calls,7).repeated,undefined,'4 passed with 1 failure improves on 4 passed with 2');
  assert.equal(f.snapshots.at(-1)!.stopReason,'final');
 }finally{await fs.rm(f.worktree,{recursive:true,force:true});}
});
