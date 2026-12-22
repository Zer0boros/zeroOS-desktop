import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mock, test } from 'node:test';
const scratch = await fs.mkdtemp(path.join(tmpdir(), 'zeroos-s15-'));
test.after(() => fs.rm(scratch, { recursive: true, force: true }));
let root = scratch;
let failedUnlinks = 0; let promotions = 0; let failPromotion = 0;
mock.module('node:fs/promises', { namedExports: { mkdir: fs.mkdir }, defaultExport: { ...fs,
  unlink: async (file: string) => { if (file.startsWith(root + '/assets/generated/') && failedUnlinks-- > 0) throw Object.assign(new Error('synthetic unlink'), { code: 'EACCES' }); return fs.unlink(file); },
  rename: async (from: string, to: string) => { if (to === root + '/assets/index.json' && ++promotions === failPromotion) throw new Error('synthetic promotion'); return fs.rename(from, to); },
} });
mock.module(new URL('./config.ts', import.meta.url).href, { namedExports: {
  ...await import('./config.js'),
  configFilePath: () => path.join(root, 'config.json'),
  readConfig: async () => ({ dataRoot: root, layoutVersion: 1 }),
} });
mock.module(new URL('./conversationRecall.ts', import.meta.url).href, { namedExports: { indexWorkspace: async () => {}, flushRecallWrites: async () => {} } });
const { assets, createAssetsService, parseAssetsStore } = await import('./assets.js');
const conversations = await import('./conversations.js');
const lifecycle = await import('./assetLifecycle.js');
const { runChatRequest } = await import('./chatRequests.js');
const id = 'asset_img_fixture'; const filename = 'generated/asset_img_fixture.png';
const message = { id: 'm_image', role: 'assistant' as const, content: 'Owner history', createdAt: 1, assetId: id, imageUrl: 'data:image/png;base64,cHJpdmF0ZQ==' };
const chat = (messages = [message]) => ({ id: 'c_fixture', title: 'PRIVATE TITLE', createdAt: 1, updatedAt: 1, messages });
async function fixture() { root = await fs.mkdtemp(path.join(scratch, 'backend-')); failedUnlinks = 0; promotions = 0; failPromotion = 0; await fs.mkdir(path.join(root, 'assets/generated'), { recursive: true }); await fs.writeFile(path.join(root, 'assets', filename), 'synthetic bytes'); await assets.recordGenerated({ id, filename, prompt: 'PRIVATE PROMPT', width: 1, height: 1 }); }
async function store() { return JSON.parse(await fs.readFile(path.join(root, 'assets/index.json'), 'utf8')); }
async function workspaces() { return Promise.all((['user', 'advanced', 'admin'] as const).map(async access => (await conversations.loadWorkspace(access)).workspace)); }
function authority() { return lifecycle.createAssetDeletionAuthority({ assets, workspaces, identity: async () => 'session:' + root }); }
test.beforeEach(fixture);
test('new pending/deleted references are refused by canonical save', async () => { await assets.remove(id); await assert.rejects(conversations.saveWorkspace('user', [chat()], 'c_fixture', 0), /historical|deleted|pending/i); });
test('schema 2 terminal identity survives reload without owner content and reserves id/filename', async () => { await assets.remove(id); const state = await store(); assert.equal(state.schemaVersion, 2); assert.equal(state.history[0].state, 'deleted'); assert.equal(JSON.stringify(state).includes('PRIVATE'), false); const fresh = createAssetsService(async () => root); await assert.rejects(fresh.file(id), /not found/); await assert.rejects(fresh.recordGenerated({ id, filename, prompt: 'new' }), /reserved/); await assert.rejects(fresh.recordGenerated({ id: 'asset_img_new', filename, prompt: 'new' }), /reserved/); });
test('v1 inspection does not rewrite bytes; legacy pending migrates only on retry', async () => { const v1 = { schemaVersion: 1, assets: (await store()).assets }; const file = root + '/assets/index.json'; await fs.writeFile(file, JSON.stringify(v1)); const before = await fs.readFile(file); await assets.list(); await assets.snapshot(); assert.deepEqual(await fs.readFile(file), before); const old = v1.assets[0]; await fs.writeFile(file, JSON.stringify({ schemaVersion: 1, assets: [], pendingDeletes: [{ id, filename, sha256: old.sha256, committedAt: old.createdAt }] })); await assets.remove(id); assert.equal((await store()).history[0].id, id); });
test('pending unlink failure, manual review and proof-bound retry survive reload', async () => { failedUnlinks = 1; assert.equal((await assets.remove(id)).cleanupPending, true); const fresh = createAssetsService(async () => root); await assert.rejects(fresh.file(id), /not found/); await assert.rejects(conversations.saveWorkspace('user', [chat()], 'c_fixture', 0), /historical|deleted|pending/); await fs.writeFile(root + '/assets/' + filename, 'replacement'); assert.equal((await fresh.pendingCleanups())[0].status, 'manual-review-required'); assert.equal((await fresh.remove(id)).cleanupPending, true); assert.equal(await fs.readFile(root + '/assets/' + filename, 'utf8'), 'replacement'); await fs.writeFile(root + '/assets/' + filename, 'synthetic bytes'); assert.equal((await fresh.remove(id)).cleanupPending, false); assert.equal((await store()).history[0].state, 'deleted'); });
test('post-unlink promotion failure reloads pending and settles without rollback', async () => { failPromotion = promotions + 2; await assert.rejects(assets.remove(id), /finalization failed/); assert.equal((await store()).pendingDeletes[0].state, 'deletion_pending'); await assert.rejects(fs.stat(root + '/assets/' + filename), /ENOENT/); failPromotion = 0; const fresh = createAssetsService(async () => root); await fresh.remove(id); assert.equal((await store()).history[0].state, 'deleted'); });
test('prepare inventory is sanitized and stale revision refuses without mutation', async () => { const a = authority(); const prepared = await a.prepare(id); assert.match(prepared.token, /^[a-f0-9]{64}$/); assert.equal(JSON.stringify(prepared).includes(root), false); await conversations.saveWorkspace('user', [chat()], 'c_fixture', 0); await assert.rejects(a.confirm(prepared.token), /changed|stale/i); assert.equal((await assets.list()).length, 1); });
test('confirmed referenced deletion preserves exact history and rejects a new occurrence', async () => { const initial = await conversations.saveWorkspace('user', [chat()], 'c_fixture', 0); const a = authority(); const prepared = await a.prepare(id); assert.equal(prepared.references.length, 1); assert.equal(prepared.references[0].conversationId, 'c_fixture'); await a.confirm(prepared.token); const saved = await conversations.saveWorkspace('user', initial.conversations, 'c_fixture', initial.revision); assert.deepEqual(saved.conversations[0].messages, initial.conversations[0].messages); const copied = { ...chat(), id: 'c_copy' }; await assert.rejects(conversations.saveWorkspace('user', [...saved.conversations, copied], 'c_fixture', saved.revision), /historical/); assert.equal(JSON.stringify(await store()).includes('PRIVATE TITLE'), false); assert.equal(JSON.stringify(await store()).includes('Owner history'), false); });
test('confirmation ordered first rejects racing reference; writer ordered first invalidates preparation', async () => { const a = authority(); const prepared = await a.prepare(id); const deleting = a.confirm(prepared.token); const writing = conversations.saveWorkspace('user', [chat()], 'c_fixture', 0); await deleting; await assert.rejects(writing, /historical/); });
test('legacy unreferenced deletion and mutation share the same boundary', async () => { const a = authority(); const removing = a.removeUnreferenced(id); const saving = conversations.saveWorkspace('user', [chat()], 'c_fixture', 0); await removing; await assert.rejects(saving, /historical/); });
test('legacy endpoint refuses referenced active assets and allows pending referenced cleanup', async () => { await conversations.saveWorkspace('user', [chat()], 'c_fixture', 0); const a = authority(); await assert.rejects(a.removeUnreferenced(id), /referenced/); failedUnlinks = 1; await a.confirm((await a.prepare(id)).token); assert.equal((await a.removeUnreferenced(id)).cleanupPending, false); });
test('S02 generated Image publication to deleted identity fails safely', async () => { const question = { id: 'q', role: 'user' as const, content: 'draw', createdAt: 1 }; await conversations.saveWorkspace('user', [{ ...chat([]), messages: [question] }], 'c_fixture', 0); const origin = { id: 's15-image-' + path.basename(root), access: 'user' as const, conversationId: 'c_fixture', userMessageId: 'q', capability: 'image' as const, mode: 'image' as const }; const result = await runChatRequest(origin, { messages: [question], prompt: 'draw' }, () => true, async () => { await authority().removeUnreferenced(id); return { ok: true, text: 'image', asset: { id } }; }); assert.equal(result.status, 'save_failed'); assert.deepEqual((await conversations.loadWorkspace('user')).workspace.conversations[0].messages, [question]); });
test('parser rejects persisted conversation data and unknown historical states', async () => { await assets.remove(id); const state = await store(); assert.throws(() => parseAssetsStore({ ...state, history: [{ ...state.history[0], title: 'private' }] }), /owner data/); assert.throws(() => parseAssetsStore({ ...state, history: [{ ...state.history[0], state: 'active' }] }), /identity/); });

