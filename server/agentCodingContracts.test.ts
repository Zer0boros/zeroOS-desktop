import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import test from 'node:test';
import * as contracts from './agentSessionContracts.js';
import * as coding from './codingAgent.js';
import { agentOriginAvailability, openAgentSessions, recoverAgentSessions, validateAgentSessions } from './agentSessions.js';
import { rootIdentity } from './lifecycleStoreIO.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const taskId = 'task_00000000-0000-4000-8000-000000000001';
const projectId = 'proj_00000000-0000-4000-8000-000000000002';
const task = { id: taskId, projectId, prompt: 'Exact  source\n', targetPaths: ['src/b.js', 'src/a.js'], createdAt: 123, updatedAt: 124, status: 'queued' as const, evidence: [] };
const submission = { version: 1 as const, sha256: sha(JSON.stringify(['coding-submission', 1, taskId, projectId, 123, 'Exact  source\n', ['src/b.js', 'src/a.js']])) };
const origin = { kind: 'coding-task' as const, version: 1 as const, taskId, projectId, submission, dataRoot: { path: '/synthetic/ZeroOS', dev: 1, ino: 2 } };
const grant = { capability: 'coding.task.candidate', operation: 'generate', version: 1, taskId, projectId, submission,
 repository: { path: '/synthetic/repo', device: 1, inode: 3, commonPath: '/synthetic/repo/.git', commonDevice: 1, commonInode: 4 },
 projectPath: '/synthetic/repo/src', roots: ['src'], approvalScope: sha('scope'), grantedAt: 5, policyRef: 'coding.task.create',
 worktreePath: '/synthetic/.zeroos/coding-worktrees/' + taskId };
const result = { kind: 'coding-candidate', version: 1, taskId, projectId, submission, candidateBindingDigest: sha('candidate'), evidenceDigest: sha('evidence') };
const envelope = { principal: 'local-owner', approval: 'unenabled', capabilities: [grant] };

