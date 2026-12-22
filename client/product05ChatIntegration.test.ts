// PRODUCT-05C integration (A, wave 3): Helper1's chat-state module wired into chatRequest.ts and ChatPane.
// Synthetic only: fake fetch, in-memory store and durability, no network, no timers beyond the poll.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import * as React from 'react';
import { useChatTailScroll } from '../src/components/zeroos/presentation/useChatTailScroll';
import { createStore } from 'zustand/vanilla';
import type { ChatRequestSnapshot } from '../shared/contracts/chatRequest';
import type { Attachment, Capability, Conversation } from '../src/lib/zeroos/types';
import { ConversationDurability, type WorkspacePayload } from '../src/lib/zeroos/conversationDurability';
import { useZeroOS } from '../src/lib/zeroos/store';
import { isChatDestinationProtected } from '../src/lib/zeroos/chatRequestOwnership';
import { createChatRequestClient } from '../src/lib/zeroos/chatRequest';
import { PRODUCT05_COPY, canSend, canStop, composerStatus, initialProduct05ChatState, type Product05ChatState } from '../src/lib/zeroos/product05ChatState';
import { elements, harness, words } from './phase2dUiHarness';

const SERVER_FREE_TEXT = 'synthetic server free text 7f3a';
type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
const deferred = <T,>(): Deferred<T> => { let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const tick = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise<void>(r => setImmediate(r)); };
async function until(check: () => boolean, label: string) {
  for (let i = 0; i < 400; i++) { if (check()) return; await new Promise(r => setTimeout(r, 2)); }
  assert.fail(`timed out: ${label}`);
}

function fixture(nav: 'chat' | 'imagine' = 'chat') {
  const conversation: Conversation = { id: 'conversation', title: 'Synthetic', createdAt: 1, updatedAt: 1, messages: [] };
  const remote: WorkspacePayload = { schemaVersion: 2, access: 'user', revision: 1, currentId: conversation.id, conversations: [conversation], savedAt: 1 };
  let pushed = 0;
  const store = createStore(() => ({ ...useZeroOS.getState(), access: 'user' as const, conversations: [conversation], currentId: conversation.id,
    capability: 'auto' as Capability, nav, sending: false,
    pushUser: (content: string, files?: Attachment[]) => { const id = `question-${++pushed}`; conversation.messages.push({ id, role: 'user', content, createdAt: 2, ...(files?.length ? {attachments: files} : {}) }); return id; } }));
  const durability = new ConversationDurability(async () => remote);
  durability.acceptGeneration('user', remote);
  const server = {
    requests: [] as ChatRequestSnapshot[],
    post: deferred<Response>(),
    cancel: null as Deferred<Response> | null,
    cancels: [] as unknown[],
    posts: 0,
    endpoint: '',
  };
  const fetcher: typeof fetch = async (url, init) => {
    const pathname = new URL(String(url)).pathname;
    if (pathname === '/conversations') return Response.json({ ok: true, data: { workspace: remote } });
    if (pathname === '/ai-runtime/requests') return Response.json({ ok: true, sessionId: 'session', requests: server.requests });
    if (pathname === '/ai-runtime/cancel') { server.cancels.push(JSON.parse(String(init?.body))); return server.cancel ? server.cancel.promise : Response.json({ ok: true }); }
    if (pathname.startsWith('/ai-runtime/')) { server.posts++; server.endpoint = pathname; return server.post.promise; }
    throw new Error(`unexpected ${pathname}`);
  };
  const client = createChatRequestClient({ store, durability, fetch: fetcher, pollMs: 1 });
  const chat = (): Product05ChatState => client.chatRequestView.get().chat05;
  const status = () => composerStatus(chat(), { access: 'user', conversationId: conversation.id });
  const seen: string[] = [];
  client.chatRequestView.subscribe(() => { const s = status(); if (s) seen.push(s.text); });
  return { client, store, durability, remote, conversation, server, chat, status, seen };
}
type F = ReturnType<typeof fixture>;
const snap = (f: F, origin: ChatRequestSnapshot['origin'], status: ChatRequestSnapshot['status'], extra: Partial<ChatRequestSnapshot> = {}): ChatRequestSnapshot =>
  ({ origin: { ...origin }, status, ...extra });

async function startAccepted(f: F) {
  await f.client.recoverChatRequest();
  const started = f.client.startChatRequest('question', [])!;
  assert.ok(started, 'request started');
  await until(() => f.server.posts === 1, 'POST submitted');
  f.server.requests = [snap(f, started.origin, 'running')];
  await until(() => f.chat().accepted && f.client.chatRequestView.get().stopAvailable, 'accepted with Stop available');
  return started;
}

