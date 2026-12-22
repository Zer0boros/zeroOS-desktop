import assert from 'node:assert/strict';
import {test,after,mock} from 'node:test';
import type {CodingStore} from './codingAgent.js';
import os from 'node:os';
import fsPromises from 'node:fs/promises';
import pathMod from 'node:path';
// Mock the synthetic HOME before any Coding module loads, so config.ts resolves
// configDir under it (same pattern as codingBuildContinue.test.ts / codingBuild.fixture).
const fixtureHome = process.env.ZEROOS_BUILD_FIXTURE_HOME ?? await fsPromises.realpath(await fsPromises.mkdtemp(pathMod.join(os.tmpdir(), 'coding-build-')));
if (!pathMod.isAbsolute(fixtureHome) || !pathMod.basename(fixtureHome).startsWith('coding-build-')
  || pathMod.dirname(fixtureHome) !== await fsPromises.realpath(os.tmpdir())) throw new Error('Invalid shared synthetic HOME');
process.env.ZEROOS_BUILD_FIXTURE_HOME = fixtureHome;
mock.module('node:os', { namedExports: { ...os, homedir: () => fixtureHome }, defaultExport: { ...os, homedir: () => fixtureHome } });
// The fixture installs the supervisor/model stubs, so it loads before codingBuildObservation.
const {coding,fixture,fs,path,home,responses,sessions}=await import('./codingBuild.fixture.js');
const {projectBuildTask,projectBuildCatalog}=await import('./codingBuildObservation.js');
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
test('saved Coding results retain a known fallback reason and tolerate older observations', async () => {
  const f = await fixture();
  const {newConversationBuildProgress} = await import('./codingBuild.js');
  const build = newConversationBuildProgress({
    access:'user', conversationId:'engine_chat', userMessageId:'engine_turn',
    requestId:'engine_request', userTextSha256:'a'.repeat(64),
  }, 'draft_11111111-1111-4111-8111-111111111111');
  const task = {id:'task_22222222-2222-4222-8222-222222222222', projectId:f.project.id,
    prompt:'Saved engine result', status:'failed', build};
  const read = (inference:unknown) => coding.parseCodingStore({
    schemaVersion:1, projects:[f.project], tasks:[{...task,inference}],
  }).tasks[0].inference;
  const mixed = {engine:'omlx', fellBack:true};
  assert.deepEqual(read({...mixed,fallbackReason:'memory-pressure'}), {...mixed,fallbackReason:'memory-pressure'});
  for (const fallbackReason of ['reservation-wait','memory-unverified','memory-limit','memory-recheck']) {
    assert.deepEqual(read({...mixed,fallbackReason}), {...mixed,fallbackReason});
  }
  assert.deepEqual(read(mixed), mixed);
  assert.deepEqual(read({...mixed, generationTps:22.5, promptTps:110}), {...mixed, generationTps:22.5, promptTps:110});
  for (const invalid of [0, -1, Infinity, NaN, 'fast']) {
    assert.deepEqual(read({...mixed, generationTps:invalid, promptTps:invalid}), mixed);
  }
  assert.deepEqual(read({...mixed,fallbackReason:'unrecognized detail'}), mixed);
  assert.deepEqual(read({engine:'omlx',fellBack:false,fallbackReason:'memory-pressure'}), {engine:'omlx',fellBack:false});
});

