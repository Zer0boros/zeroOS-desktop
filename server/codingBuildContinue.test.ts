import assert from 'node:assert/strict';
import { test, after, mock } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import fsPromises from 'node:fs/promises';
import pathMod from 'node:path';
// Mock the synthetic HOME before any Coding module loads so worktreesDir() and
// writeConfig agree with the crash worker (same pattern as codingBuild.fixture).
const fixtureHome = process.env.ZEROOS_BUILD_FIXTURE_HOME ?? await fsPromises.realpath(await fsPromises.mkdtemp(pathMod.join(os.tmpdir(), 'coding-build-')));
if (!pathMod.isAbsolute(fixtureHome) || !pathMod.basename(fixtureHome).startsWith('coding-build-')
  || pathMod.dirname(fixtureHome) !== await fsPromises.realpath(os.tmpdir())) throw new Error('Invalid shared synthetic HOME');
process.env.ZEROOS_BUILD_FIXTURE_HOME = fixtureHome;
mock.module('node:os', { namedExports: { ...os, homedir: () => fixtureHome }, defaultExport: { ...os, homedir: () => fixtureHome } });
// Force unavailable observation and prohibit execution: this suite proves the
// real Coding custody/admission path without invoking a native observer or RUN.
const observation=await import('./codingWorkspaceRecoveryObservation.js');
mock.module(new URL('./codingWorkspaceRecoveryObservation.ts',import.meta.url).href,{namedExports:{...observation,workspaceRecoveryProducer:async()=>{throw new Error('synthetic observer unavailable');}}});
const run=await import('./codingBuildRun.js');let executionAttempts=0;
mock.module(new URL('./codingBuildRun.ts',import.meta.url).href,{namedExports:{...run,resolveBuildRunTools:async()=>({}),executeBuildRun:async()=>{executionAttempts++;throw new Error('Unexpected RUN dispatch');}}});
const {coding,config,fs,path,git,responses,calls,home,sessions}=await import('./codingBuild.fixture.js');
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
async function crashed(empty=false){
 const child=spawn(process.execPath,['--experimental-test-module-mocks','--import','tsx',path.join(import.meta.dirname,'codingBuildContinue.worker.ts')],{stdio:['ignore','pipe','pipe'],env:{...process.env,ZEROOS_BUILD_FIXTURE_HOME:home,ZEROOS_CONTINUE_EMPTY:empty?'1':'0'}});
 const closed=once(child,'close');let text='';let errors='';child.stderr.on('data',b=>{errors+=String(b);});
 try{
  const info=await new Promise<{root:string;repo:string;id:string}>((resolve,reject)=>{
   const timer=setTimeout(()=>reject(new Error('Continue crash fixture timeout '+errors)),20000);
   child.stdout.on('data',b=>{text+=String(b);const line=text.split('\n').find(s=>s.startsWith('{'));if(line){clearTimeout(timer);resolve(JSON.parse(line));}});
   child.once('error',error=>{clearTimeout(timer);reject(error);});
   child.once('exit',()=>{clearTimeout(timer);reject(new Error('Crash fixture exited before publication '+errors));});
  });
  child.kill('SIGKILL');await closed;
  await config.writeConfig({dataRoot:info.root,layoutVersion:1});calls.length=0;responses.length=0;
  const file=path.join(info.root,'coding/store.json'),runtimeFile=path.join(info.root,sessions.agentSessionFile);
  return {...info,file,runtimeFile,task:(await coding.listStatus()).tasks.find(t=>t.id===info.id)!};
 }finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');await closed;}
}

