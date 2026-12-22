import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { mock, test } from 'node:test';

const top = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-s30-trusted-'));
let activeRoot = path.join(top, 'original');
mock.module(new URL('./config.ts', import.meta.url).href, { namedExports: {
  configFilePath: () => path.join(top, 'config.json'), readConfig: async () => ({ dataRoot: activeRoot }),
  writeConfig: async () => { throw new Error('No owner configuration writes permitted in fixture'); },
} });
mock.module(new URL('./semanticRecall.ts', import.meta.url).href, { namedExports: { flushSemanticWrites: async () => {}, semanticRuntimeDependencies: () => [] } });
mock.module(new URL('./mlxRuntime.ts', import.meta.url).href, { namedExports: { mainRuntimeDependencies: () => [] } });
const dataRoot = await import('./dataRoot.js');
const store = await import('./conversations.js');
const { runChatRequest } = await import('./chatRequests.js');
const { qualifyRestoredRoot } = await import('./restoreQualification.js');

test('S30 trusted relocation and restore qualification preserve exact binding bytes without promotion', async () => {
  assert.equal((await dataRoot.create(activeRoot)).ok, true);
  const question = { id: 'q', role: 'user' as const, content: 'synthetic', createdAt: 1 };
  await store.saveWorkspace('user', [{ id: 'c', title: 'Synthetic', createdAt: 1, updatedAt: 1, messages: [question] }], 'c', 0);
  const published = await runChatRequest({ id: 'trusted-persistence', access: 'user', conversationId: 'c', userMessageId: 'q', capability: 'chat', mode: 'chat' },
    { messages: [question] }, () => true, async () => ({ ok: true, text: 'published', sources: [] }));
  assert.equal(published.status, 'completed');
  await store.saveWorkspace('admin', [], '', 0);
  await store.flushConversationWrites();
  const original = await store.workspacePath('user'); const bytes = await fs.readFile(original);
  const temporaryPath = path.join(top, 'zeroos-restore.S30');
  await fs.mkdir(temporaryPath);
  const destination = path.join(temporaryPath, 'ZeroOS');
  const moved = await dataRoot.move(activeRoot, destination, { lifecycle: 'off', configuredRoot: activeRoot,
    configWriter: async next => { activeRoot = next; } });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.deepEqual(await fs.readFile(original), bytes);
  assert.deepEqual(await fs.readFile(await store.workspacePath('user')), bytes);
  const loaded = (await store.loadWorkspace('user')).workspace;
  assert.equal(loaded.conversations[0].messages[1].provenanceOrigin, 'server-recorded');
  // Qualify a temporary synthetic restore root only; no backup/restore command.
  for (const name of ['coding', 'continuity', 'deployment', 'knowledge', 'permissions']) await fs.mkdir(path.join(destination, name), { recursive: true });
  await fs.writeFile(path.join(destination, 'memory/memories.json'), JSON.stringify({ schemaVersion: 1, memories: [], savedAt: 1 }));
  const qualified = await qualifyRestoredRoot({ temporaryPath, root: destination, backupName: 'zeroOS-data-backup-20260919-000000',
    recoveryPoint: { backupSchemaVersion: '2', createdAt: '2026-09-19T00:00:00Z', includedRuntime: false,
      runtimeExcludedByDefault: true, modelsExcluded: true, lifecycleMarkerExcluded: true } });
  assert.equal(qualified.services.find(s => s.service === 'Conversations')?.status, 'PASS');
  assert.deepEqual(await fs.readFile(await store.workspacePath('user')), bytes);
  loaded.conversations[0].messages[1].content = 'rebound after relocation';
  await assert.rejects(store.saveWorkspace('user', loaded.conversations, loaded.currentId, loaded.revision), store.WorkspaceConflict);
});
test.after(async () => { await store.flushConversationWrites(); });
