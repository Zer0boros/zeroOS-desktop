/** An Undo view flip or applyUnresolved flip changes the task-page and catalog revisions. */
import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import type {CodingTask} from './codingAgent.js';
// The fixture must install its module mocks before any Coding module loads.
import {coding,fixture,fs,path,home,responses} from './codingBuild.fixture.js';
const {projectBuildTask,projectBuildCatalog}=await import('./codingBuildObservation.js');
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
const opts={active:false,dispositionAvailable:false,interruptionReason:null,approvalScope:null};
const variant=(task:CodingTask,patch:Record<string,unknown>)=>({...structuredClone(task),...patch}) as CodingTask;
async function base(){
 const f=await fixture();responses.push({action:'CREATE',path:'src/new.txt',text:'new\n'},{action:'FINAL',summary:'done'});
 const created=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'revision flip fixture'});
 const store=coding.parseCodingStore(JSON.parse(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8')));
 return {store,task:store.tasks.find(t=>t.id===created.id)!,project:store.projects.find(p=>p.id===created.projectId)!};
}

test('task page: undo flip alone (sidecar issue, same task bytes) and applyUnresolved flip each give a new task-page revision',async()=>{
 const {task,project}=await base();
 const merged=variant(task,{status:'merged',review:null});
 const none=projectBuildTask(merged,project,[merged],opts),unknown=projectBuildTask(merged,project,[merged],{...opts,undoIssue:true});
 assert.equal(none.task!.undo?.state,'none');assert.equal(unknown.task!.undo?.state,'unknown');
 assert.notEqual(unknown.revision,none.revision,'Undo view is hashed into the task-page revision');
 assert.equal(projectBuildTask(merged,project,[merged],{...opts,undoIssue:true,revision:unknown.revision}).unchanged,true);
 const applying=variant(merged,{status:'applying'});
 const a=projectBuildTask(applying,project,[applying],opts);
 assert.equal(none.task!.applyUnresolved,false);assert.equal(a.task!.applyUnresolved,true);
 assert.notEqual(a.revision,none.revision);
 const src=await fs.readFile(new URL('./codingBuildObservation.ts',import.meta.url),'utf8');
 assert.match(src,/'task-page-17'/,'current task-page salt');
 assert.match(src,/const revision=hash\(\['task-page-17',[^;\r\n]*\bundo,applyUnresolved,[^;\r\n]*\]\);/,'task-page hashes undo and applyUnresolved');
 assert.doesNotMatch(src, /'task-page-1[1-6]'/);
});

test('catalog: the revision changes when a row undo flips and when a row applyUnresolved flips (status alone does not)',async()=>{
 const {store,task}=await base();
 const merged=variant(task,{status:'merged',review:null}),reviewReady=variant(task,{status:'review_ready',review:null});
 const many=(t:CodingTask,issues?:Map<string,string>)=>{const tasks=Array.from({length:30},(_,i)=>variant(t,{id:`${t.id}_${i}`}));return projectBuildCatalog({...store,tasks},[],undefined,issues);};
 const c0=many(merged),cStatus=many(reviewReady);
 assert.ok(c0.nextCursor&&cStatus.nextCursor);
 assert.equal(c0.nextCursor,cStatus.nextCursor,'status-only change keeps the catalog revision');
 const cUndo=many(merged,new Map([['*','unreadable']]));
 assert.equal(cUndo.tasks[0].undo?.state,'unknown');
 assert.notEqual(cUndo.nextCursor,c0.nextCursor,'Undo flip changes the catalog revision');
 const cApply=many(variant(merged,{status:'applying'}));
 assert.equal(cApply.tasks[0].applyUnresolved,true);
 assert.notEqual(cApply.nextCursor,c0.nextCursor,'applyUnresolved flip changes the catalog revision');
});

test('long-poll wakes on an applyUnresolved flip alone (undo unchanged), false->true and true->false, task page and catalog',async()=>{
 const wait=await import('./codingBuildWait.js');
 const {store,task,project}=await base();
 // An Apply that ends unknown (v4 saveAttempt phase unknown) is unresolved; the folder check / settlement makes it saved (resolved).
 const withAttempt=(phase:'unknown'|'saved')=>({...structuredClone(task),status:phase==='saved'?'merged':'failed',review:null,
  build:{...structuredClone(task.build!),version:4,saveIntent:null,saveAttempt:{version:1,id:'asa_00000000-0000-4000-8000-000000000002',authorization:null,candidateDigest:null,
   claimedAt:1,finishedAt:1,reason:null,detail:null,savedVersion:null,phase,effects:'possible'}}}) as unknown as CodingTask;
 const states:CodingTask[]=[variant(task,{status:'review_ready',review:null}),variant(task,{status:'applying',review:null}),withAttempt('unknown'),withAttempt('saved')];
 const expected=[false,true,true,false];
 states.forEach((t,i)=>assert.equal(coding.hasUnresolvedApplication(t),expected[i],'fixture state '+i));
 let current=states[0];
 const read=(revision?:string)=>async()=>projectBuildTask(current,project,[current],{...opts,revision});
 const settle=()=>new Promise(r=>setImmediate(r));
 for(const [from,to] of [[0,1],[2,3]] as const){
  current=states[from];
  const before=await read()();
  assert.equal(before.task!.applyUnresolved,expected[from]);
  const p=wait.waitForBuildTaskPage({read:read(before.revision),waitMs:5000,key:'flip',signal:new AbortController().signal,recheckMs:60_000});
  await settle();assert.equal(wait.buildTaskWaiterCount('flip'),1,'waiting on an unchanged revision');
  wait.notifyBuildObservation();await settle();assert.equal(wait.buildTaskWaiterCount('flip'),1,'no flip, still waiting');
  current=states[to];wait.notifyBuildObservation();
  const out=await p;
  assert.equal(out.kind,'page');
  if(out.kind!=='page')return;
  assert.equal(out.waited,true);assert.equal(out.page.unchanged,false,'the flip woke the long-poll');
  assert.equal(out.page.task!.applyUnresolved,expected[to],`applyUnresolved ${expected[from]}->${expected[to]}`);
  assert.deepEqual(out.page.task!.undo,before.task!.undo,'undo unchanged across the flip');assert.equal(out.page.task!.undo?.state,'none');
  assert.notEqual(out.page.revision,before.revision);
  assert.equal(wait.buildTaskWaiterCount(),0);
 }
 // Catalog: same flips change the catalog revision (cursor carries it); undo stays none.
 const cat=(t:CodingTask)=>projectBuildCatalog({...store,tasks:Array.from({length:30},(_,i)=>variant(t,{id:`${t.id}_${i}`}))},[],undefined);
 for(const [from,to] of [[0,1],[2,3]] as const){
  const a=cat(states[from]),b=cat(states[to]);
  assert.equal(a.tasks[0].undo?.state,'none');assert.equal(b.tasks[0].undo?.state,'none');
  assert.equal(a.tasks[0].applyUnresolved,expected[from]);assert.equal(b.tasks[0].applyUnresolved,expected[to]);
  assert.notEqual(a.nextCursor,b.nextCursor,`catalog revision changes on applyUnresolved ${expected[from]}->${expected[to]}`);
 }
 // Control: a status-only change with both derived fields unchanged does NOT change the catalog revision (so the flag is what moves it).
 assert.equal(cat(states[0]).nextCursor,cat(variant(task,{status:'merged',review:null})).nextCursor);
});

// int-1120 (B): task.liveOutput.tokens is display only — present only while the task is active with a positive count,
// a number and nothing else, and part of the task-page revision so polling clients see it change.
test('task page: liveOutput.tokens only while active and positive; revision follows the count',async()=>{
 const {task,project}=await base();
 const live=variant(task,{status:'generating'});
 const idle=projectBuildTask(live,project,[live],{...opts,active:true});
 assert.equal(idle.task!.liveOutput,undefined,'absent when not generating');
 const a=projectBuildTask(live,project,[live],{...opts,active:true,liveOutputTokens:256}),b=projectBuildTask(live,project,[live],{...opts,active:true,liveOutputTokens:1280});
 assert.deepEqual(a.task!.liveOutput,{tokens:256});assert.deepEqual(b.task!.liveOutput,{tokens:1280});
 assert.deepEqual(Object.keys(b.task!.liveOutput!),['tokens']);assert.equal(typeof b.task!.liveOutput!.tokens,'number');
 assert.notEqual(a.revision,b.revision);assert.notEqual(a.revision,idle.revision);
 assert.equal(projectBuildTask(live,project,[live],{...opts,active:true,liveOutputTokens:1280,revision:b.revision}).unchanged,true);
 for(const bad of [0,-1,1.5,Number.NaN]) assert.equal(projectBuildTask(live,project,[live],{...opts,active:true,liveOutputTokens:bad}).task!.liveOutput,undefined);
 const inactive=projectBuildTask(live,project,[live],{...opts,active:false,liveOutputTokens:512});
 assert.equal(inactive.task!.liveOutput,undefined,'a stale count never shows on an inactive task');
 assert.equal(b.task!.previewAvailable,false,'still no preview');
});

test('ended Build duration never advances across full or conditional observations',async t=>{
 const f=await fixture();
 const {newConversationBuildProgress}=await import('./codingBuild.js');
 const build=newConversationBuildProgress({access:'user',conversationId:'time',userMessageId:'t',
  requestId:'time-request',userTextSha256:'a'.repeat(64)},'draft_11111111-1111-4111-8111-111111111111');
 build.startedAt=1000;
 // A legacy reader may synthesize updatedAt for a row without a timestamp.
 const clock=t.mock.method(Date,'now',()=>2000);
 const legacy=()=>coding.parseCodingStore({schemaVersion:1,projects:[f.project],tasks:[{
  id:'task_22222222-2222-4222-8222-222222222222',projectId:f.project.id,prompt:'fixture',status:'failed',build,
 }]}).tasks[0];
 const task=legacy();
 const options={active:false,dispositionAvailable:false,interruptionReason:null,approvalScope:null};
 const page=(current=task,revision?:string,active=false)=>projectBuildTask(current,f.project,[current],{...options,revision,active});
 const first=page();assert.equal(first.elapsedMs,0);assert.equal(first.task?.budget.elapsedUnconfirmed,true);
 clock.mock.mockImplementation(()=>9000);
 const poll=page(task,first.revision);assert.equal(poll.unchanged,true);assert.equal(poll.elapsedMs,first.elapsedMs);
 const reopened=page(legacy());assert.equal(reopened.elapsedMs,first.elapsedMs);
 const generating={...task,status:'generating' as const};
 const paused=page({...task,status:'needs_you'},undefined,true);
 assert.equal(paused.task?.budget.elapsedUnconfirmed,true,'a paused request can still have an owner');
 const abandoned=page(generating);
 assert.equal(abandoned.task?.budget.elapsedUnconfirmed,true,'generating status alone does not prove an active request');
 const live=page(generating,undefined,true);
 assert.equal(live.elapsedMs,8000);
 clock.mock.mockImplementation(()=>10000);
 const livePoll=page(generating,live.revision,true);
 assert.equal(livePoll.unchanged,true);assert.equal(livePoll.elapsedMs,9000);
 const ownerLost=page(generating,live.revision);
 assert.equal(ownerLost.unchanged,false);assert.equal(ownerLost.task?.budget.elapsedUnconfirmed,true);
 assert.equal(page({...task,status:'needs_you'},paused.revision,true).elapsedMs,paused.elapsedMs);
 assert.equal(page(generating,abandoned.revision).elapsedMs,abandoned.elapsedMs);
 assert.equal(page({...task,status:'applying'},undefined,true).task?.budget.elapsedUnconfirmed,true);
 for(const status of ['queued','preparing','testing'] as const){
  assert.equal(page({...task,status},undefined,true).elapsedMs,9000,status);
 }
 for(const status of ['review_ready','approved','rejected','merged','cancelled','discarded'] as const){
  assert.equal(page({...task,status}).task?.budget.elapsedUnconfirmed,true,status);
 }
 const cancelled=page({...task,status:'cancelled',cancelledAt:1780});
 assert.equal(cancelled.elapsedMs,780);assert.equal(cancelled.task?.budget.elapsedUnconfirmed,undefined);
 const stopped=page({...task,build:{...build,stoppedAt:1725}});
 assert.equal(stopped.elapsedMs,725);assert.equal(stopped.task?.budget.elapsedUnconfirmed,undefined);
 assert.equal(page({...task,build:{...build,stoppedAt:900}}).task?.budget.elapsedUnconfirmed,true);
});
