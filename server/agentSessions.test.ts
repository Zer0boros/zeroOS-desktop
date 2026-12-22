import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openAgentSessions, validateAgentSessions, recoverAgentSessions, flushAgentSessions, closeAgentSessionAdmission } from './agentSessions.js';
import { parseAgentSessionStore, envelopeSubset } from './agentSessionContracts.js';
import { durableWrite } from './lifecycleStoreIO.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const origin = { access: 'admin' as const, conversationId: 'c_fixture', messageId: 'm_user', sha256: hash('synthetic task') };
const result = { access: 'admin' as const, conversationId: 'c_fixture', messageId: 'm_result', sha256: hash('synthetic result') };
const grant = { capability: 'coding.project.tree' as const, version: 1 as const, operation: 'list' as const, projectId: 'coding_fixture', roots: ['/synthetic/repo'], approvalScope: hash('scope'), grantedAt: 1, policyRef: 'grant_fixture' };
const envelope = { principal: 'local-owner' as const, approval: 'unenabled' as const, capabilities: [grant] };
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-agent-1b-'));
  await fs.mkdir(path.join(root, 'conversations'));
  await fs.writeFile(path.join(root, 'conversations/admin.json'), JSON.stringify({ schemaVersion: 1, access: 'admin', revision: 1, currentId: 'c_fixture', savedAt: 1, conversations: [{ id: 'c_fixture', title: 'Synthetic', createdAt: 1, updatedAt: 2, messages: [{ id: 'm_user', role: 'user', content: 'synthetic task', createdAt: 1 }, { id: 'm_result', role: 'assistant', content: 'synthetic result', createdAt: 2 }] }] }));
  return root;
}
const file = (root: string) => path.join(root, 'agent-sessions/store.json');
const disk = async (root: string) => JSON.parse(await fs.readFile(file(root), 'utf8'));

test('absent store does not initialize; admission coherently binds server identity, immutable envelope and event', async () => {
  const root = await fixture();
  assert.equal(await validateAgentSessions(root), null);
  assert.equal(await fs.stat(path.join(root, 'agent-sessions')).then(() => true, () => false), false);
  const owner = await openAgentSessions(root);
  assert.equal(await openAgentSessions(root), owner);
  const s = await owner.admit({ origin, envelope, provider: null });
  assert.match(s.id, /^as_[a-f0-9-]{36}$/);
  assert.equal(s.events[0].kind, 'ENVELOPE_ADMITTED');
  assert.equal(s.envelope.capabilities.length, 1);
  const view = await owner.snapshot(); view!.sessions[0].envelope.capabilities.length = 0;
  assert.equal((await owner.snapshot())!.sessions[0].envelope.capabilities.length, 1);
  await assert.rejects(owner.admit({ origin, envelope, provider: null }), /origin/);
  assert.deepEqual(parseAgentSessionStore(await disk(root)), await owner.snapshot());
  assert.equal((await recoverAgentSessions(root))[0].lifecycle, 'interrupted');
});

test('closed schema distinguishes missing/null/empty, unsupported authority and event/state mismatch', async () => {
  const root = await fixture(); const owner = await openAgentSessions(root);
  await owner.admit({ origin, envelope: { ...envelope, capabilities: [] }, provider: null });
  const valid = await disk(root);
  assert.equal(parseAgentSessionStore(valid).sessions[0].envelope.capabilities.length, 0);
  const edits = [
    (v: typeof valid) => { v.schemaVersion = 3; },
    (v: typeof valid) => { delete v.sessions[0].envelope; },
    (v: typeof valid) => { v.sessions[0].envelope = null; },
    (v: typeof valid) => { v.sessions[0].lifecycle = 'paused'; },
    (v: typeof valid) => { v.sessions[0].envelope.approval = 'allow-for-session'; },
    (v: typeof valid) => { v.sessions[0].envelope.capabilities = [{ ...grant, operation: 'write' }]; },
    (v: typeof valid) => { v.sessions[0].prompt = 'remembered grant'; },
    (v: typeof valid) => { v.sessions[0].events[0].environment = 'secret'; },
    (v: typeof valid) => { v.sessions[0].lifecycle = 'completed'; },
    (v: typeof valid) => { v.sessions[0].events[0].order = 2; },
    (v: typeof valid) => { v.sessions.push(structuredClone(v.sessions[0])); },
  ];
  for (const edit of edits) { const bad = structuredClone(valid); edit(bad); assert.throws(() => parseAgentSessionStore(bad)); }
  const inert = structuredClone(valid); inert.description = 'inert';
  assert.equal(parseAgentSessionStore(inert).description, 'inert');
  await fs.unlink(file(root));
  await assert.rejects(validateAgentSessions(root), /missing/);
});

