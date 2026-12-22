import assert from 'node:assert/strict';
import test from 'node:test';
import type { GeneratedAsset } from './assets.js';
import type { ConversationAccess, ConversationWorkspace, StoredConversation } from './conversations.js';
import type { ProjectRecord } from './projects.js';

type Presentation = { state: 'active' | 'archived' | 'deleted' | 'unreferenced'; references: Array<{ access: string; conversationId: string; projectName?: string; state: string }> };
type Derive = (input: { assets: GeneratedAsset[]; projects: ProjectRecord[]; workspaces: ConversationWorkspace[] }) => { data: Array<GeneratedAsset & { presentation: Presentation }>; withheld: boolean };
const derive = Reflect.get(await import('./assetLifecycle.js'), 'deriveAssetPresentations') as Derive | undefined;

const asset = (id = 'asset_img_one'): GeneratedAsset => ({ id, filename: `generated/${id}.png`, prompt: 'synthetic',
  createdAt: '2026-09-27T00:00:00Z', sha256: 'a'.repeat(64), width: 1, height: 1, source: 'image-generation' });
const project = (id: string, state: ProjectRecord['state'], name = id): ProjectRecord => ({ id, name, note: '',
  updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0, state });
const chat = (id: string, assetId: string, options: Partial<StoredConversation> = {}): StoredConversation => ({
  id, title: `${id} title`, createdAt: 1, updatedAt: 1,
  messages: [{ id: 'm', role: 'assistant', content: 'synthetic', createdAt: 1, assetId }], ...options,
});
const workspace = (access: ConversationAccess, conversations: StoredConversation[] = []): ConversationWorkspace => ({
  schemaVersion: 3, revision: 1, access, currentId: '', conversations, savedAt: 1,
});
const inventory = (user: StoredConversation[] = [], advanced: StoredConversation[] = [], admin: StoredConversation[] = []) =>
  [workspace('user', user), workspace('advanced', advanced), workspace('admin', admin)];

test('complete canonical references determine active, archived, deleted and unreferenced presentation', () => {
  assert.equal(typeof derive, 'function');
  const assets = [asset('asset_img_active'), asset('asset_img_archived'), asset('asset_img_deleted'), asset('asset_img_none')];
  const projects = [project('p_active', 'active'), project('p_archived', 'archived', 'Archived Project'), project('p_deleted', 'deleted')];
  const workspaces = inventory([
    chat('live', 'asset_img_active', { projectId: 'p_active' }),
    chat('legacy-archived', 'asset_img_archived', { projectId: 'p_archived' }),
    chat('gone', 'asset_img_deleted', { projectId: 'p_deleted', state: 'deleted' }),
  ]);
  const { data: rows, withheld } = derive!({ assets, projects, workspaces });
  assert.equal(withheld, false);
  assert.deepEqual(rows.map(row => row.presentation.state), ['active', 'archived', 'deleted', 'unreferenced']);
  assert.equal(rows[1].presentation.references[0].projectName, 'Archived Project');
  assert.deepEqual(rows[3].presentation.references, []);
});

test('strongest reference wins across access workspaces and colliding conversation IDs remain separate', () => {
  assert.equal(typeof derive, 'function');
  const projects = [project('p', 'archived', 'P')];
  const workspaces = inventory(
    [chat('same', 'asset_img_one', { projectId: 'p' })],
    [chat('same', 'asset_img_one', { state: 'deleted' })],
    [chat('same', 'asset_img_one')],
  );
  const [row] = derive!({ assets: [asset()], projects, workspaces }).data;
  assert.equal(row.presentation.state, 'active');
  assert.deepEqual(row.presentation.references.map(ref => [ref.access, ref.conversationId, ref.state]), [
    ['user', 'same', 'archived'], ['advanced', 'same', 'deleted'], ['admin', 'same', 'active'],
  ]);
  assert.equal(derive!({ assets: [asset()], projects, workspaces: inventory(workspaces[0].conversations, workspaces[1].conversations) }).data[0].presentation.state, 'archived');
});

test('missing, repeated or incompatible canonical inventory fails instead of claiming unreferenced or active', () => {
  assert.equal(typeof derive, 'function');
  assert.throws(() => derive!({ assets: [asset()], projects: [], workspaces: inventory().slice(0, 2) }), /incomplete/i);
  assert.throws(() => derive!({ assets: [asset()], projects: [], workspaces: [workspace('user'), workspace('user'), workspace('admin')] }), /incomplete/i);
  assert.deepEqual(derive!({ assets: [asset()], projects: [], workspaces: inventory([chat('missing-project', 'asset_img_one', { projectId: 'missing' })]) }), { data: [], withheld: true });
  assert.deepEqual(derive!({ assets: [asset()], projects: [project('p', 'archived')],
    workspaces: inventory([chat('bad', 'asset_img_one', { projectId: 'p', state: 'active' })]) }), { data: [], withheld: true });
});

test('an unverified reference withholds its whole image but cannot hide an unrelated standalone file', () => {
  const rows = derive!({ assets: [asset('bird'), asset('shared')], projects: [],
    workspaces: inventory([chat('valid', 'shared')], [
      chat('missing-home', 'shared', { projectId: 'lost' }),
      chat('unrelated-chat', 'already-removed-image', { projectId: 'other-lost' }),
    ]) });
  assert.equal(rows.withheld, true);
  assert.deepEqual(rows.data.map(row => [row.id, row.presentation]), [['bird', { state: 'unreferenced', references: [] }]]);
  const noAffectedImage = derive!({ assets: [asset('bird')], projects: [],
    workspaces: inventory([chat('unrelated-chat', 'already-removed-image', { projectId: 'lost' })]) });
  assert.equal(noAffectedImage.withheld, false);
  assert.equal(noAffectedImage.data.length, 1);
});
