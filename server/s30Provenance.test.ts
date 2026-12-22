import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { mock, test } from 'node:test';
import type { RouteContext } from './routes/types.js';
import type { ConversationWorkspace, StoredMessage, StoredConversation } from './conversations.js';
import type { ChatReply } from '../shared/contracts/chatRequest.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-s30-'));
mock.module(new URL('./config.ts', import.meta.url).href, { namedExports: { configFilePath: () => path.join(root, 'config.json'), readConfig: async () => ({ dataRoot: root }) } });
mock.module(new URL('./dataRoot.ts', import.meta.url).href, { namedExports: { acquireDataRootMutation: () => () => {} } });
mock.module(new URL('./semanticRecall.ts', import.meta.url).href, { namedExports: { flushSemanticWrites: async () => {} } });
const store = await import('./conversations.js');
const requests = await import('./chatRequests.js');
const { projects } = await import('./projects.js');
const { handle } = await import('./routes/conversations.js');
const recall = await import('./conversationRecall.js');
const api = await import('../src/lib/zeroos/conversationApi.js');
const { ConversationDurability } = await import('../src/lib/zeroos/conversationDurability.js');
const source = { ref: 'K1', sourceId: 'synthetic', name: 'Synthetic', path: 'synthetic.md', chunkId: 'chunk', ordinal: 1,
  score: 1, excerpt: 'CITATION_ONLY', excerptKind: 'complete' as const, sha256: 'synthetic-version' };
const recalled = { resultId: 'r', conversationId: 'missing', conversationTitle: 'Synthetic history', sourceMessageIds: ['m'],
  matchedMessageId: 'm', timestamp: 1, role: 'user' as const, excerpt: 'RECALL_ONLY', score: 1, rank: 1,
  matchType: 'text' as const, access: 'admin' as const };
let serial = 0;
const question = (): StoredMessage => ({ id: 'q', role: 'user', content: 'question', createdAt: 1 });
const chat = (messages = [question()]) => ({ id: 'c', title: 'Synthetic', createdAt: 1, updatedAt: 1, messages });
type FixtureResponse = { data: { workspace: ConversationWorkspace; conversation: StoredConversation; passages: unknown[] } };
async function route(method: string, pathname: string, body: unknown = {}) {
  let reply!: { status: number; body: FixtureResponse };
  await handle({ req: { method }, res: {}, url: new URL(`http://fixture.invalid${pathname}`),
    readJson: async () => body, sendJson: (_res: unknown, status: number, data: unknown) => { reply = { status, body: data as FixtureResponse }; },
    streamUpload: async () => 0, sessionSecret: 'synthetic' } as unknown as RouteContext);
  return reply;
}
async function load(access = 'user'): Promise<ConversationWorkspace> {
  return (await route('GET', `/conversations?access=${access}`)).body.data.workspace;
}
async function save(w: ConversationWorkspace) {
  return route('POST', '/conversations/save', { access: w.access, expectedRevision: w.revision, conversations: w.conversations, currentId: w.currentId });
}
async function seed(messages = [question()]) {
  const w = await load(); w.conversations = [chat(messages)]; w.currentId = 'c';
  assert.equal((await save(w)).status, 200); return load();
}
async function publish(result: ChatReply = { ok: true, text: 'answer', sources: [source], recall: { results: [recalled] } as ChatReply['recall'] }) {
  const w = await load();
  const origin = { id: `s30_${++serial}`, access: 'user' as const, conversationId: 'c', userMessageId: 'q', capability: 'chat' as const, mode: 'chat' as const };
  const body = { messages: w.conversations[0].messages.map(({ id, role, content }) => ({ id, role, content })) };
  return requests.runChatRequest(origin, body, () => true, async () => result);
}
async function rejectUnchanged(w: ConversationWorkspace) {
  const file = await store.workspacePath(w.access);
  const before = await fs.readFile(file);
  assert.equal((await save(w)).status, 409);
  assert.deepEqual(await fs.readFile(file), before);
}
async function diskSeed(messages: StoredMessage[]) {
  // Historical data is seeded on disk, never through the browser writer.
  await fs.mkdir(path.join(root, 'conversations'), { recursive: true });
  await fs.writeFile(path.join(root, 'conversations/user.json'), JSON.stringify({ schemaVersion: 1, access: 'user', revision: 0,
    currentId: 'c', savedAt: 1, conversations: [chat(messages)] }));
}
test.beforeEach(async () => {
  await store.flushConversationWrites();
  for (const access of ['user', 'advanced', 'admin']) await fs.rm(path.join(root, `conversations/${access}.json`), { force: true });
});
test.after(async () => { await store.flushConversationWrites(); await fs.rm(root, { recursive: true, force: true }); });

