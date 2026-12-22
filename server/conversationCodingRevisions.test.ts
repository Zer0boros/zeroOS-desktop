import {seedLegacyConversationFixture} from './conversationLegacy.fixture.js';
import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import type {ChildProcessWithoutNullStreams} from 'node:child_process';
import {WorkerChannel} from './mlxWorkerChannel.js';
import {coding,fixture,fs,path,responses,calls,controls,permissions,sessions,git} from './codingBuild.fixture.js';
const conversations=await import('./conversations.js'),adapter=await import('./conversationCodingAdapter.js');
after(async()=>{await coding.prepareForShutdown();});
const chatId='revision-chat';
async function submit(text:string,id:string){
 const before=(await conversations.loadWorkspace('user')).workspace;
 const chats=structuredClone(before.conversations);
 if(!chats.length)chats.push({id:chatId,title:'Draft',createdAt:1,updatedAt:1,messages:[]});
 chats[0].messages.push({id,role:'user',content:text,createdAt:Date.now()});
 const workspace=before.conversations.length?await conversations.saveWorkspace('user',chats,chatId,before.revision):await seedLegacyConversationFixture(chats,chatId,1);
 return {version:1 as const,access:'user' as const,conversationId:chatId,userMessageId:id,requestId:'request-'+id,expectedRevision:workspace.revision};
}
async function settled(id:string){
 // A finished task may still own finalization. Keep that check and use elapsed
 // time, since a fixed poll count gives faster machines a shorter deadline.
 const deadline=performance.now()+20_000;
 let last='not observed';
 while(performance.now()<deadline){
  const task=(await coding.listStatus()).tasks.find(t=>t.id===id);
  assert.ok(task,'Revision task must remain visible');
  last=task.status;
  if(!['queued','preparing','generating','applying','testing'].includes(task.status)){
   const state=await coding.codingRuntimeCutoverReadiness();
   assert.notEqual(state.reason,'Coding finalization failed.');
   if(state.reason!=='Coding operation is outstanding.')return task;
   last+=' with finalization pending';
  }
  await new Promise(r=>setTimeout(r,40));
 }
 throw new Error('Revision did not settle within 20 seconds. Last state was '+last);
}
async function first(kind:'failed'|'review_ready'|'approved'='review_ready'){
 const f=await fixture(),request=await submit('Build a small counter app','first');
 const bound=await adapter.bindConversationCodingProject({...request,confirm:true,projectId:f.project.id});
 if(kind==='failed')responses.push({action:'CREATE',path:'src/draft.js',text:'const answer = ;\n'},...Array.from({length:3},()=>({action:'FINAL',summary:'done'})));
 else responses.push({action:'CREATE',path:'src/draft.js',text:'const answer = 1;\n'},{action:'FINAL',summary:'done'});
 const routed=await adapter.routeConversationTurn({...request,expectedRevision:bound.revision});let task=await settled(routed.task!.id);
 if(kind==='approved')task=await coding.reviewTask(task.id,'approve','',task.binding!.digest);
 assert.equal(task.status,kind);return {...f,task};
}
for(const kind of ['failed','review_ready','approved'] as const)test(`${kind} source seeds isolated revision, preserves source and never transfers approval`,async()=>{
 const f=await first(kind),sourceBytes=await fs.readFile(path.join(f.task.worktreePath!,'src/draft.js'));
 const runtimeFile=path.join(f.root,sessions.agentSessionFile),oldSessions=JSON.parse(await fs.readFile(runtimeFile,'utf8')).sessions;
 const request=await submit('Edit the counter app to return 2','second');
 responses.push({action:'READ',path:'src/draft.js'},{action:'EDIT',path:'src/draft.js',search:kind==='failed'?'const answer = ;':'const answer = 1;',replace:'const answer = 2;'},{action:'FINAL',summary:'done'});
 const result=await adapter.routeConversationTurn(request),child=await settled(result.task!.id);
 assert.equal(child.status,'review_ready',JSON.stringify(child.error));assert.equal(child.build!.version,2);
 const observed=(await coding.getCodingBuildTaskPage(f.task.id)).task!;
 await assert.rejects(coding.getCodingBuildResult(f.task.id),/superseded|head/);
 await assert.rejects(coding.revealCodingBuildResult({version:1,id:f.task.id,revision:'stale',confirm:true}),/superseded|head/);
 assert.equal(observed.draft?.headId,child.id);assert.equal(observed.draft?.revision,1);
 const observedChild=(await coding.getCodingBuildTaskPage(child.id)).task!;assert.equal(observedChild.draft?.headId,child.id);assert.equal(observedChild.draft?.conversationId,chatId);
 if(child.build?.version!==2||f.task.build?.version!==2)throw new Error('v2 required');
 assert.equal(child.build.draft.id,f.task.build.draft.id);assert.equal(child.build.draft.revision,2);
 assert.equal(child.build.draft.revisionFrom!.taskId,f.task.id);assert.equal(child.continuedFrom,undefined);
 assert.equal(child.baseCommit,f.task.baseCommit);assert.notEqual(child.worktreePath,f.task.worktreePath);assert.equal(child.review,undefined);
 assert.equal(await fs.readFile(path.join(child.worktreePath!,'src/draft.js'),'utf8'),'const answer = 2;\n');
 assert.deepEqual(await fs.readFile(path.join(f.task.worktreePath!,'src/draft.js')),sourceBytes);
 assert.deepEqual((await coding.listStatus()).tasks.find(t=>t.id===f.task.id),f.task);
 const currentSessions=JSON.parse(await fs.readFile(runtimeFile,'utf8')).sessions;
 for(const s of oldSessions)assert.deepEqual(currentSessions.find((v:{id:string})=>v.id===s.id),s);
 const count=calls.length,duplicate=await adapter.routeConversationTurn(request);assert.equal(duplicate.task!.id,child.id);assert.equal(calls.length,count);
 for(const control of [()=>coding.reviewTask(f.task.id,'approve','',f.task.binding?.digest),()=>coding.mergeTask(f.task.id,f.task.binding?.digest),()=>coding.discardTask(f.task.id)])await assert.rejects(control(),/superseded|head/i);
 assert.equal(await git(f.repo,'status','--porcelain'),'');
});

