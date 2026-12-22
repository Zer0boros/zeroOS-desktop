/** Disposable synthetic owner; parent may kill this exact child at IPC frontier. */
import { fixture, workspace, permissions, profile, fs, path, home } from './codingWorkspace.fixture.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { workspaceHash } from './codingWorkspaceForms.js';
const exec = promisify(execFile);
const instrumented = path.join(home, 'handoff-test');
await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-Wno-deprecated-declarations', '-O2', '-DCODING_HANDOFF_TEST', new URL('./native/coding-file-handoff.c', import.meta.url).pathname, '-o', instrumented]);
const f = await fixture(); await fs.writeFile(path.join(f.folder, 'target.txt'), 'before');
const w = await workspace.registerWorkspace(f.root, f.folder), grantId = `ws_${crypto.randomUUID()}`;
await permissions.grantWorkspaceAtRoot(f.root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['read', 'edit'] }); const thread = await workspace.createWorkspaceThread(f.root, w.id);
const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'crash', requestText: 'synthetic crash', grantId, helper: { ...profile, path: instrumented, sha256: workspaceHash(await fs.readFile(instrumented)) }, observe: async m => {
 if (m.type === 'pause' && m.stage === 'after_publish') { const s = await (await import('./codingAgent.js')).readCodingWorkspaceStore(f.root); process.send?.({ ...f, threadId: thread.id, workspaceId: w.id, grantId, helper: s.writes[0].helper }); await new Promise(() => {}); }
} }); if (run.duplicate) throw new Error('duplicate'); const before = await run.read('target.txt'); await run.edit('target.txt', before, 'AI');