const pdfPrompt = 'Make a PDF with charts and images';
for (const [text, nav, capability, files, endpoint, parallel] of [
  [pdfPrompt, 'chat', 'auto', [], 'chat', false],
  ['Generate a PDF about image recognition', 'chat', 'auto', [], 'chat', true],
  ['Explain image recognition', 'chat', 'auto', [], 'chat', true],
  ['Make a list of image sizes', 'chat', 'auto', [], 'chat', true],
  ['Generate a paragraph about image formats', 'chat', 'auto', [], 'chat', false],
  ['What is a hero image?', 'chat', 'auto', [], 'chat', false],
  ['Generate a caption describing an image', 'chat', 'auto', [], 'chat', false],
  ['Make an image viewer for my website', 'chat', 'auto', [], 'chat', false],
  ['Create an image of a red apple', 'chat', 'auto', [], 'image', false],
  ['Could you please make me a 4K hero image for a website?', 'chat', 'auto', [], 'image', false],
  ['Make a 16:9 image of a boat', 'chat', 'auto', [], 'image', false],
  ['Generate a watercolor image: a boat in fog', 'chat', 'auto', [], 'image', false],
  ['Generate an image depicting a PDF', 'chat', 'auto', [], 'image', false],
  ['Make a hero image depicting a PDF', 'chat', 'auto', [], 'image', false],
  ['Generate an image resembling a PDF document', 'chat', 'auto', [], 'image', false],
  ['Generate an image of a blue sky', 'chat', 'auto', [], 'image', false],
  ['Make a hero image for a PDF viewer', 'chat', 'auto', [], 'image', false],
  [pdfPrompt, 'imagine', 'auto', [], 'image', false],
  [pdfPrompt, 'chat', 'image', [], 'image', false],
  [pdfPrompt, 'chat', 'reasoning', [], 'reason', false],
  [pdfPrompt, 'chat', 'auto', [{id:'pixel',name:'pixel.png',kind:'image',dataUrl:'data:image/png;base64,iVBORw0KGgo='}], 'vision', false],
  ['Make a list of image sizes', 'chat', 'auto', [{id:'text',name:'sizes.txt',kind:'file',dataUrl:'data:text/plain;base64,MTI='}], 'chat', true],
] as const) test(`document and image routing: ${nav} ${capability} ${text} → ${endpoint}`, async () => {
  const f = fixture(nav);
  f.store.setState({ capability, setCapability: value => f.store.setState({ capability: value }) });
  await f.client.recoverChatRequest();
  const release = parallel ? f.durability.attachGeneration('user') : undefined;
  try {
    const request = f.client.startChatRequest(text, [...files]);
    assert.ok(request, 'expected admission alongside any other ordinary Chat');
    await until(() => f.server.posts === 1, 'one request submitted');
    f.server.post.resolve(Response.json({ request: snap(f, request.origin, 'cancelled') }));
    await request.done;
    assert.equal(f.server.endpoint, '/ai-runtime/' + endpoint);
    assert.equal(f.server.posts, 1);
  } finally {
    release?.();
    f.client.setObservationEnabled(false);
  }
});

test('Imagine offers Stop while its image POST is pending and keeps the prompt after confirmed cancellation', async () => {
  const f = fixture('imagine');
  await f.client.recoverChatRequest();
  const started = f.client.startChatRequest('A red apple on a white plate', [])!;
  const scope = { access: started.origin.access, conversationId: started.origin.conversationId };
  try {
    assert.equal(started.origin.mode, 'image');
    await until(() => f.server.posts === 1, 'image POST submitted');
    assert.equal(canStop(f.chat(), scope), false);
    f.server.requests = [snap(f, started.origin, 'running')];
    await until(() => f.status()?.kind === 'working' && canStop(f.chat(), scope), 'running image has Stop');
    assert.equal(canStop(f.chat(), { ...scope, conversationId: 'other' }), false);
    await f.client.cancelChatRequest(started.origin);
    assert.deepEqual(f.server.cancels, [{ requestId: started.origin.id, sessionId: 'session' }]);
    assert.equal(f.status()?.kind, 'stopping');
    f.server.requests = [snap(f, started.origin, 'cancelled')];
    await started.done;
    assert.equal(f.chat().outcome?.status, 'cancelled');
    assert.equal(canSend(f.chat()), true);
    assert.equal(f.client.chatRequestView.get().stopAvailable, false);
    assert.deepEqual(f.conversation.messages.map(m => m.role), ['user']);
  } finally {
    f.client.setObservationEnabled(false);
    f.server.post.resolve(Response.json({ request: snap(f, started.origin, 'cancelled') }));
  }
});