test('tokens expire, are single-use and reject root/session replacement', async () => {
  let identity = 'session-a'; let clock = 1;
  const a = lifecycle.createAssetDeletionAuthority({ assets, workspaces, identity: async () => identity, now: () => clock });
  const first = await a.prepare(id); identity = 'session-b'; await assert.rejects(a.confirm(first.token), /changed/);
  const second = await a.prepare(id); clock += 300001; await assert.rejects(a.confirm(second.token), /expired/);
  const third = await a.prepare(id); await a.confirm(third.token); await assert.rejects(a.confirm(third.token), /stale/);
});
test('pending/deleted references cannot be changed, duplicated or introduced in another access', async () => {
  const initial = await conversations.saveWorkspace('user', [chat()], 'c_fixture', 0);
  failedUnlinks = 1; await assets.remove(id);
  const saved = await conversations.saveWorkspace('user', initial.conversations, 'c_fixture', initial.revision);
  await assert.rejects(conversations.saveWorkspace('admin', initial.conversations, 'c_fixture', 0), /historical/);
  await assert.rejects(conversations.saveWorkspace('user', [{ ...saved.conversations[0], messages: [message, message] }], 'c_fixture', saved.revision), /historical/);
  await assert.rejects(conversations.saveWorkspace('user', [{ ...saved.conversations[0], messages: [{ ...message, content: 'new content' }] }], 'c_fixture', saved.revision), /historical/);
});
test('failure before admission preserves active metadata and bytes', async () => {
  const before = await fs.readFile(root + '/assets/index.json'); failPromotion = promotions + 1;
  await assert.rejects(authority().removeUnreferenced(id), /promotion/);
  assert.deepEqual(await fs.readFile(root + '/assets/index.json'), before);
  assert.equal(await fs.readFile(root + '/assets/' + filename, 'utf8'), 'synthetic bytes');
});
test('nonregular pending replacement is never removed and remains manual review', async () => {
  failedUnlinks = 1; await assets.remove(id); await fs.unlink(root + '/assets/' + filename);
  await fs.mkdir(root + '/assets/' + filename);
  assert.equal((await assets.pendingCleanups())[0].status, 'manual-review-required');
  assert.equal((await assets.remove(id)).cleanupPending, true);
  assert.equal((await fs.stat(root + '/assets/' + filename)).isDirectory(), true);
});
test('deleted filename reservation covers equivalent relative spellings', async () => {
  await assets.remove(id); await fs.writeFile(root + '/assets/' + filename, 'replacement');
  await assert.rejects(assets.recordGenerated({ id: 'asset_img_alias', filename: 'generated/./asset_img_fixture.png', prompt: 'new' }), /reserved/);
});
test('symlinked generated directory cannot redirect byte deletion outside Asset root', async () => {
  const outside = await fs.mkdtemp(path.join(scratch, 'outside-'));
  await fs.rename(root + '/assets/generated', outside + '/saved');
  await fs.symlink(outside + '/saved', root + '/assets/generated');
  await assert.rejects(assets.remove(id), /symbolic|directory|outside|escape/i);
  assert.equal(await fs.readFile(outside + '/saved/asset_img_fixture.png', 'utf8'), 'synthetic bytes');
});
test('continuation and Project mutation retain historical references through shared authority', async () => {
  const { projects } = await import('./projects.js');
  await projects.create({ id: 'p_fixture', name: 'Synthetic' });
  const initial = await conversations.saveWorkspace('user', [{ ...chat(), projectId: 'p_fixture' }], 'c_fixture', 0);
  // A single authority owns each token.
  const a = authority(); await a.confirm((await a.prepare(id)).token);
  const continued = await conversations.continueConversation('user', 'c_fixture', initial.revision);
  assert.deepEqual(continued.workspace.conversations.find(c => c.id === 'c_fixture')!.messages, [message]);
  const transition = await import('./projectArchiveTransition.js');
  const review = await transition.reviewProjectLifecycle(root, 'p_fixture', 'project-delete');
  await transition.commitProjectLifecycle(root, 'p_fixture', 'project-delete', review.token, []);
  assert.deepEqual((await conversations.loadWorkspace('user')).workspace.conversations.find(c => c.id === 'c_fixture')!.messages, [message]);
});