test('parent graph refuses orphan/self/cycle/broader envelopes with explicit Reviewer admission evidence', async () => {
  const root = await fixture(); const owner = await openAgentSessions(root); await owner.admit({ origin, envelope, provider: null });
  const value = await disk(root); const parent = value.sessions[0];
  const child = structuredClone(parent); child.id = 'as_00000000-0000-4000-8000-000000000001'; child.parentId = parent.id;
  child.events.forEach((e: { id: string }) => { e.id = 'ae_00000000-0000-4000-8000-000000000002'; });
  child.envelope.capabilities = [];
  child.events[0].result = { kind: 'reviewer-input', sha256: hash('explicit synthetic review input') };
  value.sessions.push(child); value.revision += child.revision;
  assert.equal(parseAgentSessionStore(value).sessions.length, 2);
  child.envelope.capabilities = [{ ...grant, roots: ['/'] }]; assert.throws(() => parseAgentSessionStore(value));
  child.envelope.capabilities = []; child.parentId = child.id; assert.throws(() => parseAgentSessionStore(value));
  child.parentId = 'as_00000000-0000-4000-8000-000000000003'; assert.throws(() => parseAgentSessionStore(value));
  child.parentId = parent.id; parent.parentId = child.id; assert.throws(() => parseAgentSessionStore(value));
  assert.equal(envelopeSubset({ ...envelope, capabilities: [] }, envelope), true);
  assert.equal(envelopeSubset(envelope, { ...envelope, capabilities: [] }), false);
});

test('requested/attempted/outcome evidence is ordered; fake completion and missing origin/result refuse', async () => {
  const root = await fixture(); const owner = await openAgentSessions(root); const s = await owner.admit({ origin, envelope, provider: null });
  await owner.start(s.id);
  const call = await owner.requestCall(s.id, { capability: 'coding.project.tree', operation: 'list', targetDigest: hash('normalized target'), grantIndex: 0 });
  await assert.rejects(owner.completeCall(s.id, call.id, result), /attempt/);
  await owner.attemptCall(s.id, call.id, { executorId: 'synthetic', buildId: 'fixture' });
  await assert.rejects(owner.completeCall(s.id, call.id, { ...result, sha256: hash('model says done') }), /reference/);
  await owner.completeCall(s.id, call.id, result);
  await owner.complete(s.id, result);
  const stored = (await disk(root)).sessions[0];
  assert.deepEqual(stored.events.map((e: { kind: string }) => e.kind), ['ENVELOPE_ADMITTED', 'RUNNING', 'REQUESTED', 'ATTEMPTED', 'COMPLETED', 'SESSION_COMPLETED']);
  assert.equal((await recoverAgentSessions(root))[0].lifecycle, 'completed');
  await assert.rejects(owner.start(s.id));
  await fs.unlink(path.join(root, 'conversations/admin.json'));
  assert.ok(await validateAgentSessions(root));
  assert.deepEqual((await recoverAgentSessions(root))[0].originAvailability, { status: 'ORIGIN_UNAVAILABLE', reason: 'UNKNOWN' });
});