function stored(o: typeof origin = origin, completed = false) {
 const sid = 'as_00000000-0000-4000-8000-000000000003', cid = 'ac_00000000-0000-4000-8000-000000000004';
 const specs = completed ? ['ENVELOPE_ADMITTED','RUNNING','REQUESTED','ATTEMPTED','COMPLETED','SESSION_COMPLETED'] : ['ENVELOPE_ADMITTED'];
 const reasons: Record<string,string> = { ENVELOPE_ADMITTED: 'record_admitted', RUNNING: 'execution_started', REQUESTED: 'call_requested', ATTEMPTED: 'execution_started', COMPLETED: 'canonical_result', SESSION_COMPLETED: 'canonical_result' };
 const executor = { executorId: 'coding.task.candidate/generate', buildId: 'v1' };
 const events = specs.map((kind,i) => ({ id: 'ae_00000000-0000-4000-8000-' + String(i+10).padStart(12,'0'), order: i+1, kind, reason: reasons[kind], at: 10+i, callId: ['REQUESTED','ATTEMPTED','COMPLETED'].includes(kind) ? cid : null, result: ['COMPLETED','SESSION_COMPLETED'].includes(kind) ? structuredClone(result) : null, executor: kind === 'ATTEMPTED' ? executor : null }));
 return { schemaVersion: 2, revision: events.length, sessions: [{ id: sid, origin: structuredClone(o), parentId: null, provider: null, incarnation: 'ai_00000000-0000-4000-8000-000000000005',
 lifecycle: completed ? 'completed' : 'admitted', envelope: structuredClone(envelope), calls: completed ? [{ id: cid, capability: 'coding.task.candidate', operation: 'generate', targetDigest: sha('request'), grantIndex: 0, outcome: 'completed', result: structuredClone(result), executor }] : [], cancelFence: false,
 revision: events.length, createdAt: 10, updatedAt: 9+events.length, terminalResult: completed ? structuredClone(result) : null, events }] };
}
async function fixture() {
 const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-coding-contract-')));
 const project = { id: projectId, name: 'Synthetic', path: '/synthetic/repo/src', realPath: '/synthetic/repo', allowedRoots: ['src'], registeredAt: 1, baseBranch: 'main' };
 await fs.mkdir(path.join(root,'coding'));
 const value = { schemaVersion: 1, savedAt: 1, projects: [project], tasks: [structuredClone(task)] };
 const save = () => fs.writeFile(path.join(root,'coding/store.json'),JSON.stringify(value));
 await save();
 const o = { ...origin, dataRoot: await rootIdentity(root) };
 return { root, o, value, save };
}
test('closed Coding origin accepts only exact versioned identity and canonical root syntax', () => {
 assert.deepEqual(contracts.parseCodingTaskOrigin(origin), origin);
 for (const edit of [
  { ...origin, prompt: 'payload' }, { ...origin, version: 2 }, { ...origin, taskId: 'other' },
  { ...origin, projectId: 3 }, { ...origin, submission: { ...submission, version: 2 } },
  { ...origin, submission: { ...submission, sha256: 'bad' } }, { ...origin, dataRoot: { ...origin.dataRoot, ino: -1 } },
  { ...origin, dataRoot: { ...origin.dataRoot, path: '/synthetic/../ZeroOS' } },
  { ...origin, dataRoot: { ...origin.dataRoot, path: 'relative' } }, { ...origin, dataRoot: { ...origin.dataRoot, extra: true } },
 ]) assert.throws(() => contracts.parseCodingTaskOrigin(edit));
});
test('Coding submission digest uses exact persisted bytes and ordered targets, ignoring mutable state', () => {
 assert.equal(coding.codingSubmissionDigest(task), submission.sha256);
 assert.equal(coding.codingSubmissionDigest({ ...task, status: 'merged', updatedAt: 999, evidence: [{ label: 'check', ok: true, detail: 'done' }] } as coding.CodingTask), submission.sha256);
 assert.notEqual(coding.codingSubmissionDigest({ ...task, targetPaths: [...task.targetPaths].reverse() }), submission.sha256);
 assert.notEqual(coding.codingSubmissionDigest({ ...task, prompt: task.prompt.trim() }), submission.sha256);
 assert.throws(() => coding.codingSubmissionDigest({ ...task, createdAt: undefined } as unknown as coding.CodingTask));
});
test('candidate maximum is closed, relative-root bounded and grants no generic authority', () => {
 assert.deepEqual(contracts.parseCodingCandidateGrant(grant), grant);
 for (const edit of [
  { ...grant, shell: true }, { ...grant, network: 'allow' }, { ...grant, executor: 'caller' }, { ...grant, effect: 'write' },
  { ...grant, operation: 'merge' }, { ...grant, version: 2 }, { ...grant, policyRef: 'coding.candidate.merge' },
  { ...grant, roots: ['/'] }, { ...grant, roots: ['src/../other'] }, { ...grant, roots: ['src','src'] },
  { ...grant, worktreePath: '/synthetic/repo' }, { ...grant, projectPath: '/other/repo' },
  { ...grant, repository: { ...grant.repository, commonInode: NaN } },
 ]) assert.throws(() => contracts.parseCodingCandidateGrant(edit));
 assert.throws(() => contracts.parseEnvelope(envelope));
});
test('candidate receipt is closed evidence, and evidence digest preserves bytes and ordering', () => {
 assert.deepEqual(contracts.parseCodingCandidateResult(result), result);
 for (const edit of [{ ...result, approved: true }, { ...result, diff: 'raw' }, { ...result, evidence: [] }, { ...result, version: 2 }, { ...result, kind: 'merged' }, { ...result, candidateBindingDigest: 'invalid' }]) assert.throws(() => contracts.parseCodingCandidateResult(edit));
 assert.throws(() => contracts.parseCallResult(result));
 const evidence = [{ label: 'static', ok: true, detail: 'Exact\n' }, { label: 'secrets', ok: false, detail: 'blocked' }];
 assert.equal(coding.codingEvidenceDigest(evidence), sha('["coding-evidence",1,[["static",true,"Exact\\n"],["secrets",false,"blocked"]]]'));
 assert.notEqual(coding.codingEvidenceDigest(evidence), coding.codingEvidenceDigest([...evidence].reverse()));
 assert.throws(() => coding.codingEvidenceDigest([{ ...evidence[0], ok: 'yes' }] as unknown as coding.CodingEvidence[]));
});
test('version-aware store accepts Coding history without dereferencing mutable task or external artifacts', () => {
 assert.deepEqual(contracts.parseAgentSessionStore(stored()), stored());
 assert.deepEqual(contracts.parseAgentSessionStore(stored(origin,true)), stored(origin,true));
 for (const status of ['merged','discarded','approved']) {
  const changedTask = { ...task, status };
  assert.equal(coding.codingSubmissionDigest(changedTask as coding.CodingTask), submission.sha256);
  assert.ok(contracts.parseAgentSessionStore(stored(origin,true)));
 }
});
test('v2 rejects unsupported schema, origin/grant/result mismatch and conflicting digest for same task', () => {
 for (const mutate of [
  (v: any) => { v.schemaVersion = 1; }, (v: any) => { v.schemaVersion = 3; },
  (v: any) => { v.sessions[0].origin.extra = true; },
  (v: any) => { v.sessions[0].envelope.capabilities[0].taskId = 'task_00000000-0000-4000-8000-000000000099'; },
  (v: any) => { v.sessions[0].calls[0].result.submission.sha256 = sha('other'); },
  (v: any) => { v.sessions[0].terminalResult.candidateBindingDigest = sha('other'); },
  (v: any) => { v.sessions[0].parentId = v.sessions[0].id; },
  (v: any) => { const s = structuredClone(v.sessions[0]); s.id = 'as_00000000-0000-4000-8000-000000000099'; s.origin.submission.sha256 = sha('other'); s.envelope.capabilities[0].submission.sha256 = s.origin.submission.sha256; s.events.forEach((e: any,i: number)=>e.id='ae_00000000-0000-4000-8000-'+String(100+i).padStart(12,'0')); v.sessions.push(s); v.revision += s.revision; },
 ]) { const v = structuredClone(stored(origin,true)); mutate(v); assert.throws(() => contracts.parseAgentSessionStore(v)); }
});
test('v2 does not extend late read completion to candidate success after cancellation', () => {
 const v = stored(origin,true), s = v.sessions[0];
 s.events.splice(4,0,{ ...s.events[1], id:'ae_00000000-0000-4000-8000-000000000099', kind:'CANCEL_REQUESTED', reason:'owner_request' });
 s.events.pop();s.events.forEach((e,i)=>{e.order=i+1;e.at=10+i;});
 s.lifecycle='cancelling';s.cancelFence=true;s.terminalResult=null;
 s.revision=s.events.length;s.updatedAt=s.events.at(-1)!.at;v.revision=s.revision;
 assert.throws(() => contracts.parseAgentSessionStore(v), /completion/);
});
test('origin availability reads canonical Coding without writing, survives status changes, and pruning is inert', async () => {
 const f = await fixture();
 assert.deepEqual(await coding.readCodingTaskOrigin(f.root,taskId), f.o);
 assert.deepEqual(await agentOriginAvailability(f.root,f.o), { status:'AVAILABLE' });
 const original = await fs.readFile(path.join(f.root,'coding/store.json'));
 f.value.tasks[0].status = 'merged' as 'queued';f.value.tasks[0].updatedAt=999;await f.save();
 assert.deepEqual(await coding.readCodingTaskOrigin(f.root,taskId),f.o);
 f.value.tasks[0].prompt += 'changed';await f.save();
 assert.deepEqual(await agentOriginAvailability(f.root,f.o),{status:'ORIGIN_UNAVAILABLE',reason:'UNKNOWN'});
 f.value.tasks=[];await f.save();
 assert.equal(await coding.readCodingTaskOrigin(f.root,taskId),null);
 await fs.mkdir(path.join(f.root,'agent-sessions'));const file=path.join(f.root,'agent-sessions/store.json');await fs.writeFile(file,JSON.stringify(stored(f.o)));
 const before=await fs.readFile(file);
 const recovered=(await recoverAgentSessions(f.root))[0];
 assert.equal(recovered.runnable,false);assert.deepEqual(recovered.effectiveCapabilities,[]);assert.equal(recovered.lifecycle,'interrupted');
 assert.deepEqual(recovered.originAvailability,{status:'ORIGIN_UNAVAILABLE',reason:'UNKNOWN'});
 assert.deepEqual(await fs.readFile(file),before);
 await fs.writeFile(path.join(f.root,'coding/store.json'),original);
 assert.deepEqual(await agentOriginAvailability(f.root,{...f.o,dataRoot:{...f.o.dataRoot,ino:f.o.dataRoot.ino+1}}),{status:'ORIGIN_UNAVAILABLE',reason:'UNKNOWN'});
 await fs.writeFile(path.join(f.root,'coding/store.json'),'{');
 await assert.rejects(agentOriginAvailability(f.root,f.o));
 assert.ok(await validateAgentSessions(f.root));
});
test('restored-root history remains readable and inert with unchanged captured identity', async () => {
 const f=await fixture();await fs.mkdir(path.join(f.root,'agent-sessions'));await fs.writeFile(path.join(f.root,'agent-sessions/store.json'),JSON.stringify(stored(f.o,true)));
 const restored=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-contract-restore-')));await fs.cp(f.root,restored,{recursive:true});
 const before=await fs.readFile(path.join(restored,'agent-sessions/store.json'));
 assert.ok(await validateAgentSessions(restored));
 const state=(await recoverAgentSessions(restored))[0];assert.equal(state.runnable,false);assert.deepEqual(state.effectiveCapabilities,[]);assert.deepEqual(state.originAvailability,{status:'ORIGIN_UNAVAILABLE',reason:'UNKNOWN'});
 assert.deepEqual(await fs.readFile(path.join(restored,'agent-sessions/store.json')),before);
 await assert.rejects(openAgentSessions(restored),/v2.*unenabled/);
});
test('opening absent/v1 stores neither converts nor admits Coding authority',async()=>{
 const f=await fixture();const owner=await openAgentSessions(f.root);
 assert.equal(await validateAgentSessions(f.root),null);await assert.rejects(fs.stat(path.join(f.root,'agent-sessions')),/ENOENT/);
 await assert.rejects(owner.admit({origin:f.o,envelope,provider:null} as any));
 await assert.rejects(fs.stat(path.join(f.root,'agent-sessions')),/ENOENT/);
 const old={schemaVersion:1,revision:0,sessions:[]};await fs.mkdir(path.join(f.root,'agent-sessions'));await fs.writeFile(path.join(f.root,'agent-sessions/store.json'),JSON.stringify(old));
 const before=await fs.readFile(path.join(f.root,'agent-sessions/store.json'));await validateAgentSessions(f.root);await recoverAgentSessions(f.root);
 assert.deepEqual(await fs.readFile(path.join(f.root,'agent-sessions/store.json')),before);
});

