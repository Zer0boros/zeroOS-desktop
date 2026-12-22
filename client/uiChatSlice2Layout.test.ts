import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import * as React from 'react';
import type { Attachment, Conversation } from '../src/lib/zeroos/types';
import type { ChatRequestOrigin } from '../shared/contracts/chatRequest';
import { elements, harness, words } from './phase2dUiHarness';
import { initialProduct05ChatState } from '../src/lib/zeroos/product05ChatState';

const storage = { getItem: () => null, setItem() {}, removeItem() {} };
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage, sessionStorage: storage,
  addEventListener() {}, removeEventListener() {}, setInterval: () => 1, clearInterval() {}, setTimeout, clearTimeout } });
const api = await import('../src/lib/zeroos/conversationApi');
const baseDurability = api.conversationDurability.get('user');
let saveState = { ...baseDurability, revision: 1 as number | null, status: 'saved' as typeof baseDurability.status };
mock.module(new URL('../src/lib/zeroos/conversationApi.ts', import.meta.url).href, { exports: {
  ...api, conversationDurability: { ...api.conversationDurability, subscribe: () => () => {}, get: () => saveState },
} } as unknown as Parameters<typeof mock.module>[1]);
let active: ChatRequestOrigin | null = null;
let accepted = true;
let modelWorking = false, previewStale = false;
// PRODUCT-05C: server acceptance (admitting/running) is distinct from model work (running).
let accepted05 = false;
let starts: Array<{ text: string; files: Attachment[] }> = [];
let cancellations: ChatRequestOrigin[] = [];
mock.module(new URL('../src/lib/zeroos/chatRequest.ts', import.meta.url).href, { exports: {
  recoverChatRequest: async () => {},
  chatRequestView: { subscribe: () => () => {}, get: () => ({ active, terminal: null,
    cancelling: false, modelWorking, stopAvailable: Boolean(active), notice: '', preview: null, previewStale, context: null,
    chat05: { ...initialProduct05ChatState, origin: active, accepted: Boolean(active) && (accepted05 || modelWorking),
      phase: !active ? 'idle' : accepted05 || modelWorking ? 'working' : 'sending', connectionLost: previewStale } }) },
  dispatchChatScroll: () => {},
  cancelChatRequest: async (origin: ChatRequestOrigin) => { cancellations.push(origin); },
  prepareChatRequest: async (text: string, files: Attachment[]) => {
    starts.push({ text, files }); if (!accepted) return null;
    const conversationId = store.getState().currentId || 'accepted-chat';
    active = { id: 'accepted-request', access: 'user', conversationId, userMessageId: 'accepted-user', mode: 'chat', capability: 'auto' };
    store.setState({ currentId: conversationId, conversations: [{ ...chat(conversationId),
      messages: [{ id: active.userMessageId, role: 'user', content: text, createdAt: 1, attachments: files }] }] });
    return { origin: active, done: Promise.resolve() };
  },
} } as unknown as Parameters<typeof mock.module>[1]);
const [{ ChatPane }, { Composer }, { OwnerStopControl }, { useZeroOS: store }] = await Promise.all([
  import('../src/components/zeroos/ChatPane'), import('../src/components/zeroos/Composer'),
  import('../src/components/zeroos/OwnerStopControl'), import('../src/lib/zeroos/store'),
]);
type Props = Record<string, unknown>;
const nodes = (tree: React.ReactNode) => elements(tree) as React.ReactElement<Props>[];
const findClass = (tree: React.ReactNode, name: string) => nodes(tree).find(e => String(e.props.className ?? '').split(/\s+/).includes(name))!;
const composer = (tree: React.ReactNode) => nodes(tree).find(e => e.type === Composer)!;
const chat = (id = 'draft'): Conversation => ({ id, title: '', createdAt: 1, updatedAt: 1, messages: [] });
function reset(conversation: Conversation | null = chat()) {
  saveState = { ...baseDurability, revision: 1, status: 'saved' }; active = null; modelWorking = false; previewStale = false; accepted05 = false; starts = []; cancellations = []; accepted = true;
  store.setState({ access: 'user', nav: 'chat', capability: 'auto', sending: false, projects: [], activeTask: null,
    conversations: conversation ? [conversation] : [], currentId: conversation?.id ?? '' });
}
const send = (tree: React.ReactNode, text = 'first question') => (composer(tree).props.onSend as (text: string, files: Attachment[]) => Promise<boolean>)(text, []);

test('only hydrated editable empty Chat opts into the responsive centered composition', () => {
  reset(); const view = harness(ChatPane);
  try {
    const tree = view.render(); assert.equal(findClass(tree, 'zero-chat-layout').props['data-empty'], true);
    assert.ok(nodes(tree).some(e => e.type === 'h1'));
    assert.equal(nodes(tree).filter(e => e.type === Composer).length, 1);
    assert.ok(nodes(findClass(tree, 'zero-chat-composer-slot')).some(e => e.type === Composer));
  } finally { view.restore(); }
});

