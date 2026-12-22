import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import test, { mock } from 'node:test';

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-agent-integration-'));
process.env.HOME = home;
await fs.mkdir(path.join(home,'Desktop'));
const noop = async () => {};
const runtime = () => ({ state: 'ready', loaded: true, reasoningAvailable: true, model: 'synthetic', runtime: 'synthetic' });
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
stub('modelProvider', { localMlxProvider: { status: runtime, start: async () => runtime(), load: async () => runtime(), stop: async () => ({ state: 'stopped', loaded: false }), cancel: noop } });
stub('ramPolice', { ensureMonitor: async () => ({ totalGb: 32, pressureLevel: 'normal', swap: { usedGb: 0 } }), stopMonitor: noop });
stub('semanticRecall', { openSemanticAdmission: noop, closeSemanticAdmission: noop, shutdownSemanticRuntime: noop, flushSemanticWrites: noop });
stub('storageTelemetry', { storageTelemetry: { start: noop, stop: noop, close: noop } });
const { openAgentSessions, validateAgentSessions, recoverAgentSessions, agentSessionFile } = await import('./agentSessions.js');
const { validateLifecycleIntegrity } = await import('./lifecycleIntegrity.js');
const { validateDestination, inventory } = await import('./relocationValidation.js');
const { qualifyRestoredRoot } = await import('./restoreQualification.js');
const { captureDataRoot } = await import('./backupCapture.js');
const { createBackupService } = await import('./backup.js');
const { OrdinaryOperations } = await import('./ordinaryOperations.js');
const { durableWrite } = await import('./lifecycleStoreIO.js');
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const origin = { access: 'admin' as const, conversationId: 'c_fixture', messageId: 'm_user', sha256: digest('fixture') };
const envelope = { principal: 'local-owner' as const, approval: 'unenabled' as const, capabilities: [] };
const directories = ['assets', 'biovault', 'coding', 'continuity', 'conversations', 'deployment', 'knowledge', 'library', 'memory', 'permissions', 'projects'];
async function write(root: string, relative: string, value: unknown) { await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true }); await fs.writeFile(path.join(root, relative), JSON.stringify(value)); }
async function fixture() {
  const temporaryPath = await fs.mkdtemp(path.join(home, 'restore-')); const root = path.join(temporaryPath, 'ZeroOS');
  for (const dir of directories) await fs.mkdir(path.join(root, dir), { recursive: true });
  await fs.writeFile(path.join(root, '.zeroos-root'), '');
  await write(root, '.zeroos-root.json', { product: 'zeroOS', layoutVersion: 1, createdAt: '2026-10-01T00:00:00Z' });
  await write(root, 'conversations/admin.json', { schemaVersion: 1, access: 'admin', revision: 0, currentId: 'c_fixture', savedAt: 1, conversations: [{ id: 'c_fixture', title: 'Fixture', createdAt: 1, updatedAt: 1, messages: [{ id: 'm_user', role: 'user', content: 'fixture', createdAt: 1 }] }] });
  await write(root, 'memory/memories.json', { schemaVersion: 1, memories: [], savedAt: 1 });
  return { root, temporaryPath };
}
const qualify = (p: { root: string; temporaryPath: string }) => qualifyRestoredRoot({ ...p, backupName: 'synthetic-backup', recoveryPoint: { backupSchemaVersion: '2', createdAt: '2026-10-01T00:00:00Z', includedRuntime: false, runtimeExcludedByDefault: true, modelsExcluded: true, lifecycleMarkerExcluded: true } });

test('existing lifecycle, Restore and relocation refuse malformed Runtime without initializing absent stores', async () => {
  const p = await fixture();
  await validateLifecycleIntegrity(p.root); await validateDestination(p.root, await inventory(p.root));
  assert.equal((await qualify(p)).overall, 'PASS');
  assert.equal(await fs.stat(path.join(p.root, 'agent-sessions')).then(() => true, () => false), false);
  await write(p.root, agentSessionFile, { schemaVersion: 999 });
  const before = await fs.readFile(path.join(p.root, agentSessionFile), 'utf8');
  await assert.rejects(validateLifecycleIntegrity(p.root));
  await assert.rejects(validateDestination(p.root, await inventory(p.root)));
  assert.equal((await qualify(p)).services.find(s => s.service === 'Agent Runtime')?.status, 'FAIL');
  assert.equal(await fs.readFile(path.join(p.root, agentSessionFile), 'utf8'), before);
});