test('same captured task with another digest is refused even with distinct session/event identities', () => {
 const v=stored();const other=structuredClone(v.sessions[0]);
 other.id='as_00000000-0000-4000-8000-000000000099';other.events[0].id='ae_00000000-0000-4000-8000-000000000099';
 other.origin.submission.sha256=sha('second digest');other.envelope.capabilities[0].submission.sha256=other.origin.submission.sha256;
 v.sessions.push(other);v.revision=2;
 assert.throws(()=>contracts.parseAgentSessionStore(v),/duplicate origin/);
});
test('legacy v1 parser refuses Coding forms and v2 never supplies candidate grants to tree/Reviewer lineage', () => {
 const v=stored();
 assert.throws(()=>contracts.parseAgentSessionStoreV1(v),/version/);
 assert.throws(()=>contracts.envelopeSubset(envelope,envelope),/unknown|unsupported/);
 const mixed=structuredClone(v);mixed.sessions[0].origin={access:'admin',conversationId:'c',messageId:'u',sha256:sha('user')} as any;
 assert.throws(()=>contracts.parseAgentSessionStore(mixed),/unknown|unsupported/);
});
test('v2 requested/attempted crash frontiers recover without writes, permission or execution',async()=>{
 for(const attempted of [false,true]) {
  const f=await fixture(),v=stored(f.o,true),s=v.sessions[0];
  s.events=s.events.slice(0,attempted?4:3);
  s.calls[0].outcome=attempted?'attempted':'not_attempted';s.calls[0].result=null as any;
  if(!attempted)s.calls[0].executor=null as any;
  s.lifecycle='running';s.terminalResult=null;s.revision=s.events.length;s.updatedAt=s.events.at(-1)!.at;v.revision=s.revision;
  await fs.mkdir(path.join(f.root,'agent-sessions'));const file=path.join(f.root,'agent-sessions/store.json');await fs.writeFile(file,JSON.stringify(v));
  const before=await fs.readFile(file);const state=(await recoverAgentSessions(f.root))[0];
  assert.equal(state.lifecycle,'interrupted');assert.equal(state.calls[0].outcome,attempted?'unknown':'not_attempted');
  assert.equal(state.runnable,false);assert.deepEqual(state.effectiveCapabilities,[]);
  assert.deepEqual(await fs.readFile(file),before);
 }
});
test('read-only Coding reference never synthesizes missing projection fields or initializes absent stores',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-empty-origin-')));
 assert.equal(await coding.readCodingTaskOrigin(root,taskId),null);assert.deepEqual(await fs.readdir(root),[]);
 const f=await fixture();const raw:any=structuredClone(f.value);delete raw.tasks[0].createdAt;
 await fs.writeFile(path.join(f.root,'coding/store.json'),JSON.stringify(raw));
 await assert.rejects(coding.readCodingTaskOrigin(f.root,taskId),/identity/);
});
test('lifecycle, relocation and backup/restored-root consumers accept v2 through one read-only validator',async()=>{
 const f=await fixture();
 for(const dir of ['assets','biovault','continuity','conversations','deployment','knowledge','library','memory','permissions','projects']) await fs.mkdir(path.join(f.root,dir),{recursive:true});
 await fs.writeFile(path.join(f.root,'.zeroos-root'),'');
 await fs.writeFile(path.join(f.root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:1,createdAt:'2026-10-02T00:00:00Z'}));
 await fs.mkdir(path.join(f.root,'agent-sessions'));await fs.writeFile(path.join(f.root,'agent-sessions/store.json'),JSON.stringify(stored(f.o,true)));
 const {validateLifecycleIntegrity}=await import('./lifecycleIntegrity.js');
 const {validateDestination,inventory}=await import('./relocationValidation.js');
 const {captureDataRoot}=await import('./backupCapture.js');
 const {qualifyRestoredRoot}=await import('./restoreQualification.js');
 const before=await fs.readFile(path.join(f.root,'agent-sessions/store.json'));
 assert.equal((await validateLifecycleIntegrity(f.root)).ok,true);
 await validateDestination(f.root,await inventory(f.root));
 const capture=await captureDataRoot(f.root,{temporaryRoot:os.tmpdir()});
 try {
  const report=await qualifyRestoredRoot({root:capture.dataRoot,temporaryPath:capture.stagingRoot,backupName:'synthetic-v2',recoveryPoint:{backupSchemaVersion:'2',createdAt:'2026-10-02T00:00:00Z',includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true}});
  assert.equal(report.services.find(x=>x.service==='Agent Runtime')?.status,'PASS');
  assert.deepEqual(await fs.readFile(path.join(capture.dataRoot,'agent-sessions/store.json')),before);
  const state=(await recoverAgentSessions(capture.dataRoot))[0];assert.equal(state.runnable,false);assert.deepEqual(state.effectiveCapabilities,[]);
  const bad=stored(f.o);bad.schemaVersion=999;await fs.writeFile(path.join(capture.dataRoot,'agent-sessions/store.json'),JSON.stringify(bad));
  await assert.rejects(validateLifecycleIntegrity(capture.dataRoot),/version/);
  await assert.rejects(validateDestination(capture.dataRoot,await inventory(capture.dataRoot)),/version/);
  const refused=await qualifyRestoredRoot({root:capture.dataRoot,temporaryPath:capture.stagingRoot,backupName:'synthetic-unknown',recoveryPoint:{backupSchemaVersion:'2',createdAt:'2026-10-02T00:00:00Z',includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true}});
  assert.equal(refused.services.find(x=>x.service==='Agent Runtime')?.status,'FAIL');
 } finally {await capture.cleanup();}
 assert.deepEqual(await fs.readFile(path.join(f.root,'agent-sessions/store.json')),before);
});
