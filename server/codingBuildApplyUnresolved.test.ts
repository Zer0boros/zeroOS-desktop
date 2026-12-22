/** applyUnresolved: a derived, read-only flag on the Build task view and its rows, equal to hasUnresolvedApplication(task). */
import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import type {CodingTask} from './codingAgent.js';
// The fixture must install its module mocks before any Coding module loads.
import {coding,fixture,fs,path,home,responses} from './codingBuild.fixture.js';
const {projectBuildTask,projectBuildCatalog,buildTaskRow}=await import('./codingBuildObservation.js');
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});

async function base(){
 const f=await fixture();responses.push({action:'CREATE',path:'src/new.txt',text:'new\n'},{action:'FINAL',summary:'done'});
 const created=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'applyUnresolved fixture'});
 const store=coding.parseCodingStore(JSON.parse(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8')));
 const task=store.tasks.find(t=>t.id===created.id)!,project=store.projects.find(p=>p.id===task.projectId)!;
 return {task,project,store};
}
const opts={active:false,dispositionAvailable:false,interruptionReason:null,approvalScope:null};
const v4=(task:CodingTask,attempt:Record<string,unknown>)=>({...task,build:{...task.build!,version:4,saveIntent:null,saveAttempt:{version:1,id:'asa_00000000-0000-4000-8000-000000000001',authorization:null,candidateDigest:null,claimedAt:1,finishedAt:null,reason:null,detail:null,savedVersion:null,...attempt}}}) as unknown as CodingTask;
const variant=(task:CodingTask,patch:Partial<CodingTask>)=>({...structuredClone(task),...patch}) as CodingTask;

test('applyUnresolved is true for every unresolved Apply custody shape and equals hasUnresolvedApplication',async()=>{
 const {task,project}=await base();
 const cases:[string,CodingTask][]=[
  ['applying',variant(task,{status:'applying'})],
  ['failed after an approved Apply',variant(task,{status:'failed',review:{...(task.review??{}),decision:'approved'} as CodingTask['review']})],
  ['v4 saveAttempt with possible effects',v4(variant(task,{status:'failed'}),{phase:'failed',effects:'possible'})],
  ['v4 saveAttempt unknown',v4(variant(task,{status:'failed'}),{phase:'unknown',effects:'none'})],
  ['undo-incomplete',variant(task,{status:'merged',undo:{phase:'undoing'}} as unknown as Partial<CodingTask>)],
 ];
 for(const [label,t] of cases){
  assert.equal(coding.hasUnresolvedApplication(t),true,label+': predicate');
  const page=projectBuildTask(t,project,[t],opts);
  assert.equal(page.task!.applyUnresolved,true,label+': task view');
  assert.equal(buildTaskRow(t,[t]).applyUnresolved,true,label+': row');
 }
});

test('applyUnresolved is false for merged, review_ready and discarded; successor rows carry it',async()=>{
 const {task,project,store}=await base();
 for(const status of ['merged','review_ready','discarded'] as const){
  const t=variant(task,{status,review:null} as unknown as Partial<CodingTask>);
  assert.equal(coding.hasUnresolvedApplication(t),false,status);
  assert.equal(projectBuildTask(t,project,[t],opts).task!.applyUnresolved,false,status+': task view');
  assert.equal(buildTaskRow(t,[t]).applyUnresolved,false,status+': row');
 }
 const parent=variant(task,{status:'merged',review:null} as unknown as Partial<CodingTask>);
 const child=variant(task,{id:task.id+'_succ',status:'applying',continuedFrom:{taskId:parent.id}} as unknown as Partial<CodingTask>);
 const page=projectBuildTask(parent,project,[parent,child],opts);
 assert.equal(page.task!.successors[0].id,child.id);assert.equal(page.task!.successors[0].applyUnresolved,true,'successor row');
 const catalog=projectBuildCatalog({...store,tasks:[parent,child]},[],undefined);
 assert.deepEqual(catalog.tasks.map(r=>[r.id,r.applyUnresolved]),[[parent.id,false],[child.id,true]],'catalog rows');
});

test('the task-page revision changes when the flag flips and the prefix is bumped',async()=>{
 const {task,project}=await base();
 const resolved=variant(task,{status:'merged',review:null} as unknown as Partial<CodingTask>);
 const unresolved=variant(resolved,{undo:{phase:'failed'}} as unknown as Partial<CodingTask>);
 const a=projectBuildTask(resolved,project,[resolved],opts),b=projectBuildTask(unresolved,project,[unresolved],opts);
 assert.equal(a.task!.applyUnresolved,false);assert.equal(b.task!.applyUnresolved,true);
 assert.notEqual(a.revision,b.revision);
 assert.equal(projectBuildTask(unresolved,project,[unresolved],{...opts,revision:b.revision}).unchanged,true);
 const src=await fs.readFile(new URL('./codingBuildObservation.ts',import.meta.url),'utf8');
 assert.match(src,/'task-page-17'/,'cached task pages from before the flag must invalidate');
 assert.doesNotMatch(src, /'task-page-1[1-6]'/);
});
