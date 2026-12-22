import {establishAttachmentSession} from './fixtures/attachmentStudioSession';
import assert from 'node:assert/strict';
import test from 'node:test';
test.before(establishAttachmentSession);
import { conversationEffectivelyActive } from '../src/lib/zeroos/conversationLifecycle.ts';
import { conversationDurability } from '../src/lib/zeroos/conversationApi.ts';
import type { AccessLevel, Conversation, Project } from '../src/lib/zeroos/types.ts';

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); },
  removeItem: (key: string) => { values.delete(key); } };
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
Object.defineProperty(globalThis, 'window', { configurable: true,
  value: { localStorage: storage, sessionStorage: storage, addEventListener: () => undefined } });
const { useZeroOS } = await import('../src/lib/zeroos/store/index.ts');
const accesses = ['user', 'advanced', 'admin'] as const;
const project = (state: 'active' | 'archived' | 'deleted'): Project => ({ id: 'p', name: 'Project', note: '',
  updatedAt: 8, chats: 3, files: 0, memory: 0, agents: 0, tasks: 0, state,
  ...(state === 'archived' ? { archivedAt: 7.5 } : {}),
  ...(state === 'deleted' ? { deletedAt: 100, purgeAfter: 200, beforeDeleteState: 'archived' as const,
    beforeDeleteArchivedAt: 7.5, deletionReceipt: { members: [] } } : {}) });
const chat = (id: string, projectId?: string): Conversation => ({ id, title: id, createdAt: 1,
  updatedAt: 2, ...(projectId ? { projectId } : {}),
  messages: [{ id: `m_${id}`, role: 'user', content: `transcript-${id}`, createdAt: 1,
    assetId: `asset-${id}` }] });
const projectArchiveCause = { kind: 'project' as const, projectId: 'p' };
const json = (data: unknown) => Response.json({ ok: true, data });
const workspace = (access: AccessLevel, conversations: Conversation[], revision = 1) => ({
  schemaVersion: 1 as const, access, revision, savedAt: 1,
  currentId: conversations[0]?.id ?? '', conversations: structuredClone(conversations),
});
async function seed(p: Project, canonical: Record<AccessLevel, Conversation[]>) {
  values.clear();
  const workspaces = {
    user: { conversations: structuredClone(canonical.user), currentId: canonical.user[0]?.id ?? '' },
    advanced: { conversations: structuredClone(canonical.advanced), currentId: canonical.advanced[0]?.id ?? '' },
    admin: { conversations: structuredClone(canonical.admin), currentId: canonical.admin[0]?.id ?? '' },
  };
  for (const access of accesses) {
    conversationDurability.discardRecovery(access);
    await conversationDurability.resolve(access, async () => workspace(access, canonical[access]));
    conversationDurability.discardRecovery(access);
  }
  useZeroOS.setState({ access: 'user', projects: [p], ...workspaces.user, workspaces, diagnostics: [] });
}