test('default capture includes coherent Runtime generation; temporary Restore and relocation preserve identity/scope', async () => {
  const p = await fixture(); const owner = await openAgentSessions(p.root);
  const scopedEnvelope = { ...envelope, capabilities: [{ capability: 'coding.project.tree' as const, version: 1 as const, operation: 'list' as const, projectId: 'coding_fixture', roots: ['/synthetic/external/repo/subdir'], approvalScope: digest('approved scope'), grantedAt: 1, policyRef: 'grant_fixture' }] };
  const s = await owner.admit({ origin, envelope: scopedEnvelope, provider: null });
  const capture = await captureDataRoot(p.root, { temporaryRoot: home });
  try {
    const bytes = await fs.readFile(path.join(p.root, agentSessionFile), 'utf8');
    assert.equal(await fs.readFile(path.join(capture.dataRoot, agentSessionFile), 'utf8'), bytes);
    await validateDestination(capture.dataRoot, await inventory(capture.dataRoot));
    assert.equal((await validateAgentSessions(capture.dataRoot))!.sessions[0].id, s.id);
    const p2 = await fixture(); await fs.cp(capture.dataRoot, p2.root, { recursive: true });
    assert.equal((await qualify(p2)).services.find(s => s.service === 'Agent Runtime')?.status, 'PASS');
    assert.equal((await recoverAgentSessions(p2.root))[0].lifecycle, 'interrupted');
    assert.deepEqual((await validateAgentSessions(p2.root))!.sessions[0].envelope, scopedEnvelope);
    await fs.unlink(path.join(p2.root, 'conversations/admin.json'));
    assert.equal((await qualify(p2)).services.find(s => s.service === 'Agent Runtime')?.status, 'PASS');
    await validateDestination(p2.root, await inventory(p2.root));
    assert.deepEqual((await recoverAgentSessions(p2.root))[0].originAvailability, { status: 'ORIGIN_UNAVAILABLE', reason: 'UNKNOWN' });
  } finally { await capture.cleanup(); }
});

test('Backup refuses required owner failure before capture', async () => {
  const p = await fixture(); let fail = false;
  const owner = await openAgentSessions(p.root, { write: async (...args) => { if (fail) throw new Error('injected required failure'); await durableWrite(...args); } });
  const s = await owner.admit({ origin, envelope, provider: null }); fail = true; await assert.rejects(owner.start(s.id));
  const gate = new OrdinaryOperations(); gate.open('off');
  let captures = 0;
  const service = createBackupService({ homeDir: home, repoRoot: path.resolve('.'), stateFile: path.join(p.temporaryPath, 'status.json'), resolveConfig: async () => ({ dataRoot: p.root, layoutVersion: 1 }), operationCoordinator: gate, flushPersistentWrites: noop, capture: async () => { captures++; throw new Error('capture must not occur'); }, audit: { append: noop } });
  assert.equal((await service.start()).accepted, true);
  await service.waitForCurrentRun();
  assert.equal(captures, 0);
  assert.match(service.peek().error ?? '', /Runtime record unavailable/);
});