test('revision Stop, disposition and Continue preserve v2 lineage; duplicate Continue never dispatches',async()=>{
 const f=await first(),request=await submit('Edit the counter app again','second');
 let started!:()=>void;const entered=new Promise<void>(r=>started=r);
 controls.hold=async signal=>{started();await new Promise<void>(r=>{if(signal.aborted)r();else signal.addEventListener('abort',()=>r(),{once:true});});
 const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
 const channel=new WorkerChannel(child as unknown as ChildProcessWithoutNullStreams,()=>assert.fail('No native dispatch'));
 await channel.request({op:'chat',mode:'coding'},10000,signal);};
 responses.push({action:'FINAL',summary:'blocked'});
 const result=await adapter.routeConversationTurn(request);await entered;await coding.cancelTask(result.task!.id);const stopped=await settled(result.task!.id);controls.hold=undefined;
 const disposed=await coding.disposeInterruptedBuildTask(stopped.id,true);
 responses.length=0;responses.push({action:'READ',path:'src/draft.js'},{action:'EDIT',path:'src/draft.js',search:'1','replace':'3'},{action:'FINAL',summary:'done'});
 const child=await coding.continueCodingBuildTask(stopped.id,{},false);
 assert.equal(child.status,'review_ready',JSON.stringify(child.error));assert.equal(child.build!.version,2);
 if(child.build?.version!==2||disposed.build?.version!==2)throw new Error('v2 required');
 assert.equal(child.build.draft.id,disposed.build.draft.id);assert.equal(child.build.draft.revision,3);assert.equal(child.build.draft.revisionFrom,null);assert.equal(child.continuedFrom!.taskId,stopped.id);
 const count=calls.length;assert.equal((await coding.continueCodingBuildTask(stopped.id,{},false)).id,child.id);assert.equal(calls.length,count);
 await assert.rejects(coding.continueCodingBuildTask(stopped.id,{prompt:'Different continuation'},false),/conflict|duplicate/i);
 await assert.rejects(coding.mergeTask(stopped.id),/superseded|head/);
 assert.deepEqual((await coding.listStatus()).tasks.find(t=>t.id===disposed.id),disposed);
});

