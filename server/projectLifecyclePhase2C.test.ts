import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { spawnSync } from 'node:child_process';

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-phase2c-'));
process.env.HOME = home;
const { projects, parseProjectsStore } = await import('./projects.js');
const conversations = await import('./conversations.js');
const { effectiveConversationState } = await import('./conversationLifecycle.js');
const transition = await import('./projectArchiveTransition.js');
const { purgeClock } = await import('./purgeClock.js');
const { dispatchRoutes } = await import('./routes/dispatch.js');
const { handle: projectRoute } = await import('./routes/projects.js');
const { handle: conversationRoute } = await import('./routes/conversations.js');
const { ordinaryOperations } = await import('./ordinaryOperations.js');
const { runChatRequest } = await import('./chatRequests.js');
const root = path.join(home, 'ZeroOS');
const chat = (id: string, projectId?: string) => ({ id, title: id, createdAt: 1, updatedAt: 2,
  ...(projectId ? { projectId } : {}), messages: [{ id: `m_${id}`, role: 'user' as const, content: 'synthetic evidence', createdAt: 1 }] });

test.beforeEach(async () => {
  // Existing lifecycle fixtures isolate transitions; clock authority is exercised in Phase 2D tests.
  mock.method(purgeClock, 'requireTime', async () => Date.now());
  await conversations.flushConversationWrites();
  await projects.flush();
  ordinaryOperations.open('off');
  await fs.rm(root, { recursive: true, force: true });
});
test.afterEach(() => { mock.restoreAll(); });
test.after(async () => { await fs.rm(home, { recursive: true, force: true }); });

test('deleted Project and chat schemas fail closed on missing or malformed deadlines', () => {
  const base = { id: 'p', name: 'P', note: '', updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 };
  assert.throws(() => parseProjectsStore({ schemaVersion: 3, projects: [{ ...base, state: 'deleted', deletedAt: 1 }], savedAt: 1 }));
  assert.throws(() => conversations.parseStoredWorkspace('user', { schemaVersion: 3, access: 'user', conversations: [{ ...chat('c'), state: 'deleted', deletedAt: 1 }], currentId: 'c' }));
});

test('ordinary chat deletion retains identity, transcript, exact deadline and rejects normal write', async () => {
  const initial = await conversations.saveWorkspace('user', [chat('c')], 'c', 0);
  const before = Date.now();
  const deleted = await conversations.transitionConversation('user', 'c', 'deleted', initial.revision);
  const after = Date.now();
  const item = deleted.conversations[0];
  assert.equal(item.id, 'c');
  assert.deepEqual(item.messages, initial.conversations[0].messages);
  assert.equal(item.state, 'deleted');
  assert.ok(item.deletedAt! >= before && item.deletedAt! <= after);
  assert.equal(item.purgeAfter, item.deletedAt! + 30 * 24 * 60 * 60 * 1000);
  assert.equal(effectiveConversationState(item, []), 'deleted');
  assert.deepEqual((await conversations.servingConversations('user', 'active')).conversations, []);
  assert.deepEqual((await conversations.servingConversations('user', 'deleted')).conversations.map(c => c.id), ['c']);
  await assert.rejects(conversations.saveWorkspace('user', [{ ...item, title: 'changed' }], 'c', deleted.revision), /read-only|Restore/);
  const reloaded = (await conversations.loadWorkspace('user')).workspace.conversations[0];
  assert.deepEqual(reloaded, item);
});

test('historical fractional Project archive time survives reviewed Delete and Restore with its legacy member', async () => {
  await projects.create({ id: 'p', name: 'P' });
  await conversations.saveWorkspace('user', [chat('member', 'p')], 'member', 0);
  const projectFile = path.join(root, 'projects/index.json');
  const raw = JSON.parse(await fs.readFile(projectFile, 'utf8'));
  raw.schemaVersion = 2;
  if (raw.conversations) delete raw.conversations[0].experience; // Explicit pre-v5 historical fixture.
  raw.projects[0] = { ...raw.projects[0], state: 'archived', archivedAt: 7.5 };
  await fs.writeFile(projectFile, JSON.stringify(raw));
  assert.equal(parseProjectsStore(raw).projects[0].archivedAt, 7.5);
  const before = (await conversations.loadWorkspace('user')).workspace.conversations[0];
  assert.equal(before.state, undefined);
  const review = await transition.reviewProjectLifecycle(root, 'p', 'project-delete');
  assert.deepEqual(review.members.map(({ access, id }) => ({ access, id })), [{ access: 'user', id: 'member' }]);
  const deleted = await transition.commitProjectLifecycle(root, 'p', 'project-delete', review.token, [{ access: 'user', id: 'member' }]);
  assert.equal(deleted.beforeDeleteArchivedAt, 7.5);
  assert.equal(deleted.purgeAfter, deleted.deletedAt! + 30 * 24 * 60 * 60 * 1000);
  assert.equal((await conversations.loadWorkspace('user')).workspace.conversations[0].beforeDeleteArchivedAt, 7.5);
  const restore = await transition.reviewProjectLifecycle(root, 'p', 'project-restore');
  const restored = await transition.commitProjectLifecycle(root, 'p', 'project-restore', restore.token, [{ access: 'user', id: 'member' }]);
  const member = (await conversations.loadWorkspace('user')).workspace.conversations[0];
  assert.equal(restored.id, 'p');
  assert.equal(restored.archivedAt, 7.5);
  assert.equal(member.id, 'member');
  assert.equal(member.archivedAt, 7.5);
  assert.deepEqual(member.messages, before.messages);
});

