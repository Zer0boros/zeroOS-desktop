import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { fixture, workspace, supervisor, coding, sessions, integrity, ordinary, config, fs, path, home } from './codingWorkspaceLifecycle.fixture.js';
import { workspaceHash } from './codingWorkspaceForms.js';
if (process.argv[2] === 'reopen') {
 const root = process.env.ZEROOS_R16_SYNTHETIC_ROOT!; assert.ok(root && /^\/private\/tmp\/zer0-run1[67]\./.test(root));
 await config.writeConfig({ dataRoot: root });
 const before = await fs.readFile(path.join(root, 'coding/store.json')), runtime = await fs.readFile(path.join(root, 'agent-sessions/store.json'));
 const store = await coding.readCodingWorkspaceStore(root);
 await (await import('./codingWorkspaceRecoveryObservation.js')).initializeWorkspaceRecoveryObserver(store.recoverySlots![0].observer);
 const observed = await (await import('./codingWorkspaceRecoveryObservation.js')).observeWorkspaceIdentities(store.recoverySlots![0].observer, store.recoverySlots![0].producer.pgid, [store.recoverySlots![0].producer.pid]);
 assert.deepEqual(observed.members, []);
 assert.equal((await import('./codingWorkspaceRecoveryObservation.js')).workspaceKernelAbsent(store.recoverySlots![0].producer.pid), true);
 supervisor.start(); await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().lifecycle, 'recovery');
 await assert.rejects(workspace.assertWorkspaceQuiescent(root), /unconfirmed/);
 await assert.rejects(workspace.validateWorkspaceArtifacts(root), /unresolved/);
 await assert.rejects((await import('./backupCapture.js')).captureDataRoot(root, { temporaryRoot: home }));
 assert.deepEqual(await fs.readFile(path.join(root, 'coding/store.json')), before); assert.deepEqual(await fs.readFile(path.join(root, 'agent-sessions/store.json')), runtime);
 console.log(JSON.stringify({ kind: 'R16_REOPEN_BLOCKED', root, observed, state: supervisor.status().lifecycle, marker: JSON.parse(await fs.readFile(integrity.sessionMarkerPath(), 'utf8')) }));
 process.exit(0);
}
const f = await fixture(false, 3);
assert.equal((await coding.readCodingWorkspaceStore(f.root)).schemaVersion, 3);
const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: f.thread.id, expectedRevision: 0, idempotencyId: 'r16-native', requestText: 'native read', grantId: f.grantId, helper: f.helper });
assert.equal(run.duplicate, false); if (run.duplicate) throw new Error('duplicate');
await fs.writeFile(path.join(f.folder, 'target.txt'), 'same content');
if (process.argv[2] === 'allocation') {
 const open = fs.open.bind(fs);
 mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
  if (String(args[0]).startsWith(path.join(f.root, 'coding/tasks/workspace-artifacts/')) && String(args[0]).includes('.tmp-')) {
   const store = await coding.readCodingWorkspaceStore(f.root);
   const record = { kind: 'R16_ALLOCATION', home, root: f.root, folder: f.folder, slot: store.recoverySlots![0], turn: run.turn.id, codingSha: workspaceHash(await fs.readFile(path.join(f.root, 'coding/store.json'))), runtimeSha: workspaceHash(await fs.readFile(path.join(f.root, 'agent-sessions/store.json'))), marker: JSON.parse(await fs.readFile(integrity.sessionMarkerPath(), 'utf8')) };
   // Synthetic fault barrier keeps this directly-owned producer alive until killed.
   setInterval(() => {}, 1000);
   console.log(JSON.stringify(record));
   await new Promise(() => {});
  }
  return open(...args);
 });
 await run.read('target.txt'); throw new Error('Fault frontier not reached');
}
const read = await run.read('target.txt');
await run.edit('target.txt', read, 'edited'); await run.complete();
supervisor.stop(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off');
assert.equal(JSON.parse(await fs.readFile(integrity.sessionMarkerPath(), 'utf8')).state, 'clean');
const lease = ordinary.ordinaryOperations.acquire()!; await lease.prepare(); const gate = ordinary.ordinaryOperations.beginCapture(lease)!;
try { await gate.drain(); const captured = await (await import('./backupCapture.js')).captureDataRoot(f.root, { temporaryRoot: home }); await workspace.validateWorkspaceArtifacts(captured.dataRoot); assert.equal((await coding.readCodingWorkspaceStore(captured.dataRoot)).schemaVersion, 3); assert.equal(await fs.readFile(path.join(f.folder, 'target.txt'), 'utf8'), 'edited');
 console.log(JSON.stringify({ kind: 'R16_V3_LIFECYCLE', root: f.root, folder: f.folder, captured: captured.dataRoot, slot: (await coding.readCodingWorkspaceStore(f.root)).recoverySlots![0], runtimeVersion: (await sessions.validateAgentSessions(f.root))!.schemaVersion }));
} finally { gate.release(); lease.release(); }