test('empty maximum denies attempts and denial evidence never grants authority', async () => {
  const root = await fixture(); const owner = await openAgentSessions(root); const s = await owner.admit({ origin, envelope: { ...envelope, capabilities: [] }, provider: null });
  await owner.start(s.id);
  const c = await owner.requestCall(s.id, { capability: 'coding.project.tree', operation: 'list', targetDigest: hash('target'), grantIndex: null });
  await owner.denyCall(s.id, c.id);
  await assert.rejects(owner.attemptCall(s.id, c.id, { executorId: 'synthetic', buildId: 'fixture' }));
  assert.equal((await disk(root)).sessions[0].calls[0].outcome, 'denied');
  assert.equal((await recoverAgentSessions(root))[0].effectiveCapabilities.length, 0);
});

test('cancel fence survives restart, running attempts become unknown, no recovery execution or writes', async () => {
  for (const settle of [false, true]) {
    const root = await fixture(); const owner = await openAgentSessions(root); const s = await owner.admit({ origin, envelope, provider: null });
    await owner.start(s.id);
    const c = await owner.requestCall(s.id, { capability: 'coding.project.tree', operation: 'list', targetDigest: hash('target'), grantIndex: 0 });
    await owner.attemptCall(s.id, c.id, { executorId: 'synthetic', buildId: 'fixture' });
    await owner.cancel(s.id);
    if (settle) await owner.settleCancellation(s.id);
    const before = await fs.readFile(file(root), 'utf8');
    const view = (await recoverAgentSessions(root))[0];
    assert.equal(view.lifecycle, settle ? 'cancelled' : 'interrupted');
    assert.equal(view.cancelFence, true); assert.equal(view.calls[0].outcome, 'unknown');
    assert.deepEqual(view.effectiveCapabilities, []);
    assert.equal(await fs.readFile(file(root), 'utf8'), before);
    await assert.rejects(owner.completeCall(s.id, c.id, result));
  }
});

test('pre-publication failure preserves generation and latches; post-effect failure never publishes success', async () => {
  for (const afterPublication of [false, true]) {
    const root = await fixture(); let fail = false;
    const owner = await openAgentSessions(root, { write: async (r, p, bytes) => { if (fail && !afterPublication) throw new Error('injected before temp publication'); await durableWrite(r, p, bytes); if (fail) throw new Error('injected before acknowledgement'); } });
    const s = await owner.admit({ origin, envelope, provider: null });
    const prior = await fs.readFile(file(root), 'utf8'); fail = true;
    await assert.rejects(owner.start(s.id));
    await assert.rejects(owner.flush(), /unavailable/);
    if (!afterPublication) assert.equal(await fs.readFile(file(root), 'utf8'), prior);
    assert.equal((await recoverAgentSessions(root))[0].lifecycle, 'interrupted');
  }
  const root = await fixture(); let fail = false;
  const owner = await openAgentSessions(root, { write: async (...args) => { if (fail) throw new Error('injected post-effect'); await durableWrite(...args); } });
  const s = await owner.admit({ origin, envelope, provider: null }); await owner.start(s.id);
  const c = await owner.requestCall(s.id, { capability: 'coding.project.tree', operation: 'list', targetDigest: hash('target'), grantIndex: 0 });
  await owner.attemptCall(s.id, c.id, { executorId: 'synthetic', buildId: 'fixture' });
  let publications = 0; fail = true;
  await owner.completeCall(s.id, c.id, result).then(() => publications++, () => {});
  assert.equal(publications, 0); assert.equal((await recoverAgentSessions(root))[0].calls[0].outcome, 'unknown');
  await assert.rejects(owner.flush());
});

test('shutdown closes admission before draining and propagates required failure', async () => {
  const root = await fixture(); const owner = await openAgentSessions(root); await owner.admit({ origin, envelope, provider: null });
  await closeAgentSessionAdmission(root); await flushAgentSessions(root);
  await assert.rejects(owner.start((await owner.snapshot())!.sessions[0].id), /closed/);
});