test('three Chat conversations submit before any settles, with separate previews, Stop and durable adoption', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const { pathname } = new URL(input);
    if (pathname === '/session') return Response.json({ ok: true });
    if (pathname === '/health') return Response.json({ ok: true, service: 'zeroos-supervisor-api' });
    if (pathname === '/identity/context') return Response.json({ data: { status: 'unavailable', state: 'disabled' } });
    throw new Error('unexpected access request ' + pathname);
  });
  const { revalidateStudioAccess } = await import('../src/lib/zeroos/studioAccess');
  await revalidateStudioAccess();
  const ids = ['chat-a', 'chat-b', 'chat-c'];
  let holdSave: Deferred<void> | undefined;
  const saveEntered = deferred<void>();
  let holdRead: Deferred<WorkspacePayload> | undefined;
  const readEntered = deferred<WorkspacePayload>();
  let question = 0;
  const rows: Conversation[] = ids.map(id => ({ id, title: id, createdAt: 1, updatedAt: 1, messages: [] }));
  let canonical: WorkspacePayload = { schemaVersion: 2, access: 'user', revision: 1, currentId: ids[0], conversations: rows, savedAt: 1 };
  const durability = new ConversationDurability(async (access, conversations, currentId, revision) => {
    if (holdSave) {
      saveEntered.resolve();
      await holdSave.promise;
    }
    assert.equal(revision, canonical.revision);
    canonical = { ...canonical, access, revision: revision + 1, conversations: structuredClone(conversations), currentId };
    return canonical;
  });
  durability.acceptGeneration('user', canonical);
  const userWorkspace = { conversations: rows, currentId: ids[0] };
  const store = createStore<ReturnType<typeof useZeroOS.getState>>((set, get) => ({
    ...useZeroOS.getState(), ...userWorkspace, access: 'user' as const, sending: false, lifecycle: 'ready' as const,
    nav: 'chat' as const, capability: 'auto' as const, projects: [],
    workspaces: { ...useZeroOS.getState().workspaces, user: userWorkspace },
    pushUser: (content: string) => {
      const { conversations, currentId, workspaces } = get();
      const id = 'question-' + currentId + '-' + ++question;
      const next = conversations.map(row => row.id === currentId ? { ...row, messages: [...row.messages,
        { id, content, role: 'user' as const, createdAt: 2 }] } : row);
      set({ conversations: next, sending: true, workspaces: { ...workspaces, user: { conversations: next, currentId } } });
      void durability.save('user', next, currentId);
      return id;
    },
  }));
  const requests = new Map<string, ChatRequestSnapshot>();
  const cancels: string[] = [];
  const storageValues = new Map<string, string>();
  const storage = { getItem: (key: string) => storageValues.get(key) ?? null,
    setItem: (key: string, value: string) => { storageValues.set(key, value); }, removeItem: (key: string) => { storageValues.delete(key); } };
  const neverSettles = new Promise<Response>(() => {});
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/conversations') {
      const held = holdRead;
      if (held) {
        holdRead = undefined;
        readEntered.resolve(structuredClone(canonical));
      }
      return Response.json({ data: { workspace: held ? await held.promise : canonical } });
    }
    if (url.pathname === '/ai-runtime/requests') {
      const id = url.searchParams.get('requestId');
      return Response.json({ sessionId: 'session', requests: [...requests.values()].filter(row => !id || row.origin.id === id) });
    }
    const body = JSON.parse(String(init?.body));
    if (url.pathname === '/ai-runtime/cancel') {
      cancels.push(body.requestId);
      const row = requests.get(body.requestId)!;
      requests.set(body.requestId, { ...row, status: 'cancelled' });
      return Response.json({ cancelled: true });
    }
    assert.equal(url.pathname, '/ai-runtime/chat');
    const origin = { id: body.requestId, conversationId: body.conversationId, userMessageId: body.userMessageId,
      mode: 'chat' as const, access: 'user' as const, capability: 'auto' as const };
    requests.set(origin.id, { origin, status: 'running', preview: { sequence: 1, text: 'Preview ' + origin.conversationId } });
    return neverSettles;
  };
  const client = createChatRequestClient({ store, durability, fetch: fetcher, storage, pollMs: 1 });
  const view = (id: string) => client.chatRequestView.forConversation('user', id);
  try {
    await client.recoverChatRequest();
    const sends: NonNullable<ReturnType<typeof client.startChatRequest>>[] = [];
    for (const id of ids) {
      store.setState({ currentId: id });
      const send = await client.prepareChatRequest('Question ' + id, []);
      assert.ok(send, id + ' was admitted while other conversations were active');
      sends.push(send);
      await until(() => view(id).preview?.text === 'Preview ' + id, 'correct independent preview for ' + id);
      assert.equal(await client.prepareChatRequest('Second question in ' + id, []), null, 'same conversation remains guarded');
    }
    assert.equal(requests.size, 3);
    assert.equal(durability.get('user').activeRequests, 3);
    assert.equal(JSON.parse(storageValues.get('zeroos-active-chat-request')!).length, 3);
    for (const id of ids) {
      assert.equal(view(id).preview?.text, 'Preview ' + id);
      assert.equal(isChatDestinationProtected('user', id), true);
    }
    assert.equal(client.chatRequestView.forConversation('admin', ids[0]).preview, null);
    await client.cancelChatRequest(sends[1].origin);
    await sends[1].done;
    assert.deepEqual(cancels, [sends[1].origin.id]);
    assert.equal(view(ids[1]).terminal?.status, 'cancelled');
    assert.equal(view(ids[0]).active, sends[0].origin);
    assert.equal(view(ids[2]).active, sends[2].origin);
    assert.equal(isChatDestinationProtected('user', ids[0]), true);
    assert.equal(isChatDestinationProtected('user', ids[1]), false);
    assert.equal(store.getState().sending, true);

    function recordCompletion(origin: ChatRequestSnapshot['origin']) {
      const assistant = { id: 'reply-' + origin.conversationId, role: 'assistant' as const, content: 'Answer ' + origin.conversationId, createdAt: 3 };
      canonical = { ...canonical, revision: canonical.revision + 1,
        conversations: canonical.conversations.map(row => row.id !== origin.conversationId ? row : { ...row, messages: [...row.messages, assistant] }) };
      requests.set(origin.id, { origin, status: 'completed', assistant });
    }

    // C's completion read starts, then B's next question begins saving. When C's
    // stale result arrives, neither its reply nor B's later save may be stranded.
    const oldRead = deferred<WorkspacePayload>();
    holdRead = oldRead;
    recordCompletion(sends[2].origin);
    const stale = await readEntered.promise;
    holdSave = deferred<void>();
    store.setState({ currentId: ids[1] });
    const continued = await client.prepareChatRequest('Follow-up chat-b', []);
    assert.ok(continued);
    await saveEntered.promise;
    oldRead.resolve(stale);
    await tick();
    assert.equal(view(ids[2]).active, sends[2].origin);
    assert.equal(durability.get('user').pending, 1);
    holdSave.resolve();
    await until(() => requests.has(continued.origin.id), 'the other save cleared and POST proceeded');
    await sends[2].done;
    assert.equal(view(ids[2]).terminal?.status, 'completed');
    assert.equal(durability.get('user').status, 'saved');
    assert.equal(durability.get('user').candidate, null);
    await client.cancelChatRequest(continued.origin);
    await continued.done;
    recordCompletion(sends[0].origin);
    await sends[0].done;
    assert.equal(view(ids[0]).terminal?.status, 'completed');
    assert.equal(durability.get('user').activeRequests, 0);
    assert.equal(store.getState().sending, false);
    assert.equal(storageValues.has('zeroos-active-chat-request'), false);
    assert.deepEqual(store.getState().conversations.map(row => row.messages.map(message => message.content)), [
      ['Question chat-a', 'Answer chat-a'], ['Question chat-b', 'Follow-up chat-b'], ['Question chat-c', 'Answer chat-c'],
    ]);
  } finally { client.setObservationEnabled(false); }
});

