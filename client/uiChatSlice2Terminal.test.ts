import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStore } from 'zustand/vanilla';
import type { ChatRequestSnapshot } from '../shared/contracts/chatRequest';
import type { Conversation } from '../src/lib/zeroos/types';
import { ConversationDurability, type WorkspacePayload } from '../src/lib/zeroos/conversationDurability';
import { useZeroOS } from '../src/lib/zeroos/store';
import { createChatRequestClient } from '../src/lib/zeroos/chatRequest';
import { isChatDestinationProtected } from '../src/lib/zeroos/chatRequestOwnership';

async function fixture(content = 'question') {
  const conversation: Conversation = { id: 'conversation', title: 'Synthetic', createdAt: 1, updatedAt: 1, messages: [] };
  const remote: WorkspacePayload = { schemaVersion: 2, access: 'user', revision: 1, currentId: conversation.id, conversations: [conversation], savedAt: 1 };
  const store = createStore(() => ({ ...useZeroOS.getState(), access: 'user' as const, conversations: [conversation], currentId: conversation.id,
    capability: 'auto' as const, nav: 'chat' as const, sending: false,
    pushUser: () => { conversation.messages.push({ id: 'question', role: 'user', content, createdAt: 2 }); return 'question'; } }));
  const durability = new ConversationDurability(async () => remote);
  durability.acceptGeneration('user', remote);
  const cancellations: unknown[] = [];
  const observation = { requests: [] as ChatRequestSnapshot[], failWorkspace: false };
  const fetcher: typeof fetch = async (url, init) => {
    const pathname = new URL(String(url)).pathname;
    if (pathname === '/conversations' && observation.failWorkspace) throw new Error('synthetic unavailable');
    if (pathname === '/conversations') return Response.json({ data: { workspace: remote } });
    if (pathname === '/ai-runtime/requests') return Response.json({ sessionId: 'session', requests: observation.requests });
    if (pathname === '/ai-runtime/cancel') { cancellations.push(JSON.parse(String(init?.body))); return Response.json({ ok: true }); }
    return new Promise<Response>(() => {});
  };
  const client = createChatRequestClient({ store, durability, fetch: fetcher });
  await client.recoverChatRequest();
  const request = client.startChatRequest(content, [])!;
  assert.ok(request);
  return { client, request, store, durability, remote, cancellations, observation, fetcher };
}
for (const status of ['completed', 'failed', 'cancelled', 'interrupted', 'save_failed'] as const) {
  test(`authoritative ${status} is published once with exact origin and atomic ownership release`, async () => {
    const f = await fixture();
    assert.equal(f.client.chatRequestView.get().terminal, null);
    assert.equal(f.client.chatRequestView.get().active, f.request.origin);
    assert.equal(f.client.startChatRequest('blocked', []), null);
    assert.equal(isChatDestinationProtected('user', 'conversation'), true);
    const events: unknown[] = [];
    f.client.chatRequestView.subscribe(() => { const view = f.client.chatRequestView.get(); if (view.terminal) { events.push(view.terminal); assert.equal(view.active, null); } });
    const snapshot: ChatRequestSnapshot = { origin: { ...f.request.origin }, status };
    assert.equal(await f.client.completeChatRequest(f.request.origin, snapshot), true);
    await f.request.done;
    const terminal = f.client.chatRequestView.get().terminal!;
    assert.equal(terminal.origin, f.request.origin);
    assert.equal(terminal.status, status);
    assert.equal(terminal.sequence, 1);
    assert.equal(Object.isFrozen(terminal), true);
    assert.equal(f.store.getState().sending, false);
    assert.equal(isChatDestinationProtected('user', 'conversation'), false);
    assert.equal(f.durability.get('user').activeRequests, 0);
    assert.equal(await f.client.completeChatRequest(f.request.origin, snapshot), false);
    assert.equal(events.length, 1);
  });
}
for (const content of ['', 'x'.repeat(10001)]) test(`failed truth ignores transcript counterexample length ${content.length}`, async () => {
  const f = await fixture(content);
  f.remote.conversations[0].messages.push({ id: 'error-answer', role: 'assistant', content: 'An assistant row exists', createdAt: 3 });
  await f.client.completeChatRequest(f.request.origin, { origin: f.request.origin, status: 'failed', result: { ok: false, error: 'invalid request' } });
  assert.equal(f.client.chatRequestView.get().terminal?.status, 'failed');
});
test('exact ownership guards and cancellation identity are unchanged', async () => {
  const f = await fixture();
  await f.client.cancelChatRequest({ ...f.request.origin });
  assert.equal(f.cancellations.length, 0);
  await f.client.cancelChatRequest(f.request.origin);
  await f.client.cancelChatRequest(f.request.origin);
  assert.deepEqual(f.cancellations, [{ requestId: f.request.origin.id, sessionId: 'session' }]);
  for (const origin of [ { ...f.request.origin, id: 'wrong' }, { ...f.request.origin, access: 'admin' as const },
    { ...f.request.origin, conversationId: 'other' }, { ...f.request.origin, userMessageId: 'other' },
    { ...f.request.origin, mode: 'reasoning' as const }, { ...f.request.origin, capability: 'reasoning' as const } ]) {
    assert.equal(await f.client.completeChatRequest(f.request.origin, { origin, status: 'completed' }), false);
  }
  assert.equal(await f.client.completeChatRequest({ ...f.request.origin }, { origin: f.request.origin, status: 'completed' }), false);
  assert.equal(await f.client.completeChatRequest(f.request.origin, { origin: f.request.origin, status: 'running' }), false);
  assert.equal(f.client.chatRequestView.get().terminal, null);
  assert.equal(f.client.chatRequestView.get().active, f.request.origin);
  await f.client.completeChatRequest(f.request.origin, { origin: f.request.origin, status: 'cancelled' });
});