test('historical fractional ordinary-chat archive time survives Delete and Restore', async () => {
  await conversations.saveWorkspace('user', [chat('ordinary')], 'ordinary', 0);
  const file = path.join(root, 'conversations/user.json');
  const raw = JSON.parse(await fs.readFile(file, 'utf8'));
  raw.schemaVersion = 2;
  if (raw.conversations) delete raw.conversations[0].experience; // Explicit pre-v5 historical fixture.
  raw.conversations[0] = { ...raw.conversations[0], state: 'archived', archivedAt: 9.5, archiveCause: { kind: 'individual' } };
  await fs.writeFile(file, JSON.stringify(raw));
  assert.equal(conversations.parseStoredWorkspace('user', raw).conversations[0].archivedAt, 9.5);
  const deleted = await conversations.transitionConversation('user', 'ordinary', 'deleted', raw.revision);
  assert.equal(deleted.conversations[0].beforeDeleteArchivedAt, 9.5);
  const restored = await conversations.transitionConversation('user', 'ordinary', 'active', deleted.revision);
  assert.equal(restored.conversations[0].state, 'archived');
  assert.equal(restored.conversations[0].archivedAt, 9.5);
  assert.deepEqual(restored.conversations[0].messages, raw.conversations[0].messages);
});

for (const archivedAt of [0, 7]) test(`historical archive time ${archivedAt} round-trips through Project and chat recovery`, async () => {
  await projects.create({ id: 'p', name: 'P' });
  await conversations.saveWorkspace('user', [chat('member', 'p')], 'member', 0);
  const file = path.join(root, 'projects/index.json');
  const raw = JSON.parse(await fs.readFile(file, 'utf8'));
  raw.schemaVersion = 2;
  if (raw.conversations) delete raw.conversations[0].experience; // Explicit pre-v5 historical fixture.
  raw.projects[0] = { ...raw.projects[0], state: 'archived', archivedAt };
  await fs.writeFile(file, JSON.stringify(raw));
  const deletion = await transition.reviewProjectLifecycle(root, 'p', 'project-delete');
  const deleted = await transition.commitProjectLifecycle(root, 'p', 'project-delete', deletion.token, [{ access: 'user', id: 'member' }]);
  assert.equal(deleted.beforeDeleteArchivedAt, archivedAt);
  const restoration = await transition.reviewProjectLifecycle(root, 'p', 'project-restore');
  const restored = await transition.commitProjectLifecycle(root, 'p', 'project-restore', restoration.token, [{ access: 'user', id: 'member' }]);
  assert.equal(restored.archivedAt, archivedAt);
  assert.equal((await conversations.loadWorkspace('user')).workspace.conversations[0].archivedAt, archivedAt);
});

test('invalid historical archive metadata stays rejected without canonical mutation', async () => {
  const base = { id: 'p', name: 'P', note: '', updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 };
  const ordinary = { ...chat('c'), state: 'archived', archiveCause: { kind: 'individual' } };
  for (const archivedAt of [undefined, -1, '7', null, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => parseProjectsStore({ schemaVersion: 2, projects: [{ ...base, state: 'archived', archivedAt }], savedAt: 1 }));
    assert.throws(() => conversations.parseStoredWorkspace('user', { schemaVersion: 2, access: 'user', currentId: 'c',
      conversations: [{ ...ordinary, archivedAt }] }));
    assert.throws(() => parseProjectsStore({ schemaVersion: 3, projects: [{ ...base, state: 'deleted', deletedAt: 1,
      purgeAfter: 1 + 30 * 24 * 60 * 60 * 1000, beforeDeleteState: 'archived', beforeDeleteArchivedAt: archivedAt,
      deletionReceipt: { members: [] } }], savedAt: 1 }));
    assert.throws(() => conversations.parseStoredWorkspace('user', { schemaVersion: 3, access: 'user', currentId: 'c',
      conversations: [{ ...chat('c'), state: 'deleted', deletedAt: 1, purgeAfter: 1 + 30 * 24 * 60 * 60 * 1000,
        beforeDeleteState: 'archived', beforeDeleteArchivedAt: archivedAt, beforeDeleteArchiveCause: { kind: 'individual' } }] }));
  }
  assert.equal((await projects.list()).projects.length, 0);
  assert.deepEqual((await conversations.loadWorkspace('user')).workspace.conversations, []);
  await assert.rejects(fs.stat(path.join(root, transition.projectArchiveIntentFile)), { code: 'ENOENT' });
});

test('new deletion clocks, deadline and transition time remain strict safe integers', async () => {
  const base = { id: 'p', name: 'P', note: '', updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 };
  const deadline = 30 * 24 * 60 * 60 * 1000;
  for (const [deletedAt, purgeAfter] of [[1.5, 1.5 + deadline], [1, 1.5 + deadline], [-1, -1 + deadline], [1, null]]) {
    assert.throws(() => parseProjectsStore({ schemaVersion: 3, projects: [{ ...base, state: 'deleted', deletedAt, purgeAfter,
      beforeDeleteState: 'archived', beforeDeleteArchivedAt: 7.5, deletionReceipt: { members: [] } }], savedAt: 1 }));
    assert.throws(() => conversations.parseStoredWorkspace('user', { schemaVersion: 3, access: 'user', currentId: 'c',
      conversations: [{ ...chat('c'), state: 'deleted', deletedAt, purgeAfter, beforeDeleteState: 'archived',
        beforeDeleteArchivedAt: 7.5, beforeDeleteArchiveCause: { kind: 'individual' } }] }));
  }
  await projects.create({ id: 'p', name: 'P' });
  const review = await transition.reviewProjectLifecycle(root, 'p', 'project-delete');
  await transition.commitProjectLifecycle(root, 'p', 'project-delete', review.token, []);
  const projectFile = path.join(root, 'projects/index.json');
  const before = await fs.readFile(projectFile);
  const intentFile = path.join(root, transition.projectArchiveIntentFile);
  const intent = JSON.parse(await fs.readFile(intentFile, 'utf8'));
  for (const at of [1.5, -1, '7', null]) {
    await fs.writeFile(intentFile, JSON.stringify({ ...intent, at }));
    await assert.rejects(transition.assertProjectArchiveSettled(root), /malformed/);
    assert.deepEqual(await fs.readFile(projectFile), before);
  }
  await fs.writeFile(intentFile, JSON.stringify(intent));
});