for(const defect of ['drift','unsafe-path','symlink','revoked','partial-apply','unknown-runtime','unresolved-run','base-drift'] as const)test(`revision refuses ${defect} with no new dispatch and retains source`,async()=>{
 const f=await first(defect==='partial-apply'?'approved':'failed'),file=path.join(f.root,'coding/store.json');
 if(defect==='drift')await fs.writeFile(path.join(f.task.worktreePath!,'src/draft.js'),'const owner = 10;\n');
 if(defect==='unsafe-path')await fs.writeFile(path.join(f.task.worktreePath!,'outside.txt'),'unapproved\n');
 if(defect==='symlink'){await fs.unlink(path.join(f.task.worktreePath!,'src/draft.js'));await fs.symlink(path.join(f.repo,'src/base.txt'),path.join(f.task.worktreePath!,'src/draft.js'));}
 if(defect==='revoked')await permissions.revokeProject(f.project.id);
 if(defect==='base-drift'){await fs.writeFile(path.join(f.repo,'src/base.txt'),'owner edit\n');}
 if(['partial-apply','unresolved-run'].includes(defect)){
  const store=JSON.parse(await fs.readFile(file,'utf8'));
  if(defect==='partial-apply')store.tasks[0].status='failed';
  else store.tasks[0].build.runs=[{id:'br_00000000-0000-4000-8000-000000000000',argv:['src/draft.js'],state:'unknown',at:1,producer:{pid:1,sec:1,usec:1,pgid:1,incarnation:'fixture'},bundle:path.join(f.root,'unowned')}];
  await fs.writeFile(file,JSON.stringify(store));
 }
 if(defect==='unknown-runtime'){await fs.rename(path.join(f.root,'agent-sessions'),path.join(f.root,'withheld-runtime'));}
 const before=await fs.readFile(file),count=calls.length,request=await submit('Edit the counter app to fix the draft','second');
 await assert.rejects(adapter.routeConversationTurn(request));
 assert.equal(calls.length,count);assert.deepEqual(await fs.readFile(file),before);
 await assert.rejects(adapter.routeConversationTurn(request));assert.equal(calls.length,count);assert.deepEqual(await fs.readFile(file),before);
});

test('capacity keeps current heads and refuses admission without losing an existing task',async()=>{
 const f=await first(),file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
 const {randomUUID}=await import('node:crypto');
 for(let i=0;i<79;i++){
  const t=structuredClone(store.tasks[0]);t.id=`task_${randomUUID()}`;t.build.origin.conversationId='other-'+i;t.build.origin.requestId='request-other-'+i;t.build.draft.id=`draft_${randomUUID()}`;t.status='failed';delete t.binding;delete t.review;store.tasks.push(t);
 }
 await fs.writeFile(file,JSON.stringify(store));const before=await fs.readFile(file),count=calls.length,request=await submit('Edit the counter app with full history','second');
 await assert.rejects(adapter.routeConversationTurn(request),/full|capacity/);assert.deepEqual(await fs.readFile(file),before);assert.equal(calls.length,count);
 await assert.rejects(adapter.routeConversationTurn(request),/not admitted|reservation/);assert.equal((await coding.listStatus()).tasks.length,80);
});

