import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { workspaceHash } from './codingWorkspaceForms.js';
import { fixture, workspace, supervisor, coding, sessions, integrity, ordinary, fs, path, home } from './codingWorkspaceLifecycle.fixture.js';
const mode = process.argv[2] ?? 'idle', f = await fixture(mode !== 'idle');
const beforeMarker = await fs.readFile(integrity.sessionMarkerPath(), 'utf8');
let injected = false, stopped = false, enter!: () => void, resume!: () => void;
const entered = new Promise<void>(r => { enter = r; }), barrier = new Promise<void>(r => { resume = r; });
const rename = fs.rename.bind(fs);
if (['finalization', 'stop-finalization'].includes(mode)) mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
 if (String(args[1]) === path.join(f.root, 'coding/store.json')) {
  const next = JSON.parse(await fs.readFile(args[0], 'utf8'));
  if (mode === 'finalization' && next.writes?.some((w: { state: string }) => w.state === 'applied') || mode === 'stop-finalization' && next.threads[0]?.turns[0]?.state === 'stopped') { injected = true; throw new Error('Synthetic required outcome persistence failure'); }
 }
 return rename(...args);
});
const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: f.thread.id, expectedRevision: 0, idempotencyId: mode, requestText: mode, grantId: f.grantId, helper: f.helper, observe: async m => {
 const frontier = mode === 'prepared' ? m.type === 'prepared' : m.type === 'pause' && m.stage === 'after_publish';
 if (frontier && !stopped && ['prepared', 'published', 'pending'].includes(mode)) {
  enter();
  if (mode === 'pending') await barrier;
  else { stopped = true; const owner = await sessions.openCodingAgentSessions(f.root); const signal = owner.executionSignal(run.turn.sessionId!); supervisor.stop(); if (!signal.aborted) await new Promise<void>(r => signal.addEventListener('abort', () => r(), { once: true })); }
 }
} });
if (run.duplicate) throw new Error('duplicate');
let effect: unknown = null;
if (!['idle', 'stop-finalization'].includes(mode)) {
 await fs.writeFile(path.join(f.folder, 'target.txt'), 'before');
 const prior = await run.read('target.txt');
 const pending = run.edit('target.txt', prior, 'AI');
 const settled = pending.then(value => ({ value }), error => ({ error: String(error) }));
 if (mode === 'pending') {
  await entered;
  const captureOwner = ordinary.ordinaryOperations.acquire()!; await captureOwner.prepare(); const gate = ordinary.ordinaryOperations.beginCapture(captureOwner)!;
  await assert.rejects(gate.drain(20), /deadline/); gate.release(); captureOwner.release();
  supervisor.stop(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'recovery'); assert.equal(supervisor.status().shutdownCompletedAt, null);
  assert.equal(await fs.readFile(integrity.sessionMarkerPath(), 'utf8'), beforeMarker);
  resume(); effect = await settled;
 } else if (mode === 'finalization') { effect = await settled; assert.ok(injected); supervisor.stop(); }
 else { effect = await settled; assert.ok(stopped); }
}
if (['idle', 'stop-finalization'].includes(mode)) supervisor.stop();
await supervisor.waitForCurrentTransition();
const failed = ['finalization', 'stop-finalization', 'pending'].includes(mode), status = supervisor.status();
assert.equal(status.lifecycle, failed ? 'recovery' : 'off', status.message);
const marker = JSON.parse(await fs.readFile(integrity.sessionMarkerPath(), 'utf8'));
assert.equal(marker.state, failed ? 'running' : 'clean');
const store = await coding.readCodingWorkspaceStore(f.root), runtime = await sessions.validateAgentSessions(f.root);
const physical = async (file: string) => fs.readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
const visible = await physical(path.join(f.folder, 'target.txt')), displaced = store.writes[0] ? await physical(store.writes[0].handoff) : null;
const codingBytes = await fs.readFile(path.join(f.root, 'coding/store.json'));
assert.equal((await sessions.recoverAgentSessions(f.root))[0].runnable, false);
assert.deepEqual(await fs.readFile(path.join(f.root, 'coding/store.json')), codingBytes);
assert.ok(!runtime!.sessions[0].events.some(e => e.kind === 'SESSION_COMPLETED'));
let captured: string | null = null, restarted = false;
if (!failed) {
 assert.equal(store.reservations[0].state, 'released'); assert.equal(store.threads[0].turns[0].state, 'stopped');
 assert.equal(ordinary.ordinaryOperations.hasWork(), false);
 if (mode === 'prepared') { assert.equal(visible, 'before'); assert.equal(store.writes[0].state, 'not_applied'); assert.equal(displaced, 'AI'); }
 if (mode === 'published') { assert.equal(visible, 'AI'); assert.equal(store.writes[0].state, 'applied'); assert.equal(displaced, 'before'); }
 if (store.writes[0]) assert.equal(store.writes[0].helper?.settled, true);
 const captureOwner = ordinary.ordinaryOperations.acquire()!; await captureOwner.prepare(); const gate = ordinary.ordinaryOperations.beginCapture(captureOwner)!;
 try {
  await gate.drain(1000); const capture = await (await import('./backupCapture.js')).captureDataRoot(f.root, { temporaryRoot: home }); captured = capture.dataRoot;
  await workspace.validateWorkspaceArtifacts(captured);
  for (const a of store.artifacts) assert.equal(workspaceHash(await fs.readFile(path.join(captured, a.relative))), a.sha256);
  const names = await fs.readdir(captured, { recursive: true }); assert.ok(!names.some(n => n.endsWith('target.txt') || path.basename(n).startsWith('.zer0-')));
 } finally { gate.release(); captureOwner.release(); }
 supervisor.start(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'ready'); restarted = true;
 const duplicate = await workspace.beginWorkspaceTurn({ root: f.root, threadId: f.thread.id, expectedRevision: 1, idempotencyId: mode, requestText: mode, grantId: f.grantId, helper: f.helper }); assert.equal(duplicate.duplicate, true);
 assert.equal(await physical(path.join(f.folder, 'target.txt')), visible); assert.equal((await coding.readCodingWorkspaceStore(f.root)).writes.length, store.writes.length);
 supervisor.stop(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off');
} else {
 assert.notEqual(store.reservations[0].state, 'released'); assert.equal(ordinary.ordinaryOperations.hasWork(), true); assert.equal(ordinary.ordinaryOperations.acquire(), null);
 assert.equal(status.shutdownCompletedAt, null); assert.equal(await fs.readFile(integrity.sessionMarkerPath(), 'utf8'), beforeMarker);
 if (mode === 'stop-finalization') { assert.ok(injected); assert.equal(store.threads[0].turns[0].state, 'running'); await assert.rejects(coding.prepareForShutdown(), /finalization failed/); }
 if (mode === 'finalization') { assert.equal(visible, 'AI'); assert.equal(displaced, 'before'); assert.equal(store.writes[0].state, 'authorized'); assert.equal(store.writes[0].helper?.settled, false); await assert.rejects(coding.prepareForShutdown(), /finalization failed/); }
}
const audit = { mode, home, root: f.root, folder: f.folder, status, marker, store, runtime, visible, displaced, effect, captured, restarted, injected, helper: f.helper, mocks: ['synthetic homedir', 'model provider status/load/stop; chat throws', 'RAM hardware normal', 'semantic recall lifecycle', 'storage telemetry', 'purge maintenance'], controlPaths: ['actual Supervisor start/stop/seal', 'actual Runtime', 'actual Coding writer', 'actual ordinary/root leases', 'actual state/lifecycle integrity and capture'], cleanup: 'Retained synthetic fixtures; no broad cleanup or unknown lease release.' };
const file = path.join(home, 'audit.json'); await fs.writeFile(file, JSON.stringify(audit, null, 2)); console.log(`R12_LIFECYCLE ${file} ${workspaceHash(await fs.readFile(file))}`);