test('stored interrupted/failed states, requested-only recovery and missing result evidence remain truthful', async () => {
  const root = await fixture(); const owner = await openAgentSessions(root); const s = await owner.admit({ origin, envelope, provider: null });
  await owner.start(s.id);
  await owner.requestCall(s.id, { capability: 'coding.project.tree', operation: 'list', targetDigest: hash('target'), grantIndex: 0 });
  let recovered = (await recoverAgentSessions(root))[0];
  assert.equal(recovered.lifecycle, 'interrupted'); assert.equal(recovered.calls[0].outcome, 'not_attempted');
  await owner.interrupt(s.id);
  assert.equal((await disk(root)).sessions[0].lifecycle, 'interrupted');
  await assert.rejects(owner.start(s.id));
  recovered = (await recoverAgentSessions(root))[0]; assert.equal(recovered.lifecycle, 'interrupted');
  const p = await fixture(); const other = await openAgentSessions(p); const failed = await other.admit({ origin, envelope, provider: null });
  await other.fail(failed.id); assert.equal((await recoverAgentSessions(p))[0].lifecycle, 'failed');
});

test('first-publication interruption leaves explicit unavailable rather than pre-feature absence', async () => {
  const root = await fixture(); const owner = await openAgentSessions(root, { write: async () => { throw new Error('before first publication'); } });
  await assert.rejects(owner.admit({ origin, envelope, provider: null }));
  await assert.rejects(validateAgentSessions(root), /missing/);
  await assert.rejects(owner.flush(), /unavailable/);
});

test('concurrent admission cannot duplicate origin; external state/event edits never overwrite canonical evidence', async () => {
  const root = await fixture(); const owner = await openAgentSessions(root);
  const outcomes = await Promise.allSettled([owner.admit({ origin, envelope, provider: null }), owner.admit({ origin, envelope, provider: null })]);
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 1);
  const s = (await owner.snapshot())!.sessions[0];
  const bytes = await fs.readFile(file(root), 'utf8');
  const changed = JSON.parse(bytes); changed.sessions[0].events[0].order = 99;
  await fs.writeFile(file(root), JSON.stringify(changed));
  await assert.rejects(owner.start(s.id));
  await assert.rejects(owner.flush());
  assert.equal(await fs.readFile(file(root), 'utf8'), JSON.stringify(changed));
});

test('interruption after staged bytes before rename preserves acknowledged generation', async () => {
  const root = await fixture(); let fail = false;
  const owner = await openAgentSessions(root, { write: async (r, p, bytes) => { if (fail) { await fs.writeFile(path.join(r, p + '.tmp-synthetic'), bytes); throw new Error('interrupted staging before rename'); } await durableWrite(r, p, bytes); } });
  const s = await owner.admit({ origin, envelope, provider: null }); const before = await fs.readFile(file(root), 'utf8');
  fail = true; await assert.rejects(owner.start(s.id));
  assert.equal(await fs.readFile(file(root), 'utf8'), before);
  assert.equal((await recoverAgentSessions(root))[0].lifecycle, 'interrupted');
  await assert.rejects(owner.flush());
});

test('cancellation is idempotent while cancelling and after settlement/completion; reasons are closed durable codes', async () => {
  const root = await fixture(); const owner = await openAgentSessions(root); const s = await owner.admit({ origin, envelope, provider: null });
  await owner.cancel(s.id);
  const before = await fs.readFile(file(root), 'utf8'); await owner.cancel(s.id);
  assert.equal(await fs.readFile(file(root), 'utf8'), before);
  await owner.settleCancellation(s.id);
  const terminal = await fs.readFile(file(root), 'utf8'); await owner.cancel(s.id);
  assert.equal(await fs.readFile(file(root), 'utf8'), terminal);
  const p = await fixture(); const other = await openAgentSessions(p); const completed = await other.admit({ origin, envelope, provider: null });
  await other.start(completed.id); await other.complete(completed.id, result);
  const bytes = await fs.readFile(file(p), 'utf8'); await other.cancel(completed.id);
  assert.equal(await fs.readFile(file(p), 'utf8'), bytes);
  const q = await fixture(); const failedOwner = await openAgentSessions(q); const failed = await failedOwner.admit({ origin, envelope, provider: null });
  await failedOwner.fail(failed.id, 'invalid_result');
  const state = await disk(q);
  assert.equal(state.sessions[0].events.at(-1).reason, 'invalid_result');
  state.sessions[0].events.at(-1).reason = 'arbitrary model explanation';
  assert.throws(() => parseAgentSessionStore(state));
});