test('fractional historical archive time survives interrupted replay; tampered completed target fails closed', async () => {
  await projects.create({ id: 'p', name: 'P' });
  await conversations.saveWorkspace('user', [chat('member', 'p')], 'member', 0);
  const projectFile = path.join(root, 'projects/index.json');
  const raw = JSON.parse(await fs.readFile(projectFile, 'utf8'));
  raw.schemaVersion = 2;
  if (raw.conversations) delete raw.conversations[0].experience; // Explicit pre-v5 historical fixture.
  raw.projects[0] = { ...raw.projects[0], state: 'archived', archivedAt: 7.5 };
  await fs.writeFile(projectFile, JSON.stringify(raw));
  const review = await transition.reviewProjectLifecycle(root, 'p', 'project-delete');
  const selected = [{ access: 'user', id: 'member' }];
  const moduleUrl = new URL('./projectArchiveTransition.ts', import.meta.url).href;
  const code = `const m=await import(${JSON.stringify(moduleUrl)});await m.commitProjectLifecycle(${JSON.stringify(root)},'p','project-delete',${JSON.stringify(review.token)},${JSON.stringify(selected)},async step=>{if(step==='write:0')process.exit(77)});`;
  const stopped = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(stopped.status, 77, stopped.stderr);
  await assert.rejects(transition.assertProjectArchiveSettled(root), /incomplete/);
  await transition.recoverProjectArchive(root);
  const recovered = (await projects.list()).projects.find(item => item.id === 'p')!;
  const member = (await conversations.loadWorkspace('user')).workspace.conversations[0];
  assert.equal(recovered.beforeDeleteArchivedAt, 7.5);
  assert.equal(member.beforeDeleteArchivedAt, 7.5);
  const before = await fs.readFile(projectFile);
  await transition.recoverProjectArchive(root);
  assert.deepEqual(await fs.readFile(projectFile), before);
  const changed = JSON.parse(before.toString());
  changed.projects[0].name = 'Tampered after completion';
  await fs.writeFile(projectFile, JSON.stringify(changed));
  const tampered = await fs.readFile(projectFile);
  await assert.rejects(transition.commitProjectLifecycle(root, 'p', 'project-delete', review.token, selected), /review changed/);
  assert.deepEqual(await fs.readFile(projectFile), tampered);
});

async function request(routePath: string, body: Record<string, unknown> = {}, method = 'POST') {
  let status = 0; let response: any;
  await dispatchRoutes({ req: { method } as IncomingMessage, res: {} as ServerResponse,
    url: new URL(`http://fixture.invalid${routePath}`), sessionSecret: 'fixture',
    readJson: async () => body, streamUpload: async () => 0,
    sendJson: (_r, code, value) => { status = code; response = value; } }, [projectRoute, conversationRoute]);
  return { status, response };
}

test('stale Recall identity cannot fetch a conversation after canonical expiry purge', async () => {
  const initial = await conversations.saveWorkspace('user', [chat('stale')], 'stale', 0);
  const deleted = await conversations.transitionConversation('user', 'stale', 'deleted', initial.revision);
  const deadline = deleted.conversations[0].purgeAfter!;
  const { PurgeClock } = await import('./purgeClock.js');
  const clock = new PurgeClock(() => ({ wall: deadline, mono: 0, continuous: true }));
  const clockReview = await clock.review(root);
  await clock.confirm(root, clockReview.token);
  assert.equal((await transition.commitExpiryPurge(root, clock)).chats, 1);
  const fetched = await request('/conversations/recall/fetch', {
    access: 'user', sourceAccess: 'user', conversationId: 'stale', messageIds: ['m_stale'],
  });
  assert.equal(fetched.status, 200);
  assert.deepEqual(fetched.response.data.passages, []);
  const searched = await request('/conversations/recall/search', { access: 'user', query: 'synthetic evidence', scope: 'all' });
  assert.equal(searched.status, 200);
  assert.deepEqual(searched.response.data.results, []);
});

