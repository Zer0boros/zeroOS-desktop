/** Synthetic disposable owner. Parent kills only its positively bound ChildProcess. */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { workspaceHash } from './codingWorkspaceForms.js';
import * as io from './lifecycleStoreIO.js';
import * as transport from './codingWorkspaceWrite.js';
const mode = process.argv[2], crash = mode.startsWith('crash-');
let root = '', folder = '', home = '', injected = false, observedClose: unknown = null;
const events: unknown[] = [];
async function frontier(stage: string) {
 const store = JSON.parse(await fs.readFile(path.join(root, 'coding/store.json'), 'utf8'));
 process.on('message', () => {}); // Keep an artifact-only frontier alive for the owned parent kill.
 process.send?.({ stage, mode, ownerPid: process.pid, root, folder, home, helper: store.writes[0]?.helper ?? null });
 await new Promise(() => {});
}
mock.module(new URL('./lifecycleStoreIO.ts', import.meta.url).href, { namedExports: { ...io, durableWrite: async (r: string, relative: string, bytes: string) => {
 const s = relative === 'coding/store.json' ? JSON.parse(bytes) : null, state = s?.writes[0]?.state;
 if (r === root && ['fail-prepared-record', 'fail-authorized-record', 'fail-outcome'].includes(mode) && state === ({ 'fail-prepared-record': 'prepared', 'fail-authorized-record': 'authorized', 'fail-outcome': 'applied' } as Record<string, string>)[mode]) { injected = true; throw new Error(`Synthetic ${mode}`); }
 if (r === root && mode === 'crash-before-prepared-record' && state === 'prepared') await frontier('native prepared before owner record');
 await io.durableWrite(r, relative, bytes);
 if (r === root && mode === 'crash-authorized-record' && state === 'authorized') await frontier('authorized owner record before PUBLISH');
 if (r === root && mode === 'crash-artifact-reserved' && s?.artifacts.some((a: { allocation?: { state: string } }) => a.allocation?.state === 'reserved')) await frontier('artifact reservation durable before allocation');
 if (r === root && mode === 'crash-artifact-published' && relative.startsWith('coding/tasks/workspace-artifacts/')) await frontier('artifact published before presence record');
} } });
const stages: Record<string, string> = { 'crash-directory': 'directory_created', 'crash-empty-entry': 'prepared_entry_created', 'crash-partial-content': 'prepared_content_partial', 'crash-content': 'prepared_content_written', 'crash-native-identity': 'prepared_identity', 'crash-published': 'after_publish', 'fail-directory-sync': 'before_directory_sync', 'fail-file-sync': 'before_file_sync', 'fail-prepare-parent-sync': 'before_prepare_parent_sync', 'fail-publish-parent-sync': 'before_publish_parent_sync' };
mock.module(new URL('./codingWorkspaceWrite.ts', import.meta.url).href, { namedExports: { ...transport, runWorkspaceHelper: async (...args: Parameters<typeof transport.runWorkspaceHelper>) => {
 const callback = args[3];
 args[3] = async (m, child) => {
  events.push(m);
  if (m.type === 'pause' && m.stage === stages[mode]) {
   if (crash) await frontier(String(m.stage));
   injected = true; child.stdin.write(`FAIL ${args[1][11]} ${m.stage}\n`); return;
  }
  await callback(m, child);
 };
 const result = await transport.runWorkspaceHelper(...args); observedClose = { pid: result.pid, exit: result.exit, failure: String(result.failure ?? '') }; return result;
} } });
const fixtureModule = await import('./codingWorkspace.fixture.js');
({ home } = fixtureModule); const f = await fixtureModule.fixture(); ({ root, folder } = f);
const { workspace, permissions, coding } = fixtureModule;
const binary = path.join(home, 'handoff-frontier'); await promisify(execFile)('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-Wno-deprecated-declarations', '-O2', '-DCODING_HANDOFF_TEST', new URL('./native/coding-file-handoff.c', import.meta.url).pathname, '-o', binary]);
const profile = { path: binary, sha256: workspaceHash(await fs.readFile(binary)) };
const w = await workspace.registerWorkspace(root, folder), grantId = `ws_${crypto.randomUUID()}`;
await permissions.grantWorkspaceAtRoot(root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['read', 'create', 'edit'] });
const thread = await workspace.createWorkspaceThread(root, w.id);
const run = await workspace.beginWorkspaceTurn({ root, threadId: thread.id, expectedRevision: 0, idempotencyId: mode, requestText: mode, grantId, helper: profile, observe: async m => { if (mode === 'crash-prepared-record' && m.type === 'prepared') await frontier('prepared record durable before authorization'); } });
if (run.duplicate) throw new Error('duplicate');
const open = fs.open.bind(fs);
if (['crash-artifact-temp', 'fail-artifact-temp', 'fail-artifact-parent-sync'].includes(mode)) mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
 const handle = await open(...args), file = String(args[0]);
 const selected = mode === 'fail-artifact-parent-sync' ? file === path.join(root, 'coding/tasks/workspace-artifacts') : file.startsWith(path.join(root, 'coding/tasks/workspace-artifacts/')) && file.includes('.tmp-');
 if (selected) mock.method(handle, 'sync', async () => { injected = true; if (crash) await frontier('artifact temp bytes before publication'); throw new Error(`Synthetic ${mode}`); });
 return handle;
});
const create = ['directory', 'empty-entry', 'partial-content', 'content', 'native-identity', 'directory-sync'].some(s => mode.endsWith(s)) || mode.includes('artifact');
let result: unknown, error: string | null = null;
try {
 if (create) result = await run.create('nested/deep/target.txt', 'AI'.repeat(8192));
 else { await fs.writeFile(path.join(folder, 'target.txt'), 'before'); const before = await run.read('target.txt'); result = await run.edit('target.txt', before, 'AI'); }
} catch (e) { error = String(e); }
assert.equal(crash, false, 'crash fixture must pause before reaching here'); assert.equal(injected, true);
const store = await coding.readCodingWorkspaceStore(root), write = store.writes[0];
const physical = async (file: string) => fs.readFile(file).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
const visible = await physical(path.join(folder, write.relative)), displaced = await physical(write.handoff);
const content = (b: Buffer | null) => b === null ? null : { bytes: b.length, sha256: workspaceHash(b) };
const artifactFiles = await fs.readdir(path.join(root, 'coding/tasks/workspace-artifacts')).catch(() => [] as string[]);
const allocationBytes = (await Promise.all(artifactFiles.map(n => fs.stat(path.join(root, 'coding/tasks/workspace-artifacts', n))))).reduce((n, st) => n + st.size, 0);
const directories = await fs.readdir(folder, { recursive: true });
if (mode === 'fail-directory-sync') { assert.equal((await fs.stat(path.join(folder, 'nested'))).isDirectory(), true); assert.deepEqual(write.observed?.created, ['nested']); assert.equal(visible, null); }
assert.ok(allocationBytes <= store.artifacts.reduce((n, a) => n + a.bytes, 0));
if (mode === 'fail-publish-parent-sync') { assert.equal(write.state, 'unknown'); assert.equal(write.helper?.settled, true); assert.equal(visible?.toString(), 'AI'); assert.equal(displaced?.toString(), 'before'); await assert.rejects(run.stop(), /unconfirmed/); }
else if (mode.includes('record') || mode === 'fail-outcome' || mode.includes('artifact')) {
 assert.ok(error); assert.equal(store.reservations[0].state, 'active'); await assert.rejects(run.stop()); await assert.rejects(coding.prepareForShutdown(), /finalization failed/);
 if (mode.includes('artifact')) { assert.equal(store.artifacts[0].allocation?.state, 'reserved'); await assert.rejects(workspace.validateWorkspaceArtifacts(root), /unresolved/); }
 if (mode === 'fail-outcome') { assert.equal(visible?.toString(), 'AI'); assert.equal(displaced?.toString(), 'before'); assert.equal(write.state, 'authorized'); }
} else { assert.equal(write.state, 'not_applied'); assert.equal(write.helper?.settled, true); await run.stop(); }
const beforeBytes = await fs.readFile(path.join(root, 'coding/store.json'));
const sessions = await import('./agentSessions.js'); assert.equal((await sessions.recoverAgentSessions(root))[0].runnable, false); assert.deepEqual(await fs.readFile(path.join(root, 'coding/store.json')), beforeBytes);
const unresolved = mode === 'fail-publish-parent-sync' || mode.includes('record') || mode === 'fail-outcome' || mode.includes('artifact');
if (unresolved) { await assert.rejects(workspace.assertWorkspaceQuiescent(root), /unconfirmed/); await assert.rejects((await import('./backupCapture.js')).captureDataRoot(root, { temporaryRoot: home }), /unconfirmed/); }
const file = path.join(home, 'frontier-audit.json');
await fs.writeFile(file, JSON.stringify({ mode, home, root, folder, turnId: run.turn.id, profile, events, observedClose, result, error, store: await coding.readCodingWorkspaceStore(root), runtime: await sessions.validateAgentSessions(root), visible: content(visible), displaced: content(displaced), directories, artifactFiles, allocationBytes, chargedBytes: store.artifacts.reduce((n, a) => n + a.bytes, 0), cleanup: 'Retained synthetic evidence; unresolved canonical ownership is not released.' }, null, 2));
console.log(`R12_FRONTIER ${file} ${workspaceHash(await fs.readFile(file))}`);