for (const field of ['sources', 'recallSources'] as const) {
  for (const role of ['user', 'assistant', 'system'] as const) {
    test(`S30 rejects browser ${field} insertion on ${role}`, async () => {
      const w = await seed();
      w.conversations[0].messages.push({ id: 'invented', role, content: 'forged', createdAt: 2,
        [field]: field === 'sources' ? [source] : [recalled] });
      await rejectUnchanged(w);
    });
  }
  for (const change of ['alter', 'remove', 'copy', 'content', 'role'] as const) {
    test(`S30 completed publication rejects ${field} ${change}`, async () => {
      await seed(); assert.equal((await publish()).status, 'completed');
      const w = await load(); const m = w.conversations[0].messages[1];
      if (change === 'alter') m[field]![0].excerpt = 'forged';
      if (change === 'remove') delete m[field];
      if (change === 'copy') w.conversations[0].messages.push({ ...structuredClone(m), id: 'copy' });
      if (change === 'content') m.content = 'different';
      if (change === 'role') m.role = 'user';
      await rejectUnchanged(w);
    });
  }
}
test('S30 rejects forged origin even on an empty browser reply', async () => {
  const w = await seed(); w.conversations[0].messages.push({ id: 'reply_fake', role: 'assistant', content: 'fake', createdAt: 2,
    ...{ provenanceOrigin: 'server-recorded' } }); await rejectUnchanged(w);
});
test('S30 empty publication binds identity and does not permit later citation insertion', async () => {
  await seed(); const result = await publish({ ok: true, text: 'empty' });
  assert.equal(result.status, 'completed');
  assert.equal((result.assistant as unknown as Record<string, unknown>).provenanceOrigin, 'server-recorded');
  for (const field of ['sources', 'recallSources'] as const) {
    const w = await load(); Object.assign(w.conversations[0].messages[1], { [field]: field === 'sources' ? [source] : [recalled] });
    await rejectUnchanged(w);
  }
});
test('S30 origin survives old-client omission and unrelated metadata edits', async () => {
  await seed(); await publish(); const w = await load();
  delete (w.conversations[0].messages[1] as unknown as Record<string, unknown>).provenanceOrigin;
  const project = await projects.create({ name: 'Synthetic provenance fixture' });
  Object.assign(w.conversations[0], { title: 'Renamed', pinned: true, projectId: project.id });
  assert.equal((await save(w)).status, 200);
  const saved = await load(); assert.equal(saved.conversations[0].title, 'Renamed');
  assert.equal((saved.conversations[0].messages[1] as unknown as Record<string, unknown>).provenanceOrigin, 'server-recorded');
  assert.deepEqual(saved.conversations[0].messages[1].sources, [source]);
});
test('S30 before-image survives an in-place queued transform', async () => {
  await seed(); await publish();
  await assert.rejects(store.mutateWorkspace('user', current => {
    current.conversations[0].messages[1].sources![0].excerpt = 'in-place forgery';
    return current;
  }), store.WorkspaceConflict);
  assert.equal((await load()).conversations[0].messages[1].sources![0].excerpt, source.excerpt);
});
test('S30 rejects transfers across conversation and access identities', async () => {
  await seed(); await publish(); const w = await load();
  w.conversations.push({ ...chat([w.conversations[0].messages[1]]), id: 'other' }); await rejectUnchanged(w);
  const other = await load('admin'); other.conversations = w.conversations;
  assert.equal((await save(other)).status, 409); assert.equal((await load('admin')).conversations.length, 0);
});
test('S30 allows deletion and uncited editing but rejects resurrection', async () => {
  const initial = await seed(); initial.conversations[0].messages[0].content = 'edited';
  assert.equal((await save(initial)).status, 200); await publish(); const before = await load();
  const deleted = structuredClone(before); deleted.conversations[0].messages.pop();
  deleted.conversations[0].messages.push({ id: 'replacement', role: 'assistant', content: 'uncited replacement', createdAt: 3 });
  assert.equal((await save(deleted)).status, 200);
  before.revision = (await load()).revision; await rejectUnchanged(before);
  const whole = await load();
  const removal = await route('POST', '/conversations/delete', { access: 'user', conversationId: 'c', expectedRevision: whole.revision });
  assert.equal(removal.status, 200);
  assert.equal(removal.body.data.workspace.conversations[0].state, 'deleted');
  assert.deepEqual(removal.body.data.workspace.conversations[0].messages, whole.conversations[0].messages);
});
test('S30 legacy claims round-trip without promotion or startup rewrite', async () => {
  await diskSeed([{ id: 'reply_legacy', role: 'assistant', content: 'old', createdAt: 1, sources: [source], recallSources: [recalled] }]);
  const before = await fs.readFile(path.join(root, 'conversations/user.json'));
  const w = await load(); assert.deepEqual(await fs.readFile(path.join(root, 'conversations/user.json')), before);
  w.conversations[0].title = 'Changed title'; assert.equal((await save(w)).status, 200);
  const m = (await load()).conversations[0].messages[0];
  assert.equal((m as unknown as Record<string, unknown>).provenanceOrigin, undefined);
  assert.deepEqual(m.sources, [source]); assert.deepEqual(m.recallSources, [recalled]);
  Object.assign(w.conversations[0].messages[0], { provenanceOrigin: 'server-recorded' }); w.revision = (await load()).revision;
  await rejectUnchanged(w);
});
test('S30 duplicate legacy IDs allow unchanged groups and unrelated edits; reject changed/expanded binding', async () => {
  await diskSeed([{ id: 'dup', role: 'assistant', content: 'one', createdAt: 1, sources: [source] },
    { id: 'dup', role: 'assistant', content: 'two', createdAt: 2, recallSources: [recalled] }, question()]);
  let w = await load(); w.conversations[0].title = 'unrelated'; w.conversations[0].messages[2].content = 'uncited edit';
  assert.equal((await save(w)).status, 200);
  w = await load(); w.conversations[0].messages[0].content = 'changed'; await rejectUnchanged(w);
  w = await load(); w.conversations[0].messages.push(structuredClone(w.conversations[0].messages[0])); await rejectUnchanged(w);
  w = await load(); w.conversations[0].messages.reverse(); await rejectUnchanged(w);
  w = await load(); w.conversations[0].messages = [question()]; assert.equal((await save(w)).status, 200);
});
test('S30 a new duplicate cannot ambiguate a previously unique protected reply', async () => {
  await seed(); await publish(); const w = await load();
  w.conversations[0].messages.push({ ...question(), id: w.conversations[0].messages[1].id }); await rejectUnchanged(w);
});
test('S30 queued writes compare current canonical state and reject stale revisions', async () => {
  await seed(); await publish(); const w = await load();
  const a = structuredClone(w); a.conversations[0].title = 'A';
  const b = structuredClone(w); b.conversations[0].title = 'B';
  const results = await Promise.all([save(a), save(b)]);
  assert.deepEqual(results.map(r => r.status).sort((x, y) => x - y), [200, 409]);
  const winner = results[0].status === 200 ? a : b;
  const stored = await load();
  assert.equal(stored.conversations[0].title, winner.conversations[0].title);
  assert.deepEqual(stored.conversations[0].messages[1].sources, [source]);
});
test('S30 continuation retains original binding and creates no copied reply', async () => {
  await seed(); await publish(); const w = await load();
  const result = await route('POST', '/conversations/continue', { access: 'user', sourceConversationId: 'c', expectedRevision: w.revision });
  assert.equal(result.status, 200); assert.deepEqual(result.body.data.conversation.messages, []);
  assert.deepEqual((await load()).conversations.find(c => c.id === 'c')!.messages, w.conversations[0].messages);
});
test('S30 real client helper retains rejected candidate, reload recovery and export', async () => {
  await seed(); await publish();
  const transport = mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input)); const reply = await route(init?.method ?? 'GET', url.pathname + url.search, init?.body ? JSON.parse(String(init.body)) : {});
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
  try {
    const values = new Map<string, string>();
    const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); } };
    const page = new ConversationDurability(api.saveConversationWorkspace, storage);
    const remote = (await api.loadConversationWorkspace('user')).workspace;
    assert.equal(page.accept('user', remote, page.ticket('user')), true);
    remote.conversations[0].title = 'Allowed';
    assert.ok(await page.save('user', remote.conversations, remote.currentId));
    remote.conversations[0].messages[1].sources![0].excerpt = 'UNSAVED_FORGERY';
    assert.equal(await page.save('user', remote.conversations, remote.currentId), undefined);
    assert.equal(page.get('user').status, 'conflict'); assert.match(page.export('user'), /UNSAVED_FORGERY/);
    const reloaded = new ConversationDurability(api.saveConversationWorkspace, storage);
    assert.equal(reloaded.get('user').restored, true); assert.match(reloaded.export('user'), /UNSAVED_FORGERY/);
    await reloaded.resolve('user', async () => (await api.loadConversationWorkspace('user')).workspace);
    assert.match(reloaded.export('user'), /UNSAVED_FORGERY/);
    assert.equal((await load()).conversations[0].messages[1].sources![0].excerpt, source.excerpt);
  } finally { transport.mock.restore(); }
});
test('S30 failed atomic publication never issues durable origin or grants recovery saves', async () => {
  await seed(); const rename = mock.method(fs, 'rename', async () => { throw new Error('synthetic atomic failure'); });
  let result;
  try { result = await publish(); } finally { rename.mock.restore(); }
  assert.equal(result.status, 'save_failed'); assert.equal((result.assistant as unknown as Record<string, unknown>).provenanceOrigin, undefined);
  const w = await load(); assert.equal(w.conversations[0].messages.length, 1);
  w.conversations[0].messages.push(result.assistant!); await rejectUnchanged(w);
  assert.equal((await publish()).status, 'completed');
});
test('S30 cancelled request publishes nothing and releases ownership', async () => {
  const w = await seed(); const id = `cancel_${++serial}`;
  let enter!: () => void; let release!: () => void;
  const entered = new Promise<void>(r => { enter = r; }); const gate = new Promise<void>(r => { release = r; });
  const p = requests.runChatRequest({ id, access: 'user', conversationId: 'c', userMessageId: 'q', capability: 'chat', mode: 'chat' },
    { messages: w.conversations[0].messages }, () => true, async () => { enter(); await gate; return { ok: true, text: 'cancelled', sources: [source] }; });
  await entered; requests.cancelOwnedChatRequest(id); release(); assert.equal((await p).status, 'cancelled');
  assert.equal((await load()).conversations[0].messages.length, 1); assert.equal((await publish()).status, 'completed');
});
test('S30 actual fresh process retains origin and rejects completed citation changes', async () => {
  await seed(); await publish(); await store.flushConversationWrites();
  const script = `import assert from 'node:assert/strict'; import {mock} from 'node:test';
    mock.module(${JSON.stringify(new URL('./config.ts', import.meta.url).href)}, {namedExports:{configFilePath:()=>${JSON.stringify(path.join(root, 'config.json'))},readConfig:async()=>({dataRoot:${JSON.stringify(root)}})}});
    mock.module(${JSON.stringify(new URL('./dataRoot.ts', import.meta.url).href)}, {namedExports:{acquireDataRootMutation:()=>()=>{}}});
    mock.module(${JSON.stringify(new URL('./semanticRecall.ts', import.meta.url).href)}, {namedExports:{flushSemanticWrites:async()=>{}}});
    const s=await import(${JSON.stringify(new URL('./conversations.ts', import.meta.url).href)});
    const w=(await s.loadWorkspace('user')).workspace; assert.equal(w.conversations[0].messages[1].provenanceOrigin,'server-recorded');
    w.conversations[0].messages[1].sources[0].excerpt='restart forgery';
    await assert.rejects(s.saveWorkspace('user',w.conversations,w.currentId,w.revision),s.WorkspaceConflict);
    console.log('fresh-process binding PASS');`;
  assert.match(execFileSync(process.execPath, ['--experimental-test-module-mocks', '--import', 'tsx', '--input-type=module', '-e', script], { encoding: 'utf8' }), /fresh-process binding PASS/);
});
test('S30 Recall consumes canonical content, never citation claims as authority', async () => {
  await seed(); await publish(); const w = await load();
  const passages = recall.fetchPassages(w.conversations, [{ conversationId: 'c', messageIds: [w.conversations[0].messages[1].id] }]);
  const context = recall.buildRecallContext(passages.passages);
  assert.match(context, /answer/); assert.doesNotMatch(context, /CITATION_ONLY|RECALL_ONLY/);
  const absent = await route('POST', '/conversations/recall/fetch', { access: 'user', sourceAccess: 'admin', conversationId: 'missing', messageIds: ['m'] });
  assert.deepEqual(absent.body.data.passages, []);
});