test('deleted chat cannot supply Recall, model context or new publication', async () => {
  const initial = await conversations.saveWorkspace('user', [chat('c')], 'c', 0);
  const first = await request('/conversations/recall/search', { access: 'user', query: 'synthetic evidence', scope: 'all' });
  assert.equal(first.status, 200);
  assert.ok(first.response.data.results.some((r: { conversationId: string }) => r.conversationId === 'c'));
  const deleted = await request('/conversations/delete', { access: 'user', conversationId: 'c', expectedRevision: initial.revision });
  assert.equal(deleted.status, 200);
  const active = await request('/conversations?access=user&view=active', {}, 'GET');
  assert.deepEqual(active.response.data.workspace.conversations, []);
  const retained = await request('/conversations?access=user&view=deleted', {}, 'GET');
  assert.deepEqual(retained.response.data.workspace.conversations.map((c: { id: string }) => c.id), ['c']);
  const search = await request('/conversations/recall/search', { access: 'user', query: 'synthetic evidence', scope: 'all' });
  assert.ok(search.response.data.results.every((r: { conversationId: string }) => r.conversationId !== 'c'));
  const fetch = await request('/conversations/recall/fetch', { access: 'user', conversationId: 'c', messageIds: ['m_c'] });
  assert.deepEqual(fetch.response.data.passages, []);
  for (const mode of ['chat', 'reasoning', 'image', 'vision'] as const) {
    let generated = 0;
    const origin = { id: `deleted-${mode}`, access: 'user' as const, conversationId: 'c', userMessageId: 'm_c', capability: mode, mode };
    const outcome = await runChatRequest(origin, { messages: [{ id: 'm_c', role: 'user', content: 'synthetic evidence' }], prompt: 'synthetic evidence', images: [] }, () => true,
      async () => { generated++; return { ok: true, text: 'forbidden' }; });
    assert.equal(outcome.status, 'interrupted'); assert.equal(generated, 0);
  }
});

test('Project delete API requires a reviewed token and never removes canonical chats or Assets', async () => {
  await projects.create({ id: 'p', name: 'P' });
  const initial = await conversations.saveWorkspace('user', [chat('keep', 'p'), chat('remove', 'p')], 'keep', 0);
  const denied = await request('/projects/delete', { id: 'p', deleteChats: true, confirm: true });
  assert.equal(denied.status, 409);
  const review = await request('/projects/p/delete-review');
  assert.equal(review.status, 200);
  const deleted = await request('/projects/delete', { id: 'p', token: review.response.data.token,
    selected: [{ access: 'user', id: 'remove' }], confirm: true });
  assert.equal(deleted.status, 200);
  const workspace = (await conversations.loadWorkspace('user')).workspace;
  assert.equal(workspace.conversations.length, initial.conversations.length);
  assert.equal(workspace.conversations.find(c => c.id === 'keep')?.projectId, undefined);
  assert.equal(workspace.conversations.find(c => c.id === 'keep')?.state, 'active');
  assert.equal(workspace.conversations.find(c => c.id === 'remove')?.state, 'deleted');
  assert.equal((await projects.list()).projects.find(p => p.id === 'p')?.state, 'deleted');
  const stale = await request('/projects/delete', { id: 'p', token: review.response.data.token,
    selected: [], confirm: true });
  assert.equal(stale.status, 409);
  const restoreReview = await request('/projects/p/restore-deleted-review');
  assert.equal(restoreReview.status, 200);
  const restored = await request('/projects/p/restore-deleted', { token: restoreReview.response.data.token,
    selected: [{ access: 'user', id: 'remove' }] });
  assert.equal(restored.status, 200);
  assert.equal((await conversations.loadWorkspace('user')).workspace.conversations.find(c => c.id === 'remove')?.projectId, 'p');
  assert.equal((await conversations.loadWorkspace('user')).workspace.conversations.find(c => c.id === 'keep')?.projectId, undefined);
});

test('deleted Project rejects rename and a new member without changing retained bytes', async () => {
  await projects.create({ id: 'p', name: 'P' });
  const review = await transition.reviewProjectLifecycle(root, 'p', 'project-delete');
  await transition.commitProjectLifecycle(root, 'p', 'project-delete', review.token, []);
  const projectFile = path.join(root, 'projects/index.json');
  const before = await fs.readFile(projectFile);
  await assert.rejects(projects.update('p', { name: 'Changed' }), /read-only/);
  await assert.rejects(conversations.saveWorkspace('user', [chat('new', 'p')], 'new', 0), /incompatible|Restore/);
  assert.deepEqual(await fs.readFile(projectFile), before);
  assert.deepEqual((await conversations.loadWorkspace('user')).workspace.conversations, []);
});

test('Project-only restore leaves deleted members unchanged for later individual Restore', async () => {
  await projects.create({id:'p',name:'P'});
  await conversations.saveWorkspace('user',[chat('c','p')],'c',0);
  const review=await transition.reviewProjectLifecycle(root,'p','project-delete');
  await transition.commitProjectLifecycle(root,'p','project-delete',review.token,[{access:'user',id:'c'}]);
  const deleted=(await conversations.loadWorkspace('user')).workspace.conversations[0];
  const restore=await transition.reviewProjectLifecycle(root,'p','project-restore');
  await transition.commitProjectLifecycle(root,'p','project-restore',restore.token,[]);
  const stillDeleted=(await conversations.loadWorkspace('user')).workspace;
  assert.deepEqual(stillDeleted.conversations[0],deleted);
  assert.equal((await projects.list()).projects[0].state,'active');
  const recovered=await conversations.transitionConversation('user','c','active',stillDeleted.revision);
  assert.equal(recovered.conversations[0].state,'active');
  assert.equal(recovered.conversations[0].projectId,'p');
  assert.deepEqual(recovered.conversations[0].messages,deleted.messages);
  const newReview=await transition.reviewProjectLifecycle(root,'p','project-delete');
  const second=await transition.commitProjectLifecycle(root,'p','project-delete',newReview.token,[{access:'user',id:'c'}]);
  assert.ok(second.deletedAt!>=deleted.deletedAt!);
  assert.equal(second.purgeAfter,second.deletedAt!+30*24*60*60*1000);
});