test('fresh process observes interrupted/unknown and cannot resume a prior incarnation', async () => {
  const root = await fixture(); const owner = await openAgentSessions(root); const s = await owner.admit({ origin, envelope, provider: null });
  await owner.start(s.id);
  const c = await owner.requestCall(s.id, { capability: 'coding.project.tree', operation: 'list', targetDigest: hash('target'), grantIndex: 0 });
  await owner.attemptCall(s.id, c.id, { executorId: 'synthetic', buildId: null });
  const before = await fs.readFile(file(root), 'utf8');
  const script = `import { openAgentSessions, recoverAgentSessions } from ${JSON.stringify(new URL('./agentSessions.ts', import.meta.url).href)};
    const root = process.argv[1], id = process.argv[2];
    const owner = await openAgentSessions(root);
    let refused = false;
    try { await owner.start(id); } catch { refused = true; }
    console.log(JSON.stringify({ refused, view: await recoverAgentSessions(root) }));`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', script, root, s.id], { env: { ...process.env, HOME: root } });
  const observed = JSON.parse(stdout);
  assert.equal(observed.refused, true);
  assert.equal(observed.view[0].lifecycle, 'interrupted');
  assert.equal(observed.view[0].calls[0].outcome, 'unknown');
  assert.deepEqual(observed.view[0].effectiveCapabilities, []);
  assert.equal(await fs.readFile(file(root), 'utf8'), before);
});