test('backend prepare/confirm routes require explicit confirmation and return terminal cleanup status', async () => {
  const { handle } = await import('./routes/assets.js');
  const request = async (route: string, body: Record<string, unknown>) => {
    let response: { status: number; body: any } | undefined;
    await handle({ req: { method: 'POST' }, res: {}, url: new URL('http://synthetic' + route), readJson: async () => body,
      sendJson: (_res: unknown, status: number, value: unknown) => { response = { status, body: value }; }, sessionSecret: 'synthetic', streamUpload: async () => 0 } as any);
    return response!;
  };
  await conversations.saveWorkspace('user', [chat()], 'c_fixture', 0);
  assert.equal((await request('/assets/delete', { id, confirm: true })).status, 409);
  const prepared = await request('/assets/delete/prepare', { id }); assert.equal(prepared.status, 200);
  assert.equal((await request('/assets/delete/confirm', { token: prepared.body.data.token })).status, 400);
  assert.equal((await request('/assets/delete/confirm', { token: prepared.body.data.token, confirm: true })).status, 200);
  assert.equal((await request('/assets/delete/confirm', { token: prepared.body.data.token, confirm: true })).status, 409);
  await assert.rejects(assets.file(id), /not found/);
});

test('Asset list derives canonical reference presentation without changing custody or bytes', async () => {
  const { handle } = await import('./routes/assets.js');
  const request = async () => {
    let response: { status: number; body: any } | undefined;
    await handle({ req: { method: 'GET' }, res: {}, url: new URL('http://synthetic/assets'),
      readJson: async () => ({}), sendJson: (_res: unknown, status: number, value: unknown) => { response = { status, body: value }; },
      sessionSecret: 'synthetic', streamUpload: async () => 0 } as any);
    return response!;
  };
  const initial = await conversations.saveWorkspace('user', [chat()], 'c_fixture', 0);
  const bytes = await fs.readFile(root + '/assets/' + filename);
  const before = await fs.readFile(root + '/assets/index.json');
  const listed = await request();
  assert.equal(listed.status, 200);
  assert.equal(listed.body.data[0].presentation.state, 'active');
  assert.equal(listed.body.data[0].presentation.references[0].conversationId, 'c_fixture');
  assert.deepEqual(await fs.readFile(root + '/assets/' + filename), bytes);
  assert.deepEqual(await fs.readFile(root + '/assets/index.json'), before);
  const cleared = await conversations.saveWorkspace('user', [{ ...initial.conversations[0], messages: [] }], 'c_fixture', initial.revision);
  assert.equal(cleared.revision, initial.revision + 1);
  assert.equal((await request()).body.data[0].presentation.state, 'unreferenced');
  await assets.remove(id);
  assert.deepEqual((await request()).body.data, []);
  await assert.rejects(assets.file(id), /not found/);
});

