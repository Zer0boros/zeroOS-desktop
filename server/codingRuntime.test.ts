import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coding, permissions, config, sessions, controls, response, fixture, git, barrier, runtimeState, stop, fs, path, home } from './codingRuntime.fixture.js';
test('trusted internal new task uses absent→v2, one candidate receipt, and leaves primary unchanged',async()=>{
 const f=await fixture();const before=await git(f.repo,'status','--porcelain');
 assert.equal(await sessions.validateAgentSessions(f.root),null);
 assert.equal(typeof coding.createCodingRuntimeTask,'function','missing trusted Coding adapter');
 const task=await coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Add a small JavaScript candidate'});
 assert.equal(task.status,'review_ready',JSON.stringify(task.error));assert.ok(task.binding);
 const store=await sessions.validateAgentSessions(f.root);assert.equal(store?.schemaVersion,2);
 const s=store!.sessions[0];assert.equal(s.lifecycle,'completed');assert.equal(s.calls.length,1);
 assert.deepEqual(s.events.map(e=>e.kind),['ENVELOPE_ADMITTED','RUNNING','REQUESTED','ATTEMPTED','COMPLETED','SESSION_COMPLETED']);
 assert.ok(s.terminalResult && 'kind' in s.terminalResult && s.terminalResult.kind === 'coding-candidate');assert.equal(controls.providerCalls,1);
 assert.equal(await git(f.repo,'status','--porcelain'),before);
 const ledger=JSON.parse(await fs.readFile(path.join(f.root,'continuity/model-ledger.json'),'utf8'));assert.equal(ledger.entries[0].role,'coding');
});