test('S30 legacy bundles independently reject alteration/removal and protect role/content', async () => {
  for (const field of ['sources', 'recallSources'] as const) {
    await diskSeed([{ id: 'legacy', role: 'assistant', content: 'old', createdAt: 1,
      [field]: field === 'sources' ? [source] : [recalled] }]);
    for (const change of ['remove', 'alter', 'content', 'role']) {
      const w = await load(); const m = w.conversations[0].messages[0];
      if (change === 'remove') delete m[field];
      if (change === 'alter') m[field]![0].excerpt = 'forged';
      if (change === 'content') m.content = 'rebound';
      if (change === 'role') m.role = 'system';
      await rejectUnchanged(w);
    }
  }
});
test('S30 structural validation still rejects malformed citations without committing', async () => {
  await seed(); await publish(); const w = await load();
  Object.assign(w.conversations[0].messages[1].sources![0], { score: 'invalid' });
  const file = await store.workspacePath('user'); const before = await fs.readFile(file);
  assert.equal((await save(w)).status, 400); assert.deepEqual(await fs.readFile(file), before);
});
test('S30 normalized key order and uncited duplicate legacy edits remain functional', async () => {
  await diskSeed([question(), { ...question(), content: 'another old uncited row' }]);
  const w = await load(); w.conversations[0].messages[0].content = 'uncited edit';
  assert.equal((await save(w)).status, 200);
  await diskSeed([{ id: 'legacy', role: 'assistant', content: 'old', createdAt: 1, sources: [source] }]);
  const reordered = await load();
  reordered.conversations[0].messages[0].sources![0] = Object.fromEntries(Object.entries(source).reverse()) as typeof source;
  assert.equal((await save(reordered)).status, 200);
});
test('S30 pending publication permits metadata, rejects browser append, rejoins and issues once', async () => {
  const w = await seed(); const id = `race_${++serial}`;
  let enter!: () => void; let release!: () => void; let calls = 0;
  const entered = new Promise<void>(r => { enter = r; }); const gate = new Promise<void>(r => { release = r; });
  const origin = { id, access: 'user' as const, conversationId: 'c', userMessageId: 'q', capability: 'chat' as const, mode: 'chat' as const };
  const body = { messages: w.conversations[0].messages };
  const generate = async () => { calls++; enter(); await gate; return { ok: true, text: 'owned', sources: [source] }; };
  const pending = requests.runChatRequest(origin, body, () => true, generate); await entered;
  const rejoined = requests.runChatRequest(origin, body, () => true, generate);
  const metadata = await load(); metadata.conversations[0].title = 'retained'; assert.equal((await save(metadata)).status, 200);
  const forged = await load(); forged.conversations[0].messages.push({ id: 'reply_forged', role: 'assistant', content: 'forged', createdAt: 1, sources: [source] });
  await rejectUnchanged(forged); release();
  const [a, b] = await Promise.all([pending, rejoined]); assert.deepEqual(a, b); assert.equal(a.status, 'completed');
  assert.equal(calls, 1); const final = await load(); assert.equal(final.conversations[0].title, 'retained');
  assert.equal(final.conversations[0].messages.length, 2); assert.equal(final.conversations[0].messages[1].provenanceOrigin, 'server-recorded');
  const retried = await requests.runChatRequest(origin, body, () => true, generate); assert.deepEqual(retried, a); assert.equal(calls, 1);
});
test('S30 explicit empty arrays protect against both later addition and reply rebinding', async () => {
  await seed(); await publish({ ok: true, text: 'empty', sources: [], recall: { results: [] } as unknown as ChatReply['recall'] });
  const w = await load(); assert.deepEqual(w.conversations[0].messages[1].sources, []);
  assert.deepEqual(w.conversations[0].messages[1].recallSources, []);
  w.conversations[0].messages[1].content = 'different empty reply'; await rejectUnchanged(w);
});

test('S30 exact duplicate group round-trip preserves omitted origins without choosing one matching ID', async () => {
  await diskSeed([{ id: 'dup', role: 'assistant', content: 'issued', createdAt: 1, sources: [source], provenanceOrigin: 'server-recorded' },
    { id: 'dup', role: 'assistant', content: 'legacy', createdAt: 2, recallSources: [recalled] }]);
  let w = await load(); delete w.conversations[0].messages[0].provenanceOrigin;
  w.conversations[0].title = 'old client metadata edit'; assert.equal((await save(w)).status, 200);
  w = await load(); assert.equal(w.conversations[0].messages[0].provenanceOrigin, 'server-recorded');
  assert.equal(w.conversations[0].messages[1].provenanceOrigin, undefined);
  w.conversations[0].messages.reverse(); await rejectUnchanged(w);
});