test('canonical adoption retry emits no early signal, then exactly one event', async () => {
  const f = await fixture();
  const snapshot: ChatRequestSnapshot = { origin: f.request.origin, status: 'completed' };
  f.observation.failWorkspace = true;
  assert.equal(await f.client.completeChatRequest(f.request.origin, snapshot), false);
  assert.equal(f.client.chatRequestView.get().terminal, null);
  assert.equal(f.client.chatRequestView.get().active, f.request.origin);
  f.observation.failWorkspace = false;
  assert.equal(await f.client.completeChatRequest(f.request.origin, snapshot), true);
  assert.equal(f.client.chatRequestView.get().terminal?.sequence, 1);
  const next = f.client.startChatRequest('next', [])!;
  assert.ok(next);
  await f.client.completeChatRequest(next.origin, { origin: next.origin, status: 'completed' });
  assert.equal(f.client.chatRequestView.get().terminal?.sequence, 2);
});
test('reload processes historical completed snapshot without a fresh presentation event', async () => {
  const f = await fixture();
  await f.client.completeChatRequest(f.request.origin, { origin: f.request.origin, status: 'completed' });
  f.observation.requests = [{ origin: f.request.origin, status: 'completed' }];
  let saved: string | null = JSON.stringify({ origin: f.request.origin, sessionId: 'session' });
  const storage = { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; }, removeItem: () => { saved = null; } };
  const fresh = createChatRequestClient({ store: f.store, durability: f.durability, fetch: f.fetcher, storage });
  const observed: unknown[] = [];
  fresh.chatRequestView.subscribe(() => observed.push(fresh.chatRequestView.get().terminal));
  await fresh.recoverChatRequest();
  assert.equal(fresh.chatRequestView.get().active, null);
  assert.equal(fresh.chatRequestView.get().terminal, null);
  assert.ok(observed.every(value => value === null));
  assert.equal(saved, null);
});
test('HTTP rejection without a terminal snapshot never invents terminal truth', async () => {
  const f = await fixture();
  await f.client.completeChatRequest(f.request.origin, { origin: f.request.origin, status: 'cancelled' });
  const rejecting: typeof fetch = async (url, init) => new URL(String(url)).pathname === '/ai-runtime/chat'
    ? Response.json({ ok: false, error: { message: 'not admitted' } }, { status: 400 }) : f.fetcher(url, init);
  const fresh = createChatRequestClient({ store: f.store, durability: f.durability, fetch: rejecting });
  const request = fresh.startChatRequest('x'.repeat(10001), [])!;
  await request.done;
  assert.equal(fresh.chatRequestView.get().active, null);
  assert.equal(fresh.chatRequestView.get().terminal, null);
});
test('rejoining running work can emit its later fresh authoritative completion', async () => {
  const f = await fixture();
  await f.client.completeChatRequest(f.request.origin, { origin: f.request.origin, status: 'cancelled' });
  f.observation.requests = [{ origin: f.request.origin, status: 'running' }];
  const fresh = createChatRequestClient({ store: f.store, durability: f.durability, fetch: f.fetcher });
  await fresh.recoverChatRequest();
  const recoveredOrigin = fresh.chatRequestView.get().active!;
  assert.deepEqual(recoveredOrigin, f.request.origin);
  assert.equal(fresh.chatRequestView.get().terminal, null);
  assert.equal(await fresh.completeChatRequest(recoveredOrigin, { origin: recoveredOrigin, status: 'completed' }), true);
  assert.equal(fresh.chatRequestView.get().terminal?.origin, recoveredOrigin);
  assert.equal(fresh.chatRequestView.get().terminal?.status, 'completed');
});

test('paused observation withholds completion until observation resumes', async () => {
  const f = await fixture();
  const origin = f.request.origin;
  const snapshot: ChatRequestSnapshot = { origin, status: 'completed' };
  f.client.setObservationEnabled(false);
  assert.equal(await f.client.completeChatRequest(origin, snapshot), false);
  assert.equal(f.client.chatRequestView.get().terminal, null);
  assert.equal(f.client.chatRequestView.get().active, origin);
  f.client.setObservationEnabled(true);
  assert.equal(await f.client.completeChatRequest(origin, snapshot), true);
  assert.equal(f.client.chatRequestView.get().terminal?.sequence, 1);
});