test('05C-I1 no "Working…" before the server accepts; "Sending…" until then', async () => {
  const f = fixture();
  await f.client.recoverChatRequest();
  const started = f.client.startChatRequest('question', [])!;
  assert.ok(started);
  assert.equal(f.chat().phase, 'sending');
  assert.equal(f.status()?.text, PRODUCT05_COPY.sending);
  await until(() => f.server.posts === 1, 'POST submitted');
  await tick(); // several empty polls while the POST is pending
  assert.equal(f.chat().accepted, false);
  assert.equal(f.status()?.kind, 'sending');
  assert.ok(!f.seen.includes(PRODUCT05_COPY.working), 'Working… was never published before acceptance');
  f.server.requests = [snap(f, started.origin, 'admitting')];
  await until(() => f.status()?.kind === 'working', 'Working after admitting snapshot');
  assert.equal(f.status()?.text, PRODUCT05_COPY.working);
  assert.equal(f.seen.indexOf(PRODUCT05_COPY.working) > f.seen.indexOf(PRODUCT05_COPY.sending), true);
  f.client.setObservationEnabled(false);
});

test('05C-I2 POST response carrying an admitting snapshot also counts as acceptance', async () => {
  const f = fixture();
  await f.client.recoverChatRequest();
  f.client.setObservationEnabled(false); // only the POST can report acceptance here
  const started = f.client.startChatRequest('question', [])!;
  await until(() => f.server.posts === 1, 'POST submitted');
  assert.equal(f.status()?.kind, 'sending');
  f.server.post.resolve(Response.json({ ok: true, request: snap(f, started.origin, 'admitting') }));
  await until(() => f.status()?.kind === 'working', 'Working after POST admitting snapshot');
});

test('05C-I3 Stop publishes "Stopping…" synchronously, before the cancel request resolves', async () => {
  const f = fixture();
  const started = await startAccepted(f);
  f.server.cancel = deferred<Response>();
  assert.equal(canStop(f.chat(), { access: 'user', conversationId: 'conversation' }), true);
  const pending = f.client.cancelChatRequest(started.origin);
  // No await: the state must already be stopping.
  assert.equal(f.chat().phase, 'stopping');
  assert.equal(f.status()?.text, PRODUCT05_COPY.stopping);
  assert.equal(canStop(f.chat(), { access: 'user', conversationId: 'conversation' }), false, 'Stop is disabled while stopping');
  assert.equal(f.client.chatRequestView.get().cancelling, true, 'legacy cancelling agrees');
  await tick();
  assert.equal(f.server.cancels.length, 1);
  f.server.cancel.resolve(Response.json({ ok: true }));
  await pending;
  // An acknowledgement is not settlement.
  assert.equal(f.chat().phase, 'stopping');
  assert.equal(f.status()?.text, PRODUCT05_COPY.stoppingAcknowledged);
  assert.ok(!f.seen.includes(PRODUCT05_COPY.stopped), 'never shown as Stopped before a cancelled settlement');
  f.client.setObservationEnabled(false);
});