test('empty retained work from actual crash Continue gets fresh worktree and preserves original task and Runtime history',async()=>{
 const f=await crashed(true),before=await fs.readFile(f.runtimeFile,'utf8');
 const disposed=await coding.disposeInterruptedBuildTask(f.id,true);assert.equal(await fs.readFile(f.runtimeFile,'utf8'),before);
 assert.equal(disposed.build!.steps[0].action,'LIST');assert.equal(disposed.build!.steps[0].outcome,'confirmed');
 responses.push({action:'CREATE',path:'src/fresh.txt',text:'fresh\n'},{action:'FINAL',summary:'done'});
 const next=await coding.continueCodingBuildTask(f.id,{},false);
 assert.equal(next.status,'review_ready',JSON.stringify(next.error));assert.equal(next.prompt,f.task.prompt);assert.notEqual(next.worktreePath,f.task.worktreePath);assert.equal(calls.length,2);
 assert.equal(await fs.readFile(path.join(next.worktreePath!,'src/fresh.txt'),'utf8'),'fresh\n');
 assert.deepEqual((await coding.listStatus()).tasks.find(t=>t.id===f.id),disposed);
 const oldRuntime=JSON.parse(before).sessions[0],afterRuntime=JSON.parse(await fs.readFile(f.runtimeFile,'utf8'));
 assert.deepEqual(afterRuntime.sessions.find((s:{id:string})=>s.id===oldRuntime.id),oldRuntime);
 assert.equal(await git(f.repo,'status','--porcelain'),'');
});

test('missing Runtime proof refuses disposition without changing Coding task history',async()=>{
 const f=await crashed(),before=await fs.readFile(f.file,'utf8');
 await fs.rename(path.dirname(f.runtimeFile),path.join(f.root,'synthetic-runtime-withheld'));
 await assert.rejects(coding.disposeInterruptedBuildTask(f.id,true),/proof|unavailable|missing/i);
 assert.equal(await fs.readFile(f.file,'utf8'),before);assert.equal(calls.length,0);
});

test('unresolved RUN lacking observation retains unknown custody and blocks Continue and fresh RUN dispatch',async()=>{
 const f=await crashed(),store=JSON.parse(await fs.readFile(f.file,'utf8'));
 const custody={id:`br_${randomUUID()}`,argv:['src/test.js'],state:'claimed',at:1,producer:{pid:1,sec:1,usec:1,pgid:1,incarnation:'synthetic-prior'},bundle:path.join(home,'synthetic-unowned-run')};
 store.tasks[0].build.runs=[custody];await fs.writeFile(f.file,JSON.stringify(store));
 const runtimeBefore=await fs.readFile(f.runtimeFile,'utf8'),disposed=await coding.disposeInterruptedBuildTask(f.id,true);
 assert.equal(disposed.status,'failed');assert.equal(disposed.build!.runs![0].state,'unknown');assert.equal(disposed.build!.runs![0].result!.status,'unknown');
 assert.equal(await fs.readFile(f.runtimeFile,'utf8'),runtimeBefore);
 await assert.rejects(coding.continueCodingBuildTask(f.id,{},false),/BUILD_RUN_BLOCKED/);
 responses.push({action:'RUN',argv:['src/test.js']});
 const next=await coding.createCodingBuildTask({projectId:f.task.projectId,prompt:'Fresh RUN must remain globally blocked'});
 assert.equal(next.status,'failed');assert.equal(executionAttempts,0);
 assert.deepEqual((await coding.listStatus()).tasks.find(t=>t.id===f.id),disposed);
});

for(const defect of ['outside-scope','dirty-primary'] as const)test(`Continue refuses ${defect} before model dispatch while preserving old task`,async()=>{
 const f=await crashed(),disposed=await coding.disposeInterruptedBuildTask(f.id,true);
 if(defect==='outside-scope')await fs.writeFile(path.join(f.task.worktreePath!,'outside.txt'),'outside\n');
 else await fs.writeFile(path.join(f.repo,'src/base.txt'),'owner modification\n');
 const before=await fs.readFile(f.runtimeFile,'utf8');
 await assert.rejects(coding.continueCodingBuildTask(f.id,{},false),defect==='outside-scope'?/unapproved|scope/i:/clean|changed|dirty/i);
 assert.equal(calls.length,0);assert.deepEqual((await coding.listStatus()).tasks.find(t=>t.id===f.id),disposed);assert.equal(await fs.readFile(f.runtimeFile,'utf8'),before);
});