for (const state of ['loading', 'restored', 'resolving', 'hydrationRequired', 'error'] as const) {
  test(`${state} never presents temporary empty state as centered New Chat`, () => {
    reset();
    if (state === 'loading') saveState = { ...saveState, revision: null, status: 'loading' };
    else if (state === 'error') saveState = { ...saveState, status: 'error' };
    else saveState = { ...saveState, [state]: true };
    const view = harness(ChatPane);
    try { const tree = view.render(); assert.equal(findClass(tree, 'zero-chat-layout').props['data-empty'], false);
      assert.ok(!nodes(tree).some(e => e.type === 'h1'));
    } finally { view.restore(); }
  });
}

test('accepted first message retains the same Composer position after preparation', async () => {
  reset(null); const view = harness(ChatPane);
  try {
    const before = view.render(); assert.equal(await send(before), true);
    assert.deepEqual(starts, [{ text: 'first question', files: [] }]);
    const after = view.render(); assert.equal(findClass(after, 'zero-chat-layout').props['data-empty'], false);
    assert.equal(findClass(after, 'zero-chat-composer-slot').props['data-first-message'], true);
    assert.equal(composer(before).type, composer(after).type); assert.equal(composer(before).key, composer(after).key);
    const directBefore = React.Children.toArray(findClass(before, 'zero-chat-layout').props.children as React.ReactNode);
    const directAfter = React.Children.toArray(findClass(after, 'zero-chat-layout').props.children as React.ReactNode);
    assert.equal(directBefore.length, directAfter.length);
    assert.equal(findClass(directBefore.at(-1), 'zero-chat-composer-slot').type, findClass(directAfter.at(-1), 'zero-chat-composer-slot').type);
    assert.match(words(after), /first question/);
  } finally { view.restore(); }
});

test('rejected first message keeps the genuine empty composition and no transition', async () => {
  reset(); accepted = false; const view = harness(ChatPane);
  try { assert.equal(await send(view.render()), false); const tree = view.render();
    assert.equal(findClass(tree, 'zero-chat-layout').props['data-empty'], true);
    assert.equal(findClass(tree, 'zero-chat-composer-slot').props['data-first-message'], false);
    assert.deepEqual(store.getState().conversations[0].messages, []);
  } finally { view.restore(); }
});

test('established reload uses bottom layout and has no first-message animation', () => {
  reset({ ...chat(), messages: [{ id: 'saved', role: 'assistant', content: 'Saved answer', createdAt: 1 }] });
  const view = harness(ChatPane);
  try { const tree = view.render(); assert.equal(findClass(tree, 'zero-chat-layout').props['data-empty'], false);
    assert.equal(findClass(tree, 'zero-chat-composer-slot').props['data-first-message'], false);
    assert.ok(nodes(tree).some(e => e.props.content === 'Saved answer'));
    assert.ok(findClass(tree, 'zero-chat-assistant-message'));
  } finally { view.restore(); }
});

for (const state of ['archived', 'deleted'] as const) test(`${state} Chat preserves read-only admission and truthful notice`, async () => {
  reset({ ...chat(), state }); const view = harness(ChatPane);
  try { const tree = view.render(); assert.equal(composer(tree).props.disabled, true);
    assert.equal(findClass(tree, 'zero-chat-layout').props['data-empty'], false);
    assert.equal(await send(tree), false); assert.equal(starts.length, 0); assert.match(words(tree), /read-only/);
  } finally { view.restore(); }
});

test('trusted working material and Stop use the visible exact owner; another conversation stays idle', () => {
  reset(); modelWorking = true; active = { id: 'owner', access: 'user', conversationId: 'draft', userMessageId: 'user', mode: 'chat', capability: 'auto' };
  const view = harness(ChatPane);
  try {
    let tree = view.render(); assert.equal(composer(tree).props.working, true);
    const stop = composer(tree).props.stopControl as React.ReactElement<{ onStop: () => void }>;
    assert.equal(stop.type, OwnerStopControl); stop.props.onStop(); assert.equal(cancellations[0], active);
    store.setState({ conversations: [chat('other')], currentId: 'other' }); tree = view.render();
    assert.equal(composer(tree).props.working, false); assert.equal(composer(tree).props.stopControl, null);
  } finally { view.restore(); }
});

test('perimeter stays idle during local preparation and stale observations without changing Stop', () => {
  reset(); active = { id: 'owner', access: 'user', conversationId: 'draft', userMessageId: 'user', mode: 'chat', capability: 'auto' };
  const view = harness(ChatPane);
  try {
    // PRODUCT-05C F1: before the server accepts, nothing is working and there is nothing to stop.
    assert.equal(composer(view.render()).props.working, false);
    assert.equal(composer(view.render()).props.stopControl, null);
    accepted05 = true; assert.ok(composer(view.render()).props.stopControl);
    modelWorking = true; assert.equal(composer(view.render()).props.working, true);
    previewStale = true; assert.equal(composer(view.render()).props.working, false);
    previewStale = false; store.setState({ access: 'advanced' });
    assert.equal(composer(view.render()).props.working, false);
  } finally { view.restore(); }
});