test('Archive review names linked Recently Deleted chats after Project-only Restore without changing canonical stores', async () => {
  await projects.create({id:'p',name:'P'});
  await projects.create({id:'control',name:'Control'});
  await conversations.saveWorkspace('user',[chat('one','p'),chat('two','p'),chat('ordinary','control')],'one',0);
  const control=await request('/projects/control/archive-review');
  assert.equal(control.status,200);
  assert.deepEqual(control.response.data.members.map((member: {id:string})=>member.id),['ordinary']);
  const oldArchiveReview=await request('/projects/p/archive-review');
  assert.equal(oldArchiveReview.status,200);

  const deletion=await request('/projects/p/delete-review');
  assert.equal(deletion.status,200);
  assert.equal((await request('/projects/delete',{id:'p',token:deletion.response.data.token,
    selected:[{access:'user',id:'one'},{access:'user',id:'two'}],confirm:true})).status,200);
  const beforeRestoration=(await conversations.loadWorkspace('user')).workspace.conversations.filter(c=>c.projectId==='p');
  const restoration=await request('/projects/p/restore-deleted-review');
  assert.equal(restoration.status,200);
  assert.equal((await request('/projects/p/restore-deleted',{token:restoration.response.data.token,selected:[]})).status,200);
  assert.equal((await projects.list()).projects.find(project=>project.id==='p')?.state,'active');
  const workspace=(await conversations.loadWorkspace('user')).workspace;
  const deleted=workspace.conversations.filter(conversation=>conversation.projectId==='p');
  assert.deepEqual(deleted.map(conversation=>conversation.id).sort(),['one','two']);
  assert.deepEqual(deleted,beforeRestoration);
  assert.ok(deleted.every(conversation=>conversation.state==='deleted' && conversation.projectId==='p'
    && Number.isSafeInteger(conversation.purgeAfter) && conversation.purgeAfter!>conversation.deletedAt!));
  const recentlyDeleted=await request('/conversations?access=user&view=deleted',{},'GET');
  assert.equal(recentlyDeleted.status,200);
  assert.deepEqual(recentlyDeleted.response.data.workspace.conversations.map((c: {id:string})=>c.id).sort(),['one','two']);
  const files=['projects/index.json','conversations/user.json',transition.projectArchiveIntentFile];
  const before=await Promise.all(files.map(file=>fs.readFile(path.join(root,file))));
  const blocked=await request('/projects/p/archive-review');
  assert.equal(blocked.status,409);
  assert.equal(blocked.response.code,'ZEROOS-PROJECT-ARCHIVE-DELETED-MEMBERS');
  assert.equal(blocked.response.error.message,
    'This Project still has chats in Recently Deleted. Restore those chats before archiving the Project.');
  assert.equal(blocked.response.data,undefined);
  const staleCommit=await request('/projects/p/archive',{token:oldArchiveReview.response.data.token,
    selected:[{access:'user',id:'one'},{access:'user',id:'two'}]});
  assert.equal(staleCommit.status,409);
  assert.equal(staleCommit.response.code,undefined);
  assert.equal(staleCommit.response.error.message,'Project review changed or is unavailable. Reopen Archive and review again.');
  assert.deepEqual(await Promise.all(files.map(file=>fs.readFile(path.join(root,file)))),before);
  assert.deepEqual((await conversations.loadWorkspace('user')).workspace.conversations.filter(c=>c.projectId==='p'),deleted);

  const first=await conversations.transitionConversation('user','one','active',workspace.revision);
  assert.equal((await request('/projects/p/archive-review')).response.code,'ZEROOS-PROJECT-ARCHIVE-DELETED-MEMBERS');
  await conversations.transitionConversation('user','two','active',first.revision);
  const ready=await request('/projects/p/archive-review');
  assert.equal(ready.status,200);
  assert.deepEqual(ready.response.data.members.map((member: {id:string})=>member.id).sort(),['one','two']);
  assert.equal(typeof ready.response.data.token,'string');
});