for (const failure of ['rejected transport', 'HTTP 503'] as const) test(`05C-I4 unconfirmed cancel (${failure}) shows stop_unconfirmed, never Stopped, and re-enables Stop`, async () => {
  const f = fixture();
  const started = await startAccepted(f);
  f.server.cancel = deferred<Response>();
  const pending = f.client.cancelChatRequest(started.origin);
  assert.equal(f.status()?.kind, 'stopping');
  if (failure === 'rejected transport') f.server.cancel.reject(new TypeError('synthetic network failure'));
  else f.server.cancel.resolve(Response.json({ ok: false, error: { message: SERVER_FREE_TEXT } }, { status: 503 }));
  await pending;
  assert.equal(f.chat().phase, 'stop_unconfirmed');
  const status = f.status()!;
  assert.equal(status.kind, 'stop_unconfirmed');
  assert.equal(status.text, PRODUCT05_COPY.stopUnconfirmed);
  assert.equal(status.tone, 'warning');
  assert.doesNotMatch(status.text, /^Stopped/);
  assert.ok(!f.seen.includes(PRODUCT05_COPY.stopped), 'never shown as Stopped');
  assert.equal(f.chat().outcome, null, 'no outcome: the request is still owned');
  assert.equal(canStop(f.chat(), { access: 'user', conversationId: 'conversation' }), true, 'Stop usable again');
  assert.equal(canSend(f.chat()), false, 'still busy');
  // A second Stop goes back to stopping synchronously.
  f.server.cancel = deferred<Response>();
  void f.client.cancelChatRequest(started.origin);
  assert.equal(f.chat().phase, 'stopping');
  f.client.setObservationEnabled(false);
});

test('05C-I5 Send is blocked while a request is owned, and re-enabled after settlement', async () => {
  const f = fixture();
  await f.client.recoverChatRequest();
  const started = f.client.startChatRequest('first', [])!;
  assert.equal(canSend(f.chat()), false);
  assert.equal(f.store.getState().sending, true, 'Composer disables Send from the store sending flag');
  assert.equal(f.client.startChatRequest('second', []), null, 'sending phase blocks');
  await until(() => f.server.posts === 1, 'POST submitted');
  f.server.requests = [snap(f, started.origin, 'running')];
  await until(() => f.status()?.kind === 'working', 'working');
  assert.equal(f.client.startChatRequest('third', []), null, 'working phase blocks');
  assert.equal(f.store.getState().sending, true);
  assert.equal(canSend(f.chat()), false);
  assert.equal(f.server.posts, 1, 'no second POST');
  f.server.requests = [snap(f, started.origin, 'completed', { assistant: { id: 'answer-1', role: 'assistant', content: 'Hello', createdAt: 3 }, result: { ok: true } })];
  await until(() => f.chat().origin === null, 'settled');
  await started.done;
  assert.equal(canSend(f.chat()), true);
  assert.equal(f.store.getState().sending, false);
  assert.equal(f.chat().outcome?.status, 'completed');
  assert.equal(f.status(), null, 'a normal completion has no composer status');
  f.client.setObservationEnabled(false);
});

test('a failed reply without an assistant releases ownership despite an older workspace read', async t => {
  const f = fixture();
  t.after(() => f.client.setObservationEnabled(false));
  const started = await startAccepted(f);

  // A switched data root can expose a permanently lower revision after the
  // server has already refused publication for this exact request.
  f.remote.revision = 0;
  f.remote.currentId = '';
  f.remote.conversations = [];
  f.server.requests = [snap(f, started.origin, 'failed')];

  await until(() => f.chat().origin === null, 'terminal refusal releases the request');
  await started.done;
  assert.equal(f.status()?.text, PRODUCT05_COPY.failed);
  assert.equal(f.durability.get('user').activeRequests, 0);
  assert.equal(f.durability.get('user').revision, 1);
  assert.equal(f.store.getState().conversations[0]?.id, f.conversation.id);
  assert.equal(f.store.getState().conversations[0]?.messages.length, 1);
});

test('05C-I6 cancelled settlement shows fixed copy; no server free text enters chat state', async () => {
  const f = fixture();
  const started = await startAccepted(f);
  void f.client.cancelChatRequest(started.origin);
  assert.equal(f.status()?.kind, 'stopping');
  f.server.requests = [snap(f, started.origin, 'cancelled', { message: SERVER_FREE_TEXT, cancellationRequested: true })];
  await until(() => f.chat().origin === null, 'settled');
  const status = f.status()!;
  assert.equal(status.kind, 'outcome');
  assert.equal(status.text, PRODUCT05_COPY.stopped);
  assert.doesNotMatch(JSON.stringify(f.chat()), new RegExp(SERVER_FREE_TEXT));
  assert.ok(f.seen.every(text => !text.includes(SERVER_FREE_TEXT)), 'no composer status ever carried server text');
  assert.ok(Object.values(PRODUCT05_COPY).every(text => !text.includes(SERVER_FREE_TEXT)));
  assert.equal(f.client.chatRequestView.get().notice, '', 'fixed scoped composer outcome replaces legacy diagnostic announcement');
});

