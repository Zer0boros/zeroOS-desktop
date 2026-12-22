import assert from 'node:assert/strict';import {test} from 'node:test';import {readFileSync} from 'node:fs';
import {EventEmitter} from 'node:events';import {PassThrough} from 'node:stream';import type {ChildProcessWithoutNullStreams} from 'node:child_process';
import {coding,fixture,fs,path,home,controls,responses,permissions,sessions} from './codingBuild.fixture.js';
import type {CodingTaskStatus} from './codingAgent.js';
// Hotfix (69184 Run Backup). Synthetic stores only, fixture ids only. The held
// task and enum coverage follow the Test Engineer's backup gate (backupGate.run.test.ts).
type Expect={capture:'accept'}|{capture:'refuse';message:RegExp};
const INFLIGHT:Expect={capture:'refuse',message:/^Backup paused: Coding task task_[a-f0-9]{8} \((queued|preparing|generating|applying|testing)\) is still active or was interrupted\. Let it finish, or open it and use Review interruption to settle it, then back up\.$/};
// Exhaustive by type: a new CodingTaskStatus fails typecheck here until classified.
const NEEDS_YOU:Expect={capture:'refuse',message:/^Backup paused: Coding task task_[a-f0-9]{8} \(needs_you\) is not in a state Backup can capture\. Finish or cancel it, then back up\.$/};
// IE compose (B8 on tip): needs_you classified to current captureHeadRefusal fallthrough (generic refuse). Not added to inflight list in codingAgent (no invented semantics).
const EXPECTED:Record<CodingTaskStatus,Expect>={queued:INFLIGHT,preparing:INFLIGHT,generating:INFLIGHT,applying:INFLIGHT,testing:INFLIGHT,needs_you:NEEDS_YOU,
 review_ready:{capture:'accept'},approved:{capture:'accept'},rejected:{capture:'accept'},merged:{capture:'accept'},cancelled:{capture:'accept'},failed:{capture:'accept'},discarded:{capture:'accept'}};