test('Delete review identifies linked Recently Deleted members across workspaces after Project-only Restore', async () => {
  await projects.create({id:'p',name:'Same name'});
  await projects.create({id:'control',name:'Same name'});
  await conversations.saveWorkspace('admin',[chat('A','p'),chat('B','p')],'A',0);
  await conversations.saveWorkspace('advanced',[chat('C','p')],'C',0);
  await conversations.saveWorkspace('user',[chat('ordinary','control')],'ordinary',0);
  const initial=await request('/projects/p/delete-review');
  assert.equal(initial.status,200);
  assert.deepEqual(initial.response.data.members.map(({access,id}: {access:string;id:string})=>`${access}:${id}`).sort(),
    ['admin:A','admin:B','advanced:C']);
  const deleted=await request('/projects/delete',{id:'p',token:initial.response.data.token,
    selected:initial.response.data.members.map(({access,id}: {access:string;id:string})=>({access,id})),confirm:true});
  assert.equal(deleted.status,200);
  const originalC=(await conversations.loadWorkspace('advanced')).workspace.conversations[0];
  const restoration=await request('/projects/p/restore-deleted-review');
  assert.equal(restoration.status,200);
  assert.equal((await request('/projects/p/restore-deleted',{token:restoration.response.data.token,selected:[]})).status,200);
  const oldCommit=await request('/projects/delete',{id:'p',token:initial.response.data.token,
    selected:initial.response.data.members.map(({access,id}: {access:string;id:string})=>({access,id})),confirm:true});
  assert.equal(oldCommit.status,409);
  assert.equal(oldCommit.response.code,undefined);
  assert.equal(oldCommit.response.error.message,'Project review changed or is unavailable. Reopen Archive and review again.');
  const admin=(await conversations.loadWorkspace('admin')).workspace;
  const first=await request('/conversations/restore',{access:'admin',conversationId:'A',expectedRevision:admin.revision});
  assert.equal(first.status,200);
  const second=await request('/conversations/restore',{
    access:'admin',conversationId:'B',expectedRevision:first.response.data.workspace.revision});
  assert.equal(second.status,200);
  assert.equal((await projects.list()).projects.find(project=>project.id==='p')?.state,'active');
  const restoredAdmin=(await conversations.loadWorkspace('admin')).workspace.conversations.filter(c=>c.projectId==='p');
  assert.deepEqual(restoredAdmin.map(c=>c.state),['active','active']);
  assert.ok(restoredAdmin.every(c=>c.deletedAt===undefined && c.purgeAfter===undefined && c.beforeDeleteState===undefined));
  const advanced=(await conversations.loadWorkspace('advanced')).workspace;
  assert.equal(advanced.conversations[0].state,'deleted');
  assert.equal(advanced.conversations[0].projectId,'p');
  assert.equal(advanced.conversations[0].deletedAt,originalC.deletedAt);
  assert.equal(advanced.conversations[0].purgeAfter,originalC.purgeAfter);
  const files=['projects/index.json','conversations/user.json','conversations/advanced.json',
    'conversations/admin.json',transition.projectArchiveIntentFile];
  const before=await Promise.all(files.map(file=>fs.readFile(path.join(root,file))));
  const blocked=await request('/projects/p/delete-review');
  assert.equal(blocked.status,409);
  assert.equal(blocked.response.code,'ZEROOS-PROJECT-DELETE-DELETED-MEMBERS');
  assert.equal(blocked.response.error.message,
    'This Project still has chats in Recently Deleted. Restore those chats before deleting the Project.');
  assert.equal(blocked.response.data,undefined);
  const archiveBlocked=await request('/projects/p/archive-review');
  assert.equal(archiveBlocked.status,409);
  assert.equal(archiveBlocked.response.code,'ZEROOS-PROJECT-ARCHIVE-DELETED-MEMBERS');
  assert.equal(archiveBlocked.response.error.message,
    'This Project still has chats in Recently Deleted. Restore those chats before archiving the Project.');
  assert.deepEqual(await Promise.all(files.map(file=>fs.readFile(path.join(root,file)))),before);
  const control=await request('/projects/control/delete-review');
  assert.equal(control.status,200);
  assert.deepEqual(control.response.data.members.map(({access,id}: {access:string;id:string})=>`${access}:${id}`),
    ['user:ordinary']);
  assert.equal(typeof control.response.data.token,'string');
  const resolved=await request('/conversations/restore',{
    access:'advanced',conversationId:'C',expectedRevision:advanced.revision});
  assert.equal(resolved.status,200);
  const ready=await request('/projects/p/delete-review');
  assert.equal(ready.status,200);
  assert.deepEqual(ready.response.data.members.map(({access,id}: {access:string;id:string})=>`${access}:${id}`).sort(),
    ['admin:A','admin:B','advanced:C']);
  assert.equal(typeof ready.response.data.token,'string');
  await projects.update('p',{name:'Renamed'});
  const beforeStale=await Promise.all(files.map(file=>fs.readFile(path.join(root,file))));
  const stale=await request('/projects/delete',{id:'p',token:ready.response.data.token,
    selected:ready.response.data.members.map(({access,id}: {access:string;id:string})=>({access,id})),confirm:true});
  assert.equal(stale.status,409);
  assert.equal(stale.response.code,undefined);
  assert.equal(stale.response.error.message,'Project review changed or is unavailable. Reopen Archive and review again.');
  assert.deepEqual(await Promise.all(files.map(file=>fs.readFile(path.join(root,file)))),beforeStale);
});

test('Delete review does not classify an impossible member lifecycle as linked Recently Deleted', async () => {
  await projects.create({id:'p',name:'P'});
  await conversations.saveWorkspace('user',[chat('deleted','p')],'deleted',0);
  await conversations.saveWorkspace('admin',[chat('bad','p')],'bad',0);
  const deletion=await transition.reviewProjectLifecycle(root,'p','project-delete');
  await transition.commitProjectLifecycle(root,'p','project-delete',deletion.token,
    deletion.members.map(({access,id})=>({access,id})));
  const restoration=await transition.reviewProjectLifecycle(root,'p','project-restore');
  await transition.commitProjectLifecycle(root,'p','project-restore',restoration.token,[]);
  const file=path.join(root,'conversations/admin.json');
  const raw=JSON.parse(await fs.readFile(file,'utf8'));
  raw.conversations[0]={...chat('bad','p'),state:'archived',archivedAt:1,
    archiveCause:{kind:'project',projectId:'p'}};
  await fs.writeFile(file,JSON.stringify(raw));
  const before=await fs.readFile(file);
  const blocked=await request('/projects/p/delete-review');
  assert.equal(blocked.status,400);
  assert.match(blocked.response.error.message,/incompatible Project lifecycle state/);
  assert.notEqual(blocked.response.code,'ZEROOS-PROJECT-DELETE-DELETED-MEMBERS');
  assert.equal(blocked.response.data,undefined);
  assert.deepEqual(await fs.readFile(file),before);
});