test('05C-I7 the wiring adds no free-text field and no server message to the composer status source', () => {
  const pane = fs.readFileSync(new URL('../src/components/zeroos/ChatPane.tsx', import.meta.url), 'utf8');
  const feedback = pane.slice(pane.indexOf('data-chat-request-feedback'), pane.indexOf('<Composer', pane.indexOf('data-chat-request-feedback')));
  assert.match(feedback, /\{status05\.text\}/);
  assert.doesNotMatch(feedback, /request\.notice|snapshot|\.message/);
  const client = fs.readFileSync(new URL('../src/lib/zeroos/chatRequest.ts', import.meta.url), 'utf8');
  for (const line of client.split('\n').filter(l => l.includes('dispatch05({'))) assert.doesNotMatch(line, /message|notice|text:/, line);
});

test('05C-I8 not-saved end clears ownership and reports the fixed reason', async () => {
  const f = fixture();
  await f.client.recoverChatRequest();
  f.durability.fail('user', new Error('synthetic save failure'));
  const started = f.client.startChatRequest('question', []);
  assert.ok(started, 'request attached so the not_saved dispatch is exercised');
  await started.done;
  assert.equal(f.chat().origin, null);
  assert.equal(f.chat().endedReason, 'not_saved');
  assert.equal(f.status()?.text, PRODUCT05_COPY.notSaved);
});

// ---- ChatPane rendering against the real module singleton view (no module mocks) ----
const storage = { getItem: () => null, setItem() {}, removeItem() {} };
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage, sessionStorage: storage,
  addEventListener() {}, removeEventListener() {}, setInterval: () => 1, clearInterval() {}, setTimeout, clearTimeout,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) } });

async function pane() {
  const chatRequest = await import('../src/lib/zeroos/chatRequest');
  const { ChatPane } = await import('../src/components/zeroos/ChatPane');
  const { Composer } = await import('../src/components/zeroos/Composer');
  const { OwnerStopControl } = await import('../src/components/zeroos/OwnerStopControl');
  return { chatRequest, ChatPane, Composer, OwnerStopControl };
}
type Props = Record<string, unknown>;
const origin = Object.freeze({ id: 'r1', access: 'user' as const, conversationId: 'visible', userMessageId: 'u1', mode: 'chat' as const, capability: 'auto' as const });
function renderWith(p: Awaited<ReturnType<typeof pane>>, chat05: Product05ChatState, extra: Props = {}, savedReason?: 'length'|'eos') {
  const view = p.chatRequest.chatRequestView as unknown as { forConversation: () => unknown };
  const original = view.forConversation;
  const base = p.chatRequest.chatRequestView.get() as unknown as Props;
  view.forConversation = () => ({ ...base, active: chat05.origin, stopAvailable: Boolean(chat05.origin), cancelling: false, modelWorking: false, chat05, ...extra });
  const old = useZeroOS.getState();
  useZeroOS.setState({ access: 'user', nav: 'chat', capability: 'auto', sending: Boolean(chat05.origin), projects: [], activeTask: null, currentId: 'visible',
    conversations: [{ id: 'visible', title: '', createdAt: 1, updatedAt: 1, messages: [
      { id: 'u1', role: 'user', content: 'question', createdAt: 1 },
      { id: 'a1', role: 'assistant', content: 'answer', createdAt: 2, ...(savedReason?{completionReason:savedReason}:{}) } ] }] });
  const h = harness(p.ChatPane);
  try {
    const tree = h.render();
    const all = elements(tree) as React.ReactElement<Props>[];
    const slot = all.find(e => String(e.props.className ?? '').includes('zero-chat-composer-slot'))!;
    const inSlot = elements(slot) as React.ReactElement<Props>[];
    const feedback = inSlot.find(e => e.props['data-chat-request-feedback'] !== undefined);
    const composer = inSlot.find(e => e.type === p.Composer)!;
    const scroll = all.find(e => typeof e.props.onScrollCapture === 'function');
    const shortened = all.filter(e => e.props['data-reply-shortened'] !== undefined);
    return { all, feedback, composer, scroll, shortened, text: feedback ? words(feedback) : null };
  } finally { h.restore(); useZeroOS.setState(old); view.forConversation = original; }
}
const st = (patch: Partial<Product05ChatState>): Product05ChatState => Object.freeze({ ...initialProduct05ChatState, ...patch });

test('05C-I9 ChatPane: Sending… with no Stop and no working perimeter before acceptance', async () => {
  const p = await pane();
  const r = renderWith(p, st({ phase: 'sending', origin }), { modelWorking: false });
  assert.equal(r.text, PRODUCT05_COPY.sending);
  assert.equal(r.feedback?.props['data-chat-request-feedback'], 'sending');
  assert.equal(r.feedback?.props.role, 'status');
  assert.equal(r.feedback?.props['aria-live'], 'polite');
  assert.equal(r.composer.props.stopControl, null);
  assert.equal(r.composer.props.working, false);
  assert.ok(!r.all.some(e => words(e) === PRODUCT05_COPY.working));
});

test('05C-I10 ChatPane: accepted shows Working… and an enabled Stop wired to the owned origin', async () => {
  const p = await pane();
  const r = renderWith(p, st({ phase: 'working', origin, accepted: true }));
  assert.equal(r.text, PRODUCT05_COPY.working);
  assert.equal(r.composer.props.working, true);
  const stop = r.composer.props.stopControl as React.ReactElement<Props>;
  assert.equal(stop.type, p.OwnerStopControl);
  assert.equal(stop.props.stopping, false);
});