test('archived → deleted → archived → active reconciles all canonical member workspaces without refresh', async t => {
  const canonical: Record<AccessLevel, Conversation[]> = {
    user: [{ ...chat('u', 'p'), state: 'archived', archivedAt: 7.5, archiveCause: projectArchiveCause }],
    advanced: [{ ...chat('a', 'p'), state: 'archived', archivedAt: 7.5, archiveCause: projectArchiveCause }, chat('detached')],
    admin: [{ ...chat('d', 'p'), state: 'archived', archivedAt: 7.5, archiveCause: projectArchiveCause }],
  };
  const revisions = { user: 1, advanced: 1, admin: 1 };
  let canonicalProject = project('archived');
  const members = accesses.flatMap(access => canonical[access].filter(c => c.projectId === 'p').map(c => ({ access, id: c.id })));
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/conversations') {
      const access = url.searchParams.get('access') as AccessLevel;
      return json({ exists: true, workspace: { schemaVersion: 1, access, revision: revisions[access],
        savedAt: 1, currentId: canonical[access][0]?.id ?? '', conversations: structuredClone(canonical[access]) } });
    }
    if (url.pathname === '/projects/p/delete-review' || url.pathname === '/projects/p/restore-deleted-review')
      return json({ project: canonicalProject, token: 'fixture', members, revisions });
    if (url.pathname === '/projects/delete') {
      canonicalProject = project('deleted');
      for (const access of accesses) {
        canonical[access] = canonical[access].map(c => c.projectId === 'p'
          ? { ...c, state: 'deleted', deletedAt: 100, purgeAfter: 200, beforeDeleteState: 'archived',
            beforeDeleteArchivedAt: 7.5, beforeDeleteArchiveCause: projectArchiveCause } : c);
        revisions[access]++;
      }
      return json(canonicalProject);
    }
    if (url.pathname === '/projects/p/restore-deleted') {
      canonicalProject = project('archived');
      for (const access of accesses) {
        canonical[access] = canonical[access].map(c => c.projectId === 'p'
          ? { ...chat(c.id, 'p'), state: 'archived', archivedAt: 7.5, archiveCause: projectArchiveCause } : c);
        revisions[access]++;
      }
      return json(canonicalProject);
    }
    if (url.pathname === '/projects/p/restore') {
      canonicalProject = project('active');
      for (const access of accesses) {
        canonical[access] = canonical[access].map(c => c.projectId === 'p'
          ? { ...chat(c.id, 'p'), state: 'active' } : c);
        revisions[access]++;
      }
      return json(canonicalProject);
    }
    throw new Error(`Unexpected request ${url.pathname}`);
  });
  for (const access of accesses) conversationDurability.discardRecovery(access);
  useZeroOS.setState({ access: 'user', projects: [canonicalProject], conversations: [], currentId: '',
    workspaces: { user: { conversations: [], currentId: '' }, advanced: { conversations: [], currentId: '' },
      admin: { conversations: [], currentId: '' } } });
  for (const access of accesses) await useZeroOS.getState().hydrateConversations(access);
  assert.equal(await useZeroOS.getState().deleteProject('p', true), true);
  assert.equal(await useZeroOS.getState().restoreProject('p', true), true);
  assert.equal(useZeroOS.getState().projects[0].state, 'archived');
  assert.equal(await useZeroOS.getState().restoreProject('p'), true);
  assert.equal(useZeroOS.getState().projects[0].state, 'active');
  for (const access of accesses) {
    const browser = useZeroOS.getState().workspaces[access].conversations;
    assert.deepEqual(browser, canonical[access]);
    assert.equal(conversationDurability.get(access).revision, revisions[access]);
    assert.equal(conversationEffectivelyActive(browser.find(c => c.projectId === 'p')!, useZeroOS.getState().projects), true);
  }
  assert.equal(useZeroOS.getState().workspaces.advanced.conversations.find(c => c.id === 'detached')?.projectId, undefined);
});

test('legacy fieldless archived member becomes eligible only after canonical Project Restore', async t => {
  const canonical: Record<AccessLevel, Conversation[]> = { user: [chat('legacy', 'p')], advanced: [], admin: [] };
  await seed(project('archived'), canonical);
  assert.equal(conversationEffectivelyActive(useZeroOS.getState().conversations[0], useZeroOS.getState().projects), false);
  const fetched: AccessLevel[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/projects/p/restore') return json(project('active'));
    if (url.pathname === '/conversations') {
      const access = url.searchParams.get('access') as AccessLevel;
      fetched.push(access);
      return json({ exists: true, workspace: workspace(access, canonical[access], access === 'user' ? 2 : 1) });
    }
    throw new Error(`Unexpected request ${url.pathname}`);
  });
  assert.equal(await useZeroOS.getState().restoreProject('p'), true);
  assert.deepEqual(fetched, accesses);
  assert.deepEqual(useZeroOS.getState().conversations[0], canonical.user[0]);
  assert.equal(conversationEffectivelyActive(useZeroOS.getState().conversations[0], useZeroOS.getState().projects), true);
  assert.equal(conversationDurability.get('user').revision, 2);
});

test('Project-only recovery leaves deleted member chats deleted and detached chats detached', async t => {
  const deletedChat: Conversation = { ...chat('selected', 'p'), state: 'deleted', deletedAt: 100,
    purgeAfter: 200, beforeDeleteState: 'archived', beforeDeleteArchivedAt: 7.5 };
  const canonical: Record<AccessLevel, Conversation[]> = {
    user: [deletedChat], advanced: [chat('excluded')], admin: [],
  };
  await seed(project('deleted'), canonical);
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/projects/p/restore-deleted-review') return json({ project: project('deleted'),
      token: 'fixture', members: [{ access: 'user', id: 'selected' }], revisions: { user: 1, advanced: 1, admin: 1 } });
    if (url.pathname === '/projects/p/restore-deleted') return json(project('archived'));
    if (url.pathname === '/conversations') {
      const access = url.searchParams.get('access') as AccessLevel;
      return json({ exists: true, workspace: workspace(access, canonical[access]) });
    }
    throw new Error(`Unexpected request ${url.pathname}`);
  });
  assert.equal(await useZeroOS.getState().restoreProject('p', false), true);
  assert.equal(useZeroOS.getState().projects[0].state, 'archived');
  assert.deepEqual(useZeroOS.getState().workspaces.user.conversations[0], deletedChat);
  assert.equal(conversationEffectivelyActive(deletedChat, useZeroOS.getState().projects), false);
  assert.equal(useZeroOS.getState().workspaces.advanced.conversations[0].projectId, undefined);
});