test('forked, inconsistent and mixed interruption/revision lineage is refused by the owning reader',async()=>{
 const f=await first(),request=await submit('Edit the counter app','second');responses.push({action:'FINAL',summary:'done'});const child=await settled((await adapter.routeConversationTurn(request)).task!.id);
 const store=JSON.parse(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8'));
 const {randomUUID}=await import('node:crypto');
 const fork=structuredClone(store);fork.tasks.push({...structuredClone(fork.tasks[0]),id:`task_${randomUUID()}`});assert.throws(()=>coding.parseCodingStore(fork),/fork|lineage/i);
 const wrong=structuredClone(store);wrong.tasks[0].build.draft.revisionFrom.submission='0'.repeat(64);assert.throws(()=>coding.parseCodingStore(wrong),/predecessor|conflict/i);
 const double=structuredClone(store);double.tasks[0].continuedFrom={...child.build?.version===2?child.build.draft.revisionFrom:{}};delete double.tasks[0].continuedFrom.baseCommit;assert.throws(()=>coding.parseCodingStore(double),/edge|authorit/i);
 const mixed=structuredClone(store);mixed.tasks[0].build.origin.conversationId='different';assert.throws(()=>coding.parseCodingStore(mixed),/conflict|lineage/i);
});

test('legacy HTTP Review/Apply/Discard routes refuse a superseded predecessor before mutation',async()=>{
 const f=await first('approved'),request=await submit('Edit the counter app','second');responses.push({action:'FINAL',summary:'done'});await settled((await adapter.routeConversationTurn(request)).task!.id);
 const {handle}=await import('./routes/coding.js'),file=path.join(f.root,'coding/store.json'),before=await fs.readFile(file);
 for(const action of ['review','merge','discard']){
  let status=0,data:unknown;
  await handle({req:{method:'POST'},res:{},url:new URL('http://fixture/coding/tasks/'+action),readJson:async()=>({id:f.task.id,confirm:true,decision:'approve',candidateDigest:f.task.binding!.digest}),sendJson:(_res:unknown,code:number,value:unknown)=>{status=code;data=value;}} as unknown as import('./routes/types.js').RouteContext);
  assert.equal(status,409,JSON.stringify(data));assert.match(JSON.stringify(data),/superseded|head/);assert.deepEqual(await fs.readFile(file),before);
 }
});

test('real Git-history Run18 refuses forward revision stores before mutation, with v1 digest unchanged',async()=>{
 const f=await first(),request=await submit('Edit the counter app','second');responses.push({action:'FINAL',summary:'done'});const child=await settled((await adapter.routeConversationTurn(request)).task!.id);
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util'),{home}=await import('./codingBuild.fixture.js');
 const result=await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--import','tsx','server/conversationCodingRevisionOldReader.worker.ts',process.env.ZEROOS_REVISION_TEST_OLD_READER??'/private/tmp/zer0-run19-old-reader-20261012',f.root,child.id],{env:{...process.env,ZEROOS_BUILD_FIXTURE_HOME:home},timeout:30000});
 assert.match(result.stdout,/Real-history Run18 refuses/);
});

test('seed publication failure retains both attempts and refuses fallback to older source',async t=>{
 const f=await first(),request=await submit('Edit the counter app','second'),count=calls.length;
 // Publication now runs inside the held-directory helper, outside this process's fs.open.
 const {ApplyHelper}=await import('./codingApplyHelper.js');
 const run=ApplyHelper.prototype.run;let refused=false;
 const fault=t.mock.method(ApplyHelper.prototype,'run',async function(this:typeof ApplyHelper.prototype,steps:Parameters<typeof run>[0]){
  if(steps.some(step=>step.op==='place'&&step.temp.startsWith('.zeroos-apply-'))){
   refused=true;throw Object.assign(new Error('synthetic seed ENOSPC'),{code:'ENOSPC'});
  }
  return run.call(this,steps);
 });
 let child:Awaited<ReturnType<typeof settled>>;
 try{child=await settled((await adapter.routeConversationTurn(request)).task!.id);}finally{fault.mock.restore();}
 assert.ok(refused);assert.equal(child.status,'failed');assert.equal(child.diff,undefined);assert.equal(calls.length,count);
 assert.deepEqual((await coding.listStatus()).tasks.find(v=>v.id===f.task.id),f.task);
 const next=await submit('Edit the counter app once more','third');await assert.rejects(adapter.routeConversationTurn(next),/inherited a nonempty draft/);
 const messages=(await conversations.loadWorkspace('user')).workspace.conversations.find(c=>c.id===chatId)!.messages;
 assert.deepEqual(messages.flatMap(m=>m.workRef?[m.workRef.taskId]:[]),[f.task.id,child.id],
   'A refused follow-up must not leave a workRef to a nonexistent task');
 assert.equal((await coding.listStatus()).tasks.length,2);assert.equal(calls.length,count);await assert.rejects(coding.discardTask(f.task.id),/superseded/);
});

test('actual provider UNKNOWN refuses revision and disposition without rewriting source history',async()=>{
 const f=await fixture(),request=await submit('Build a counter app','first');const bound=await adapter.bindConversationCodingProject({...request,confirm:true,projectId:f.project.id});
 controls.hold=async()=>{if(calls.length===3)throw new Error('synthetic unconfirmed provider transport');};
 responses.push({action:'CREATE',path:'src/draft.js',text:'const answer = ;\n'},{action:'FINAL',summary:'not verified'});
 const task=await settled((await adapter.routeConversationTurn({...request,expectedRevision:bound.revision})).task!.id);controls.hold=undefined;
 assert.equal(task.build!.stopReason,'provider_unconfirmed');assert.ok(task.diff);
 const file=path.join(f.root,sessions.agentSessionFile),before=await fs.readFile(file),count=calls.length;
 const followup=await submit('Edit the counter app to repair it','second');await assert.rejects(adapter.routeConversationTurn(followup),/unconfirmed|live/);
 await assert.rejects(coding.disposeInterruptedBuildTask(task.id,true),/unconfirmed|live/);await assert.rejects(coding.discardTask(task.id),/unconfirmed|live/);
 assert.equal(calls.length,count);assert.deepEqual(await fs.readFile(file),before);
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util'),{home}=await import('./codingBuild.fixture.js');
 const restarted=await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--import','tsx','server/conversationCodingRevisionRestart.worker.ts',f.root,task.id],{env:{...process.env,ZEROOS_BUILD_FIXTURE_HOME:home},timeout:30000});
 assert.match(restarted.stdout,/Fresh process refuses UNKNOWN/);assert.deepEqual(await fs.readFile(file),before);
});

test('resolved superseded history can trim while the current head remains controllable',async()=>{
 const f=await first(),request=await submit('Edit the counter app','second');responses.push({action:'FINAL',summary:'done'});const child=await settled((await adapter.routeConversationTurn(request)).task!.id);
 const file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8')),{newBuildProgress}=await import('./codingBuild.js'),{randomUUID}=await import('node:crypto');
 store.tasks=[store.tasks[0],...Array.from({length:78},()=>({...structuredClone(f.task),id:`task_${randomUUID()}`,build:newBuildProgress(),status:'discarded'})),store.tasks[1]];
 await fs.writeFile(file,JSON.stringify(store));responses.push({action:'FINAL',summary:'ordinary legacy task'});
 await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build ordinary legacy fixture'});
 const history=(await coding.listStatus()).tasks;assert.equal(history.length,80);assert.ok(!history.some(v=>v.id===f.task.id));assert.ok(history.some(v=>v.id===child.id));
 assert.equal((await coding.reviewTask(child.id,'approve','',child.binding!.digest)).status,'approved');
});

test('concurrent duplicate revision submits allocate one child; stale draft references never dispatch',async()=>{
 const f=await first(),request=await submit('Edit the counter app','second');responses.push({action:'FINAL',summary:'done'});
 const results=await Promise.allSettled([adapter.routeConversationTurn(request),adapter.routeConversationTurn(request)]);
 const successful=results.filter((r):r is PromiseFulfilledResult<Awaited<ReturnType<typeof adapter.routeConversationTurn>>>=>r.status==='fulfilled');assert.ok(successful.length>=1);
 const child=await settled(successful[0].value.task!.id);assert.equal((await coding.listStatus()).tasks.length,2);assert.equal(child.build?.version===2&&child.build.draft.revision,2);
 const count=calls.length;assert.equal((await adapter.routeConversationTurn(request)).task!.id,child.id);assert.equal(calls.length,count);
 const next=await submit('Edit the counter app to increment again','third'),head=await coding.conversationCodingDraftHead(f.project.id,'user',chatId);
 const issued=await conversations.publishConversationCodingWork(next,head);
 const fourth=await submit('Edit the counter app with a newer turn','fourth');
 await assert.rejects(coding.submitConversationCodingTask(issued.reservation,false),/changed/);await assert.rejects(coding.submitConversationCodingTask(issued.reservation,false),/reservation/);
 await assert.rejects(adapter.routeConversationTurn(next),/not admitted|reservation/);assert.equal(calls.length,count);assert.equal((await coding.listStatus()).tasks.length,2);
 assert.ok(fourth);
});

for(const kind of ['failed','review_ready'] as const)test(`fresh process admits positive ${kind} settlement without losing source`,async()=>{
 const f=await first(kind),{execFile}=await import('node:child_process'),{promisify}=await import('node:util'),{home}=await import('./codingBuild.fixture.js');
 const result=await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--import','tsx','server/conversationCodingRevisionRestart.worker.ts',f.root,f.task.id,'allowed'],{env:{...process.env,ZEROOS_BUILD_FIXTURE_HOME:home},timeout:30000});assert.match(result.stdout,/Fresh process admits positively settled/);
});

test('live Continue child protects its conversation from member archive and Project removal',async()=>{
 const f=await first(),{projects}=await import('./projects.js');const p=await projects.create({name:'Continue members'},0);
 let w=(await conversations.loadWorkspace('user')).workspace;
 await adapter.organizeCodingConversation({version:1,operationId:'continue-member',access:'user',expectedOrganizationRevision:0,op:'set-project',conversationId:chatId,expectedRevision:w.revision,expectedProjectId:null,projectId:p.id});
 const request=await submit('Edit the counter once more','stop-parent');let entered!:()=>void;
 const started=new Promise<void>(r=>entered=r);
 controls.hold=async signal=>{entered();await new Promise<void>(r=>{if(signal.aborted)r();else signal.addEventListener('abort',()=>r(),{once:true});});
 const process=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
 const channel=new WorkerChannel(process as unknown as ChildProcessWithoutNullStreams,()=>assert.fail('No native dispatch'));
 await channel.request({op:'chat',mode:'coding'},10000,signal);};responses.push({action:'FINAL',summary:'held'});
 const parent=await adapter.routeConversationTurn(request);await started;await coding.cancelTask(parent.task!.id);await settled(parent.task!.id);controls.hold=undefined;
 const disposed=await coding.disposeInterruptedBuildTask(parent.task!.id,true);
 let childEntered!:()=>void,release!:()=>void;const childStarted=new Promise<void>(r=>childEntered=r),held=new Promise<void>(r=>release=r);
 controls.hold=async()=>{childEntered();await held;};responses.length=0;responses.push({action:'FINAL',summary:'continued'});
 const work=coding.continueCodingBuildTask(disposed.id,{},false);await childStarted;
 const refusals:boolean[]=[];
 try{
  const live=(await coding.listStatus()).tasks.find(t=>t.continuedFrom?.taskId===disposed.id)!;assert.equal(live.status,'generating');
  w=(await conversations.loadWorkspace('user')).workspace;assert.ok(!w.conversations[0].messages.some(m=>m.workRef?.taskId===live.id));
  for(const action of [()=>adapter.transitionCodingConversation('user',chatId,'archived',w.revision,p.id),()=>adapter.organizeCodingConversation({version:1,operationId:'remove-continued',access:'user',expectedOrganizationRevision:0,op:'remove-member',conversationId:chatId,expectedRevision:w.revision,expectedProjectId:p.id,projectId:null})]){
   try{await action();refusals.push(false);}catch(error){refusals.push(/active|live|unresolved/i.test(String(error)));}
  }
 }finally{release();controls.hold=undefined;await work;}
 assert.deepEqual(refusals,[true,true]);assert.deepEqual((await coding.listStatus()).tasks.find(t=>t.id===disposed.id),disposed);
 assert.deepEqual(await fs.readFile(path.join(f.task.worktreePath!,'src/draft.js')),Buffer.from('const answer = 1;\n'));
});