test('05C-I11 ChatPane: Stopping… disables Stop; stop_unconfirmed warns and re-enables it, never Stopped', async () => {
  const p = await pane();
  const stopping = renderWith(p, st({ phase: 'stopping', origin, accepted: true, stopRequested: true }));
  assert.equal(stopping.text, PRODUCT05_COPY.stopping);
  assert.equal((stopping.composer.props.stopControl as React.ReactElement<Props>).props.stopping, true);
  assert.equal(stopping.composer.props.working, false);
  const unconfirmed = renderWith(p, st({ phase: 'stop_unconfirmed', origin, accepted: true, stopRequested: true }));
  assert.equal(unconfirmed.text, PRODUCT05_COPY.stopUnconfirmed);
  assert.equal(unconfirmed.feedback?.props['data-tone'], 'warning');
  assert.equal((unconfirmed.composer.props.stopControl as React.ReactElement<Props>).props.stopping, false);
  assert.ok(!unconfirmed.all.some(e => words(e).includes(PRODUCT05_COPY.stopped)));
});

test('05C-I12 ChatPane: status for another conversation is not shown; Stop hidden there', async () => {
  const p = await pane();
  const r = renderWith(p, st({ phase: 'working', origin: { ...origin, conversationId: 'elsewhere' }, accepted: true }));
  assert.equal(r.feedback, undefined);
  assert.equal(r.composer.props.stopControl, null);
  assert.equal(r.composer.props.working, false);
});

test('05C-I13 ChatPane: shortened notice only for a length completion of that message (dormant until the server forwards it)', async () => {
  const p = await pane();
  const outcome = { requestId: 'r1', access: 'user' as const, conversationId: 'visible', status: 'completed' as const, assistantId: 'a1', historical: false };
  assert.equal(renderWith(p, st({ outcome })).shortened.length, 0, 'no reason forwarded: no notice');
  assert.equal(renderWith(p, st({ outcome: { ...outcome, completionReason: 'eos' } })).shortened.length, 0);
  const length = renderWith(p, st({ outcome: { ...outcome, completionReason: 'length' } }));
  assert.equal(length.shortened.length, 1);
  assert.equal(words(length.shortened[0]), PRODUCT05_COPY.shortened);
  assert.equal(length.shortened[0].props['data-transcript-noncontent'], '');
});

test('05C-I14 ChatPane: transcript viewport scroll feeds followTail; nested scrollers do not', async () => {
  const p = await pane();
  const r = renderWith(p, st({}));
  const onScroll = r.scroll!.props.onScrollCapture as (e: { target: unknown }) => void;
  const real = () => (p.chatRequest.chatRequestView.get() as { chat05: Product05ChatState }).chat05.followTail;
  const el = (attr: boolean, top: number) => ({ hasAttribute: (n: string) => attr && n === 'data-radix-scroll-area-viewport', scrollHeight: 1000, clientHeight: 200, scrollTop: top });
  onScroll({ target: el(true, 100) }); assert.equal(real(), false, 'scrolled up');
  onScroll({ target: el(false, 800) }); assert.equal(real(), false, 'a code block scroll is not reading position');
  onScroll({ target: el(true, 790) }); assert.equal(real(), true, 'back at the end');
});

test('05C-I15 switching chats places immediately and subsequent output respects reading position and motion preference', t => {
  const scrolls: ScrollBehavior[] = [];
  const bottom = { current: { scrollIntoView(options?: ScrollIntoViewOptions | boolean) {
    assert.ok(options && typeof options === 'object' && options.behavior);
    scrolls.push(options.behavior);
  } } as HTMLElement };
  const state = { chat: 'first', messages: 1, follow: true, reducedMotion: false };
  const h = harness(() => useChatTailScroll(bottom, state.chat, state.messages, false, undefined, state.follow, state.reducedMotion));
  t.after(() => h.restore());
  const render = () => { h.render(); h.flush(); };
  render();
  assert.deepEqual(scrolls, ['instant']);
  state.messages++; render();
  assert.deepEqual(scrolls, ['instant', 'smooth']);
  state.follow = false; state.messages++; render();
  assert.equal(scrolls.length, 2, 'output leaves the reader in place');
  state.follow = true; state.reducedMotion = true; render();
  assert.equal(scrolls.length, 2, 'a preference change alone does not scroll');
  state.messages++; render();
  assert.deepEqual(scrolls, ['instant', 'smooth', 'instant']);
  state.chat = 'second'; state.follow = false; render();
  assert.deepEqual(scrolls, ['instant', 'smooth', 'instant', 'instant']);
});