test('1D terminal settlement waits for owned execution and releases exactly once',async()=>{
 const root=await fixture(),owner=await openAgentSessions(root);const s=await owner.admit({origin,envelope,provider:null});await owner.start(s.id);
 let release!:()=>void;const work=owner.trackWork(s.id,()=>new Promise<void>(r=>{release=r;}));await new Promise<void>(r=>setImmediate(r));
 await assert.rejects(owner.complete(s.id,result),/settled/);release();await work;
 await owner.complete(s.id,result);const before=await fs.readFile(file(root),'utf8');
 assert.equal((await owner.stop({sessionId:s.id,incarnation:s.incarnation})).lifecycle,'completed');
 assert.equal(await fs.readFile(file(root),'utf8'),before);await assert.rejects(owner.complete(s.id,result));
});
for(const stage of ['admitted','requested','attempted','cancelling','cancelled','completed-call','completed-session','failed','unknown'] as const)test(`1D restart frontier ${stage} preserves exact evidence and never resumes`,async()=>{
 const root=await fixture(),owner=await openAgentSessions(root);const s=await owner.admit({origin,envelope,provider:null});
 if(stage!=='admitted')await owner.start(s.id);
 if(!['admitted','failed'].includes(stage)) {
  const c=await owner.requestCall(s.id,{capability:'coding.project.tree',operation:'list',targetDigest:hash('synthetic directory'),grantIndex:0});
  if(stage!=='requested')await owner.attemptCall(s.id,c.id,{executorId:'coding.project.tree/list',buildId:'v1'});
  if(stage==='completed-call'||stage==='completed-session')await owner.completeTreeCall(s.id,c.id,{kind:'tree-list',sha256:hash('observed tree'),entries:0});
  if(stage==='completed-session')await owner.complete(s.id,result);
  if(stage==='cancelling'||stage==='cancelled'){await owner.cancel(s.id);if(stage==='cancelled')await owner.settleCancellation(s.id);}
  if(stage==='unknown')await owner.interrupt(s.id);
 }
 if(stage==='failed')await owner.fail(s.id);
 const before=await fs.readFile(file(root),'utf8');
 const script=`import {openAgentSessions,recoverAgentSessions} from './server/agentSessions.ts';const root=process.argv[1];const view=await recoverAgentSessions(root);const owner=await openAgentSessions(root);let refused=false;try{await owner.requireRunnable(view[0].sessionId);}catch{refused=true;}console.log(JSON.stringify({view,refused}));`;
 const run=await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',script,root]);const observed=JSON.parse(run.stdout);
 assert.equal(observed.refused,true);const v=observed.view[0];assert.equal(v.runnable,false);assert.deepEqual(v.effectiveCapabilities,[]);
 assert.equal(v.lifecycle,stage==='completed-session'?'completed':stage==='failed'?'failed':stage==='cancelled'?'cancelled':'interrupted');
 if(v.calls.length)assert.equal(v.calls[0].outcome,['completed-call','completed-session'].includes(stage)?'completed':stage==='requested'?'not_attempted':'unknown');
 if(stage==='cancelled'||stage==='cancelling')assert.equal(v.cancelFence,true);
 assert.equal(await fs.readFile(file(root),'utf8'),before);
});
test('1D conflicting terminal call evidence refuses instead of selecting optimistic completion',async()=>{
 const root=await fixture(),owner=await openAgentSessions(root);const s=await owner.admit({origin,envelope,provider:null});await owner.start(s.id);
 const c=await owner.requestCall(s.id,{capability:'coding.project.tree',operation:'list',targetDigest:hash('target'),grantIndex:0});await owner.attemptCall(s.id,c.id,{executorId:'coding.project.tree/list',buildId:'v1'});
 await owner.completeTreeCall(s.id,c.id,{kind:'tree-list',sha256:hash('tree'),entries:0});const saved=await disk(root);
 saved.sessions[0].calls[0].outcome='unknown';await fs.writeFile(file(root),JSON.stringify(saved));const before=await fs.readFile(file(root),'utf8');
 await assert.rejects(recoverAgentSessions(root));assert.equal(await fs.readFile(file(root),'utf8'),before);
});
test('1D closing an unused owner preserves absent historical Runtime store',async()=>{
 const root=await fixture(),owner=await openAgentSessions(root);await owner.close();
 assert.equal(await validateAgentSessions(root),null);
});
test('1D stale Stop for a terminal session cannot cancel a newer session in the same owner',async()=>{
 const root=await fixture(),owner=await openAgentSessions(root);const old=await owner.admit({origin,envelope,provider:null});await owner.start(old.id);await owner.stop({sessionId:old.id,incarnation:old.incarnation});
 const workspace=JSON.parse(await fs.readFile(path.join(root,'conversations/admin.json'),'utf8'));workspace.conversations[0].messages.push({id:'m_new',role:'user',content:'new task',createdAt:3});await fs.writeFile(path.join(root,'conversations/admin.json'),JSON.stringify(workspace));
 const fresh=await owner.admit({origin:{...origin,messageId:'m_new',sha256:hash('new task')},envelope,provider:null});await owner.start(fresh.id);
 await owner.stop({sessionId:old.id,incarnation:old.incarnation});assert.equal(owner.executionSignal(fresh.id).aborted,false);assert.equal((await owner.requireRunnable(fresh.id)).session.id,fresh.id);
});

test('1D R2 successful lifecycle close creates a fresh canonical owner in the same process', async () => {
  const root = await fixture(), owner1 = await openAgentSessions(root);
  const a = await owner1.admit({ origin, envelope, provider: null }); await owner1.start(a.id);
  await closeAgentSessionAdmission(root);
  await assert.rejects(owner1.admit({ origin, envelope, provider: null }), /closed/);
  await assert.rejects(owner1.start(a.id), /closed/);
  await assert.rejects(owner1.trackWork(a.id, async () => assert.fail('closed owner executed')), /closed/);
  const bytes = await fs.readFile(file(root), 'utf8');
  const owner2 = await openAgentSessions(root);
  assert.notEqual(owner2, owner1);
  assert.deepEqual(await owner2.snapshot(), JSON.parse(bytes));
  assert.equal((await owner2.snapshot())!.sessions[0].lifecycle, 'interrupted');
  await assert.rejects(owner2.start(a.id), /historical/);
  await assert.rejects(owner2.trackWork(a.id, async () => assert.fail('historical work executed')), /historical/);
  assert.equal(await fs.readFile(file(root), 'utf8'), bytes);
  const workspacePath = path.join(root, 'conversations/admin.json');
  const workspace = JSON.parse(await fs.readFile(workspacePath, 'utf8'));
  workspace.conversations[0].messages.push({ id: 'm_new', role: 'user', content: 'new task', createdAt: 3 });
  await fs.writeFile(workspacePath, JSON.stringify(workspace));
  const b = await owner2.admit({ origin: { ...origin, messageId: 'm_new', sha256: hash('new task') }, envelope, provider: null });
  assert.notEqual(b.incarnation, a.incarnation); await owner2.start(b.id);
  assert.equal(await owner2.trackWork(b.id, async () => 'new work'), 'new work');
  await assert.rejects(owner2.stop({ sessionId: a.id, incarnation: a.incarnation }), /historical/);
  assert.equal(owner2.executionSignal(b.id).aborted, false);
  assert.ok((await Promise.all(Array.from({ length: 8 }, () => openAgentSessions(root)))).every(owner => owner === owner2));
  assert.equal((await owner2.snapshot())!.sessions.length, 2);
  await closeAgentSessionAdmission(root);
});

