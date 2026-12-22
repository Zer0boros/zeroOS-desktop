import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { fixture, workspace, permissions, coding, config, profile, fs, path, home } from './codingWorkspace.fixture.js';
import { rootIdentity } from './lifecycleStoreIO.js';

// Removing physical data-root protection must allow these registrations/grants.
test('R13-F1 ancestor-alias protected equal/child/ancestor refuse at every authority boundary', async () => {
 const f = await fixture(), physicalParent = await fs.mkdtemp(path.join(home, 'protected-parent-')), aliasParent = path.join(home, 'alias-parent');
 const original = f.root; f.root = path.join(physicalParent, 'data'); await fs.rename(original, f.root);
 await fs.symlink(path.dirname(f.root), aliasParent);
 const alias = path.join(aliasParent, path.basename(f.root));
 await config.writeConfig({ dataRoot: alias });
 const child = path.join(f.root, 'inside'); await fs.mkdir(child);
 const sentinel = path.join(f.root, 'sentinel'); await fs.writeFile(sentinel, 'protected sentinel');
 const failures: unknown[] = [];
 for (const folder of [f.root, child, physicalParent]) {
  try { await assert.rejects(workspace.registerWorkspace(alias, folder), /protected|overlap/); } catch (e) { failures.push(e); }
  // Only later-gate probes use a synthetic legacy-invalid registration/grant.
  const invalid = { id: `ws_${crypto.randomUUID()}`, root: await rootIdentity(folder), registeredAt: 1 };
  await coding.mutateCodingWorkspaceStore(alias, s => { s.workspaces.push(invalid); });
  const input = { id: `ws_${crypto.randomUUID()}`, workspaceId: invalid.id, root: invalid.root, scopes: [{ kind: 'root' as const, path: '' }], operations: ['read', 'create'] as Array<'read' | 'create'> };
  try { await assert.rejects(permissions.grantWorkspaceAtRoot(alias, input), /protected|overlap/); } catch (e) { failures.push(e); }
  const file = path.join(f.root, 'permissions/store.json'), pe = JSON.parse(await fs.readFile(file, 'utf8'));
  if (!pe.workspaceGrants.some((g: { id: string }) => g.id === input.id)) { pe.revision++; pe.workspaceGrants.push({ ...input, revision: pe.revision, grantedAt: 1, revokedAt: null }); await fs.writeFile(file, JSON.stringify(pe)); }
  try { await assert.rejects(permissions.freezeWorkspaceGrant(alias, invalid.id, input.id), /protected|overlap/); } catch (e) { failures.push(e); }
  const maximum = { grantId: input.id, grantRevision: pe.revision, workspaceId: invalid.id, root: invalid.root, scopes: input.scopes, operations: input.operations, budgets: { calls: 24, bytes: 24 * 262144 } };
  for (const op of ['read', 'create'] as const) try { await assert.rejects(permissions.authorizeWorkspaceEffect(alias, maximum, op, 'sentinel'), /protected|overlap/); } catch (e) { failures.push(e); }
  const thread = await workspace.createWorkspaceThread(alias, invalid.id), messages: unknown[] = [];
  try { await assert.rejects(workspace.beginWorkspaceTurn({ root: alias, threadId: thread.id, expectedRevision: 0, idempotencyId: 'protected', requestText: 'protected', grantId: input.id, helper: profile, observe: async m => { messages.push(m); } }), /protected|overlap/); } catch (e) { failures.push(e); }
  assert.deepEqual(messages, []);
 }
 assert.equal(await fs.readFile(sentinel, 'utf8'), 'protected sentinel');
 const valid = await workspace.registerWorkspace(alias, f.folder), grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(alias, { id: grantId, workspaceId: valid.id, root: valid.root, scopes: [{ kind: 'root', path: '' }], operations: ['read'] });
 const maximum = await permissions.freezeWorkspaceGrant(alias, valid.id, grantId); await permissions.authorizeWorkspaceEffect(alias, maximum, 'read', 'safe');
 await coding.mutateCodingWorkspaceStore(alias, () => {}); // No global writer latch.
 const store = await coding.readCodingWorkspaceStore(alias); assert.equal(store.writes.length, 0); assert.equal(store.artifacts.length, 0); assert.equal(store.reservations.length, 0);
 assert.equal(failures.length, 0, failures.map(String).join('\n'));
});
test('R13-F1 missing physical data authority refuses instead of granting', async () => {
 const { assertWorkspaceRootAllowed } = await import('./codingWorkspaceAuthority.js');
 const f = await fixture(); await assert.rejects(assertWorkspaceRootAllowed(path.join(home, 'missing'), f.folder), /ENOENT/);
});
after(() => console.log(`R13_AUTHORITY_HOME ${home}`));