for (const terminal of ['cancelled', 'interrupted', 'save_failed'] as const) test(`Next6 ${terminal} uses fixed scoped outcome instead of diagnostic text`, async t => {
 const f = fixture(); t.after(() => f.client.setObservationEnabled(false)); const started = await startAccepted(f);
 const assistant = { id: 'retained', role: 'assistant' as const, content: 'Recoverable answer', createdAt: 3 };
 f.server.requests = [snap(f, started.origin, terminal, { message: SERVER_FREE_TEXT, ...(terminal === 'save_failed' ? { assistant } : {}), result: { ok: true, completionReason: 'length' } })];
 await until(() => f.chat().origin === null, 'terminal settled');
 assert.equal(f.chat().outcome?.completionReason ?? 'unknown', 'unknown');
 assert.doesNotMatch(f.client.chatRequestView.get().notice, new RegExp(SERVER_FREE_TEXT));
 assert.equal(f.status()?.text, terminal === 'cancelled' ? PRODUCT05_COPY.stopped : terminal === 'interrupted' ? PRODUCT05_COPY.interrupted : PRODUCT05_COPY.saveFailed);
 if (terminal === 'save_failed') { assert.equal(f.durability.get('user').candidate?.conversations[0].messages.at(-1)?.content, assistant.content); assert.doesNotMatch(f.durability.get('user').message, new RegExp(SERVER_FREE_TEXT)); }
});

for (const reason of ['length', 'eos', undefined, 'invented'] as const) test(`Next6 actual controller receives ${reason ?? 'missing'} live outcome once`, async t => {
 const f = fixture(); t.after(() => f.client.setObservationEnabled(false)); const started = await startAccepted(f);
 const assistant = { id: 'live-answer', role: 'assistant' as const, content: 'Public answer', createdAt: 3 };
 f.remote.conversations[0].messages.push(assistant);
 f.server.requests = [snap(f, started.origin, 'completed', { assistant, result: { ok: true, completionReason: reason } as ChatRequestSnapshot['result'] })];
 await until(() => f.chat().origin === null, 'live completion'); await started.done;
 assert.equal(f.chat().outcome?.completionReason ?? 'unknown', reason === 'length' || reason === 'eos' ? reason : 'unknown');
 assert.equal(f.store.getState().conversations[0].messages.filter(m => m.id === assistant.id).length, 1);
});

test('Next6 ChatPane scopes retained notices and shortened metadata even when message IDs collide', async () => {
 const p = await pane();
 for (const scope of [{ access: 'advanced' as const, conversationId: 'visible' }, { access: 'user' as const, conversationId: 'other' }]) {
  const outcome = { requestId: 'r1', ...scope, status: 'completed' as const, assistantId: 'a1', historical: false, completionReason: 'length' as const };
  const rendered = renderWith(p, st({ outcome }), { notice: 'Scoped recovery notice', noticeOrigin: { ...origin, ...scope } });
  assert.equal(rendered.shortened.length, 0, 'another scope cannot label this transcript');
  assert.ok(rendered.all.every(e => !words(e).includes('Scoped recovery notice')), 'another scope cannot announce an outcome here');
 }
 const own = renderWith(p, st({}), { notice: 'Scoped recovery notice', noticeOrigin: origin });
 assert.ok(own.all.some(e => words(e).includes('Scoped recovery notice')));
});

test('Next6 admission refusal uses fixed copy without promoting server diagnostics', async t => {
 const f = fixture(); t.after(() => f.client.setObservationEnabled(false)); await f.client.recoverChatRequest();
 const started = f.client.startChatRequest('question', [])!;
 await until(() => f.server.posts === 1, 'posted');
 f.server.post.resolve(Response.json({ ok: false, error: { message: SERVER_FREE_TEXT } }, { status: 409 }));
 await started.done;
 assert.equal(f.chat().endedReason, 'refused'); assert.equal(f.status()?.text, PRODUCT05_COPY.refused);
 assert.equal(f.client.chatRequestView.get().notice, PRODUCT05_COPY.refused);
 assert.equal(f.client.chatRequestView.get().noticeOrigin?.conversationId, started.origin.conversationId);
});

test('Next6 controller refuses terminal snapshots from another access/conversation/mode', async t => {
 const f = fixture(); t.after(() => f.client.setObservationEnabled(false)); const started = await startAccepted(f);
 for (const changed of [{ access: 'advanced' as const }, { conversationId: 'other' }, { mode: 'reasoning' as const }]) {
  f.server.requests = [snap(f, started.origin, 'completed', { origin: { ...started.origin, ...changed }, result: { ok: true, completionReason: 'length' }, message: SERVER_FREE_TEXT })];
  await tick(30); assert.ok(f.chat().origin, 'foreign snapshot does not settle this request'); assert.equal(f.chat().outcome, null);
  assert.doesNotMatch(f.client.chatRequestView.get().notice, new RegExp(SERVER_FREE_TEXT));
 }
 f.server.requests = [snap(f, started.origin, 'cancelled')]; await started.done;
 assert.equal(f.status()?.text, PRODUCT05_COPY.stopped);
});

 test('Next6 canonical completion survives fresh desktop state without a live outcome',async()=>{
 const p=await pane();assert.equal(renderWith(p,initialProduct05ChatState,{},'length').shortened.length,1);assert.equal(renderWith(p,initialProduct05ChatState,{},'eos').shortened.length,0);assert.equal(renderWith(p,initialProduct05ChatState).shortened.length,0);
});
