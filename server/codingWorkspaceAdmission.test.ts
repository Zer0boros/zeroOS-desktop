import assert from 'node:assert/strict';
import { test, mock, after } from 'node:test';
import * as forms from './codingWorkspaceForms.js';
const limits: Record<keyof typeof forms.WORKSPACE_LIMITS, number> = { ...forms.WORKSPACE_LIMITS }; // Test-only measured boundary, no production knob.
mock.module(new URL('./codingWorkspaceForms.ts', import.meta.url).href, { namedExports: { ...forms, WORKSPACE_LIMITS: limits } });
const { fixture, coding, workspace, permissions, profile, fs, path, home } = await import('./codingWorkspace.fixture.js');
const { rootIdentity } = await import('./lifecycleStoreIO.js');
test('R13-F4 final serialized metadata admission refuses without poisoning the Coding writer', async () => {
 const f = await fixture(), store = await coding.readCodingWorkspaceStore(f.root);
 // Prospective registration fits with savedAt=1; publication adds 12 bytes.
 const prospective = { ...store, workspaces: [{ id: `ws_${crypto.randomUUID()}`, root: await rootIdentity(f.folder), registeredAt: Date.now() }] };
 limits.canonicalBytes = Buffer.byteLength(`${JSON.stringify(prospective, null, 2)}\n`);
 const before = await fs.readFile(path.join(f.root, 'coding/store.json'));
 await assert.rejects(workspace.registerWorkspace(f.root, f.folder), /capacity/);
 assert.deepEqual(await fs.readFile(path.join(f.root, 'coding/store.json')), before);
 limits.canonicalBytes = forms.WORKSPACE_LIMITS.canonicalBytes;
 const w = await workspace.registerWorkspace(f.root, f.folder); assert.equal(w.root.path, f.folder);
});
test('R13-F4 oversized prospective request refuses without an intent/artifact or global latch', async () => {
 const f = await fixture(), w = await workspace.registerWorkspace(f.root, f.folder), grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(f.root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['create'] });
 const thread = await workspace.createWorkspaceThread(f.root, w.id), store = await coding.readCodingWorkspaceStore(f.root);
 limits.canonicalBytes = Buffer.byteLength(`${JSON.stringify(store, null, 2)}\n`) + 4096;
 const bytes = await fs.readFile(path.join(f.root, 'coding/store.json'));
 const input = { root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'large', requestText: '"'.repeat(8000), grantId, helper: profile };
 await assert.rejects(workspace.beginWorkspaceTurn(input), /capacity/); assert.deepEqual(await fs.readFile(path.join(f.root, 'coding/store.json')), bytes);
 assert.deepEqual(await fs.readdir(f.folder), []); assert.equal((await coding.readCodingWorkspaceStore(f.root)).artifacts.length, 0);
 const next = await workspace.beginWorkspaceTurn({ ...input, idempotencyId: 'small', requestText: 'small' }); if (next.duplicate) throw new Error('duplicate'); await next.stop();
 limits.canonicalBytes = forms.WORKSPACE_LIMITS.canonicalBytes;
});
after(() => console.log(`R13_ADMISSION_HOME ${home}`));