test('check-input scope covers the four root files and preserves the outcome of each receipt',async()=>{
 const {editedCheckInputs,changedCheckInputsNote,describeCheckScope}=await import('./codingBuildCheckScope.js');
 const inputs=editedCheckInputs(['Greeting.ts','other/package.json','test.test.mjs','package-lock.json','package.json','TSConfig.json','test.test.mjs']);
 assert.deepEqual(inputs,['TSConfig.json','package-lock.json','package.json','test.test.mjs']);
 const detail=changedCheckInputsNote(inputs);
 for(const label of ['React tests','TypeScript','TypeScript unavailable']){
  const receipt={label,ok:label==='React tests',detail:'Original result.'};
  const described=describeCheckScope(receipt,detail);
  assert.equal(described.ok,receipt.ok);
  assert.match(described.detail,/Original result.*This draft changes check inputs/);
  assert.deepEqual(describeCheckScope(described,detail),described);
  assert.deepEqual(describeCheckScope(receipt,''),receipt);
 }
 assert.deepEqual(editedCheckInputs(['Greeting.ts','nested/test.test.mjs']),[]);
});
test('bounded catalog and task pages are read-only; revision catches current-row and terminal updates',async t=>{
 const f=await fixture();responses.push({action:'CREATE',path:'src/new.txt',text:'new\n'},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build observation fixture'});
 const file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
 store.tasks[0].build.steps=Array.from({length:45},(_,i)=>({n:i+1,action:'READ',outcome:i===44?'unknown':'confirmed',summary:'Read source.'}));
 coding.parseCodingStore(store);await fs.writeFile(file,JSON.stringify(store));
 const before=await fs.readFile(file,'utf8'),runtimeBefore=await fs.readFile(path.join(f.root,sessions.agentSessionFile),'utf8');
 const guards=[t.mock.method(fs,'mkdir',async()=>{throw new Error('Observation mkdir forbidden');}),t.mock.method(fs,'writeFile',async()=>{throw new Error('Observation write forbidden');}),t.mock.method(fs,'rename',async()=>{throw new Error('Observation rename forbidden');})];
 const open=fs.open;const noWrite=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{if(typeof args[1]==='string'&&/[wa+]/.test(args[1]))throw new Error('Observation write/lock/cache open forbidden');if(typeof args[1]==='number'&&(args[1]&3)!==0)throw new Error('Observation write/lock/cache open forbidden');return open(...args);});
 const catalog=await coding.getCodingBuildCatalog();assert.equal(catalog.tasks.length,1);assert.ok(!JSON.stringify(catalog).includes('Read source.'));assert.equal(catalog.projects[0].createdByBuild,false);
 const first=await coding.getCodingBuildTaskPage(task.id);assert.equal(first.task!.candidateRecorded,true);assert.equal(first.steps.length,20);assert.equal(first.task!.latestStep!.outcome,'unknown');assert.ok(first.nextCursor);
 const second=await coding.getCodingBuildTaskPage(task.id,{cursor:first.nextCursor!});assert.equal(second.steps[0].n,21);
 const last=await coding.getCodingBuildTaskPage(task.id,{cursor:second.nextCursor!});assert.equal(last.steps.length,5);assert.equal(last.nextCursor,null);
 assert.equal((await coding.getCodingBuildTaskPage(task.id,{revision:first.revision})).unchanged,true);
 assert.equal(await fs.readFile(file,'utf8'),before);assert.equal(await fs.readFile(path.join(f.root,sessions.agentSessionFile),'utf8'),runtimeBefore);
 guards.forEach(g=>g.mock.restore());noWrite.mock.restore();
 store.tasks[0].build.steps[44].outcome='confirmed';store.tasks[0].status='failed';store.tasks[0].updatedAt++;
 await fs.writeFile(file,JSON.stringify(store));
 const changed=await coding.getCodingBuildTaskPage(task.id,{cursor:first.nextCursor!,revision:first.revision});
 assert.equal(changed.reset,true);assert.equal(changed.unchanged,false);assert.equal(changed.task!.status,'failed');assert.equal(changed.task!.latestStep!.outcome,'confirmed');assert.notEqual(changed.revision,first.revision);
 await assert.rejects(coding.getCodingBuildTaskPage('task_missing',{cursor:first.nextCursor!}));
 await assert.rejects(coding.getCodingBuildTaskPage(task.id,{cursor:'bad'}));
});
test('candidate projection is bounded with revision paging; notes/final model text are separate from trusted evidence',async()=>{
 const f=await fixture();responses.push({version:2,action:'CREATE',path:'src/new.txt',text:'x'.repeat(50000),note:'Creating the page.'},{version:2,action:'FINAL',summary:'Public final summary.',note:'Ready for review.'});
 // The fixture wrapper defaults version1 before spread, so explicit v2 is retained.
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build bounded diff observation'});
 assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 const page=await coding.getCodingBuildTaskPage(task.id);assert.equal(page.steps[0].modelNote,'Creating the page.');assert.equal(page.steps[0].summary,'CREATE confirmed.');
 assert.equal(task.build!.finalSummary,'Public final summary.');
 assert.equal(page.task!.finalSummary,'Prepared changes in 1 file.');
 assert.doesNotMatch(JSON.stringify(page.task),/Public final summary/);
 const first=await coding.getCodingBuildCandidatePage(task.id);assert.ok(first.text.length<=32768);assert.ok(first.nextCursor);
 const next=await coding.getCodingBuildCandidatePage(task.id,first.nextCursor!);assert.equal(first.text+next.text,task.diff);assert.equal(next.nextCursor,null);
});
test('projection routes require active project grant and never accept model-selected paths',async()=>{
 const f=await fixture();responses.push({action:'CREATE',path:'src/a.txt',text:'a\n'},{action:'FINAL',summary:'done'});const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build read route fixture'});
 const {handle}=await import('./routes/coding.js');let code=0;
 const request=(query:string)=>handle({req:{method:'GET'},res:{},url:new URL('http://localhost/coding/build/task?'+query),sendJson:(_res:unknown,status:number)=>{code=status;},readJson:async()=>({})} as unknown as import('./routes/types.js').RouteContext);
 assert.equal(await request('id='+task.id),true);assert.equal(code,200);
 const permissions=await import('./permissions.js');await permissions.revokeProject(f.project.id);
 await assert.rejects(coding.getCodingBuildTaskPage(task.id),/authority|approval/i);
 assert.equal(await request('id='+task.id),true);assert.equal(code,403);
});