test('Supervisor reaches READY with an unavailable Runtime origin and preserves empty recovery grants', async () => {
  const supervisor = await import('./supervisor.js'); const { writeConfig } = await import('./config.js');
  const p = await fixture(); await writeConfig({ dataRoot: p.root });
  const owner = await openAgentSessions(p.root); const session = await owner.admit({ origin, envelope, provider: null });
  await owner.start(session.id); await fs.unlink(path.join(p.root, 'conversations/admin.json'));
  supervisor.start(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'ready');
  const recovered = (await recoverAgentSessions(p.root))[0];
  assert.deepEqual(recovered.originAvailability, { status: 'ORIGIN_UNAVAILABLE', reason: 'UNKNOWN' });
  assert.deepEqual(recovered.effectiveCapabilities, []); assert.equal(recovered.runnable, false);
  supervisor.stop(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off');
});

test('Supervisor startup refuses malformed store; shutdown persistence latch prevents clean seal', async () => {
  const supervisor = await import('./supervisor.js'); const { writeConfig } = await import('./config.js'); const marker = await import('./stateIntegrity.js');
  const p = await fixture(); await writeConfig({ dataRoot: p.root });
  await write(p.root, agentSessionFile, { schemaVersion: 999 });
  supervisor.start(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'recovery');
  assert.equal(supervisor.status().recovery.state, 'required');
  const record=path.join(p.root,agentSessionFile);
  const malformed=await fs.readFile(record);
  await supervisor.recover(); await supervisor.waitForCurrentTransition();
  assert.deepEqual(await fs.readFile(record),malformed);
  assert.equal(supervisor.status().recovery.state, 'failed');
  // Synthetic fixture repair only; no production recovery normalization.
  await fs.rm(path.join(p.root, 'agent-sessions'), { recursive: true });
  supervisor.recover(); await supervisor.waitForCurrentTransition();
  supervisor.start(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'ready');
  let fail = false;
  const owner = await openAgentSessions(p.root, { write: async (...args) => { if (fail) throw new Error('injected required failure'); await durableWrite(...args); } });
  const s = await owner.admit({ origin, envelope, provider: null }); fail = true; await assert.rejects(owner.start(s.id));
  const before = await fs.readFile(marker.sessionMarkerPath(), 'utf8');
  supervisor.stop(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'recovery');
  assert.equal(await fs.readFile(marker.sessionMarkerPath(), 'utf8'), before);
  await assert.rejects(owner.admit({ origin, envelope, provider: null }), /closed/);
});

test('CR-03 inert future mutation descriptors never replay completed or ambiguous operations', async () => {
  const p = await fixture(); const owner = await openAgentSessions(p.root);
  const s = await owner.admit({ origin, envelope, provider: null });
  await owner.start(s.id); await owner.interrupt(s.id);
  // The operation is deliberately unsupported canonical input. A future mutation
  // cannot become executable by restoring its descriptor. No executor is shipped.
  const base = JSON.parse(await fs.readFile(path.join(p.root, agentSessionFile), 'utf8'));
  let invocations = 0;
  const fixtureExecutor = () => { invocations++; };
  for (const outcome of ['completed', 'unknown']) {
    const mutation = structuredClone(base);
    mutation.sessions[0].calls.push({ id: 'ac_00000000-0000-4000-8000-000000000001', capability: 'future.synthetic.mutation', operation: 'write', targetDigest: digest('inert target'), grantIndex: null, outcome, result: null, executor: null });
    await write(p.root, agentSessionFile, mutation);
    const bytes = await fs.readFile(path.join(p.root, agentSessionFile), 'utf8');
    // Even accidental dependency injection cannot introduce an execution path.
    const recover = recoverAgentSessions as (root: string, ignoredExecutor?: () => void) => ReturnType<typeof recoverAgentSessions>;
    await assert.rejects(recover(p.root, fixtureExecutor));
    assert.equal(invocations, 0);
    assert.equal(await fs.readFile(path.join(p.root, agentSessionFile), 'utf8'), bytes);
  }
});

test('Backup capture waits for an acknowledged in-flight Runtime write', async () => {
  const p = await fixture(); let hold = false; let release!: () => void; let entered!: () => void;
  const writing = new Promise<void>(r => { entered = r; }); const resume = new Promise<void>(r => { release = r; });
  const owner = await openAgentSessions(p.root, { write: async (...args) => { if (hold) { entered(); await resume; } await durableWrite(...args); } });
  const s = await owner.admit({ origin, envelope, provider: null }); hold = true;
  const pending = owner.start(s.id); await writing;
  const gate = new OrdinaryOperations(); gate.open('running'); let captures = 0; let flushReached!: () => void;
  const flush = new Promise<void>(r => { flushReached = r; });
  const service = createBackupService({ homeDir: home, repoRoot: path.resolve('.'), stateFile: path.join(p.temporaryPath, 'status.json'), resolveConfig: async () => ({ dataRoot: p.root, layoutVersion: 1 }), operationCoordinator: gate, flushPersistentWrites: async () => { flushReached(); }, capture: async () => { captures++; assert.equal((await validateAgentSessions(p.root))!.sessions[0].lifecycle, 'running'); throw new Error('synthetic capture boundary; no packaging process'); }, audit: { append: noop } });
  assert.equal((await service.start()).accepted, true); await flush;
  await new Promise<void>(r => setImmediate(r)); assert.equal(captures, 0);
  release(); await pending; await service.waitForCurrentRun(); assert.equal(captures, 1);
  assert.match(service.peek().error ?? '', /synthetic capture boundary/);
});

test('1D Supervisor closes admission and drains owned Runtime before interrupted persistence and seal',async()=>{
 const supervisor=await import('./supervisor.js'),{writeConfig}=await import('./config.js'),marker=await import('./stateIntegrity.js');
 const p=await fixture();await writeConfig({dataRoot:p.root});supervisor.recover();await supervisor.waitForCurrentTransition();supervisor.start();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'ready');
 const owner=await openAgentSessions(p.root),s=await owner.admit({origin,envelope,provider:null});await owner.start(s.id);
 let release!:()=>void;const work=owner.trackWork(s.id,()=>new Promise<void>(r=>{release=r;}));await new Promise<void>(r=>setImmediate(r));
 const before=await fs.readFile(marker.sessionMarkerPath(),'utf8');supervisor.stop();
 for(let i=0;i<50&&!owner.executionSignal(s.id).aborted;i++)await new Promise(r=>setTimeout(r,5));
 try {
  assert.equal(owner.executionSignal(s.id).aborted,true);
  const stopping=supervisor.status();
  assert.equal(stopping.lifecycle,'stopping');
  assert.equal(stopping.stopIndex,0);
  assert.deepEqual(stopping.stopStages.map(stage=>stage.state),['ready','running','pending','pending','pending','pending','pending']);
  assert.equal(await fs.readFile(marker.sessionMarkerPath(),'utf8'),before);
  await assert.rejects(owner.admit({origin,envelope,provider:null}),/closed/);
 } finally {
  release();await work;await supervisor.waitForCurrentTransition();
 }
 assert.equal(supervisor.status().lifecycle,'off');assert.equal((await validateAgentSessions(p.root))!.sessions[0].lifecycle,'interrupted');
 assert.notEqual(await fs.readFile(marker.sessionMarkerPath(),'utf8'),before);
});
test('1D R2 Supervisor same-process Stop Start and Restart renew only the execution owner', async () => {
  const supervisor = await import('./supervisor.js'), { writeConfig } = await import('./config.js');
  const p = await fixture(); await writeConfig({ dataRoot: p.root });
  supervisor.start(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'ready');
  const owner1 = await openAgentSessions(p.root), a = await owner1.admit({ origin, envelope, provider: null }); await owner1.start(a.id);
  let release!: () => void, entered!: () => void;
  const started = new Promise<void>(r => { entered = r; });
  const work = owner1.trackWork(a.id, () => new Promise<void>(r => { release = r; entered(); })); await started;
  const aborted = new Promise<void>(r => owner1.executionSignal(a.id).addEventListener('abort', () => r(), { once: true }));
  supervisor.stop(); await aborted;
  assert.equal(supervisor.status().lifecycle, 'stopping');
  release(); await work; await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off');
  const history = await fs.readFile(path.join(p.root, agentSessionFile), 'utf8');
  supervisor.start(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'ready');
  const owners = await Promise.all(Array.from({ length: 4 }, () => openAgentSessions(p.root)));
  const owner2 = owners[0]; assert.ok(owners.every(owner => owner === owner2));
  assert.notEqual(owner2, owner1);
  assert.deepEqual(await owner2.snapshot(), JSON.parse(history));
  await assert.rejects(owner1.admit({ origin, envelope, provider: null }), /closed/);
  await assert.rejects(owner1.start(a.id), /closed/);
  await assert.rejects(owner2.start(a.id), /historical/);
  await assert.rejects(owner2.trackWork(a.id, async () => assert.fail('old incarnation executed')), /historical/);
  const workspace = JSON.parse(await fs.readFile(path.join(p.root, 'conversations/admin.json'), 'utf8'));
  workspace.conversations[0].messages.push({ id: 'm_new', role: 'user', content: 'new task', createdAt: 2 });
  await write(p.root, 'conversations/admin.json', workspace);
  const nextOrigin = { ...origin, messageId: 'm_new', sha256: digest('new task') };
  const b = await owner2.admit({ origin: nextOrigin, envelope, provider: null }); assert.notEqual(b.incarnation, a.incarnation); await owner2.start(b.id);
  assert.equal(await owner2.trackWork(b.id, async () => 'permitted synthetic work'), 'permitted synthetic work');
  await assert.rejects(owner2.stop({ sessionId: a.id, incarnation: a.incarnation }), /historical/);
  await owner1.stop({ sessionId: a.id, incarnation: a.incarnation });
  assert.equal(owner2.executionSignal(b.id).aborted, false);
  await supervisor.restart(); assert.equal(supervisor.status().lifecycle, 'ready');
  const owner3 = await openAgentSessions(p.root); assert.notEqual(owner3, owner2);
  assert.deepEqual((await owner3.snapshot())!.sessions.map(s => [s.id, s.lifecycle]), [[a.id, 'interrupted'], [b.id, 'interrupted']]);
  await assert.rejects(owner2.start(b.id), /closed/); await assert.rejects(owner3.start(b.id), /historical/);
  workspace.conversations[0].messages.push({ id: 'm_restart', role: 'user', content: 'after restart', createdAt: 3 });
  await write(p.root, 'conversations/admin.json', workspace);
  const c = await owner3.admit({ origin: { ...origin, messageId: 'm_restart', sha256: digest('after restart') }, envelope, provider: null });
  assert.notEqual(c.incarnation, b.incarnation); await owner3.start(c.id); assert.equal(await owner3.trackWork(c.id, async () => 'after restart'), 'after restart');
  assert.equal(await openAgentSessions(p.root), owner3);
  supervisor.stop(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off');
});
test('1D required interruption write failure prevents Supervisor clean seal',async()=>{
 const supervisor=await import('./supervisor.js'),{writeConfig}=await import('./config.js'),marker=await import('./stateIntegrity.js');
 const p=await fixture();await writeConfig({dataRoot:p.root});supervisor.start();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'ready');
 const owner=await openAgentSessions(p.root,{write:async(...args)=>{if(JSON.parse(args[2]).sessions.some((s:{lifecycle:string})=>s.lifecycle==='interrupted'))throw new Error('synthetic interruption persistence failure');await durableWrite(...args);}});
 const s=await owner.admit({origin,envelope,provider:null});await owner.start(s.id);const before=await fs.readFile(marker.sessionMarkerPath(),'utf8');
 supervisor.stop();await supervisor.waitForCurrentTransition();
 const failed=supervisor.status();
 assert.equal(failed.lifecycle,'recovery');
 assert.equal(failed.shutdownCompletedAt,null);
 assert.equal(failed.stopStages[0].state,'ready');
 assert.equal(failed.stopStages[1].state,'failed');
 assert.equal(await fs.readFile(marker.sessionMarkerPath(),'utf8'),before);await assert.rejects(owner.flush());
 assert.equal((await recoverAgentSessions(p.root))[0].lifecycle,'interrupted');
 assert.equal(await openAgentSessions(p.root),owner);
 await assert.rejects(owner.admit({origin,envelope,provider:null}),/closed/);
 const failedBytes=await fs.readFile(path.join(p.root,agentSessionFile),'utf8');
 supervisor.recover();await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().lifecycle,'recovery');assert.equal(supervisor.status().recovery.state,'failed');
 assert.equal(await openAgentSessions(p.root),owner);await assert.rejects(owner.flush());
 assert.equal(await fs.readFile(path.join(p.root,agentSessionFile),'utf8'),failedBytes);
 assert.equal(await fs.readFile(marker.sessionMarkerPath(),'utf8'),before);
});

