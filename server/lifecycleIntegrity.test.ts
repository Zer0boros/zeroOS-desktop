import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'a03-integrity-'));
process.env.HOME = home;
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
const noop = async () => {};
const runtime = () => ({ state: 'ready', loaded: true, reasoningAvailable: true, model: 'synthetic', runtime: 'synthetic' });
stub('modelProvider', { localMlxProvider: { status: runtime, start: async () => runtime(), load: async () => runtime(), stop: async () => ({ state: 'stopped', loaded: false }), cancel: noop } });
stub('ramPolice', { ensureMonitor: async () => ({ totalGb: 32, pressureLevel: 'normal', swap: { usedGb: 0 } }), stopMonitor: noop });
stub('semanticRecall', { openSemanticAdmission: noop, closeSemanticAdmission: noop, shutdownSemanticRuntime: noop, flushSemanticWrites: noop });
stub('storageTelemetry', { storageTelemetry: { start: noop, stop: noop, close: noop } });
const { validateLifecycleIntegrity } = await import('./lifecycleIntegrity.js');
const supervisor = await import('./supervisor.js');
const marker = await import('./stateIntegrity.js');
const { writeConfig } = await import('./config.js');
const { configuredRoot } = await import('./dataRoot.js');
async function write(root: string, relative: string, value: unknown) {
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value));
}
async function snapshot(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const name of await fs.readdir(root, { recursive: true })) {
    const file = path.join(root, name); const stat = await fs.lstat(file);
    result[name] = stat.isDirectory() ? 'directory' : await fs.readFile(file, 'hex');
  }
  return result;
}
const validStores = {
  'projects/index.json': { schemaVersion: 1, projects: [], savedAt: 1 },
  'assets/index.json': { schemaVersion: 1, assets: [] },
  'permissions/store.json': { schemaVersion: 1, principal: 'local-owner', grants: [], savedAt: 1 },
  'deployment/store.json': { schemaVersion: 1, artifacts: [], savedAt: 1 },
  'coding/store.json': { schemaVersion: 1, projects: [], tasks: [], savedAt: 1 },
};
test('A-03 required present policy, absence, invalid owners and no mutation', async () => {
  const root = await fs.mkdtemp(path.join(home, 'policy-'));
  assert.equal((await validateLifecycleIntegrity(root)).ok, true);
  assert.deepEqual(await fs.readdir(root), []);
  for (const [file, value] of Object.entries(validStores)) await write(root, file, value);
  const before = await snapshot(root);
  assert.equal((await validateLifecycleIntegrity(root)).ok, true);
  assert.deepEqual(await snapshot(root), before);
  for (const file of [...Object.keys(validStores), 'biovault/vault.json', 'biovault/health-current.json', 'conversations/admin.json', 'memory/memories.json', 'continuity/manifest.json', 'knowledge/index.json']) {
    const old = await fs.readFile(path.join(root, file)).catch(() => undefined);
    await write(root, file, { schemaVersion: 999 });
    const invalid = await snapshot(root);
    await assert.rejects(validateLifecycleIntegrity(root));
    assert.deepEqual(await snapshot(root), invalid);
    if (old) await fs.writeFile(path.join(root, file), old); else await fs.unlink(path.join(root, file));
  }
  await write(root, 'conversations/admin.json', { schemaVersion: 1, access: 'admin', revision: 0, currentId: 'c_one', savedAt: 1, conversations: [{ id: 'c_one', title: 'Synthetic', createdAt: 1, updatedAt: 1, projectId: 'missing', messages: [] }] });
  await assert.rejects(validateLifecycleIntegrity(root), /missing Project/);
});
test('completed OFF management must validate and seal; prior-session dirt and idle stop stay untouched', async () => {
  assert.equal(supervisor.hasCompletedShutdown(),false,'initial OFF has no completed-shutdown receipt');
  const root = path.join(home, 'ZeroOS');
  await writeConfig({ dataRoot: root });
  assert.equal((await (await import('./dataRoot.js')).create(root)).ok,true);
  await fs.mkdir(path.dirname(marker.sessionMarkerPath()), { recursive: true });
  const previous = JSON.stringify({schemaVersion:1,state:'running',sessionId:'previous-process',updatedAt:'2026-01-01T00:00:00.000Z'});
  await fs.writeFile(marker.sessionMarkerPath(),previous);
  supervisor.stop(); await supervisor.waitForCurrentTransition();
  assert.equal(await fs.readFile(marker.sessionMarkerPath(),'utf8'),previous,'Stop must not bless an abnormal previous process');
  const {ordinaryOperations}=await import('./ordinaryOperations.js');
  const refused=ordinaryOperations.acquire();assert.ok(refused);
  try { await assert.rejects(refused.prepare(),/recovery|ownership/i); } finally { refused.release(); }
  assert.equal(await fs.readFile(marker.sessionMarkerPath(),'utf8'),previous);
  supervisor.start();await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle,'recovery');
  const originalReason=supervisor.status().recovery.reason;
  assert.match(originalReason,/previous zeroOS session/i);
  supervisor.stop();await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle,'recovery','Stop must not substitute for approved recovery');
  assert.equal(supervisor.status().recovery.reason,originalReason,'L1 Stop must retain the original recovery cause');
  assert.ok(supervisor.status().recovery.events.some(event=>event.message.startsWith('Shutdown incomplete · ')),'the current failed Stop phase is recorded beside the original recovery cause');
  assert.equal(supervisor.hasCompletedShutdown(),false);
  assert.match(await fs.readFile(marker.recoveryLogPath(),'utf8'),/Shutdown incomplete · /);
  supervisor.stop();await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().recovery.reason,originalReason,'L1 repeated Stop retains the original cause');
  assert.equal(await fs.readFile(marker.sessionMarkerPath(),'utf8'),previous);
  supervisor.recover();await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle,'off');
  assert.equal(JSON.parse(await fs.readFile(marker.sessionMarkerPath(),'utf8')).note,'Recovery validation: '+originalReason,'L1 recovery audit retains the cause');
  for(let iteration=0;iteration<2;iteration++){
    const lease=ordinaryOperations.acquire();assert.ok(lease);
    assert.equal(supervisor.hasCompletedShutdown(),false,'new OFF work invalidates completion even before preparation');
    await lease.prepare();lease.release();
    assert.equal(supervisor.hasCompletedShutdown(),false,'released OFF work still needs a fresh clean seal');
    assert.equal(ordinaryOperations.hasWork(),false);
    assert.equal(JSON.parse(await fs.readFile(marker.sessionMarkerPath(),'utf8')).state,'running');
    supervisor.stop();await supervisor.waitForCurrentTransition();
    assert.equal(supervisor.status().lifecycle,'off',JSON.stringify(supervisor.status()));
    assert.equal(supervisor.hasCompletedShutdown(),true);
    assert.equal(supervisor.status().stopStages[4].message,'No private transport selected','unselected Stop must not claim retirement');
    const sealed=await fs.readFile(marker.sessionMarkerPath(),'utf8');
    assert.equal(JSON.parse(sealed).state,'clean','completed OFF work must not skip the normal seal');
    supervisor.stop();await supervisor.waitForCurrentTransition();
    assert.equal(await fs.readFile(marker.sessionMarkerPath(),'utf8'),sealed,'repeated idle Stop must not rewrite a seal');
  }
});
test('A-03 production READY, Recovery and OFF gates refuse Projects/Assets and retain valid behavior', async () => {
  const root = path.join(home, 'ZeroOS');
  await writeConfig({ dataRoot: root });
  supervisor.start(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'ready');
  assert.equal(supervisor.hasCompletedShutdown(),false,'Start invalidates the preceding clean-shutdown receipt');
  const blockedChange = await supervisor.changeDataRoot({ action: 'create', path: path.join(home, 'must-not-create') });
  assert.equal(blockedChange.ok, false);
  assert.equal(await fs.stat(path.join(home, 'must-not-create')).then(() => true, () => false), false);
  supervisor.stop(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off', JSON.stringify(supervisor.status()));
  const observedRoot = await configuredRoot();
  const unchangedRoot = await snapshot(root);
  const sameRoot = await supervisor.changeDataRoot({ action: 'adopt', path: root, expectedConfiguredIdentity: observedRoot.identity });
  assert.equal(sameRoot.ok, true);
  assert.deepEqual(await snapshot(root), unchangedRoot, 'Current-root no-op must not dirty the lifecycle marker.');
  for (const file of ['projects/index.json', 'assets/index.json'] as const) {
    await write(root, file, { schemaVersion: 999 });
    const before = await fs.readFile(marker.sessionMarkerPath(), 'utf8');
    supervisor.start(); await supervisor.waitForCurrentTransition();
    assert.equal(supervisor.status().lifecycle, 'recovery');
    assert.equal(supervisor.status().recovery.state, 'required');
    assert.equal(await fs.readFile(marker.sessionMarkerPath(), 'utf8'), before, 'abnormal boot must pause before recovery writes');
    let prompts=0;await supervisor.recover(async()=>{prompts++;throw Error('native denied');});
    assert.equal(prompts,1);assert.equal(await fs.readFile(marker.sessionMarkerPath(), 'utf8'),before);
    supervisor.recover(); await supervisor.waitForCurrentTransition();
    assert.equal(supervisor.status().recovery.state, 'failed');
    assert.equal(await fs.readFile(marker.sessionMarkerPath(), 'utf8'), before);
    await write(root, file, validStores[file]);
    supervisor.recover(); await supervisor.waitForCurrentTransition();
    assert.equal(supervisor.status().lifecycle, 'off', 'X L-4: after a failed Recover the pending Start is dropped; the user presses Start again');
    supervisor.start(); await supervisor.waitForCurrentTransition();
    assert.equal(supervisor.status().lifecycle, 'ready');
    await write(root, file, { schemaVersion: 999 });
    const running = await fs.readFile(marker.sessionMarkerPath(), 'utf8');
    assert.equal(JSON.parse(running).state, 'running');
    supervisor.stop(); await supervisor.waitForCurrentTransition();
    assert.equal(supervisor.status().lifecycle, 'recovery');
    assert.equal(await fs.readFile(marker.sessionMarkerPath(), 'utf8'), running, 'failed shutdown must not write clean seal');
    assert.equal(marker.hasUnsealedCurrentSession(),true,'validation failure retains ownership');
    await write(root, file, validStores[file]);
    supervisor.stop(); await supervisor.waitForCurrentTransition();
    assert.equal(supervisor.status().lifecycle, 'off', JSON.stringify(supervisor.status()));
    assert.equal(marker.hasUnsealedCurrentSession(),false);
  }
});
test('RB3 #1: Start after this process\'s own OFF management is clean; a foreign crash marker still asks for Recovery', async () => {
  const root = path.join(home, 'ZeroOS');
  await writeConfig({ dataRoot: root });
  assert.equal(supervisor.status().lifecycle, 'off');
  await supervisor.preparePreviewManagementSession({ assertCurrent: () => {} });
  assert.equal((await marker.inspectPreviousSession()).kind, 'dirty', 'management owns a running marker');
  assert.equal(marker.ownsCurrentMarker(await marker.inspectPreviousSession()), true);
  supervisor.start(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'ready', 'normal Start must not show the Recovery screen: ' + JSON.stringify(supervisor.status().recovery));
  supervisor.stop(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off');
  assert.equal(JSON.parse(await fs.readFile(marker.sessionMarkerPath(), 'utf8')).state, 'clean');
  const foreign = JSON.stringify({ schemaVersion: 1, state: 'running', sessionId: 'crashed-process', updatedAt: '2026-01-01T00:00:00.000Z' });
  await fs.writeFile(marker.sessionMarkerPath(), foreign);
  assert.equal(marker.ownsCurrentMarker(await marker.inspectPreviousSession()), false);
  supervisor.start(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'recovery', 'a real crash still needs Recovery');
  assert.equal(await fs.readFile(marker.sessionMarkerPath(), 'utf8'), foreign);
  supervisor.recover(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'ready', 'Recover continues the requested Start');
  supervisor.stop(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off');
});
test('X L-2/L-4: same session id with a foreign pid is foreign; Stop and a failed Recover drop the pending auto-Start', async () => {
  const root = path.join(home, 'ZeroOS');
  await writeConfig({ dataRoot: root });
  assert.equal(supervisor.status().lifecycle, 'off');
  await supervisor.preparePreviewManagementSession({ assertCurrent: () => {} });
  const own = JSON.parse(await fs.readFile(marker.sessionMarkerPath(), 'utf8'));
  assert.equal(own.pid, process.pid);
  assert.equal(marker.ownsCurrentMarker(await marker.inspectPreviousSession()), true);
  await fs.writeFile(marker.sessionMarkerPath(), JSON.stringify({ ...own, pid: process.pid + 100000 }));
  assert.equal(marker.ownsCurrentMarker(await marker.inspectPreviousSession()), false, 'S3: another process with the same session id is foreign');
  await fs.writeFile(marker.sessionMarkerPath(), JSON.stringify(own));
  supervisor.stop(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off');
  const foreign = () => fs.writeFile(marker.sessionMarkerPath(), JSON.stringify({ schemaVersion: 1, state: 'running', sessionId: 'crashed-process', updatedAt: '2026-01-01T00:00:00.000Z' }));
  // S5: Stop while the Recovery screen is shown forgets the requested Start.
  await foreign();
  supervisor.start(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'recovery');
  assert.equal(supervisor.pendingStartAfterRecovery(), true);
  supervisor.stop(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.pendingStartAfterRecovery(), false, 'S5: Stop clears the pending Start');
  if (supervisor.status().lifecycle === 'recovery') { supervisor.recover(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off', 'Recover after Stop does not auto-Start'); }
  assert.equal(supervisor.status().lifecycle, 'off');
  // L-4: a failed Recover drops the pending Start; a later successful Recover returns to OFF.
  await foreign();
  supervisor.start(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'recovery');
  await write(root, 'projects/index.json', { schemaVersion: 999 });
  supervisor.recover(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'recovery');
  assert.equal(supervisor.status().recovery.state, 'failed', JSON.stringify(supervisor.status().recovery));
  assert.equal(supervisor.pendingStartAfterRecovery(), false, 'L-4: failed Recover clears the pending Start');
  await write(root, 'projects/index.json', validStores['projects/index.json']);
  supervisor.recover(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off', 'L-4: later Recover never auto-Starts');
});
test('A-03 required references, rebuildable Recall and bounded Health checks', async () => {
  const root = await fs.mkdtemp(path.join(home, 'references-'));
  const workspace = (projectId?: string, assetId?: string) => ({ schemaVersion: 1, access: 'admin', revision: 0, currentId: 'c_one', savedAt: 1, conversations: [{ id: 'c_one', title: 'Synthetic', createdAt: 1, updatedAt: 1, ...(projectId ? { projectId } : {}), messages: [{ id: 'm_one', role: 'assistant', content: 'synthetic', createdAt: 1, ...(assetId ? { assetId } : {}) }] }] });
  await write(root, 'conversations/admin.json', workspace(undefined, 'asset_img_one'));
  await assert.rejects(validateLifecycleIntegrity(root), /missing active asset/);
  await write(root, 'conversations/admin.json', workspace());
  const record = { id: 'memory_one', title: 'Synthetic', body: 'Synthetic', class: 'A', kind: 'fact', scope: 'project', projectId: 'p_one', status: 'active', tags: [], createdAt: 1, updatedAt: 1, provenance: { sourceType: 'manual', createdBy: 'user' } };
  await write(root, 'memory/memories.json', { schemaVersion: 1, memories: [record], savedAt: 1 });
  await assert.rejects(validateLifecycleIntegrity(root), /Project-scoped Memory references/);
  await write(root, 'projects/index.json', { schemaVersion: 1, projects: [{ id: 'p_one', name: 'Synthetic', note: '', updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 }] });
  await write(root, 'conversations/admin.json', workspace('p_one'));
  await write(root, 'conversations/semantic-index-admin.json', { deliberately: 'invalid rebuildable state' });
  assert.equal((await validateLifecycleIntegrity(root)).ok, true);
  await write(root, 'assets/generated/orphan.png', 'synthetic bytes');
  await assert.rejects(validateLifecycleIntegrity(root), /require canonical asset metadata/);
  await fs.unlink(path.join(root, 'assets/generated/orphan.png'));
  const { createAppleHealthService, validateAppleHealthAtRoot } = await import('./appleHealth.js');
  const source = path.join(root, 'synthetic.xml');
  await fs.writeFile(source, '<HealthData><Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Synthetic" unit="kg" value="81" startDate="2026-09-11 10:00:00 +0200"/></HealthData>');
  const { data } = await createAppleHealthService(async () => root).importFile(source, 'export.xml');
  const before = await snapshot(root);
  assert.equal((await validateLifecycleIntegrity(root)).ok, true);
  assert.deepEqual(await snapshot(root), before);
  const generation = path.join(root, 'biovault/health-generations', data.import!.id);
  const rawFile = path.join(generation, 'imports', data.import!.id, 'export.xml');
  const raw = await fs.readFile(rawFile);
  await fs.writeFile(rawFile, Buffer.alloc(raw.length, 120));
  assert.equal((await validateLifecycleIntegrity(root)).ok, true, 'lifecycle does not rescan raw payload digests');
  await assert.rejects(validateAppleHealthAtRoot(root), /digest/);
  await write(generation, 'series/daily.json', { invalid: true });
  await assert.rejects(validateLifecycleIntegrity(root));
});
test('A-03 unavailable external Knowledge remains degraded without mutation', async () => {
  const root = await fs.mkdtemp(path.join(home, 'knowledge-'));
  await writeConfig({ dataRoot: root });
  const project = path.join(home, 'synthetic-project');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, 'README.md'), '# Synthetic\n\nCanonical boundary evidence.\n');
  const knowledge = await import('./knowledge.js');
  await knowledge.syncProjectKnowledge(project, ['README.md']);
  await fs.unlink(path.join(project, 'README.md'));
  const before = await snapshot(root);
  const result = await validateLifecycleIntegrity(root);
  assert.equal(result.ok, true);
  assert.equal(result.degraded, true);
  assert.equal(result.unavailableSourceIds.length, 1);
  assert.deepEqual(await snapshot(root), before);
});

test('A-03 active Assets and BioVault documents require their canonical referenced bytes', async () => {
  const root = await fs.mkdtemp(path.join(home, 'objects-'));
  const { createHash } = await import('node:crypto');
  const bytes = Buffer.from('synthetic object');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const id = '11111111-1111-1111-1111-111111111111';
  await write(root, 'assets/index.json', { schemaVersion: 1, assets: [{ id: 'asset_img_one', createdAt: '2026-09-14T00:00:00Z', prompt: 'synthetic', filename: 'generated/one.png', sha256: hash, width: null, height: null, source: 'image-generation' }] });
  await assert.rejects(validateLifecycleIntegrity(root), /ENOENT/);
  await fs.mkdir(path.join(root, 'assets/generated'));
  await fs.writeFile(path.join(root, 'assets/generated/one.png'), bytes);
  await write(root, 'biovault/vault.json', { schemaVersion: 1, body: { heightCm: null, weightKg: null }, measurements: [], documents: [{ id, title: 'Synthetic', originalName: 'synthetic.txt', source: 'manual', importedAt: '2026-09-14T00:00:00Z', bytes: bytes.length, hash }] });
  await assert.rejects(validateLifecycleIntegrity(root), /ENOENT/);
  await fs.writeFile(path.join(root, 'biovault', id), bytes);
  assert.equal((await validateLifecycleIntegrity(root)).ok, true);
  await fs.writeFile(path.join(root, 'biovault', id), 'wrong');
  await assert.rejects(validateLifecycleIntegrity(root), /referenced bytes/);
  await fs.writeFile(path.join(root, 'biovault', id), bytes);
  await fs.writeFile(path.join(root, 'assets/generated/one.png'), 'wrong');
  await assert.rejects(validateLifecycleIntegrity(root), /referenced bytes/);
});

test('private transport uses existing OFF marker custody and Stop stage',async()=>{
 let selected=true,running=false,stops=0,entered!:()=>void,finish!:()=>void,failed:(()=>void)|undefined;
 const ready=new Promise<void>(r=>{entered=r;}),pending=new Promise<void>(r=>{finish=r;});
 let releaseStop!:()=>void;
 const stopPending=new Promise<void>(resolve=>{releaseStop=resolve;});
 supervisor.bindPrivateAccess({get selected(){return selected;},onFailure:(listener)=>{failed=listener;},start:async()=>{running=true;entered();await pending;},stop:async()=>{if(running){running=false;stops++;}finish();await stopPending;},running:()=>running});
 assert.equal(supervisor.status().lifecycle,'off');
 const starting=supervisor.startPrivateAccess();await ready;
 assert.equal(running,true);assert.equal(marker.hasUnsealedCurrentSession(),true);
 assert.ok(failed,'Supervisor subscribes to unexpected transport loss');failed();assert.match(supervisor.status().message,/Private transport failed/);
 supervisor.stop();
 let settled=false;const completed=supervisor.waitForCurrentStop().then(()=>{settled=true;});
 try{
  await new Promise(r=>setImmediate(r));assert.equal(running,false,'Stop cancels private startup before waiting for its ordinary lease');
  assert.equal(settled,false,'captured real Stop waits for the retained transport');
  assert.equal(supervisor.hasCompletedShutdown(),false,'pending Stop is not completed shutdown');
 }finally{releaseStop();finish();await starting;await completed;}
 assert.equal(settled,true);assert.equal(supervisor.hasCompletedShutdown(),true);
 assert.equal(supervisor.status().stopStages[4].message,'Private access for this session stopped','selected Stop wording is bounded');
 assert.equal(stops,1);assert.equal(supervisor.status().lifecycle,'off');assert.equal(marker.hasUnsealedCurrentSession(),false);
 selected=false;const {ordinaryOperations}=await import('./ordinaryOperations.js');const lease=ordinaryOperations.acquire();assert.ok(lease);await lease.prepare();lease.release();
 supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().stopStages[4].message,'No private transport selected','explicit disabled composition is not a stopped transport');
});
test.after(async () => { await fs.rm(home, { recursive: true, force: true }); });
