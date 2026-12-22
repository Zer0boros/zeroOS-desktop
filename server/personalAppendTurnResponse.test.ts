// Opt-in narrow reply for the phone's append save on the actual P3 private handler. Synthetic accounts, keys and stand-in
// reply provider only; no model, socket, radio or installed state.
import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import type {ConversationWorkspace, StoredConversation} from './conversations.js';

mock.module('./supervisor.js', {namedExports: {canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {}}});
const {p3PrivateFixture, p3Client} = await import('./p3Private.fixture.js');
const {configurePersonalReplyConcurrency} = await import('./parallelReplies.js');

type Fixture = Awaited<ReturnType<typeof p3PrivateFixture>>;
type Client = ReturnType<typeof p3Client>;
type Turn = {revision: number; currentId: string; conversation: StoredConversation};
const save = '/conversations/save', get = '/conversations?access=user';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function signed(t: test.TestContext, provider?: Parameters<typeof p3PrivateFixture>[3]) {
  const f = await p3PrivateFixture(t, undefined, {}, provider), e = await f.enroll();
  await f.approve(e.done); await f.client.login(e.done.credentialId);
  return f;
}
async function second(f: Fixture) {
  const other = p3Client(input => f.invoke(input, f.connection.handle)), e = await f.enroll(other, f.accounts[1].id);
  await f.approve(e.done, f.accounts[1].id); await other.login(e.done.credentialId);
  return other;
}
async function read(c: Client) {
  const r = await c.request('GET', get); assert.equal(r.status, 200, r.text);
  return r.value.data.workspace as ConversationWorkspace;
}
function append(expectedRevision: number, conversationId: string, messageId: string, text: string, options: {draft?: boolean; turn?: unknown} = {}) {
  return {access: 'user', conversationId, expectedRevision,
    edit: {kind: 'append', messageId, text, title: text, ...(options.draft === false ? {} : {draft: {createdAt: 1, projectId: null}})},
    ...(Object.hasOwn(options, 'turn') ? {response: options.turn} : {})};
}
// The phone's merge: replace the row by id, or put a new chat first (the owner's own order), then adopt the revision.
function merge(before: ConversationWorkspace, turn: Turn): ConversationWorkspace {
  const known = before.conversations.some(c => c.id === turn.conversation.id);
  const conversations = known ? before.conversations.map(c => c.id === turn.conversation.id ? turn.conversation : c) : [turn.conversation, ...before.conversations];
  return {...before, revision: turn.revision, currentId: turn.currentId, conversations};
}
const withoutSavedAt = ({savedAt: _savedAt, ...rest}: ConversationWorkspace) => rest;
const storeHash = async (f: Fixture, account = 0) => createHash('sha256').update(await fs.readFile(path.join(f.root, 'personal', f.accounts[account].partitionId, 'conversations/user.json'))).digest('hex');

test('without the key the append reply is the full workspace, as before', async t => {
  const f = await signed(t), before = await read(f.client);
  const saved = await f.client.request('POST', save, append(before.revision, 'plain-new', 'plain-u1', 'hey there'));
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(Object.keys(saved.value), ['ok', 'data']); assert.deepEqual(Object.keys(saved.value.data), ['workspace']);
  const after = await read(f.client);
  assert.deepEqual(saved.value.data.workspace, after);
  assert.equal(saved.text, JSON.stringify({ok: true, data: {workspace: after}}));
  assert.deepEqual(withoutSavedAt(after), withoutSavedAt({...before, revision: before.revision + 1, currentId: 'plain-new', conversations: [after.conversations[0], ...before.conversations]}));
});