test('Archive review does not label an impossible member state as linked Recently Deleted', async () => {
  await projects.create({id:'p',name:'P'});
  await conversations.saveWorkspace('user',[chat('deleted','p'),chat('bad','p')],'deleted',0);
  const deletion=await transition.reviewProjectLifecycle(root,'p','project-delete');
  await transition.commitProjectLifecycle(root,'p','project-delete',deletion.token,
    deletion.members.map(({access,id})=>({access,id})));
  const restoration=await transition.reviewProjectLifecycle(root,'p','project-restore');
  await transition.commitProjectLifecycle(root,'p','project-restore',restoration.token,[]);
  const file=path.join(root,'conversations/user.json');
  const raw=JSON.parse(await fs.readFile(file,'utf8'));
  raw.conversations[1]={...chat('bad','p'),state:'archived',archivedAt:1,
    archiveCause:{kind:'project',projectId:'p'}};
  await fs.writeFile(file,JSON.stringify(raw));
  const before=await fs.readFile(file);
  const blocked=await request('/projects/p/archive-review');
  assert.equal(blocked.status,400);
  assert.match(blocked.response.error.message,/incompatible Project lifecycle state/);
  assert.notEqual(blocked.response.code,'ZEROOS-PROJECT-ARCHIVE-DELETED-MEMBERS');
  assert.equal(blocked.response.data,undefined);
  assert.deepEqual(await fs.readFile(file),before);
});

test('restore refuses an overdue deadline without extending it', async () => {
  await projects.create({ id: 'p', name: 'P' });
  const review = await transition.reviewProjectLifecycle(root, 'p', 'project-delete');
  const deleted = await transition.commitProjectLifecycle(root, 'p', 'project-delete', review.token, []);
  const file = path.join(root, 'projects/index.json');
  const raw = JSON.parse(await fs.readFile(file, 'utf8'));
  raw.projects[0].deletedAt = 0;
  raw.projects[0].purgeAfter = 30 * 24 * 60 * 60 * 1000;
  await fs.writeFile(file, JSON.stringify(raw));
  await assert.rejects(transition.reviewProjectLifecycle(root, 'p', 'project-restore'), /deadline/);
  assert.equal((await projects.list()).projects[0].deletedAt, 0);
  assert.ok(deleted.deletedAt! > 0);
});

test('Restore refuses a deletion receipt that omits a surviving canonical member', async () => {
  await projects.create({ id: 'p', name: 'P' });
  await conversations.saveWorkspace('user', [chat('member', 'p')], 'member', 0);
  const deletion = await transition.reviewProjectLifecycle(root, 'p', 'project-delete');
  await transition.commitProjectLifecycle(root, 'p', 'project-delete', deletion.token, [{ access: 'user', id: 'member' }]);
  const file = path.join(root, 'projects/index.json');
  const raw = JSON.parse(await fs.readFile(file, 'utf8'));
  raw.projects[0].deletionReceipt.members = [];
  await fs.writeFile(file, JSON.stringify(raw));
  await assert.rejects(transition.reviewProjectLifecycle(root, 'p', 'project-restore'), /membership differs/);
  assert.equal((await conversations.loadWorkspace('user')).workspace.conversations[0].state, 'deleted');
});

test('restored explicit Project members can be selectively archived and unarchived', async () => {
  await projects.create({ id: 'p', name: 'P' });
  await conversations.saveWorkspace('user', [chat('member', 'p'), chat('excluded', 'p')], 'member', 0);
  const deletion = await transition.reviewProjectLifecycle(root, 'p', 'project-delete');
  await transition.commitProjectLifecycle(root, 'p', 'project-delete', deletion.token, deletion.members.map(({access,id})=>({access,id})));
  const restoration = await transition.reviewProjectLifecycle(root, 'p', 'project-restore');
  await transition.commitProjectLifecycle(root, 'p', 'project-restore', restoration.token, restoration.members.map(({access,id})=>({access,id})));
  const archive = await transition.reviewProjectArchive(root, 'p');
  await transition.commitProjectArchive(root, 'p', archive.token, [{ access: 'user', id: 'member' }]);
  const archived = (await conversations.loadWorkspace('user')).workspace;
  assert.equal(archived.conversations.find(c=>c.id==='member')?.state, 'archived');
  assert.equal(archived.conversations.find(c=>c.id==='excluded')?.projectId, undefined);
  const restored = await request('/projects/p/restore');
  assert.equal(restored.status, 200);
  assert.equal((await conversations.loadWorkspace('user')).workspace.conversations.find(c=>c.id==='member')?.state, 'active');
});

test('Project unarchive refuses a partial member selection before any canonical write', async () => {
  await projects.create({ id: 'p', name: 'P' });
  await conversations.saveWorkspace('user', [chat('member', 'p')], 'member', 0);
  const archive = await transition.reviewProjectArchive(root, 'p');
  await transition.commitProjectArchive(root, 'p', archive.token, [{ access: 'user', id: 'member' }]);
  const review = await transition.reviewProjectLifecycle(root, 'p', 'project-unarchive');
  const before = await Promise.all(['projects/index.json', 'conversations/user.json']
    .map(file => fs.readFile(path.join(root, file))));
  await assert.rejects(transition.commitProjectLifecycle(root, 'p', 'project-unarchive', review.token, []), /review changed/);
  assert.deepEqual(await Promise.all(['projects/index.json', 'conversations/user.json']
    .map(file => fs.readFile(path.join(root, file)))), before);
});