test('Asset presentation follows reviewed Project Archive, Delete and Restore while bytes remain under S15 custody', async t => {
  const { projects } = await import('./projects.js');
  const transition = await import('./projectArchiveTransition.js');
  const { purgeClock } = await import('./purgeClock.js');
  const { handle } = await import('./routes/assets.js');
  t.mock.method(purgeClock, 'requireTime', async () => Date.now());
  const presentation = async () => {
    let response: any;
    await handle({ req: { method: 'GET' }, res: {}, url: new URL('http://synthetic/assets'),
      readJson: async () => ({}), sendJson: (_res: unknown, _status: number, value: unknown) => { response = value; },
      sessionSecret: 'synthetic', streamUpload: async () => 0 } as any);
    assert.equal(response.ok, true, JSON.stringify(response));
    return response.data[0].presentation;
  };
  await projects.create({ id: 'p_fixture', name: 'Atlas' });
  await conversations.saveWorkspace('user', [{ ...chat(), projectId: 'p_fixture' }], 'c_fixture', 0);
  const bytes = await fs.readFile(root + '/assets/' + filename);
  const selected = [{ access: 'user' as const, id: 'c_fixture' }];
  assert.equal((await presentation()).state, 'active');
  const archive = await transition.reviewProjectArchive(root, 'p_fixture');
  await transition.commitProjectArchive(root, 'p_fixture', archive.token, selected);
  assert.equal((await presentation()).state, 'archived');
  const deletion = await transition.reviewProjectLifecycle(root, 'p_fixture', 'project-delete');
  await transition.commitProjectLifecycle(root, 'p_fixture', 'project-delete', deletion.token, selected);
  assert.equal((await presentation()).state, 'deleted');
  const restore = await transition.reviewProjectLifecycle(root, 'p_fixture', 'project-restore');
  await transition.commitProjectLifecycle(root, 'p_fixture', 'project-restore', restore.token, selected);
  assert.equal((await presentation()).state, 'archived');
  const unarchive = await transition.reviewProjectLifecycle(root, 'p_fixture', 'project-unarchive');
  await transition.commitProjectLifecycle(root, 'p_fixture', 'project-unarchive', unarchive.token, selected);
  assert.equal((await presentation()).state, 'active');
  assert.deepEqual(await fs.readFile(root + '/assets/' + filename), bytes);
});