test('P3 advertises the narrow reply; the opt-in reply is the committed turn and matches the canonical read', async t => {
  const f = await signed(t), browser = f.browsers[0];
  assert.equal((await f.client.request('GET', '/context')).value.data.narrowAppendResponse, 1);
  assert.equal(Object.hasOwn((await browser.request('GET', '/context')).value.data, 'narrowAppendResponse'), false, 'the non-P3 context is unchanged');
  let before = await read(f.client);
  for (const [n, options] of [{draft: true}, {draft: false}].entries()) {
    const id = 'narrow-new', messageId = 'narrow-u' + n;
    const saved = await f.client.request('POST', save, append(before.revision, id, messageId, 'hey there ' + n, {...options, turn: 'turn'}));
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(Object.keys(saved.value.data), ['turn'], 'no workspace key');
    const turn = saved.value.data.turn as Turn;
    assert.deepEqual(Object.keys(turn).sort(), ['conversation', 'currentId', 'revision']);
    const after = await read(f.client);
    assert.equal(turn.revision, after.revision); assert.equal(turn.revision, before.revision + 1);
    assert.equal(turn.currentId, after.currentId); assert.equal(turn.currentId, id);
    assert.deepEqual(turn.conversation, after.conversations.find(c => c.id === id));
    assert.deepEqual(turn.conversation.messages.at(-1), {...turn.conversation.messages.at(-1), id: messageId, role: 'user', content: 'hey there ' + n});
    assert.deepEqual(withoutSavedAt(merge(before, turn)), withoutSavedAt(after), 'the previous read plus the turn equals the next read');
    assert.ok(Buffer.byteLength(saved.text) < Buffer.byteLength(JSON.stringify({ok: true, data: {workspace: after}})));
    before = after;
  }
  assert.deepEqual(before.conversations[0].messages.map(m => m.id), ['narrow-u0', 'narrow-u1']);
});

test('the same append gives the same conversation and revision in both modes', async t => {
  const f = await signed(t), other = await second(f);
  const [a, b] = [await read(f.client), await read(other)];
  assert.equal(a.revision, b.revision);
  const full = await f.client.request('POST', save, append(a.revision, 'same-new', 'same-u', 'hey there'));
  const narrow = await other.request('POST', save, append(b.revision, 'same-new', 'same-u', 'hey there', {turn: 'turn'}));
  assert.equal(full.status, 200, full.text); assert.equal(narrow.status, 200, narrow.text);
  const fullWorkspace = full.value.data.workspace as ConversationWorkspace, turn = narrow.value.data.turn as Turn;
  const fullRow = fullWorkspace.conversations.find(c => c.id === 'same-new')!;
  const clock = (c: StoredConversation) => ({...c, updatedAt: 0, messages: c.messages.map(m => ({...m, createdAt: 0}))});
  assert.deepEqual(clock(turn.conversation), clock(fullRow));
  assert.deepEqual([turn.revision, turn.currentId], [fullWorkspace.revision, fullWorkspace.currentId]);
  assert.deepEqual(withoutSavedAt(merge(b, turn)), withoutSavedAt(await read(other)));
});

test('inconsistent modes are refused before the owner and change nothing', async t => {
  const f = await signed(t), before = await read(f.client), hash = await storeHash(f), r = before.revision;
  const refused = [
    {access: 'user', conversationId: 'text-active', expectedRevision: r, edit: {kind: 'rename', title: 'x'}, response: 'turn'},
    {access: 'user', conversationId: 'text-active', expectedRevision: r, edit: {kind: 'pin', pinned: true}, response: 'turn'},
    {access: 'user', conversationId: 'note-new', expectedRevision: r, edit: {kind: 'note', messageId: 'n', text: 'x', title: 'x', draft: {createdAt: 1, projectId: null}}, response: 'turn'},
    append(r, 'bad-new', 'bad-u', 'hey', {turn: 'workspace'}),
    append(r, 'bad-new', 'bad-u', 'hey', {turn: true}),
    append(r, 'bad-new', 'bad-u', 'hey', {turn: 1}),
    append(r, 'bad-new', 'bad-u', 'hey', {turn: null}),
    {access: 'user', conversations: before.conversations, currentId: before.currentId, expectedRevision: r, response: 'turn'},
    {access: 'user', conversationId: 'text-active', expectedRevision: r, response: 'turn'},
    {...append(r, 'bad-new', 'bad-u', 'hey', {turn: 'turn'}), access: 'admin'},
  ];
  for (const body of refused) {
    const result = await f.client.request('POST', save, body);
    assert.equal(result.status, 403, JSON.stringify(body) + ' ' + result.text);
    assert.deepEqual(result.value, {ok: false, error: {message: 'Personal request unavailable.'}});
  }
  for (const target of ['/conversations/archive', '/conversations/create'])
    assert.equal((await f.client.request('POST', target, {access: 'user', conversationId: 'text-active', expectedRevision: r, response: 'turn'})).status, 403, target);
  assert.equal(await storeHash(f), hash); assert.equal((await read(f.client)).revision, r);
  // The non-P3 composition does not advertise the key and refuses it exactly as before; without it the append works.
  const browser = f.browsers[0];
  assert.equal((await browser.request('POST', save, append(r, 'legacy-new', 'legacy-u', 'hey', {turn: 'turn'}))).status, 403);
  assert.equal(await storeHash(f), hash);
  const plain = await browser.request('POST', save, append(r, 'legacy-new', 'legacy-u', 'hey'));
  assert.equal(plain.status, 200, plain.text); assert.deepEqual(Object.keys(plain.value.data), ['workspace']);
});