test('conditional read updates observed elapsed without invalidating durable page revision',async t=>{
 const f=await fixture();responses.push({action:'CREATE',path:'src/a.txt',text:'a\n'},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build elapsed observation'});
 task.status='generating';task.build!.startedAt=1000;delete task.build!.stoppedAt;
 const options={active:true,dispositionAvailable:false,interruptionReason:null,approvalScope:'scope'};
 const clock=t.mock.method(Date,'now',()=>2000);
 const first=projectBuildTask(task,f.project,[task],options);assert.equal(first.elapsedMs,1000);
 clock.mock.mockImplementation(()=>4000);
 const next=projectBuildTask(task,f.project,[task],{...options,revision:first.revision});assert.equal(next.unchanged,true);assert.equal(next.elapsedMs,3000);assert.equal(next.revision,first.revision);
});

test('catalog pagination returns bounded metadata and resets changed source snapshots',async()=>{
 const f=await fixture();responses.push({action:'CREATE',path:'src/a.txt',text:'a\n'},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build catalog fixture'});
 const file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
 store.tasks=Array.from({length:40},(_,i)=>({...task,id:'task_catalog_'+i,status:'failed',updatedAt:i}));coding.parseCodingStore(store);await fs.writeFile(file,JSON.stringify(store));
 const first=await coding.getCodingBuildCatalog();assert.equal(first.tasks.length,25);assert.ok(first.nextCursor);
 const second=await coding.getCodingBuildCatalog(first.nextCursor!);assert.equal(second.tasks.length,15);assert.equal(second.reset,false);assert.equal(second.tasks[0].id,'task_catalog_25');
 store.tasks[0].status='cancelled';await fs.writeFile(file,JSON.stringify(store));
 const changed=await coding.getCodingBuildCatalog(first.nextCursor!);assert.equal(changed.reset,false);assert.equal(changed.tasks[0].id,'task_catalog_25');assert.equal(changed.tasks.length,15);
});


test('six valid dense control-tail RUNs plus 8000-character prompt page by actual UTF8 envelope',async()=>{
 const f=await fixture();responses.push({action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build dense observation'});
 task.prompt='p'.repeat(8000);
 task.build!.runs=Array.from({length:6},(_,i)=>({id:'br_00000000-0000-0000-0000-'+String(i).padStart(12,'0'),argv:['app/test.js'],state:'settled' as const,at:i,
  producer:{pid:1,sec:1,usec:0,pgid:1,incarnation:'synthetic'},bundle:path.join(f.root,'synthetic-'+i),
  result:{status:'passed' as const,settlement:'confirmed_foreground' as const,exitCode:0,exitSignal:null,durationMs:1,stdout:'\x01'.repeat(2048),stderr:'\x02'.repeat(2048)}}));
 coding.parseCodingStore({schemaVersion:1,projects:[f.project],tasks:[task]});
 const original=JSON.stringify(task),seen:string[]=[];let cursor:string|undefined;
 for(let n=0;n<10;n++){
  const page=projectBuildTask(task,f.project,[task],{cursor,active:true,dispositionAvailable:false,interruptionReason:null,approvalScope:'app'});
  assert.ok(Buffer.byteLength(JSON.stringify({ok:true,data:page}))<=131072,'complete serialized envelope exceeds 128KiB');
  assert.equal(page.task!.active,true);assert.equal(page.task!.status,task.status);
  assert.ok(page.steps.length<=20&&page.runs.length<=5);
  if(page.task!.latestRun)assert.ok(!page.runs.some(r=>r.id===page.task!.latestRun!.id),'latest RUN duplicated on page');
  seen.push(...page.runs.map(r=>r.id));if(!page.nextCursor)break;cursor=page.nextCursor;
 }
 assert.deepEqual(seen,task.build!.runs.map(r=>r.id));assert.equal(JSON.stringify(task),original,'projection changed canonical receipt');
 const heavy=structuredClone(task);heavy.prompt='\x03'.repeat(8000);heavy.evidence=Array.from({length:30},()=>({label:'\x04'.repeat(200),ok:false,detail:'\x05'.repeat(1024)}));
 const heavyOriginal=JSON.stringify(heavy);
 const abbreviated=projectBuildTask(heavy,f.project,[heavy],{active:true,dispositionAvailable:false,interruptionReason:null,approvalScope:'app'});
 assert.ok(Buffer.byteLength(JSON.stringify({ok:true,data:abbreviated}))<=131072);
 assert.ok(abbreviated.task!.omissions?.some(s=>s.includes('Task prompt')));assert.ok(abbreviated.task!.omissions?.some(s=>s.includes('evidence entries')));
 assert.equal(abbreviated.task!.active,true);assert.equal(JSON.stringify(heavy),heavyOriginal);
 const oldCursor=Buffer.from(JSON.stringify([task.id,'pre-repair-revision',1])).toString('base64url');
 assert.equal(projectBuildTask(task,f.project,[task],{cursor:oldCursor,active:true,dispositionAvailable:false,interruptionReason:null,approvalScope:'app'}).reset,true);
});

test('catalog reaches all eighty rows during repeated progress; membership/order/grant changes reset',async()=>{
 const f=await fixture();responses.push({action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build catalog eighty'});
 const store:CodingStore={schemaVersion:1,savedAt:0,projects:[f.project],tasks:Array.from({length:80},(_,i)=>({...structuredClone(task),id:'task_stable_'+i,status:'failed' as const,updatedAt:i}))};
 const projects=[{id:f.project.id,name:f.project.name,path:f.project.path,allowedRoots:f.project.allowedRoots,approvalScope:'app',createdByBuild:false}];
 const ids:string[]=[];let cursor:string|undefined;
 for(let n=0;n<4;n++){
  store.tasks[0].updatedAt+=100;store.tasks[0].status=n%2?'cancelled':'failed';
  const page=projectBuildCatalog(store,projects,cursor);assert.equal(page.reset,false);ids.push(...page.tasks.map(t=>t.id));cursor=page.nextCursor??undefined;
 }
 assert.deepEqual(ids,store.tasks.map(t=>t.id));assert.equal(cursor,undefined);
 const first=projectBuildCatalog(store,projects);assert.ok(first.nextCursor);
 const changed=structuredClone(store);changed.tasks.reverse();assert.equal(projectBuildCatalog(changed,projects,first.nextCursor!).reset,true);
 changed.tasks.pop();assert.equal(projectBuildCatalog(changed,projects,first.nextCursor!).reset,true);
 assert.equal(projectBuildCatalog(store,[{...projects[0],approvalScope:null}],first.nextCursor!).reset,true);
});