test('Asset list refuses incomplete active custody instead of reporting a complete inventory', async () => {
  const { handle } = await import('./routes/assets.js');
  await fs.unlink(root + '/assets/' + filename);
  let response: { status: number; body: any } | undefined;
  await handle({ req: { method: 'GET' }, res: {}, url: new URL('http://synthetic/assets'),
    readJson: async () => ({}), sendJson: (_res: unknown, status: number, value: unknown) => { response = { status, body: value }; },
    sessionSecret: 'synthetic', streamUpload: async () => 0 } as any);
  assert.equal(response?.status, 409);
  assert.equal(response?.body.ok, false);
  assert.equal(response?.body.data, undefined);
  assert.equal((await store()).assets.length, 1, 'inspection did not change canonical custody');
});

test('Image generation refuses a reserved identity before output work begins', async () => {
  await assets.remove(id);
  await assert.rejects(assets.assertGeneratedIdentityAvailable(id, filename), /reserved/);
  await assert.rejects(assets.assertGeneratedIdentityAvailable('asset_img_new', filename), /reserved/);
});

test('writer cannot commit after confirmation scan begins but before deletion admission', async () => {
  let phase: 'prepare' | 'confirm' = 'prepare';
  let scanned!: () => void; let release!: () => void;
  const entered = new Promise<void>(resolve => { scanned = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  const a = lifecycle.createAssetDeletionAuthority({ assets,
    workspaces: async () => { const snapshots = await workspaces(); if (phase === 'confirm') { scanned(); await hold; } return snapshots; },
    identity: async () => 'session:' + root,
  });
  const prepared = await a.prepare(id);
  phase = 'confirm';
  const confirming = a.confirm(prepared.token);
  await entered;
  let settled = false;
  const writer = conversations.saveWorkspace('user', [chat()], 'c_fixture', 0).finally(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  release();
  await confirming;
  await assert.rejects(writer, /historical/);
  assert.equal((await store()).history[0].state, 'deleted');
});

test('incomplete access inventory fails closed before issuing confirmation', async () => {
  const a = lifecycle.createAssetDeletionAuthority({ assets, workspaces: async () => (await workspaces()).slice(0, 2), identity: async () => 'session:' + root });
  await assert.rejects(a.prepare(id), /complete|access/i);
  await assert.rejects(a.removeUnreferenced(id), /complete|access/i);
  assert.equal((await assets.list()).length, 1);
});

test('Library resolves adopted Coding-only Projects and withholds only images with an unverifiable reference', async () => {
  const { handle } = await import('./routes/assets.js');
  const { projects } = await import('./projects.js');
  const list = async (partial = false) => {
    let response: { status: number; body: any } | undefined;
    await handle({ req: { method: 'GET', headers: { accept: partial ? 'application/vnd.zeroos.verified-images+json' : 'application/json' } },
      res: {}, url: new URL('http://synthetic/assets'), sendJson: (_res: unknown, status: number, body: any) => { response = { status, body }; } } as any);
    assert.ok(response);
    return response;
  };
  await projects.create({ id: 'p_coding', name: 'Coding only' });
  await projects.create({ id: 'p_shared', name: 'Studio copy' });
  const bird = 'asset_img_bird';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQKVgIAAHZAS6uy4ZPAAAAAElFTkSuQmCC', 'base64');
  const filename = 'generated/bird.png';
  await fs.writeFile(path.join(root, 'assets', filename), png);
  await assets.recordGenerated({ id: bird, filename, width: 1, height: 1, prompt: 'synthetic bird' });
  const file = await conversations.workspacePath('user');
  const rows = [
    { ...chat([]), id: 'coding-only', experience: 'zer0', projectId: 'p_coding' },
    { ...chat([]), id: 'ordinary', experience: 'zeroos', projectId: 'p_shared' },
    { ...chat(), id: 'coding-with-image', experience: 'zer0', projectId: 'p_shared' },
  ];
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ schemaVersion: 5, access: 'user', revision: 1, currentId: 'ordinary', savedAt: 1, conversations: rows }));
  assert.equal((await list()).status, 200, 'unsplit legacy Project lookup');
  await conversations.adoptCodingWorkspace('user');
  const codingFile = path.join(root, 'projects/coding-index.json');
  const coding = JSON.parse(await fs.readFile(codingFile, 'utf8'));
  const own = coding.projects.find((p: { id: string }) => p.id === 'p_shared');
  Object.assign(own, { name: 'Coding copy', state: 'archived', archivedAt: 2 });
  await fs.writeFile(codingFile, JSON.stringify(coding));
  for (const partial of [false, true]) {
    const found = await list(partial);
    assert.equal(found.status, 200, 'a Coding-only conversation cannot hide the standalone bird');
    const linked = found.body.data.find((a: { id: string }) => a.id === id);
    assert.equal(linked.presentation.state, 'archived');
    assert.equal(linked.presentation.references[0].projectName, 'Coding copy');
    assert.equal(found.body.data.find((a: { id: string }) => a.id === bird).presentation.state, 'unreferenced');
  }
  // Fault injection: valid file shape but only the ordinary Project now exists.
  coding.projects = coding.projects.filter((p: { id: string }) => p.id !== 'p_shared');
  await fs.writeFile(codingFile, JSON.stringify(coding));
  const before = await fs.readFile(codingFile);
  const strict = await list();
  assert.equal(strict.status, 409);
  assert.equal(strict.body.data, undefined);
  assert.doesNotMatch(strict.body.error.message, /coding-with-image|p_shared/);
  for (let i = 0; i < 2; i++) {
    const verified = await list(true);
    assert.equal(verified.status, 200);
    assert.equal(verified.body.omitted, 'unverified-project');
    assert.deepEqual(verified.body.data.map((a: { id: string }) => a.id), [bird]);
    assert.deepEqual((await assets.file(bird)).bytes, png);
  }
  assert.deepEqual(await fs.readFile(codingFile), before, 'a read cannot adopt, repair or rewrite a Project');
  const deletion = async () => {
    let response: { status: number; body: any } | undefined;
    await handle({ req: { method: 'POST' }, res: {}, url: new URL('http://synthetic/assets/delete'),
      readJson: async () => ({ id, confirm: true }),
      sendJson: (_res: unknown, status: number, body: any) => { response = { status, body }; } } as any);
    assert.ok(response);
    return response;
  };
  const checkRefusal = async () => {
    for (const result of [await list(), await list(true), await deletion()]) {
      assert.equal(result.status, 409);
      assert.equal(result.body.data, undefined);
      assert.match(result.body.error.message, /inventory is incomplete/);
      assert.ok(!result.body.error.message.includes(root));
      assert.doesNotMatch(result.body.error.message, /PRIVATE|ENOENT|coding-user|coding-index/);
    }
    assert.ok((await assets.file(id)).bytes.length > 0);
  };
  await fs.writeFile(codingFile, 'PRIVATE-CONTENT that is not JSON');
  await checkRefusal();
  await fs.writeFile(codingFile, before);
  await fs.unlink(path.join(root, 'conversations/coding-user.json'));
  await checkRefusal();
});