test('1D R2 concurrent close observers cannot retire a newer registry owner', async (t) => {
  const root = await fixture(), owner1 = await openAgentSessions(root);
  const a = await owner1.admit({ origin, envelope, provider: null }); await owner1.start(a.id);
  const close = owner1.close.bind(owner1);
  let entered!: () => void, release!: () => void, first!: () => void, both!: () => void, calls = 0;
  const firstCaptured = new Promise<void>(r => { first = r; });
  const bothCaptured = new Promise<void>(r => { both = r; });
  const secondEntered = new Promise<void>(r => { entered = r; });
  const resume = new Promise<void>(r => { release = r; });
  // Both lifecycle callers capture owner1. Delay one observer after real close,
  // allowing the first caller to retire it and a new open to install owner2.
  t.mock.method(owner1, 'close', async () => {
    const ordinal = ++calls;
    if (ordinal === 1) first(); else both();
    await bothCaptured; await close();
    if (ordinal === 2) { entered(); await resume; }
  });
  const closing1 = closeAgentSessionAdmission(root); await firstCaptured;
  const closing2 = closeAgentSessionAdmission(root);
  await secondEntered;
  try {
    await closing1;
    const opens = await Promise.all(Array.from({ length: 8 }, () => openAgentSessions(root)));
    const owner2 = opens[0]; assert.notEqual(owner2, owner1);
    assert.ok(opens.every(owner => owner === owner2));
    release(); await closing2;
    assert.equal(await openAgentSessions(root), owner2);
    await Promise.all([closeAgentSessionAdmission(root), closeAgentSessionAdmission(root)]);
    await closeAgentSessionAdmission(root); // no current entry: idempotent no-op
  } finally { release(); await Promise.all([closing1, closing2]); }
});

test('1D R2 failed lifecycle close stays cached and cannot silently reopen', async () => {
  const root = await fixture();
  const owner = await openAgentSessions(root, { write: async (...args) => {
    if (JSON.parse(args[2]).sessions.some((s: { lifecycle: string }) => s.lifecycle === 'interrupted')) throw new Error('synthetic close write failure');
    await durableWrite(...args);
  } });
  const a = await owner.admit({ origin, envelope, provider: null }); await owner.start(a.id);
  const bytes = await fs.readFile(file(root), 'utf8');
  await assert.rejects(closeAgentSessionAdmission(root), /synthetic close write failure/);
  assert.equal(await openAgentSessions(root), owner);
  await assert.rejects(closeAgentSessionAdmission(root), /synthetic close write failure/);
  await assert.rejects(owner.admit({ origin, envelope, provider: null }), /closed/);
  await assert.rejects(owner.start(a.id), /closed/);
  await assert.rejects(flushAgentSessions(root));
  const recovered = (await recoverAgentSessions(root))[0];
  assert.equal(recovered.lifecycle, 'interrupted'); assert.equal(recovered.runnable, false);
  assert.deepEqual(recovered.effectiveCapabilities, []);
  assert.equal(await fs.readFile(file(root), 'utf8'), bytes);
});