test('v1 store refuses internal admission with no candidate effect or conversion',async()=>{
 const f=await fixture();await fs.mkdir(path.join(f.root,'agent-sessions'));
 const file=path.join(f.root,'agent-sessions/store.json');const bytes=JSON.stringify({schemaVersion:1,revision:0,sessions:[]});await fs.writeFile(file,bytes);
 await assert.rejects(coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Candidate must be refused'}),/v1/);
 assert.equal(await fs.readFile(file,'utf8'),bytes);assert.equal(controls.providerCalls,0);assert.equal(controls.worktreeAdds,0);
});
test('revoked preflight creates no Runtime record and dispatches nothing',async()=>{
 const f=await fixture();await permissions.revokeProject(f.project.id);
 await assert.rejects(coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Candidate must be refused'}),/approval|permission/i);
 assert.equal(await sessions.validateAgentSessions(f.root),null);assert.equal(controls.providerCalls,0);assert.equal(controls.worktreeAdds,0);
});
test('provider remains owned through Stop and its late diff causes no patch/publication/success',async()=>{
 const f=await fixture(),entered=barrier(),resume=barrier();controls.providerHold=async()=>{entered.release();await resume.promise;};
 const pending=coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Hold synthetic provider'});await entered.promise;
 let drained=false;const stopping=stop(f.root).then(()=>{drained=true;});await new Promise(r=>setTimeout(r,20));assert.equal(drained,false);
 resume.release();await pending;await stopping;
 const s=await runtimeState(f.root);assert.equal(s.lifecycle,'cancelled');assert.equal(s.calls[0].outcome,'unknown');assert.equal(controls.patchEffects,0);
 assert.equal(s.events.some(e=>e.kind==='COMPLETED'),false);
 const task=JSON.parse(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8')).tasks[0];assert.notEqual(task.status,'review_ready');
 assert.equal(await git(f.repo,'status','--porcelain'),'');
});
test('root switch while provider waits cannot use replacement grants or write replacement state',async()=>{
 const f=await fixture(),entered=barrier(),resume=barrier();controls.providerHold=async()=>{entered.release();await resume.promise;};
 const pending=coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Hold root-bound provider'});await entered.promise;
 const replacement=await fs.mkdtemp(path.join(home,'replacement-'));await config.writeConfig({dataRoot:replacement});
 resume.release();await pending;assert.deepEqual(await fs.readdir(replacement),[]);assert.equal(controls.patchEffects,0);
 assert.equal((await runtimeState(f.root)).calls[0].outcome,'failed');
 await assert.rejects(fs.readFile(path.join(f.root,'continuity/model-ledger.json')),/ENOENT/);
});
test('grant replacement while provider waits cannot refresh frozen authority',async()=>{
 const f=await fixture(),entered=barrier(),resume=barrier();controls.providerHold=async()=>{entered.release();await resume.promise;};
 const pending=coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Hold grant-bound provider'});await entered.promise;
 const frozen=(await runtimeState(f.root)).envelope;
 await permissions.grantProject({projectId:f.project.id,path:f.repo,allowedRoots:['src/base.txt']});resume.release();await pending;
 const s=await runtimeState(f.root);assert.deepEqual(s.envelope,frozen);assert.equal(s.calls[0].outcome,'unknown');assert.equal(controls.patchEffects,0);assert.notEqual(s.lifecycle,'completed');
});
test('failed candidate core resolution is not a successful Runtime receipt',async()=>{
 const f=await fixture(),original=response.patch;response.patch='not a patch';
 try {const task=await coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Invalid synthetic provider response'});assert.equal(task.status,'failed');
 const s=await runtimeState(f.root);assert.equal(s.lifecycle,'failed');assert.equal(s.calls[0].outcome,'failed');assert.equal(s.terminalResult,null);
 }finally{response.patch=original;}
});
test('fixed delivery shares one real candidate promise and rejects conflicting delivery',async()=>{
 const f=await fixture(),entered=barrier(),resume=barrier();controls.providerHold=async()=>{entered.release();await resume.promise;};
 const pending=coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Duplicate one fixed candidate request'});await entered.promise;
 try {
  const broker=await import('./codingRuntime.js');assert.equal(typeof broker.deliverCodingCandidate,'function');
  const owner=await sessions.openCodingAgentSessions(f.root), s=await runtimeState(f.root);assert.ok('kind' in s.origin && s.origin.kind === 'coding-task');
  const request={callId:s.calls[0].id,capability:'coding.task.candidate' as const,version:1 as const,operation:'generate' as const,
    taskId:s.origin.taskId,projectId:s.origin.projectId,submission:s.origin.submission};
  const first=broker.deliverCodingCandidate(owner,request);assert.equal(first,broker.deliverCodingCandidate(owner,structuredClone(request)));
  await assert.rejects(broker.deliverCodingCandidate(owner,{...request,submission:{version:1,sha256:'b'.repeat(64)}}),/conflict/i);
  resume.release();await pending;await first;assert.equal(controls.providerCalls,1);assert.equal(controls.worktreeAdds,1);
 } finally {resume.release();await pending;}
});
test('Stop before queued Coding publication claim prevents review_ready',async t=>{
 const f=await fixture(),entered=barrier(),resume=barrier();const read=fs.readFile.bind(fs);let hold=true;
 t.mock.method(fs,'readFile',async(...args:Parameters<typeof fs.readFile>)=>{
  const bytes=await read(...args);if(hold&&String(args[0])===path.join(f.root,'coding/store.json')&&JSON.parse(String(bytes)).tasks[0]?.status==='testing') {hold=false;entered.release();await resume.promise;}return bytes;
 });
 const pending=coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Fence before publication claim'});await entered.promise;
 const owner=await sessions.openCodingAgentSessions(f.root), state=await runtimeState(f.root);
 const stopping=owner.stop({sessionId:state.id,incarnation:state.incarnation});resume.release();await pending;await stopping;
 const task=JSON.parse(await read(path.join(f.root,'coding/store.json'),'utf8')).tasks[0];assert.notEqual(task.status,'review_ready');assert.equal((await runtimeState(f.root)).calls[0].outcome,'unknown');
});
test('Coding publication claim first is drained and retained while Runtime receipt is separately fenced',async t=>{
 const f=await fixture(),entered=barrier(),resume=barrier();const open=fs.open.bind(fs);let hold=true;
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  if(hold&&String(args[0]).startsWith(path.join(f.root,'coding/store.json.tmp-'))){
   const task=JSON.parse(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8')).tasks[0];
   if(task?.status==='testing'){hold=false;entered.release();await resume.promise;}
  }return open(...args);
 });
 const pending=coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Claim before publication fence'});await entered.promise;
 let drained=false;const stopping=stop(f.root).then(()=>{drained=true;});await new Promise(r=>setTimeout(r,20));assert.equal(drained,false);
 resume.release();const task=await pending;await stopping;assert.equal(task.status,'review_ready');assert.ok(task.binding);
 const s=await runtimeState(f.root);assert.equal(s.calls[0].outcome,'unknown');assert.equal(s.events.some(e=>e.kind==='COMPLETED'),false);
});
test('receipt rejects wrong identities, digests, status, required evidence and changed binding',async()=>{
 const f=await fixture();const task=await coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Receipt validation candidate'});
 const s=await runtimeState(f.root);const receipt=s.terminalResult!;assert.ok('kind' in receipt&&receipt.kind==='coding-candidate');
 const r=receipt as import('./agentSessionContracts.js').CodingCandidateResult;
 for(const wrong of [{taskId:'task_00000000-0000-4000-8000-000000000099'},{projectId:'proj_00000000-0000-4000-8000-000000000099'}, {submission:{version:1 as const,sha256:'0'.repeat(64)}},{candidateBindingDigest:'0'.repeat(64)},{evidenceDigest:'0'.repeat(64)}]) await assert.rejects(coding.verifyCodingRuntimeReceipt(f.root,{...r,...wrong}));
 const file=path.join(f.root,'coding/store.json'),original=await fs.readFile(file,'utf8');
 for(const edit of [(t: typeof task)=>{t.status='failed';},(t:typeof task)=>{t.evidence[0].ok=false;},(t:typeof task)=>{t.binding!.digest='0'.repeat(64);},(t:typeof task)=>{t.evidence=[];}]){
  const store=JSON.parse(original);edit(store.tasks[0]);await fs.writeFile(file,JSON.stringify(store));await assert.rejects(coding.verifyCodingRuntimeReceipt(f.root,r));
 }await fs.writeFile(file,original);
 const before=controls.providerCalls;const recovered=await sessions.recoverAgentSessions(f.root);assert.equal(recovered[0].runnable,false);assert.deepEqual(recovered[0].effectiveCapabilities,[]);assert.equal(controls.providerCalls,before);
});
test('plan is durably exact before worktree effect and survives observed effect failure without retry',async()=>{
 const f=await fixture();let observed=false;
 controls.beforeGit=async args=>{
  if(args[0]==='worktree'&&args[1]==='add'){
   const task=JSON.parse(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8')).tasks[0];
   assert.equal(task.branch,args[4]);assert.equal(task.worktreePath,args[5]);assert.equal(task.baseCommit,args[6]);
   const s=await runtimeState(f.root);assert.equal(s.events.at(-1)?.kind,'ATTEMPTED');observed=true;
   throw new Error('synthetic worktree effect failure');
  }
 };
 const task=await coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Retain prepared plan on external failure'});
 assert.equal(observed,true);assert.equal(task.status,'failed');assert.ok(task.baseCommit&&task.branch&&task.worktreePath);
 assert.equal(controls.providerCalls,0);assert.equal(await git(f.repo,'branch','--list','zeroos/*'),'');
 const before=await fs.readFile(path.join(f.root,'coding/store.json'),'utf8');await sessions.recoverAgentSessions(f.root);assert.equal(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8'),before);
});
test('ambiguous Coding publication retains evidence and produces no receipt or clean-seal claim',async t=>{
 const f=await fixture();const rename=fs.rename.bind(fs);let failed=false;
 t.mock.method(fs,'rename',async(...args:Parameters<typeof fs.rename>)=>{
  if(!failed&&String(args[1])===path.join(f.root,'coding/store.json')){
   const task=JSON.parse(await fs.readFile(args[0],'utf8')).tasks[0];
   if(task?.status==='review_ready'){failed=true;await rename(...args);throw new Error('synthetic ambiguous publication');}
  }return rename(...args);
 });
 const task=await coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Ambiguous candidate persistence'});
 assert.equal(failed,true);assert.equal(task.status,'review_ready');assert.ok(task.binding);
 const s=await runtimeState(f.root);assert.equal(s.calls[0].outcome,'unknown');assert.equal(s.terminalResult,null);assert.equal(s.lifecycle,'interrupted');
 await assert.rejects(coding.prepareForShutdown(),/finalization/);await assert.rejects((await sessions.openCodingAgentSessions(f.root)).close(),/unconfirmed/);
});
