import assert from 'node:assert/strict';
import { mock } from 'node:test';
import * as transport from './codingWorkspaceWrite.js';
import { workspaceHash } from './codingWorkspaceForms.js';
const mode = process.argv[2];
const processes: Array<{ pid: number; sec: number; usec: number; exit?: unknown }> = [];
let closed: unknown = null;
mock.module(new URL('./codingWorkspaceWrite.ts', import.meta.url).href, { namedExports: { ...transport, runWorkspaceHelper: async (...args: Parameters<typeof transport.runWorkspaceHelper>) => {
 const observe = args[3]; args[3] = async (message, child) => {
  if (message.type === 'started') processes.push({ pid: Number(message.pid), sec: Number(message.sec), usec: Number(message.usec) });
  if (mode === 'partial' && message.type === 'pause' && message.stage === 'prepared_content_partial') { child.kill('SIGKILL'); return; }
  await observe(message, child);
 };
 const result = await transport.runWorkspaceHelper(...args); closed = result.exit; if (processes.length) processes.at(-1)!.exit = result.exit; return result;
} } });
const { fixture, workspace, supervisor, coding, sessions, permissions, integrity, ordinary, fs, path, home } = await import('./codingWorkspaceLifecycle.fixture.js');
const { beginDataRootTransition } = await import('./dataRoot.js');
const f = await fixture(mode === 'partial'), originalHelper = f.helper;
if (['hash', 'persistence', 'runtime-persistence'].includes(mode)) f.helper = { ...f.helper, sha256: '0'.repeat(64) };
if (mode === 'spawn' || mode === 'missing-output') {
 const file = path.join(home, `helper-${mode}`);
 await fs.writeFile(file, mode === 'spawn' ? '#!/nonexistent/zer0-synthetic-interpreter\n' : '#!/bin/sh\nexit 0\n', { mode: 0o700 });
 f.helper = { path: file, sha256: workspaceHash(await fs.readFile(file)) };
}
let enter!: () => void, release!: () => void, injected = false;
const entered = new Promise<void>(r => { enter = r; }), barrier = new Promise<void>(r => { release = r; });
const rename = fs.rename.bind(fs);
const interception = mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
 if (mode === 'runtime-persistence' && String(args[1]) === path.join(f.root, 'agent-sessions/store.json')) {
  const next = JSON.parse(await fs.readFile(args[0], 'utf8'));
  if (next.sessions[0]?.calls[0]?.outcome === 'failed') { injected = true; throw new Error('Synthetic Runtime no-start settlement persistence failure'); }
 }
 if (String(args[1]) === path.join(f.root, 'coding/store.json')) {
  const next = JSON.parse(await fs.readFile(args[0], 'utf8'));
  if (mode === 'persistence' && next.writes?.some((w: { notStarted?: unknown }) => w.notStarted)) { injected = true; throw new Error('Synthetic no-start receipt publication failure'); }
  if (['stop', 'revoke'].includes(mode) && !injected && next.writes?.some((w: { state: string }) => w.state === 'intended') && next.artifacts.every((a: { allocation: { state: string } }) => a.allocation.state === 'present')) {
   await rename(...args); injected = true; enter(); await barrier; return;
  }
 }
 return rename(...args);
});
const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: f.thread.id, expectedRevision: 0, idempotencyId: mode, requestText: mode, grantId: f.grantId, helper: f.helper });
if (run.duplicate) throw new Error('duplicate');
const owner = await sessions.openCodingAgentSessions(f.root), signal = owner.executionSignal(run.turn.sessionId!);
const pending = run.create('nested/no.txt', mode === 'partial' ? 'p'.repeat(20000) : 'charged payload').then(value => ({ value }), error => ({ error: String(error) }));
let stopping: Promise<void> | undefined;
if (['stop', 'revoke'].includes(mode)) {
 await entered;
 assert.equal(beginDataRootTransition(), null);
 if (mode === 'stop') { stopping = run.stop(); if (!signal.aborted) await new Promise<void>(r => signal.addEventListener('abort', () => r(), { once: true })); }
 else await permissions.revokeWorkspaceAtRoot(f.root, f.thread.workspaceId);
 release();
}
const result = await pending; interception.mock.restore();
const known = !['persistence', 'runtime-persistence', 'partial', 'missing-output'].includes(mode);
const beforeStop = await coding.readCodingWorkspaceStore(f.root), write = beforeStop.writes[0];
if (mode !== 'stop') assert.equal(beginDataRootTransition(), null); // Stop may have already settled.
if (known) {
 assert.ok('value' in result, JSON.stringify(result)); assert.equal(write.state, 'not_applied'); assert.equal(write.helper, null); assert.equal(write.prepared, null);
 assert.equal(write.notStarted?.stage, mode === 'hash' ? 'verification' : mode === 'spawn' ? 'spawn' : 'fence');
 assert.deepEqual(processes, []); assert.deepEqual(await fs.readdir(f.folder), []);
 assert.equal(beforeStop.artifacts[0].bytes, 15); assert.equal(beforeStop.artifacts[0].allocation?.state, 'present');
 assert.equal(await fs.readFile(path.join(f.root, beforeStop.artifacts[0].relative), 'utf8'), 'charged payload');
 assert.equal(await workspace.reconcileWorkspaceWrite(write), 'not_applied');
 await assert.rejects(run.complete()); await (stopping ?? run.stop());
 await workspace.assertWorkspaceQuiescent(f.root); assert.equal(ordinary.ordinaryOperations.hasWork(), false);
 const s = await coding.readCodingWorkspaceStore(f.root); assert.equal(s.reservations[0].state, 'released'); assert.equal(s.threads[0].turns[0].state, 'stopped');
 const rootLease = beginDataRootTransition(); assert.ok(rootLease); rootLease();
} else {
 if (mode === 'persistence') { assert.ok(injected); assert.ok('error' in result); assert.equal(write.state, 'intended'); await assert.rejects(coding.mutateCodingWorkspaceStore(f.root, () => {}), /publication remains/); }
 else if (mode === 'runtime-persistence') { assert.ok(injected); assert.ok('error' in result); assert.equal(write.state, 'not_applied'); assert.equal(write.helper, null); assert.equal(beforeStop.reservations[0].state, 'active'); assert.deepEqual(await fs.readdir(f.folder), []); }
 else { assert.equal(write.state, 'unknown'); assert.equal(await workspace.reconcileWorkspaceWrite(write), 'unknown'); assert.equal(beforeStop.reservations[0].state, 'blocked'); }
 if (mode === 'partial') { assert.equal(processes.length, 1); assert.equal(write.helper?.settled, true); assert.deepEqual(closed, { code: null, signal: 'SIGKILL' }); assert.equal((await fs.stat(write.handoff)).size, 8192); assert.equal(await fs.readFile(write.handoff, 'utf8'), 'p'.repeat(8192)); await assert.rejects(fs.stat(path.join(f.folder, 'nested/no.txt')), { code: 'ENOENT' }); }
 if (mode === 'missing-output') { assert.equal(write.helper, null); assert.deepEqual(closed, { code: 0, signal: null }); assert.deepEqual(await fs.readdir(f.folder), []); }
 await assert.rejects(workspace.assertWorkspaceQuiescent(f.root), /unconfirmed/);
}
supervisor.stop(); await supervisor.waitForCurrentTransition();
assert.equal(supervisor.status().lifecycle, known ? 'off' : 'recovery', JSON.stringify(supervisor.status()));
const marker = JSON.parse(await fs.readFile(integrity.sessionMarkerPath(), 'utf8'));
assert.equal(marker.state, known ? 'clean' : 'running');
if (!known) { assert.equal(ordinary.ordinaryOperations.hasWork(), true); assert.equal(beginDataRootTransition(), null); }
let capture: string | null = null;
const firstRuntime = (await sessions.validateAgentSessions(f.root))!;
assert.ok(!firstRuntime.sessions[0].events.some(e => e.kind === 'SESSION_COMPLETED'));
const codingBytes = await fs.readFile(path.join(f.root, 'coding/store.json'));
await sessions.recoverAgentSessions(f.root); assert.deepEqual(await fs.readFile(path.join(f.root, 'coding/store.json')), codingBytes);
if (known) {
 const captureOwner = ordinary.ordinaryOperations.acquire()!; await captureOwner.prepare(); const gate = ordinary.ordinaryOperations.beginCapture(captureOwner)!;
 try { await gate.drain(1000); capture = (await (await import('./backupCapture.js')).captureDataRoot(f.root, { temporaryRoot: home })).dataRoot; await workspace.assertWorkspaceQuiescent(capture); await workspace.validateWorkspaceArtifacts(capture); }
 finally { gate.release(); captureOwner.release(); }
 supervisor.start(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'ready');
 const duplicate = await workspace.beginWorkspaceTurn({ root: f.root, threadId: f.thread.id, expectedRevision: 1, idempotencyId: mode, requestText: mode, grantId: f.grantId, helper: originalHelper }); assert.equal(duplicate.duplicate, true);
 const input = { root: f.root, threadId: f.thread.id, expectedRevision: 1, idempotencyId: 'follow-up', requestText: 'follow-up', grantId: f.grantId, helper: originalHelper };
 if (mode === 'revoke') {
  await assert.rejects(workspace.beginWorkspaceTurn(input), /grant|approval|revok/i);
  input.grantId = `ws_${crypto.randomUUID()}`; const w = (await coding.readCodingWorkspaceStore(f.root)).workspaces[0];
  await permissions.grantWorkspaceAtRoot(f.root, { id: input.grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['create'] });
 }
 const next = await workspace.beginWorkspaceTurn(input); if (next.duplicate) throw new Error('duplicate');
 assert.equal((await next.create('yes.txt', 'yes')).state, 'applied'); await next.complete(); assert.equal(await fs.readFile(path.join(f.folder, 'yes.txt'), 'utf8'), 'yes');
 supervisor.stop(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off');
}
const audit = { mode, home, root: f.root, folder: f.folder, known, result, beforeStop, firstRuntime, capture, marker, status: supervisor.status(), processes, closed, injected, entries: await fs.readdir(f.folder, { recursive: true }), mocks: ['unrelated lifecycle providers', 'post-allocation barrier (Stop/revoke)', 'no-start receipt IO failure (persistence)', 'transport observer kills its own positively identified child at partial stage (partial)'], cleanup: 'Synthetic evidence retained. Owned native child handles observed close; no unknown receipt cleared.' };
const file = path.join(home, 'no-start-audit.json'); await fs.writeFile(file, JSON.stringify(audit, null, 2)); console.log(`R13_NOSTART_LIFECYCLE ${file} ${workspaceHash(await fs.readFile(file))}`);