test('1E Reviewer receipt survives capture Restore and relocation without executable context or approval', async () => {
 const p = await fixture(), owner = await openAgentSessions(p.root);
 const parent = await owner.admit({ origin, envelope, provider: null }); await owner.start(parent.id);
 const child = await owner.admitReviewer(parent.id, { request: 'Review synthetic artifact', artifacts: [], evidence: [] }, envelope);
 await owner.start(child.id); await owner.completeReviewer(child.id, 'PASS is advisory');
 const capture = await captureDataRoot(p.root, { temporaryRoot: home });
 try {
  const bytes = await fs.readFile(path.join(p.root, agentSessionFile), 'utf8');
  assert.equal(await fs.readFile(path.join(capture.dataRoot, agentSessionFile), 'utf8'), bytes);
  await validateDestination(capture.dataRoot, await inventory(capture.dataRoot));
  const restored = await fixture(); await fs.cp(capture.dataRoot, restored.root, { recursive: true });
  assert.equal((await qualify(restored)).services.find(s => s.service === 'Agent Runtime')?.status, 'PASS');
  const state = await recoverAgentSessions(restored.root); assert.equal(state[1].lifecycle, 'completed'); assert.equal(state[1].runnable, false); assert.deepEqual(state[1].effectiveCapabilities, []);
  const reopened = await openAgentSessions(restored.root); await assert.rejects(reopened.start(child.id), /historical/);
  assert.equal(await fs.readFile(path.join(restored.root, agentSessionFile), 'utf8'), bytes);
 } finally { await capture.cleanup(); }
});