test('Imagine saves keep their own grammar and refuse the key', async t => {
  const f = await signed(t), grant = (await f.client.request('GET', '/context')).value.data.toolGrantRevision;
  const imagine = async () => (await f.client.request('GET', '/imagine/conversations?grant=' + grant)).value.data.workspace as ConversationWorkspace;
  const open = await imagine(), conversationId = randomUUID(), messageId = randomUUID();
  const body = append(open.revision, conversationId, messageId, 'A synthetic lighthouse');
  const keyed = await f.client.request('POST', '/imagine/conversations/save?grant=' + grant, {...body, response: 'turn'});
  assert.notEqual(keyed.status, 200, keyed.text); assert.equal((await imagine()).revision, open.revision);
  const plain = await f.client.request('POST', '/imagine/conversations/save?grant=' + grant, body);
  assert.equal(plain.status, 200, plain.text); assert.deepEqual(Object.keys(plain.value.data), ['workspace']);
});

test('conflict, inactive, proof and cross-account refusals are unchanged in the narrow mode', async t => {
  const f = await signed(t), other = await second(f), start = await read(f.client), r = start.revision;
  const win = await f.client.request('POST', save, {access: 'user', conversationId: 'text-active', expectedRevision: r, edit: {kind: 'rename', title: 'Moved on'}});
  assert.equal(win.status, 200, win.text);
  const staleFull = await f.client.request('POST', save, append(r, 'text-active', 'stale-u', 'late', {draft: false}));
  const staleNarrow = await f.client.request('POST', save, append(r, 'text-active', 'stale-u', 'late', {draft: false, turn: 'turn'}));
  assert.equal(staleNarrow.status, 409); assert.equal(staleNarrow.value.error.code, 'PERSONAL_REVISION_CHANGED');
  assert.deepEqual([staleNarrow.status, staleNarrow.value], [staleFull.status, staleFull.value]);
  const inactiveFull = await f.client.request('POST', save, append(r + 1, 'text-archived', 'arch-u', 'hey', {draft: false}));
  const inactiveNarrow = await f.client.request('POST', save, append(r + 1, 'text-archived', 'arch-u', 'hey', {draft: false, turn: 'turn'}));
  assert.equal(inactiveNarrow.status, 409); assert.equal(inactiveNarrow.value.error.code, 'PERSONAL_INACTIVE');
  assert.deepEqual([inactiveNarrow.status, inactiveNarrow.value], [inactiveFull.status, inactiveFull.value]);
  const own = await f.client.request('POST', save, append(r + 1, 'only-a', 'only-a-u', 'private to A', {turn: 'turn'}));
  assert.equal(own.status, 200, own.text); const r2 = own.value.data.turn.revision as number;
  const hash = await storeHash(f), otherHash = await storeHash(f, 1);
  // Unsigned, unauthenticated, wrong-person and body-tampered requests are refused before the owner, the same in both modes.
  const statuses: Record<string, number[]> = {};
  const note = (name: string, status: number) => { (statuses[name] ??= []).push(status); assert.notEqual(status, 200, name); };
  for (const turn of [false, true]) {
    const body = JSON.stringify(append(r2, 'proof-new', 'proof-u', 'hey', turn ? {turn: 'turn'} : {}));
    const base = {host: 'zeroos.home.arpa', origin: 'https://zeroos.home.arpa', 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)), 'x-zeroos-personal': '1'};
    note('unsigned', (await f.invoke({method: 'POST', target: save, raw: body, headers: {...base, cookie: f.client.cookie()}}, f.connection.handle)).status);
    note('no-session', (await f.invoke({method: 'POST', target: save, raw: body, headers: {...base, 'x-zeroos-proof': f.client.proof('POST', save, body)}}, f.connection.handle)).status);
    note('other-session', (await f.client.request('POST', save, JSON.parse(body), {cookie: other.cookie()})).status);
    // Signed: the plain body (narrow: the key is added after signing) or another text (full: the text is changed).
    const signedOther = JSON.stringify(append(r2, 'proof-new', 'proof-u', turn ? 'hey' : 'hey!'));
    note('tampered', (await f.invoke({method: 'POST', target: save, raw: body, headers: {...base, cookie: f.client.cookie(), 'x-zeroos-proof': f.client.proof('POST', save, signedOther)}}, f.connection.handle)).status);
  }
  for (const [name, [full, narrow]] of Object.entries(statuses)) assert.equal(narrow, full, name);
  t.diagnostic('refusal statuses [full, narrow]: ' + JSON.stringify(statuses));
  // Another registered person cannot append to this person's chat; a same-id chat lands only in their own partition.
  const missing = await other.request('POST', save, append((await read(other)).revision, 'only-a', 'cross-u', 'not yours', {draft: false, turn: 'turn'}));
  assert.equal(missing.status, 403, missing.text);
  assert.equal(await storeHash(f), hash); assert.equal(await storeHash(f, 1), otherHash);
  const ownB = await other.request('POST', save, append((await read(other)).revision, 'only-a', 'b-u', 'B own words', {turn: 'turn'}));
  assert.equal(ownB.status, 200, ownB.text); assert.doesNotMatch(ownB.text, /private to A/);
  assert.deepEqual(ownB.value.data.turn.conversation.messages.map((m: {content: string}) => m.content), ['B own words']);
  assert.equal(await storeHash(f), hash);
  assert.deepEqual((await read(f.client)).conversations.find(c => c.id === 'only-a')!.messages.map(m => m.content), ['private to A']);
  const replay = append(r2, 'replay-new', 'replay-u', 'hey', {turn: 'turn'}), raw = JSON.stringify(replay);
  const headers = {host: 'zeroos.home.arpa', origin: 'https://zeroos.home.arpa', 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw)), 'x-zeroos-personal': '1', cookie: f.client.cookie(), 'x-zeroos-proof': f.client.proof('POST', save, raw)};
  const first = await f.invoke({method: 'POST', target: save, raw, headers}, f.connection.handle), again = await f.invoke({method: 'POST', target: save, raw, headers}, f.connection.handle);
  assert.equal(first.status, 200, first.text); assert.notEqual(again.status, 200, 'an identical signed request is not replayed');
  t.diagnostic('replayed signed request status: ' + again.status);
  assert.equal((await read(f.client)).revision, first.value.data.turn.revision);
});

