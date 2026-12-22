import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coding, controls, response, fixture, config, sessions, runtimeState, barrier, fs, path, home } from './codingRuntime.fixture.js';
const { deliverCodingCandidate } = await import('./codingRuntime.js');

test('provider rejection with unconfirmed completion yields UNKNOWN and refuses clean close',async()=>{
 const f=await fixture();controls.providerHold=async()=>{throw new Error('synthetic transport completion unknown');};
 const task=await coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Unconfirmed synthetic provider'});
 assert.equal(task.status,'failed');assert.equal(controls.providerCalls,1);assert.equal(controls.patchEffects,0);
 const s=await runtimeState(f.root);assert.equal(s.calls[0].outcome,'unknown');assert.equal(s.lifecycle,'interrupted');assert.equal(s.terminalResult,null);
 await assert.rejects((await sessions.openCodingAgentSessions(f.root)).close(),/unconfirmed/);
});
test('supported TXT change succeeds and changed TypeScript remains unavailable/fail-closed',async()=>{
 const original=response.patch;
 try {
  for(const extension of ['txt','ts']){
   const f=await fixture();response.patch=`diff --git a/src/new.${extension} b/src/new.${extension}\nnew file mode 100644\n--- /dev/null\n+++ b/src/new.${extension}\n@@ -0,0 +1 @@\n+Harmless candidate\n`;
   const task=await coding.createCodingRuntimeTask({projectId:f.project.id,prompt:`Synthetic ${extension} candidate`});
   const s=await runtimeState(f.root);
   assert.equal(task.status,extension==='txt'?'review_ready':'failed');assert.equal(s.lifecycle,extension==='txt'?'completed':'failed');
   if(extension==='ts'){assert.ok(task.evidence.some(e=>e.label==='TypeScript'&&!e.ok));assert.equal(s.terminalResult,null);}
  }
 } finally {response.patch=original;}
});
test('requested-only recovered history cannot create a delivery slot or execute provider/worktree',async t=>{
 const f=await fixture(),entered=barrier(),resume=barrier();const rename=fs.rename.bind(fs);let paused=false;
 t.mock.method(fs,'rename',async(...args:Parameters<typeof fs.rename>)=>{
  const result=await rename(...args);
  if(!paused&&String(args[1])===path.join(f.root,'agent-sessions/store.json')){
   const store=JSON.parse(await fs.readFile(args[1],'utf8'));
   if(store.sessions[0].events.at(-1).kind==='REQUESTED'){paused=true;entered.release();await resume.promise;}
  }return result;
 });
 const pending=coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Capture requested-only history'});await entered.promise;
 const restored=await fs.mkdtemp(path.join(home,'restored-'));
 for(const dir of ['coding','agent-sessions']){await fs.mkdir(path.join(restored,dir));await fs.copyFile(path.join(f.root,dir,'store.json'),path.join(restored,dir,'store.json'));}
 const before=await fs.readFile(path.join(restored,'agent-sessions/store.json'),'utf8');
 const recovered=await sessions.recoverAgentSessions(restored);assert.equal(recovered[0].runnable,false);assert.deepEqual(recovered[0].effectiveCapabilities,[]);
 const owner=await sessions.openCodingAgentSessions(restored),s=(await owner.snapshot())!.sessions[0];assert.ok('kind'in s.origin && s.origin.kind === 'coding-task');
 await assert.rejects(deliverCodingCandidate(owner,{callId:s.calls[0].id,capability:'coding.task.candidate',version:1,operation:'generate',taskId:s.origin.taskId,projectId:s.origin.projectId,submission:s.origin.submission}),/unavailable/);
 await assert.rejects(owner.requireCodingRunnable(s.id),/historical/);
 assert.equal(controls.providerCalls,0);assert.equal(controls.worktreeAdds,0);assert.equal(await fs.readFile(path.join(restored,'agent-sessions/store.json'),'utf8'),before);
 const live=await sessions.openCodingAgentSessions(f.root);const cancelling=live.cancel(s.id);resume.release();await cancelling;await pending;
 assert.equal(controls.providerCalls,0);assert.equal(controls.worktreeAdds,0);
});
test('root drift during SESSION_COMPLETED IO retains completed call but prevents session success',async t=>{
 const f=await fixture(),entered=barrier(),resume=barrier();const read=fs.readFile.bind(fs);let hold=true;
 t.mock.method(fs,'readFile',async(...args:Parameters<typeof fs.readFile>)=>{
  const bytes=await read(...args);
  if(hold&&String(args[0])===path.join(f.root,'agent-sessions/store.json')&&JSON.parse(String(bytes)).sessions[0]?.events.at(-1)?.kind==='COMPLETED'){
   hold=false;entered.release();await resume.promise;
  }return bytes;
 });
 const pending=coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Fence final session disposition'}).then(()=>null,e=>e);
 await entered.promise;const replacement=await fs.mkdtemp(path.join(home,'replacement-'));await config.writeConfig({dataRoot:replacement});resume.release();assert.ok(await pending);
 const s=await runtimeState(f.root);assert.equal(s.calls[0].outcome,'completed');assert.notEqual(s.lifecycle,'completed');assert.equal(s.events.some(e=>e.kind==='SESSION_COMPLETED'),false);
 assert.equal(JSON.parse(await read(path.join(f.root,'coding/store.json'),'utf8')).tasks[0].status,'review_ready');assert.deepEqual(await fs.readdir(replacement),[]);
});