for (const kind of ['project-delete', 'project-restore'] as const) test(`${kind} interrupted transition recovers without duplicate records`, async () => {
  await projects.create({id:'p',name:'P'});
  for (const access of ['user','advanced','admin'] as const)
    await conversations.saveWorkspace(access,[chat(`member_${access}`,'p')],`member_${access}`,0);
  const selected = (review: { members: {access:'user'|'advanced'|'admin';id:string}[] }) => review.members.map(({access,id})=>({access,id}));
  if (kind==='project-restore') {
    const deletion=await transition.reviewProjectLifecycle(root,'p','project-delete');
    await transition.commitProjectLifecycle(root,'p','project-delete',deletion.token,selected(deletion));
  }
  const review=await transition.reviewProjectLifecycle(root,'p',kind);
  const moduleUrl=new URL('./projectArchiveTransition.ts',import.meta.url).href;
  const commitCode=`await m.commitProjectLifecycle(${JSON.stringify(root)},'p',${JSON.stringify(kind)},${JSON.stringify(review.token)},${JSON.stringify(selected(review))},async step=>{if(step==='write:1')process.exit(77)});`;
  if (kind==='project-restore') {
    const files=['projects/index.json','projects/archive-transition.json','conversations/user.json','conversations/advanced.json','conversations/admin.json'];
    const before=await Promise.all(files.map(file=>fs.readFile(path.join(root,file),'utf8')));
    const unconfirmed=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',`const m=await import(${JSON.stringify(moduleUrl)});${commitCode}`],{cwd:process.cwd(),encoding:'utf8'});
    assert.equal(unconfirmed.status,1,unconfirmed.stderr);
    assert.match(unconfirmed.stderr,/Confirm the computer clock/);
    assert.deepEqual(await Promise.all(files.map(file=>fs.readFile(path.join(root,file),'utf8'))),before);
  }
  const clockCode=kind==='project-restore'
    ? `const {purgeClock}=await import(${JSON.stringify(new URL('./purgeClock.ts',import.meta.url).href)});const clockReview=await purgeClock.review(${JSON.stringify(root)});await purgeClock.confirm(${JSON.stringify(root)},clockReview.token);`
    : '';
  const code=`const m=await import(${JSON.stringify(moduleUrl)});${clockCode}${commitCode}`;
  const stopped=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',code],{cwd:process.cwd(),encoding:'utf8'});
  assert.equal(stopped.status,77,stopped.stderr);
  await assert.rejects(transition.assertProjectArchiveSettled(root),/incomplete/);
  await transition.recoverProjectArchive(root);
  await transition.assertProjectArchiveSettled(root);
  const before=await Promise.all(['projects/index.json','conversations/user.json','conversations/advanced.json','conversations/admin.json']
    .map(file=>fs.readFile(path.join(root,file),'utf8')));
  await transition.recoverProjectArchive(root);
  assert.deepEqual(await Promise.all(['projects/index.json','conversations/user.json','conversations/advanced.json','conversations/admin.json']
    .map(file=>fs.readFile(path.join(root,file),'utf8'))),before);
  assert.equal((await projects.list()).projects.find(p=>p.id==='p')?.state,kind==='project-delete'?'deleted':'active');
});

for (const initialState of ['active', 'archived'] as const) test(`${initialState} Project deletion and restore retain identities across all access stores`, async () => {
  await projects.create({ id: 'p', name: 'P' });
  for (const access of ['user', 'advanced', 'admin'] as const)
    await conversations.saveWorkspace(access, [chat(`member_${access}`, 'p'), chat(`detached_${access}`)], `member_${access}`, 0);
  if (initialState === 'archived') await projects.archive('p');
  const review = await transition.reviewProjectLifecycle(root, 'p', 'project-delete');
  assert.equal(review.members.length, 3);
  const before = Date.now();
  const deleted = await transition.commitProjectLifecycle(root, 'p', 'project-delete', review.token,
    review.members.map(({ access, id }) => ({ access, id })));
  assert.equal(deleted.state, 'deleted');
  assert.equal(deleted.id, 'p');
  assert.equal(deleted.beforeDeleteState, initialState);
  assert.ok(deleted.deletedAt! >= before);
  assert.equal(deleted.purgeAfter, deleted.deletedAt! + 30 * 24 * 60 * 60 * 1000);
  for (const access of ['user', 'advanced', 'admin'] as const) {
    const ws = (await conversations.loadWorkspace(access)).workspace;
    const member = ws.conversations.find(c => c.id === `member_${access}`)!;
    assert.equal(member.state, 'deleted');
    assert.equal(member.projectId, 'p');
    assert.equal(member.messages[0].id, `m_member_${access}`);
    assert.deepEqual((await conversations.servingConversations(access, 'deleted')).conversations.map(c => c.id), [member.id]);
  }
  const reloaded = (await projects.list()).projects.find(p => p.id === 'p')!;
  assert.equal(reloaded.deletedAt, deleted.deletedAt);
  assert.equal(reloaded.purgeAfter, deleted.purgeAfter);
  const restoreReview = await transition.reviewProjectLifecycle(root, 'p', 'project-restore');
  const restored = await transition.commitProjectLifecycle(root, 'p', 'project-restore', restoreReview.token,
    restoreReview.members.map(({ access, id }) => ({ access, id })));
  assert.equal(restored.state, initialState);
  assert.equal(restored.id, 'p');
  assert.equal(restored.deletedAt, undefined);
  for (const access of ['user', 'advanced', 'admin'] as const) {
    const ws = (await conversations.loadWorkspace(access)).workspace;
    const member = ws.conversations.find(c => c.id === `member_${access}`)!;
    assert.equal(member.state, initialState);
    assert.equal(member.projectId, 'p');
    assert.equal(member.messages[0].id, `m_member_${access}`);
  }
});