test('concurrent narrow appends serialize by revision; retries and a lost reply behave as in the full mode', async t => {
  const f = await signed(t), before = await read(f.client), r = before.revision;
  const outcomes = await Promise.all(['race-a', 'race-b'].map(id => f.client.request('POST', save, append(r, id, id + '-u', id, {turn: 'turn'}))));
  assert.deepEqual(outcomes.map(o => o.status).sort(), [200, 409]);
  const winner = outcomes.find(o => o.status === 200)!, loser = outcomes.find(o => o.status === 409)!;
  assert.equal(loser.value.error.code, 'PERSONAL_REVISION_CHANGED');
  const won = winner.value.data.turn as Turn, afterWin = await read(f.client);
  assert.equal(won.revision, r + 1); assert.deepEqual(withoutSavedAt(merge(before, won)), withoutSavedAt(afterWin));
  const lostId = won.conversation.id === 'race-a' ? 'race-b' : 'race-a';
  const retry = await f.client.request('POST', save, append(afterWin.revision, lostId, lostId + '-u', lostId, {turn: 'turn'}));
  assert.equal(retry.status, 200, retry.text); assert.equal(retry.value.data.turn.revision, r + 2);
  const afterRetry = await read(f.client);
  assert.deepEqual(withoutSavedAt(merge(afterWin, retry.value.data.turn)), withoutSavedAt(afterRetry));
  // A reply lost on the way back: the same body again is a revision conflict, and after a re-read the same message id
  // is a duplicate. Both match the full mode.
  for (const turn of [{turn: 'turn'}, {}]) {
    const resend = await f.client.request('POST', save, append(afterWin.revision, lostId, lostId + '-u', lostId, turn));
    assert.equal(resend.status, 409); assert.equal(resend.value.error.code, 'PERSONAL_REVISION_CHANGED');
    const duplicate = await f.client.request('POST', save, append(afterRetry.revision, lostId, lostId + '-u', lostId, {...turn, draft: false}));
    assert.equal(duplicate.status, 403);
  }
  assert.equal((await read(f.client)).revision, r + 2);
});

