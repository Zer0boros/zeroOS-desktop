import assert from 'node:assert/strict';
import { test, mock, after } from 'node:test';
import * as forms from './codingWorkspaceForms.js';
// Small synthetic caps; no production configuration/activation knob.
const limits = { ...forms.WORKSPACE_LIMITS, canonicalBytes: 32768, artifacts: 2 };
mock.module(new URL('./codingWorkspaceForms.ts', import.meta.url).href, { namedExports: { ...forms, WORKSPACE_LIMITS: limits } });
const { fixture, workspace, coding, permissions, profile, fs, path, home, config } = await import('./codingWorkspace.fixture.js');
const { rootIdentity } = await import('./lifecycleStoreIO.js');
async function turn(root: string, folder: string, key: string) {
 const w = await workspace.registerWorkspace(root, folder), grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['read', 'create', 'edit'] });
 const thread = await workspace.createWorkspaceThread(root, w.id);
 const run = await workspace.beginWorkspaceTurn({ root, threadId: thread.id, expectedRevision: 0, idempotencyId: key, requestText: key, grantId, helper: profile });
 if (run.duplicate) throw new Error('duplicate'); return run;
}
async function files(root: string) {
 const directory = path.join(root, 'coding/tasks/workspace-artifacts');
 const names = await fs.readdir(directory).catch(() => [] as string[]);
 return { names: names.sort(), bytes: (await Promise.all(names.map(n => fs.stat(path.join(directory, n))))).reduce((n, s) => n + s.size, 0) };
}
test('R12-01 protected equal/inside/ancestor and stored invalid authority refuse; disjoint works', async () => {
 const f = await fixture(), elsewhere = await fs.mkdtemp(path.join(home, 'relocated-data-'));
 await fs.cp(f.root, elsewhere, { recursive: true }); await config.writeConfig({ dataRoot: elsewhere });
 const protectedRoot = path.dirname(config.configFilePath()); await fs.mkdir(path.join(protectedRoot, 'inside'), { recursive: true });
 for (const folder of [protectedRoot, path.join(protectedRoot, 'inside'), path.dirname(home), elsewhere, f.root]) {
  if (folder === f.root) continue; // ordinary disjoint from the relocated data root
  await assert.rejects(workspace.registerWorkspace(elsewhere, folder), /protected|overlap/);
 }
 const accepted = await workspace.registerWorkspace(elsewhere, f.folder); assert.equal(accepted.root.path, f.folder);
 const invalid = { id: `ws_${crypto.randomUUID()}`, root: await rootIdentity(path.dirname(home)), registeredAt: 1 };
 await coding.mutateCodingWorkspaceStore(elsewhere, s => { s.workspaces.push(invalid); });
 const input = { id: `ws_${crypto.randomUUID()}`, workspaceId: invalid.id, root: invalid.root, scopes: [{ kind: 'root' as const, path: '' }], operations: ['read', 'create'] as Array<'read' | 'create'> };
 await assert.rejects(permissions.grantWorkspaceAtRoot(elsewhere, input), /protected|overlap/);
 // Historical/fixture grant bypassing registration must also fail freeze/effect.
 const peFile = path.join(elsewhere, 'permissions/store.json'), pe = JSON.parse(await fs.readFile(peFile, 'utf8'));
 pe.revision++; pe.workspaceGrants.push({ ...input, revision: pe.revision, grantedAt: 1, revokedAt: null }); await fs.writeFile(peFile, JSON.stringify(pe));
 await assert.rejects(permissions.freezeWorkspaceGrant(elsewhere, invalid.id, input.id), /protected|overlap/);
 await assert.rejects(permissions.authorizeWorkspaceEffect(elsewhere, { grantId: input.id, grantRevision: pe.revision, workspaceId: invalid.id, root: invalid.root, scopes: input.scopes, operations: input.operations, budgets: { calls: 24, bytes: 24 * 262144 } }, 'create', 'should-not-exist'), /protected|overlap/);
 await assert.rejects(fs.stat(path.join(invalid.root.path, 'should-not-exist')), { code: 'ENOENT' });
});
test('R12-02 accepted/duplicate/concurrent content charged once; refusal cannot allocate', async () => {
 const f = await fixture(), folder2 = await fs.mkdtemp(path.join(home, 'workspace-'));
 const a = await turn(f.root, f.folder, 'a'), b = await turn(f.root, folder2, 'b');
 await fs.writeFile(path.join(f.folder, 'one'), 'a'.repeat(9000)); await fs.writeFile(path.join(folder2, 'same'), 'a'.repeat(9000));
 await Promise.all([a.read('one'), b.read('same')]);
 assert.equal((await coding.readCodingWorkspaceStore(f.root)).artifacts.length, 1); assert.equal((await files(f.root)).bytes, 9000);
 await b.create('two', 'b'.repeat(9000)); const before = await files(f.root);
 for (let i = 0; i < 4; i++) await assert.rejects(a.create(`refused-${i}`, `unique-${i}`), /capacity/);
 assert.deepEqual(await files(f.root), before); assert.equal((await coding.readCodingWorkspaceStore(f.root)).artifacts.length, 2);
 await a.complete(); await b.complete(); await workspace.validateWorkspaceArtifacts(f.root);
});
test('R12-02 metadata plus content bytes bounded independently of artifact count', async () => {
 const f = await fixture(), a = await turn(f.root, f.folder, 'bytes');
 await a.create('one', 'a'.repeat(9000)); const before = await files(f.root), store = await coding.readCodingWorkspaceStore(f.root);
 // Measure actual persisted metadata; path length is included rather than assumed.
 const previous = limits.canonicalBytes; limits.canonicalBytes = Buffer.byteLength(`${JSON.stringify(store, null, 2)}\n`) + before.bytes + 4096;
 try { await assert.rejects(a.create('two', 'b'.repeat(9000)), /capacity/); assert.deepEqual(await files(f.root), before); await a.complete(); }
 finally { limits.canonicalBytes = previous; }
});
test('R12-02 in-flight reservation precedes bytes; concurrent allocation waits for Coding owner', async () => {
 const f = await fixture(), folder2 = await fs.mkdtemp(path.join(home, 'workspace-'));
 const a = await turn(f.root, f.folder, 'inflight-a'), b = await turn(f.root, folder2, 'inflight-b');
 let enter!: () => void, release!: () => void; const entered = new Promise<void>(r => { enter = r; }), barrier = new Promise<void>(r => { release = r; });
 const open = fs.open.bind(fs); let held = false;
 const replacement = mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
  const handle = await open(...args);
  if (!held && String(args[0]).startsWith(path.join(f.root, 'coding/tasks/workspace-artifacts/')) && String(args[0]).includes('.tmp-')) {
   held = true; const sync = handle.sync.bind(handle); mock.method(handle, 'sync', async () => { enter(); await barrier; return sync(); });
  }
  return handle;
 });
 try {
  const first = a.create('one', 'a'.repeat(9000)); await entered;
  const reserved = await coding.readCodingWorkspaceStore(f.root); assert.equal(reserved.artifacts[0].allocation?.state, 'reserved'); assert.equal(reserved.artifacts[0].bytes, 9000);
  assert.equal((await files(f.root)).bytes, 9000); assert.equal((await files(f.root)).names.length, 1);
  let secondDone = false; const second = b.create('two', 'b'.repeat(9000)).then(value => { secondDone = true; return value; });
  await new Promise(r => setTimeout(r, 25)); assert.equal(secondDone, false); assert.equal((await coding.readCodingWorkspaceStore(f.root)).artifacts.length, 1);
  release(); assert.equal((await first).state, 'applied'); assert.equal((await second).state, 'applied');
  assert.equal((await files(f.root)).bytes, 18000); await a.complete(); await b.complete();
 } finally { release(); replacement.mock.restore(); }
});
test('R12-02 same before/new hash charges once and preserves no-op inode', async () => {
 const f = await fixture(), a = await turn(f.root, f.folder, 'noop'); await fs.writeFile(path.join(f.folder, 'one'), 'same');
 const before = await a.read('one'), inode = (await fs.stat(path.join(f.folder, 'one'))).ino;
 assert.equal((await a.edit('one', before, 'same')).state, 'no_change'); assert.equal((await fs.stat(path.join(f.folder, 'one'))).ino, inode);
 assert.equal((await coding.readCodingWorkspaceStore(f.root)).artifacts.length, 1); assert.equal((await files(f.root)).bytes, 4); await a.complete();
});
test('R12-02 exhausted Runtime admission cannot allocate a new payload', async () => {
 const f = await fixture(), a = await turn(f.root, f.folder, 'runtime-cap');
 await fs.writeFile(path.join(f.folder, 'one'), 'same');
 for (let n = 0; n < 24; n++) await a.read('one');
 const before = await files(f.root); await assert.rejects(a.create('refused', 'unique'), /capacity/); assert.deepEqual(await files(f.root), before);
 assert.equal((await coding.readCodingWorkspaceStore(f.root)).artifacts.length, 1); await a.complete();
});
after(() => console.log(`R12_CAPACITY_HOME ${home}`));
