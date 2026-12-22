import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationDurability, type WorkspacePayload } from '../src/lib/zeroos/conversationDurability';
import type { Conversation } from '../src/lib/zeroos/types';

const key = 'zeroos-chat-recovery-user';
const message = (id: string, content: string, role: 'user' | 'assistant' = 'user') =>
  ({ id, role, content, createdAt: 1 } as const);
const chat = (id: string, messages = [message(`${id}-old`, 'old')]): Conversation =>
  ({ id, title: id, createdAt: 1, updatedAt: 1, messages });
const workspace = (revision: number, conversations: Conversation[], access: 'user' | 'admin' = 'user'): WorkspacePayload =>
  ({ schemaVersion: 1, access, revision, currentId: conversations[0]?.id ?? '', conversations, savedAt: 1 });
function disk() {
  const values = new Map<string, string>();
  let failWrites = false;
  return {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => { if (failWrites) throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' }); values.set(k, v); },
    removeItem: (k: string) => { values.delete(k); },
    read: (k = key) => values.get(k) ?? null,
    copy: (from: string, to: string) => { const v = values.get(from); if (v) values.set(to, v); },
    fail: () => { failWrites = true; },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('one unsaved turn writes only changed work while canonical save still receives the full workspace', async () => {
  const run = async (unrelatedBytes: number) => {
    const unrelated = chat('old-image', [message('image', '')]);
    unrelated.messages[0].imageUrl = `data:image/png;base64,${'A'.repeat(unrelatedBytes)}`;
    const baseline = workspace(7, [chat('active'), unrelated]);
    const next = structuredClone(baseline.conversations);
    next[0].messages.push(message('new-user', 'synthetic unsaved question'));
    const pending = deferred<WorkspacePayload>();
    const storage = disk();
    const sent: { conversations: Conversation[]; revision: number }[] = [];
    const durability = new ConversationDurability(async (_access, conversations, _currentId, revision) => {
      sent.push({ conversations: structuredClone(conversations), revision });
      return pending.promise;
    }, storage);
    assert.equal(durability.accept('user', baseline, durability.ticket('user')), true);
    const saving = durability.save('user', next, 'active');
    const raw = storage.read();
    assert.ok(raw, 'a browser recovery record is present while the server save is outstanding');
    assert.ok(raw.includes('synthetic unsaved question'));
    assert.ok(!raw.includes('data:image/png'), 'unrelated canonical image history is excluded');
    assert.ok(!raw.includes('old-image'), 'unrelated canonical conversation is excluded');
    assert.equal(sent.length, 0, 'queued server save begins on a later microtask');
    await Promise.resolve();
    assert.deepEqual(sent, [{ conversations: next, revision: 7 }], 'server save keeps the full workspace');
    pending.resolve(workspace(8, next));
    await saving;
    assert.equal(storage.read(), null, 'matching acknowledgement removes the sparse candidate');
    return Buffer.byteLength(raw, 'utf8');
  };
  const small = await run(1000);
  const huge = await run(1_000_000);
  assert.equal(huge, small, 'unrelated library growth cannot enlarge the recovery record');
});

test('failed save reload keeps the unsaved turn separate from unrelated canonical conversations', async () => {
  const storage = disk();
  const baseline = workspace(4, [chat('active'), chat('unrelated')]);
  const changed = structuredClone(baseline.conversations);
  changed[0].messages.push(message('question', 'recover this exact question'));
  const first = new ConversationDurability(async () => { throw new Error('offline'); }, storage);
  first.accept('user', baseline, first.ticket('user'));
  await first.save('user', changed, 'active');
  assert.equal(first.get('user').status, 'error');
  assert.ok(storage.read());
  const restarted = new ConversationDurability(async () => { throw new Error('unused'); }, storage);
  assert.equal(restarted.canEdit('user'), false);
  assert.ok(restarted.export('user').includes('recover this exact question'));
  const canonical = structuredClone(baseline);
  let adopted: WorkspacePayload | null = null;
  await restarted.resolve('user', async () => canonical, remote => { adopted = remote; });
  assert.deepEqual(adopted, canonical, 'server authority is adopted without replacing unrelated conversations');
  assert.ok(restarted.export('user').includes('recover this exact question'));
  assert.ok(storage.read(), 'the recovery copy remains after loading canonical state');
  const copy = new ConversationDurability(async () => { throw new Error('unused'); }, storage);
  assert.ok(copy.export('user').includes('recover this exact question'));
});

test('a sparse record copied to another access cannot be adopted as that access recovery', async () => {
  const storage = disk();
  const baseline = workspace(2, [chat('active')]);
  const changed = structuredClone(baseline.conversations);
  changed[0].messages.push(message('question', 'only user access'));
  const durability = new ConversationDurability(async () => { throw new Error('offline'); }, storage);
  durability.accept('user', baseline, durability.ticket('user'));
  await durability.save('user', changed, 'active');
  storage.copy(key, 'zeroos-chat-recovery-admin');
  const wrong = new ConversationDurability(async () => workspace(2, [chat('admin')], 'admin'), storage);
  assert.equal(wrong.get('admin').candidate, null);
  assert.equal(wrong.get('admin').recovery, null);
  assert.equal(wrong.get('admin').storageWarning, true);
  assert.equal(wrong.get('admin').restored, true);
  assert.ok(wrong.export('admin').includes('untrustedRawRecovery'));
});

test('browser quota failure keeps the unacknowledged candidate and blocks new work until server acknowledgement', async () => {
  const storage = disk();
  const baseline = workspace(3, [chat('active')]);
  const changed = structuredClone(baseline.conversations);
  changed[0].messages.push(message('question', 'unsaved under quota pressure'));
  const pending = deferred<WorkspacePayload>();
  const durability = new ConversationDurability(async () => pending.promise, storage);
  durability.accept('user', baseline, durability.ticket('user'));
  storage.fail();
  const saving = durability.save('user', changed, 'active');
  assert.equal(durability.get('user').storageWarning, true);
  assert.ok(durability.get('user').candidate);
  assert.equal(durability.canEdit('user'), false, 'unsaved work lacks browser refresh protection');
  assert.ok(durability.export('user').includes('unsaved under quota pressure'));
  pending.resolve(workspace(4, changed));
  await saving;
  assert.equal(durability.get('user').candidate, null);
  assert.equal(durability.canEdit('user'), true, 'canonical acknowledgement resolves the unsaved work');
});

test('changed conversation old image history is also omitted while new turn remains recoverable', async () => {
  const image = message('old-image', '');
  const active = chat('active', [image]);
  active.messages[0].imageUrl = `data:image/png;base64,${'B'.repeat(800_000)}`;
  const baseline = workspace(9, [active]);
  const changed = structuredClone(baseline.conversations);
  changed[0].messages.push(message('new-question', 'only this turn is new'));
  const storage = disk();
  const durability = new ConversationDurability(async () => { throw new Error('offline'); }, storage);
  durability.accept('user', baseline, durability.ticket('user'));
  await durability.save('user', changed, 'active');
  const raw = storage.read()!;
  assert.ok(raw.includes('only this turn is new'));
  assert.ok(!raw.includes('data:image/png'));
  assert.ok(Buffer.byteLength(raw, 'utf8') < 2000);
});

test('exact revision reconstructs only the changed conversation; mismatched revision keeps export but never applies it', async () => {
  const baseline = workspace(12, [chat('active'), chat('unrelated')]);
  const changed = structuredClone(baseline.conversations);
  changed[0].messages.push(message('question', 'unacknowledged'));
  const storage = disk();
  const first = new ConversationDurability(async () => { throw new Error('offline'); }, storage);
  first.accept('user', baseline, first.ticket('user'));
  await first.save('user', changed, 'active');
  const savedCandidate = storage.read()!;
  const exact = new ConversationDurability(async () => { throw new Error('unused'); }, storage);
  await exact.resolve('user', async () => baseline);
  assert.deepEqual(exact.get('user').recovery?.conversations, changed);
  assert.equal(exact.get('user').recovery?.conversations[1].id, 'unrelated');
  storage.setItem(key, savedCandidate);
  const changedServer = workspace(13, [chat('active'), chat('unrelated'), chat('new-server')]);
  const mismatch = new ConversationDurability(async () => { throw new Error('unused'); }, storage);
  let adopted: WorkspacePayload | null = null;
  await mismatch.resolve('user', async () => changedServer, remote => { adopted = remote; });
  assert.deepEqual(adopted, changedServer);
  assert.ok(mismatch.export('user').includes('unacknowledged'));
  assert.match(mismatch.get('user').message, /base does not match/);
  assert.equal(mismatch.get('user').recovery?.conversations.some(c => c.id === 'new-server'), false);
});

test('new conversation, rename, project move, pin and delete are represented without unrelated history', async () => {
  const baseline = workspace(20, [chat('edit'), chat('delete'), chat('untouched')]);
  const changed = [chat('new', [message('fresh', 'unsaved new conversation')]),
    { ...chat('edit'), title: 'renamed', projectId: 'synthetic-project', pinned: true }, chat('untouched')];
  const storage = disk();
  const first = new ConversationDurability(async () => { throw new Error('offline'); }, storage);
  first.accept('user', baseline, first.ticket('user'));
  await first.save('user', changed, 'new');
  const raw = storage.read()!;
  assert.ok(raw.includes('unsaved new conversation'));
  assert.ok(!raw.includes('untouched-old'));
  const reloaded = new ConversationDurability(async () => { throw new Error('unused'); }, storage);
  await reloaded.resolve('user', async () => baseline);
  assert.deepEqual(reloaded.get('user').recovery?.conversations, changed);
});

test('malformed sparse version and a wrong conversation target remain untrusted or unreconciled', async () => {
  const storage = disk();
  const baseline = workspace(30, [chat('active')]);
  const changed = structuredClone(baseline.conversations);
  changed[0].messages.push(message('question', 'scoped work'));
  const first = new ConversationDurability(async () => { throw new Error('offline'); }, storage);
  first.accept('user', baseline, first.ticket('user'));
  await first.save('user', changed, 'active');
  const original = JSON.parse(storage.read()!) as { schemaVersion: number; candidate: { changes: Array<{ conversationId?: string }> } };
  original.candidate.changes[0].conversationId = 'wrong-conversation';
  storage.setItem(key, JSON.stringify(original));
  const wrong = new ConversationDurability(async () => { throw new Error('unused'); }, storage);
  assert.equal(wrong.get('user').candidate, null);
  assert.equal(wrong.get('user').storageWarning, true);
  assert.ok(wrong.export('user').includes('scoped work'));
  original.schemaVersion = 3;
  storage.setItem(key, JSON.stringify(original));
  const unknown = new ConversationDurability(async () => { throw new Error('unused'); }, storage);
  assert.equal(unknown.get('user').candidate, null);
  assert.equal(unknown.get('user').storageWarning, true);
  assert.ok(unknown.export('user').includes('untrustedRawRecovery'));
});

test('rejoined reply is retained only for the exact access, conversation and user turn', async () => {
  const baseline = workspace(40, [chat('active'), chat('other')]);
  const changed = structuredClone(baseline.conversations);
  changed[0].messages.push(message('question', 'owned unsaved question'));
  const storage = disk();
  const first = new ConversationDurability(async () => { throw new Error('offline'); }, storage);
  first.accept('user', baseline, first.ticket('user'));
  await first.save('user', changed, 'active');
  const restored = new ConversationDurability(async () => { throw new Error('unused'); }, storage);
  const question = changed[0].messages.at(-1)!;
  const reply = message('answer', 'owned recovered reply', 'assistant');
  const origin = { id: 'request-1', access: 'user' as const, conversationId: 'active', userMessageId: 'question' };
  const before = storage.read();
  assert.equal(restored.retainSparseReply({ ...origin, userMessageId: 'wrong' }, changed[0], question, reply), false);
  assert.equal(restored.retainSparseReply({ ...origin, conversationId: 'other' }, changed[0], question, reply), false);
  assert.equal(restored.retainSparseReply({ ...origin, access: 'admin' }, changed[0], question, reply), false);
  assert.equal(storage.read(), before);
  assert.equal(restored.retainSparseReply(origin, changed[0], question, reply), true);
  assert.ok(storage.read()!.includes('owned recovered reply'));
  assert.ok(!storage.read()!.includes('other-old'));
  const afterReload = new ConversationDurability(async () => { throw new Error('unused'); }, storage);
  assert.ok(afterReload.export('user').includes('owned recovered reply'));
  await afterReload.resolve('user', async () => baseline);
  assert.deepEqual(afterReload.get('user').recovery?.conversations[0].messages.map(m => m.id),
    ['active-old', 'question', 'answer']);
  assert.deepEqual(afterReload.get('user').recovery?.conversations[1], baseline.conversations[1]);
});

test('an older save acknowledgement cannot clear a newer unsaved sparse generation', async () => {
  const baseline = workspace(50, [chat('active'), chat('unrelated')]);
  const firstTurn = structuredClone(baseline.conversations);
  firstTurn[0].messages.push(message('first', 'first unsaved turn'));
  const secondTurn = structuredClone(firstTurn);
  secondTurn[0].messages.push(message('second', 'second unsaved turn'));
  const storage = disk();
  const firstAck = deferred<WorkspacePayload>();
  const durability = new ConversationDurability(async () => firstAck.promise, storage);
  durability.accept('user', baseline, durability.ticket('user'));
  const saving = durability.save('user', firstTurn, 'active');
  durability.retain('user', secondTurn, 'active');
  firstAck.resolve(workspace(51, firstTurn));
  await saving;
  assert.ok(storage.read()!.includes('second unsaved turn'));
  assert.ok(!storage.read()!.includes('first unsaved turn'));
  assert.equal(durability.get('user').sparseCandidate?.baseRevision, 51);
  const recovered = new ConversationDurability(async () => { throw new Error('unused'); }, storage);
  await recovered.resolve('user', async () => workspace(51, firstTurn));
  assert.deepEqual(recovered.get('user').recovery?.conversations, secondTurn);
});

test('owned reply with a canonical question is exported separately and reconciles without replaying unrelated work', async () => {
  const question = message('question', 'canonical request question');
  const baseline = workspace(60, [chat('active', [question]), chat('other', [message('other-old', 'unrelated old body')])]);
  const changed = structuredClone(baseline.conversations);
  changed[1].title = 'unsaved other title';
  const storage = disk();
  const first = new ConversationDurability(async () => { throw new Error('offline'); }, storage);
  first.accept('user', baseline, first.ticket('user'));
  await first.save('user', changed, 'other');
  const restored = new ConversationDurability(async () => { throw new Error('unused'); }, storage);
  const answer = message('answer', 'request-owned answer', 'assistant');
  const origin = { id: 'owned-request', access: 'user' as const, conversationId: 'active', userMessageId: 'question' };
  assert.equal(restored.retainSparseReply(origin, baseline.conversations[0], question, answer), true);
  assert.ok(storage.read()!.includes('request-owned answer'));
  assert.ok(!storage.read()!.includes('unrelated old body'));
  const reloaded = new ConversationDurability(async () => { throw new Error('unused'); }, storage);
  await reloaded.resolve('user', async () => baseline);
  assert.deepEqual(reloaded.get('user').recovery?.conversations[0].messages.map(m => m.id), ['question', 'answer']);
  assert.equal(reloaded.get('user').recovery?.conversations[1].title, 'unsaved other title');
});
