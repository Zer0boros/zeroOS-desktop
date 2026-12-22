import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';
import { createHash } from 'node:crypto';

const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-skill-publication-')));
const testOs = { ...os, homedir: () => home };
mock.module('node:os', { defaultExport: testOs, namedExports: testOs });
const { partitionFixture } = await import('./contentPartition.fixture.js');
const { resolveContentPartition } = await import('./contentPartition.js');
const { RequiredRootBinding } = await import('./identitySelection.js');
const { createImportedSkills } = await import('./importedSkills.js');
const { importedSkillsConfigurationGuard } = await import('./importedSkillsAdmission.js');
const { runChatRequest } = await import('./chatRequests.js');
const { createGeneratedDocument } = await import('./generatedChatDocument.js');
const conversations = await import('./conversations.js');

test.after(async () => { await conversations.flushConversationWrites(); await fs.rm(home, { recursive: true, force: true }); });

test('the settings guard refuses a changed selected configuration even when its original root still exists', async t => {
  const f = await partitionFixture(t, 'host-local');
  const config = path.join(f.config, 'config.json');
  const raw = await fs.readFile(config);
  const { dev, ino } = await fs.lstat(config);
  const pinned = new RequiredRootBinding({ ...f.binding.selection, configIdentity: [dev, ino], configSha256: createHash('sha256').update(raw).digest('hex') });
  const guard = importedSkillsConfigurationGuard(pinned);
  guard();
  await fs.appendFile(config, '\n');
  assert(await fs.stat(f.root));
  assert.throws(guard, /configuration bytes changed/i);
  assert.throws(importedSkillsConfigurationGuard(pinned), /configuration bytes changed/i);
});

test('only the exact live approved skill reaches a scoped Chat document and disabling it fences publication', async t => {
  const f = await partitionFixture(t, 'host-local');
  const config = path.join(home, '.zeroos');
  const picked = path.join(home, 'picked');
  await fs.mkdir(config, { mode: 0o700 });
  await fs.mkdir(picked, { mode: 0o700 });
  await fs.copyFile(path.join(f.config, 'config.json'), path.join(config, 'config.json'));
  const brief = '# Board report\nPut totals in a table.\n';
  await fs.writeFile(path.join(picked, 'SKILL.md'), brief, { mode: 0o600 });
  const settings = createImportedSkills({ configurationDirectory: () => config, protectedRoots: async () => [f.root],
    pickFolder: async () => ({ cancelled: false, path: picked }) });
  const guard = () => undefined;
  const { preview } = await settings.preview('admin-fixture', guard);
  assert(preview);
  const state = await settings.change({ action: 'activate', token: preview.token, sha256: preview.sha256 }, 'admin-fixture', guard);
  const [approved] = state.skills;
  const scope = await resolveContentPartition(f.ticket, f.binding);
  for (const disable of [false, true]) {
    const initial = (await conversations.loadWorkspace('user')).workspace;
    const { conversationId } = await conversations.createConversation({ version: 1, operationId: `skill-${disable}`,
      access: 'user', experience: 'zeroos', projectId: null, expectedRevision: initial.revision });
    const user = { id: `prompt-${disable}`, role: 'user' as const, content: 'Make a Word document.\nUse skill: Board report', createdAt: 1 };
    await conversations.mutateWorkspace('user', workspace => ({ currentId: conversationId,
      conversations: workspace.conversations.map(chat => chat.id === conversationId ? { ...chat, messages: [user] } : chat) }));
    const origin = { id: `request-${disable}`, access: 'user', conversationId, userMessageId: user.id, capability: 'chat', mode: 'chat' } as const;
    const result = await runChatRequest(origin, { requestId: origin.id, access: origin.access, conversationId, userMessageId: user.id, capability: 'chat',
      messages: [{ id: user.id, role: user.role, content: user.content }] }, () => true, async (signal, current) => {
      assert.equal(current.documentSkill?.name, approved.name);
      assert.equal(current.documentSkill?.text, brief);
      current.documentSkill!.verify();
      const file = await createGeneratedDocument('docx', JSON.stringify({ title: 'Board report', blocks: [{ kind: 'paragraph', text: 'Synthetic result.' }] }), signal, current.checkDocumentText);
      if (disable) await settings.change({ action: 'set-enabled', enabled: false, id: approved.id }, 'admin-fixture', guard);
      return { ok: true, text: 'Created a document.', generatedDocument: file };
    }, undefined, false, undefined, scope);
    const chat = (await conversations.loadWorkspace('user')).workspace.conversations.find(row => row.id === conversationId)!;
    assert.equal(result.status, disable ? 'save_failed' : 'completed', result.message);
    assert.equal(chat.messages.length, disable ? 1 : 2);
    assert.equal(Boolean(chat.messages.at(-1)?.generatedDocument), !disable);
    if (disable) assert.equal(result.assistant?.generatedDocument, undefined);
  }
});