test('narrow Save then Chat, preview, Stop and rejoin on the actual P3 route with a stand-in model', async t => {
  const GIB = 1024 ** 3;
  configurePersonalReplyConcurrency('auto', Math.ceil(4 * 0.65 * GIB)); t.after(() => configurePersonalReplyConcurrency(undefined));
  const REPLY = 'Hey there! What is good with you today?';
  let hold: Promise<void> | undefined;
  const provider = async (signal: AbortSignal, context: {publicPreview?: (p: {sequence: number; text: string}) => void}) => {
    await sleep(150); context.publicPreview?.({sequence: 1, text: 'Hey there!'});
    if (hold) await Promise.race([hold, new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}))]);
    await sleep(150); return {ok: true as const, text: REPLY, completionReason: 'eos' as const};
  };
  const f = await signed(t, provider as never), c = f.client;
  let workspace = await read(c);
  const turnFor = async (id: string, messageId: string, text: string, draft: boolean) => {
    const saved = await c.request('POST', save, append(workspace.revision, id, messageId, text, {draft, turn: 'turn'}));
    assert.equal(saved.status, 200, saved.text); return saved.value.data.turn as Turn;
  };
  const turn = await turnFor('chat-new', 'chat-u1', 'hey there', true);
  workspace = merge(workspace, turn);
  const requestId = 'req_' + randomUUID().slice(0, 8);
  const chat = c.request('POST', '/chat', {requestId, conversationId: 'chat-new', userMessageId: 'chat-u1'});
  let preview = '';
  for (let i = 0; i < 40 && !preview; i++) {
    await sleep(50);
    const polled = await c.request('GET', '/chat/requests?requestId=' + requestId);
    if (polled.status === 200 && typeof polled.value.data.preview === 'string') preview = polled.value.data.preview;
  }
  assert.equal(preview, 'Hey there!');
  const done = await chat;
  assert.equal(done.status, 200, done.text); assert.equal(done.value.data.status, 'completed');
  const settled = await read(c);
  const reply = settled.conversations.find(row => row.id === 'chat-new')!.messages;
  assert.deepEqual(reply.map(m => [m.id, m.role]), [['chat-u1', 'user'], [reply[1].id, 'assistant']]); assert.equal(reply[1].content, REPLY);
  assert.equal(settled.revision, turn.revision + 1, 'the reply is the only later change');
  workspace = settled;
  // A follow-up in the same chat: the narrow reply carries the whole edited conversation, including the saved reply.
  const follow = await turnFor('chat-new', 'chat-u2', 'and you?', false);
  assert.deepEqual(follow.conversation.messages.map(m => m.id), ['chat-u1', reply[1].id, 'chat-u2']);
  workspace = merge(workspace, follow);
  assert.deepEqual(withoutSavedAt(workspace), withoutSavedAt(await read(c)));
  // Stop on a second new chat; a rejoin by requestId sees the same stopped request.
  let release!: () => void; hold = new Promise<void>(resolve => { release = resolve; }); t.after(() => release());
  const stopTurn = await turnFor('stop-new', 'stop-u1', 'tell me a story', true);
  workspace = merge(workspace, stopTurn);
  const stopId = 'req_' + randomUUID().slice(0, 8);
  const running = c.request('POST', '/chat', {requestId: stopId, conversationId: 'stop-new', userMessageId: 'stop-u1'});
  for (let i = 0; i < 40; i++) {
    await sleep(50);
    const polled = await c.request('GET', '/chat/requests?requestId=' + stopId);
    if (polled.status === 200 && polled.value.data.preview) break;
  }
  const cancel = await c.request('POST', '/chat/cancel', {requestId: stopId});
  assert.equal(cancel.status, 200, cancel.text);
  const stopped = await running;
  assert.equal(stopped.status, 200, stopped.text); assert.equal(stopped.value.data.status, 'cancelled');
  const rejoin = await c.request('GET', '/chat/requests?requestId=' + stopId);
  assert.equal(rejoin.status, 200, rejoin.text); assert.equal(rejoin.value.data.status, stopped.value.data.status);
  hold = undefined; release();
  // After Stop the chat accepts the next narrow append at the current revision.
  workspace = await read(c);
  const next = await turnFor('stop-new', 'stop-u2', 'shorter please', false);
  assert.equal(next.conversation.messages.at(-1)!.id, 'stop-u2'); assert.equal(next.revision, workspace.revision + 1);
});