test('local recovery created during Restore is retained and prevents a false complete result', async t => {
  const canonical: Record<AccessLevel, Conversation[]> = {
    user: [{ ...chat('member', 'p'), state: 'archived', archivedAt: 7.5, archiveCause: projectArchiveCause }],
    advanced: [], admin: [],
  };
  await seed(project('archived'), canonical);
  let complete!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { complete = resolve; });
  let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/projects/p/restore') { started(); return pending; }
    if (url.pathname === '/conversations') {
      const access = url.searchParams.get('access') as AccessLevel;
      return json({ exists: true, workspace: workspace(access, canonical[access], 2) });
    }
    throw new Error(`Unexpected request ${url.pathname}`);
  });
  const restoring = useZeroOS.getState().restoreProject('p');
  await entered;
  const local = [{ ...canonical.user[0], messages: [...canonical.user[0].messages,
    { id: 'unsaved', role: 'user' as const, content: 'protected local work', createdAt: 3 }] }];
  useZeroOS.setState({ conversations: local, workspaces: { ...useZeroOS.getState().workspaces,
    user: { conversations: local, currentId: 'member' } } });
  conversationDurability.retain('user', local, 'member');
  canonical.user = [{ ...chat('member', 'p'), state: 'active' }];
  complete(json(project('active')));
  assert.equal(await restoring, false);
  assert.deepEqual(useZeroOS.getState().conversations, local);
  assert.match(conversationDurability.export('user'), /protected local work/);
  assert.equal(conversationDurability.get('user').status, 'conflict');
  assert.equal(useZeroOS.getState().projects[0].state, 'active');
  assert.ok(useZeroOS.getState().diagnostics.some(d => d.code === 'ZEROOS-PROJECT-RESTORE-002'));
});

test('failed canonical workspace refresh reports incomplete client recovery', async t => {
  const canonical: Record<AccessLevel, Conversation[]> = {
    user: [{ ...chat('member', 'p'), state: 'archived', archivedAt: 7.5, archiveCause: projectArchiveCause }],
    advanced: [], admin: [],
  };
  await seed(project('archived'), canonical);
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/projects/p/restore') return json(project('active'));
    if (url.pathname === '/conversations') {
      const access = url.searchParams.get('access') as AccessLevel;
      if (access === 'user') return new Response(JSON.stringify({ error: { message: 'synthetic read failure' } }), { status: 503 });
      return json({ exists: true, workspace: workspace(access, canonical[access], 2) });
    }
    throw new Error(`Unexpected request ${url.pathname}`);
  });
  assert.equal(await useZeroOS.getState().restoreProject('p'), false);
  assert.equal(useZeroOS.getState().projects[0].state, 'active');
  assert.equal(useZeroOS.getState().conversations[0].state, 'archived');
  assert.equal(conversationDurability.get('user').status, 'error');
  assert.ok(useZeroOS.getState().diagnostics.some(d => d.code === 'ZEROOS-PROJECT-RESTORE-002'));
});

test('a delayed Restore workspace response cannot overwrite new local work', async t => {
  const canonical: Record<AccessLevel, Conversation[]> = {
    user: [{ ...chat('member', 'p'), state: 'archived', archivedAt: 7.5, archiveCause: projectArchiveCause }],
    advanced: [], admin: [],
  };
  await seed(project('archived'), canonical);
  let complete!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { complete = resolve; });
  let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/projects/p/restore') return json(project('active'));
    if (url.pathname === '/conversations') {
      const access = url.searchParams.get('access') as AccessLevel;
      if (access === 'user') { started(); return pending; }
      return json({ exists: true, workspace: workspace(access, canonical[access], 2) });
    }
    throw new Error(`Unexpected request ${url.pathname}`);
  });
  const restoring = useZeroOS.getState().restoreProject('p');
  await entered;
  const local = [{ ...canonical.user[0], messages: [...canonical.user[0].messages,
    { id: 'new-local', role: 'user' as const, content: 'during refresh', createdAt: 3 }] }];
  useZeroOS.setState({ conversations: local, workspaces: { ...useZeroOS.getState().workspaces,
    user: { conversations: local, currentId: 'member' } } });
  conversationDurability.retain('user', local, 'member');
  complete(json({ exists: true, workspace: workspace('user', [{ ...chat('member', 'p'), state: 'active' }], 2) }));
  assert.equal(await restoring, false);
  assert.deepEqual(useZeroOS.getState().conversations, local);
  assert.equal(conversationDurability.get('user').revision, 1);
  assert.match(conversationDurability.export('user'), /during refresh/);
  assert.ok(useZeroOS.getState().diagnostics.some(d => d.code === 'ZEROOS-PROJECT-RESTORE-002'));
});