// ...and by source text: the union as written must equal the classified set.
function sourceStatuses(){const block=readFileSync(new URL('./codingAgent.ts',import.meta.url),'utf8').match(/export type CodingTaskStatus\s*=\s*([^;]+);/);assert.ok(block,'CodingTaskStatus union not found');return [...block[1].matchAll(/"([a-z_]+)"/g)].map(m=>m[1]).sort();}
async function heldBuild(key:string){
 const c=await import('./conversations.js');let area=(await permissions.readManagedArea()).area;
 if(!area){const parent=await fs.mkdtemp(path.join(home,'source-area-'));area=(await coding.managedAreaControl({version:1,operationId:key+'-area',expectedPeRevision:0,op:'allow',parent:{path:parent}})).area;}
 let w=(await c.loadWorkspace('user')).workspace;const chat=await c.createConversation({version:1,operationId:key,access:'user',expectedRevision:w.revision,experience:'zer0',projectId:null});w=(await c.loadWorkspace('user')).workspace;
 const rows=structuredClone(w.conversations);rows.find(x=>x.id===chat.conversationId)!.messages.push({id:key+'-turn',role:'user',content:'Build a simple app',createdAt:Date.now()});w=await c.saveWorkspace('user',rows,chat.conversationId,w.revision);
 const input={access:'user' as const,conversationId:chat.conversationId,userMessageId:key+'-turn',requestId:key+'-request',expectedRevision:w.revision};
 const project=await coding.allocateManagedLocation({area:area!,access:'user',conversationId:chat.conversationId},async p=>p);
 w=await c.associateConversationCodingProject(input,project.id);input.expectedRevision=w.revision;const issued=await c.publishConversationCodingWork(input);
 let entered!:()=>void;const waiting=new Promise<void>(r=>{entered=r;});responses.push({action:'FINAL',summary:'held'});
 controls.hold=async signal=>{entered();await new Promise<void>(r=>{if(signal.aborted)r();else signal.addEventListener('abort',()=>r(),{once:true});});
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
  const {WorkerChannel}=await import('./mlxWorkerChannel.js');const channel=new WorkerChannel(child as unknown as ChildProcessWithoutNullStreams,()=>{throw new Error('No native dispatch');});
  await channel.request({op:'chat',mode:'coding'},10000,signal);};
 const task=await coding.submitConversationCodingTask(issued.reservation,true);await waiting;return {project,task};
}
async function cancelledBuild(key:string){
 const held=await heldBuild(key);await coding.cancelTask(held.task.id).catch(()=>undefined);
 const deadline=Date.now()+10000;while(coding.codingActualOperationPending()){assert.ok(Date.now()<deadline);await new Promise(r=>setTimeout(r,10));}
 controls.hold=undefined;responses.length=0;
 const task=(await coding.listStatus()).tasks.find(t=>t.id===held.task.id)!;assert.equal(task.status,'cancelled');assert.ok(!task.build?.runs?.length);assert.equal(task.interruption,undefined);
 return {project:held.project,task};
}
async function interruptedBuild(key:string){const c=await cancelledBuild(key);const task=await coding.disposeInterruptedBuildTask(c.task.id,true);assert.equal(task.status,'failed');assert.ok(task.interruption);return {project:c.project,task};}
// Crash shape (CR MED-1): the process dies while a Build is generating, so the
// Runtime session is never marked 'interrupted' (that only happens on a clean
// close). Simulated by restoring both stores as they were mid-Build after the
// owner is retired; the next owner has a new incarnation, so the session is
// kind 'historical' with its raw lifecycle (not terminal).
async function crashedBuild(key:string,root:string){
 const held=await heldBuild(key);
 await sessions.flushAgentSessions(root);
 const codingFile=path.join(root,'coding/store.json'),runtimeFile=path.join(root,sessions.agentSessionFile);
 const codingBytes=await fs.readFile(codingFile),runtimeBytes=await fs.readFile(runtimeFile);
 const mid=JSON.parse(runtimeBytes.toString('utf8')).sessions.find((s:{origin:{taskId?:string}})=>s.origin?.taskId===held.task.id);
 assert.ok(mid&&['admitted','running','cancelling'].includes(mid.lifecycle),'held session is live on disk');
 await coding.cancelTask(held.task.id).catch(()=>undefined);
 const deadline=Date.now()+10000;while(coding.codingActualOperationPending()){assert.ok(Date.now()<deadline);await new Promise(r=>setTimeout(r,10));}
 controls.hold=undefined;responses.length=0;
 await sessions.closeAgentSessionAdmission(root);
 await fs.writeFile(codingFile,codingBytes);await fs.writeFile(runtimeFile,runtimeBytes);
 return {project:held.project,task:held.task,lifecycle:mid.lifecycle as string};
}
async function rejectedBuild(key:string){const {sourceBuild}=await import('./seedScenario.fixture.js');const s=await sourceBuild('review_ready',key);const task=await coding.reviewTask(s.task.id,'reject','',s.task.binding!.digest);assert.equal(task.status,'rejected');return {project:s.project,task};}
async function produce(status:CodingTaskStatus,root:string){
 const {sourceBuild}=await import('./seedScenario.fixture.js');
 if(status==='failed'||status==='review_ready'||status==='approved')return sourceBuild(status,'e-'+status);
 if(status==='merged'){const s=await sourceBuild('approved','e-merged');await coding.mergeTask(s.task.id,s.task.binding!.digest);return s;}
 if(status==='discarded'){const s=await sourceBuild('review_ready','e-discarded');await coding.discardTask(s.task.id);return s;}
 if(status==='rejected')return rejectedBuild('e-rejected');
 if(status==='cancelled')return cancelledBuild('e-cancelled');
 // In-flight values: on-disk status of a lineage-valid conversation head (as the gate does).
 const s=await sourceBuild('review_ready','e-'+status),file=path.join(root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
 const row=store.tasks.find((t:{id:string})=>t.id===s.task.id);row.status=status;
 // B8: needs_you requires NeedsYouState or readStore refuses before captureHeadRefusal runs.
 if(status==='needs_you')row.needsYou={version:1,reasonCode:'owner_pause',reason:'Paused — Needs you.',options:[{id:'continue',label:'Continue'},{id:'give_hint',label:'Give a hint'},{id:'stop',label:'Stop'}],pausedAt:1,previousStatus:'generating'};
 await fs.writeFile(file,JSON.stringify(store));return s;
}
async function ownerShapedStore(){
 const f=await fixture(),{sourceBuild}=await import('./seedScenario.fixture.js');
 for(const key of ['m1','m2','m3','m4']){const s=await sourceBuild('approved','merged-'+key);const done=await coding.mergeTask(s.task.id,s.task.binding!.digest);assert.equal(done.status,'merged');}
 const cancelled=[await cancelledBuild('cancel-a'),await cancelledBuild('cancel-b')];
 const tasks=(await coding.listStatus()).tasks;assert.equal(tasks.length,6);assert.deepEqual(tasks.map(t=>t.status).sort(),['cancelled','cancelled','merged','merged','merged','merged']);
 return {f,cancelled};
}
async function fullCapture(root:string){const {captureDataRoot}=await import('./backupCapture.js'),capture=await import('./managedCapture.js');const staged=await captureDataRoot(root,{temporaryRoot:home});return {staged,manifest:(await capture.validateManagedCapture(staged.dataRoot))!};}

test('Run Backup: an Owner-shaped store (4 merged, 2 cancelled, no runs, no interruption) captures, validates and adopts',async()=>{
 const {f,cancelled}=await ownerShapedStore();
 const description=await coding.describeManagedDependencies();assert.equal(description.failed.length,0);assert.equal(description.excluded.length,0);
 const {staged,manifest}=await fullCapture(f.root);assert.equal(manifest.locations.length,6);assert.equal(manifest.failed.length,0);assert.equal(manifest.excluded.length,0);
 const seed=await coding.prepareCapturedCodingSeed(staged.dataRoot,manifest.captureId,cancelled[0].project.id,'adopt-cancelled');assert.equal(seed.seed.source.kind,'capture');await seed.verify();
});
test('Run Backup: a rejected head is settled like discarded and captures',async()=>{
 const f=await fixture(),r=await rejectedBuild('rejected-only');
 const {staged,manifest}=await fullCapture(f.root);assert.equal(manifest.failed.length,0);assert.equal(manifest.excluded.length,0);
 const seed=await coding.prepareCapturedCodingSeed(staged.dataRoot,manifest.captureId,r.project.id,'adopt-rejected');await seed.verify();
});
test('Run Backup: a disposed interrupted head with a settled Runtime is listed as an exclusion and the capture validates',async()=>{
 const f=await fixture(),i=await interruptedBuild('interrupted-settled');
 const description=await coding.describeManagedDependencies();assert.deepEqual(description.excluded,[{taskId:i.task.id,reason:'Interrupted task was disposed; its retained work is not captured.'}]);assert.equal(description.failed.length,0);
 const {manifest}=await fullCapture(f.root);assert.deepEqual(manifest.excluded.map(x=>x.taskId),[i.task.id]);
});
for(const defect of ['submission','lifecycle'] as const)test(`Run Backup: an interrupted head without settled proof (${defect}) is refused by name`,async()=>{
 const f=await fixture(),i=await interruptedBuild('interrupted-'+defect),file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
 const t=store.tasks.find((x:{id:string})=>x.id===i.task.id);if(defect==='submission')t.interruption.submission='0'.repeat(64);else t.interruption.runtime.lifecycle='running';await fs.writeFile(file,JSON.stringify(store));
 const message=new RegExp(`^Error: Backup paused: Coding task ${i.task.id.slice(0,13)} \\(failed\\) was interrupted and its Runtime is not proven settled\\. Open it, use Review interruption, then back up\\.$`);
 await assert.rejects(coding.describeManagedDependencies(),message);
});
for(const [kind,defect] of [['cancelled','interruption'],['cancelled','unresolved-run'],['rejected','unresolved-run']] as const)test(`Run Backup: a ${kind} head with ${defect} still blocks, by name`,async()=>{
 const f=await fixture(),made=kind==='cancelled'?await cancelledBuild('neg-'+defect):await rejectedBuild('neg-'+defect),file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
 const target=store.tasks.find((t:{id:string})=>t.id===made.task.id);
 if(defect==='interruption')target.interruption={at:1,submission:'0'.repeat(64),runtime:{sessionId:'synthetic-session',incarnation:'synthetic',lifecycle:'completed'}};
 else target.build.runs=[{id:'br_00000000-0000-4000-8000-000000000000',argv:['src/draft.js'],state:'unknown',at:1,producer:{pid:1,sec:1,usec:1,pgid:1,incarnation:'fixture'},bundle:path.join(f.root,'unowned'),result:{status:'unknown',settlement:'unknown',exitCode:null,exitSignal:null,durationMs:0,stdout:'',stderr:''}}];
 await fs.writeFile(file,JSON.stringify(store));
 const who=`Coding task ${made.task.id.slice(0,13)} \\(${kind}\\)`,tail=defect==='interruption'?'was interrupted and its Runtime is not proven settled\\. Open it, use Review interruption, then back up\\.':'has a RUN that has not settled\\. Finish or cancel it, then back up\\.';
 await assert.rejects(coding.describeManagedDependencies(),new RegExp(`^Error: Backup paused: ${who} ${tail}$`));
 await assert.rejects(fullCapture(f.root),new RegExp(`Backup paused: ${who}`));
});
test('Run Backup: every CodingTaskStatus is classified; settled ones capture, in-flight ones refuse by task and status',async()=>{
 assert.deepEqual(sourceStatuses(),Object.keys(EXPECTED).sort(),'CodingTaskStatus changed: classify the new status in EXPECTED');
 for(const status of Object.keys(EXPECTED) as CodingTaskStatus[]){
  const f=await fixture(),made=await produce(status,f.root);const row=JSON.parse(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8')).tasks.find((t:{id:string})=>t.id===made.task.id);assert.equal(row.status,status);
  const expected=EXPECTED[status],outcome=await fullCapture(f.root).then(()=>null,(e:unknown)=>e instanceof Error?e.message:String(e));
  if(expected.capture==='accept')assert.equal(outcome,null,`${status} must capture`);
  else{assert.ok(outcome,`${status} must refuse`);assert.match(outcome,expected.message,status);assert.ok(outcome.includes(made.task.id.slice(0,13))&&outcome.includes(`(${status})`),status);assert.doesNotMatch(outcome,/\//,'no paths in the message');}
 }
});
test('Run Backup: a crash-interrupted Build (historical Runtime, lifecycle not terminal) is refused until Review interruption, then captures as an exclusion',async()=>{
 const f=await fixture(),c=await crashedBuild('crashed',f.root);
 const before=(await coding.listStatus()).tasks.find(t=>t.id===c.task.id)!;assert.ok(['queued','preparing','generating'].includes(before.status),before.status);
 const paused=new RegExp(`^Error: Backup paused: Coding task ${c.task.id.slice(0,13)} \\(${before.status}\\) is still active or was interrupted\\. Let it finish, or open it and use Review interruption to settle it, then back up\\.$`);
 await assert.rejects(coding.describeManagedDependencies(),paused);
 const task=await coding.disposeInterruptedBuildTask(c.task.id,true);assert.equal(task.status,'failed');
 assert.equal(task.interruption!.runtime.kind,'historical');assert.equal(task.interruption!.runtime.lifecycle,c.lifecycle);assert.ok(!['completed','cancelled','failed','interrupted'].includes(task.interruption!.runtime.lifecycle));
 const description=await coding.describeManagedDependencies();assert.deepEqual(description.excluded,[{taskId:c.task.id,reason:'Interrupted task was disposed; its retained work is not captured.'}]);assert.equal(description.failed.length,0);
 const {manifest}=await fullCapture(f.root);assert.deepEqual(manifest.excluded.map(x=>x.taskId),[c.task.id]);
});
// CR MED-2: each Runtime proof field the capture re-proof compares has its own negative.
for(const field of ['incarnation','sessionId','kind'] as const)test(`Run Backup: a disposed interrupted head whose stored Runtime ${field} differs from the live proof is refused by name`,async()=>{
 const f=await fixture(),i=await interruptedBuild('proof-'+field),file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
 const runtime=store.tasks.find((x:{id:string})=>x.id===i.task.id).interruption.runtime;
 assert.equal(runtime.kind,'current_terminal');
 if(field==='kind')runtime.kind='historical';else runtime[field]=field==='incarnation'?'ai_00000000-0000-4000-8000-000000000000':'as_00000000-0000-4000-8000-000000000000';
 await fs.writeFile(file,JSON.stringify(store));
 const message=new RegExp(`^Error: Backup paused: Coding task ${i.task.id.slice(0,13)} \\(failed\\) was interrupted and its Runtime proof changed\\. Open it, use Review interruption, then back up\\.$`);
 await assert.rejects(coding.describeManagedDependencies(),message);
 await assert.rejects(fullCapture(f.root),message);
});
