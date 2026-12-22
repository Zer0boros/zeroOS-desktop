import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mock, test, before, type TestContext } from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
// Controller-only fixture: no AppShell to establish the disabled composition.
before(disabledIdentityPresentation);
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createStore } from 'zustand/vanilla';
import type { ChatReply, ChatRequestSnapshot } from '../shared/contracts/chatRequest';
import type { AccessLevel, Attachment, Capability, Conversation } from '../src/lib/zeroos/types';
import { PRODUCT05_COPY } from '../src/lib/zeroos/product05ChatState';
import type { WorkspacePayload } from '../src/lib/zeroos/conversationDurability';

const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-s02-client-')));
process.env.HOME = home;
const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage, sessionStorage: storage, addEventListener: () => {} } });
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
let answer = deferred<ChatReply>(), entered = deferred<void>();
let calls = 0, accepting = true;
let lastPayload: unknown;
let imagePrompts: string[] = [];
let rendererSize: {width:number;height:number} | undefined;
const infer = async (signal?: AbortSignal) => { calls++; entered.resolve(); const result = await answer.promise; signal?.throwIfAborted(); return result; };
stub('supervisor', { canAcceptAIRequests: () => accepting, beginAIRequest: () => accepting, endAIRequest: () => {}, status: () => ({ lifecycle: accepting ? 'ready' : 'stopping' }) });
stub('modelProvider', { localMlxProvider: {
  status: () => ({ loaded: true, reasoningAvailable: true, model: 'synthetic', runtime: 'fake', contextWindowTokens: 10000 }),
  countTokens: async () => ({ promptTokens: 1 }),
  chat: async (_messages: unknown, _tokens: number, _mode: string, _budget: number, _admission: boolean, signal?: AbortSignal) => infer(signal),
  vision: async (_messages: unknown, _images: unknown, _tokens: number, signal?: AbortSignal) => infer(signal),
  image: async (prompt: string, output: string, options: {width:number;height:number}, signal?: AbortSignal) => {
    rendererSize = {width:options.width,height:options.height};
    imagePrompts.push(prompt);
    const result = await infer(signal); await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.writeFile(output, Buffer.from('iVBORw0KGgo=', 'base64')); return { ...result, ...options, imagePath: output };
  },
} });
const source = { ref: 'K1', sourceId: 'source', name: 'Synthetic', path: 'Synthetic', chunkId: 'chunk', ordinal: 0, score: 1, excerpt: 'evidence', sha256: 'synthetic' };
stub('memory', { buildMemoryContext: async () => '' });
stub('knowledge', { resolveExplicitSources: async () => { throw new Error('Unexpected explicit Library resolution'); }, retrieve: async () => ({ context: '', sources: [source] }) });
stub('continuity', { recordModelSeen: async () => {} });
const { useZeroOS: store } = await import('../src/lib/zeroos/store');
const { conversationDurability: durability } = await import('../src/lib/zeroos/conversationApi');
const { ConversationDurability } = await import('../src/lib/zeroos/conversationDurability');
const { createChatRequestClient } = await import('../src/lib/zeroos/chatRequest');
const service = await import('../server/conversations');
const { handle: ai } = await import('../server/routes/aiRuntime');
const { handleControl: controls } = await import('../server/routes/models');
const { handle: conversations } = await import('../server/routes/conversations');
const { dispatchRoutes } = await import('../server/routes/dispatch');
const { ordinaryOperations } = await import('../server/ordinaryOperations');
const { chatRequestSnapshots, chatRequestSessionId, parseChatOrigin, runChatRequest } = await import('../server/chatRequests');
const { handle: projectRoutes } = await import('../server/routes/projects');
const { projects: canonicalProjects } = await import('../server/projects');
const levels = ['user', 'advanced', 'admin'] as const;
const chat = (id = 'same'): Conversation => ({ experience:'zeroos', id, title: id, createdAt: 1, updatedAt: 1, messages: [] });

async function fixture(t: TestContext, readTimeoutMs?: number) {
  answer = deferred<ChatReply>(); entered = deferred<void>(); calls = 0; accepting = true; values.clear(); imagePrompts = []; rendererSize = undefined;
  ordinaryOperations.open('running');
  await service.flushConversationWrites(); await fs.rm(path.join(home, 'ZeroOS'), { recursive: true, force: true });
  for (const access of levels) {
    await durability.settle(access); durability.discardRecovery(access);
    const remote = await service.saveWorkspace(access, [chat()], 'same', 0);
    await durability.resolve(access, async () => remote as WorkspacePayload); durability.discardRecovery(access);
  }
  const workspaces = Object.fromEntries(levels.map(a => [a, { conversations: [chat()], currentId: 'same' }])) as ReturnType<typeof store.getState>['workspaces'];
  store.setState({ access: 'user', ...workspaces.user, workspaces, sending: false, capability: 'auto', reasoningChats: {}, nav: 'chat', projects: [], composerDrafts: {} });
  const hooks: { beforeSave?: () => Promise<void>; beforePost?: () => Promise<void>; beforeCancel?: () => Promise<void>; afterPost?: () => Promise<void>; afterSave?: () => Promise<void>; beforeLoad?: () => Promise<void>; afterLoad?: () => Promise<void>; newSession?: boolean } = {};
  let posts = 0, cancels = 0, saves = 0;
  const fetcher: typeof fetch = async (url, init) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === '/conversations/save') { saves++; await hooks.beforeSave?.(); }
    if (parsed.pathname === '/conversations') await hooks.beforeLoad?.();
    if (['/ai-runtime/chat', '/ai-runtime/reason', '/ai-runtime/vision', '/ai-runtime/image'].includes(parsed.pathname)) { posts++; lastPayload = JSON.parse(String(init?.body)); await hooks.beforePost?.(); }
    if (parsed.pathname === '/ai-runtime/cancel') { cancels++; await hooks.beforeCancel?.(); }
    let response!: Response;
    await dispatchRoutes({ req: { method: init?.method ?? 'GET' } as IncomingMessage, res: {} as ServerResponse, url: parsed,
      readJson: async () => JSON.parse(String(init?.body)) as Record<string, unknown>, streamUpload: async () => 0, sessionSecret: 'synthetic',
      sendJson: (_res, status, body) => { response = new Response(JSON.stringify(body), { status }); },
    }, [controls, ai, conversations, projectRoutes]);
    if (['/ai-runtime/chat', '/ai-runtime/reason', '/ai-runtime/vision', '/ai-runtime/image'].includes(parsed.pathname)) await hooks.afterPost?.();
    if (parsed.pathname === '/conversations/save') await hooks.afterSave?.();
    if (parsed.pathname === '/conversations') await hooks.afterLoad?.();
    if (parsed.pathname === '/ai-runtime/requests' && hooks.newSession) return new Response(JSON.stringify({ ok: true, sessionId: 'new-session', requests: [] }));
    return response;
  };
  t.mock.method(globalThis, 'fetch', fetcher);
  const client = createChatRequestClient({ store, durability, fetch: fetcher, storage, pollMs: 1, readTimeoutMs });
  await client.recoverChatRequest();
  t.after(async () => { answer.resolve({ ok: false, cancelled: true }); await durability.settle('user'); await service.flushConversationWrites(); });
  const fresh = () => {
    // New store, durability, request registry and view: no page-one state reuse.
    const blank = () => ({ conversations: [] as Conversation[], currentId: '' });
    const nextStore = createStore(() => ({ ...store.getState(), ...blank(), sending: false,
      workspaces: { user: blank(), advanced: blank(), admin: blank() } }));
    const nextDurability = new ConversationDurability(async () => { throw new Error('A fresh recovery must not save/replay.'); }, storage);
    const next = createChatRequestClient({ store: nextStore, durability: nextDurability, fetch: fetcher, storage, pollMs: 1 });
    return { client: next, store: nextStore, durability: nextDurability };
  };
  return { client, hooks, fetcher, fresh, counts: () => ({ posts, cancels, saves, calls }) };
}
const messages = (access: AccessLevel = 'user') => {
  const s = store.getState(); return (s.access === access ? s : s.workspaces[access]).conversations.find(c => c.id === 'same')?.messages ?? [];
};
const succeed = () => answer.resolve({ ok: true, text: 'answer', model: 'synthetic', runtime: 'fake', thinkingHidden: true });

test('cross-app baseline: real mark-read makes an unrefreshed browser save conflict before inference', async t => {
  const f = await fixture(t);
  const before = (await service.loadWorkspace('user')).workspace;
  const read = await service.organizeConversationWorkspace({ version: 1, access: 'user',
    operationId: 'cross-app-read-baseline', expectedOrganizationRevision: before.organization?.revision ?? 0,
    op: 'mark-read', conversationId: 'same', expectedReadState: null, throughMessageId: null });
  assert.equal(read.revision, before.revision + 1);
  assert.equal(read.organization!.revision, (before.organization?.revision ?? 0) + 1);
  const run = f.client.startChatRequest('Synthetic question after ZER0 viewing', [])!;
  await run.done;
  assert.equal(durability.get('user').status, 'conflict');
  assert.equal(f.counts().posts, 0);
  assert.equal(f.counts().calls, 0);
  assert.deepEqual((await service.loadWorkspace('user')).workspace, read);
});

for (const nav of ['chat', 'imagine'] as const) test(`cross-app prepared ${nav} adopts real first mark-read before sending`, async t => {
  const f = await fixture(t);
  store.setState({ nav, lifecycle: 'ready' });
  const before = (await service.loadWorkspace('user')).workspace;
  const read = await service.organizeConversationWorkspace({ version: 1, access: 'user',
    operationId: `cross-app-read-${nav}`, expectedOrganizationRevision: before.organization?.revision ?? 0,
    op: 'mark-read', conversationId: 'same', expectedReadState: null, throughMessageId: null });
  succeed();
  const run = await f.client.prepareChatRequest('Synthetic question after viewing', []);
  assert.ok(run);
  await run.done;
  assert.equal(f.counts().posts, 1);
  assert.equal(f.counts().calls, 1);
  assert.equal(durability.get('user').status, 'saved');
  const saved = (await service.loadWorkspace('user')).workspace;
  assert.deepEqual(saved.conversations[0].readState, read.conversations[0].readState);
  assert.equal(saved.conversations[0].messages[0].content, 'Synthetic question after viewing');
  assert.equal(store.getState().currentId, 'same');
});

test('cross-app preparation reserves duplicate Send and retains a blank Imagine destination', async t => {
  const f = await fixture(t); store.setState({ lifecycle: 'ready', nav: 'imagine' });
  store.getState().newConversation(); store.setState({ nav: 'imagine' });
  const id = store.getState().currentId, gate = deferred<void>();
  f.hooks.beforeLoad = () => gate.promise;
  const first = f.client.prepareChatRequest('First image', [], undefined, {width:2048,height:1152});
  assert.equal(await f.client.prepareChatRequest('Duplicate', []), null);
  assert.equal(f.client.startChatRequest('Bypass', []), null);
  succeed(); gate.resolve(); const run = await first; assert.ok(run); await run.done;
  assert.equal(run.origin.conversationId, id); assert.equal(run.origin.mode, 'image');
  assert.equal((lastPayload as {width:number}).width,2048);
  assert.equal((lastPayload as {height:number}).height,1152);
  assert.deepEqual(rendererSize,{width:2048,height:1152});
  const reopened = (await service.loadWorkspace('user')).workspace.conversations.find(chat => chat.id === id);
  const image = reopened?.messages.find(message => message.role === 'assistant');
  assert.ok(image?.assetId);
  assert.equal(image.imageUrl, undefined);
  assert.equal(f.counts().posts, 1); assert.equal(f.counts().calls, 1);
});

for (const change of ['navigation', 'selection', 'mode', 'draft', 'local-edit', 'access', 'lifecycle', 'observation', 'unmount'] as const)
test(`cross-app preparation refuses ${change} during its read without saving`, async t => {
  const f = await fixture(t); store.setState({ lifecycle: 'ready' });
  const gate = deferred<void>(), abort = new AbortController(); f.hooks.beforeLoad = () => gate.promise;
  const pending = f.client.prepareChatRequest('Keep this draft', [], abort.signal);
  if (change === 'navigation') store.setState({ nav: 'settings' });
  if (change === 'selection') store.setState({ currentId: 'elsewhere' });
  if (change === 'mode') store.setState({ capability: 'reasoning' });
  if (change === 'draft') store.setState({ composerDrafts: { [JSON.stringify(['user', 'same'])]: { text: 'newer edit', files: [] } } });
  if (change === 'local-edit') store.setState({ conversations: store.getState().conversations.map(c => ({ ...c, title: 'unsaved edit' })) });
  if (change === 'access') store.setState({ access: 'admin' });
  if (change === 'lifecycle') store.setState({ lifecycle: 'stopping' });
  if (change === 'observation') f.client.setObservationEnabled(false);
  if (change === 'unmount') abort.abort();
  gate.resolve(); assert.equal(await pending, null);
  assert.equal(f.counts().saves, 0); assert.equal(f.counts().posts, 0);
});

for (const change of ['navigation', 'conversation-edit', 'navigation-aba', 'conversation-aba', 'durability-edit'] as const) test(`cross-app preparation rechecks synchronous adoption subscribers: ${change}`, async t => {
  const f = await fixture(t); store.setState({ lifecycle: 'ready' });
  let changed = false; const original = store.getState().conversations;
  const mutate = () => { if (!changed) { changed = true;
    const adopted = store.getState().conversations;
    if (change === 'navigation' || change === 'navigation-aba') store.setState({ nav: 'settings' });
    if (change === 'navigation-aba') store.setState({ nav: 'chat' });
    if (change === 'conversation-edit' || change === 'durability-edit')
      store.setState({ conversations: adopted.map(c => ({ ...c, title: 'subscriber edit' })) });
    if (change === 'conversation-aba') {
      store.setState({ conversations: original }); store.setState({ conversations: adopted });
    }
  } };
  // Registered before preparation's listener: nested transitions can finish
  // before that listener receives the original publication callback.
  const unsubscribe = change === 'durability-edit' ? durability.subscribe(mutate) : store.subscribe(mutate);
  try {
    const run = await f.client.prepareChatRequest('Keep draft', []);
    if (run) { succeed(); await run.done; }
    assert.equal(run, null);
  }
  finally { unsubscribe(); }
  assert.equal(f.counts().posts, 0); assert.equal(f.counts().saves, 0);
});

test('cross-app preparation refuses navigation away and back during its read', async t => {
  const f = await fixture(t); store.setState({ lifecycle: 'ready' });
  const gate = deferred<void>(); f.hooks.beforeLoad = () => gate.promise;
  const pending = f.client.prepareChatRequest('Old send intent', []);
  store.setState({ nav: 'settings' }); store.setState({ nav: 'chat' });
  gate.resolve(); const run = await pending;
  if (run) { succeed(); await run.done; }
  assert.equal(run, null);
  assert.equal(f.counts().saves, 0); assert.equal(f.counts().posts, 0);
});

for (const state of ['archived', 'deleted'] as const) test(`cross-app preparation refuses a now-${state} destination`, async t => {
  const f = await fixture(t); store.setState({ lifecycle: 'ready' });
  const base = (await service.loadWorkspace('user')).workspace;
  await service.transitionConversation('user', 'same', state, base.revision);
  assert.equal(await f.client.prepareChatRequest('Keep draft', []), null);
  assert.equal(f.counts().posts, 0); assert.equal(f.counts().saves, 0);
});

test('cross-app preparation timeout releases reservation; retry works without replay', async t => {
  const readTimeoutMs = 8000;
  const f = await fixture(t, readTimeoutMs); store.setState({ lifecycle: 'ready' });
  const gate = deferred<void>(), reading = deferred<void>(), lateRead = deferred<void>();
  f.hooks.beforeLoad = () => { reading.resolve(); return gate.promise; };
  f.hooks.afterLoad = async () => { lateRead.resolve(); };
  // Trigger the timeout deterministically; a real filesystem retry must not
  // race the old test-only 10 ms deadline on a busy validation host.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const pending = f.client.prepareChatRequest('Keep draft', []);
    await reading.promise;
    t.mock.timers.tick(readTimeoutMs);
    assert.equal(await pending, null);
    assert.equal(f.counts().saves, 0); assert.equal(f.counts().posts, 0);
  } finally {
    t.mock.timers.reset(); gate.resolve();
  }
  await lateRead.promise;
  delete f.hooks.beforeLoad; delete f.hooks.afterLoad;
  assert.equal(f.counts().saves, 0); assert.equal(f.counts().posts, 0);
  succeed(); const run = await f.client.prepareChatRequest('Retry draft', []); assert.ok(run); await run.done;
  assert.equal(f.counts().posts, 1); assert.equal(f.counts().calls, 1);
});

test('cross-app writer after refresh still conflicts without retry or inference', async t => {
  const f = await fixture(t); store.setState({ lifecycle: 'ready' });
  f.hooks.beforeSave = async () => {
    const w = (await service.loadWorkspace('user')).workspace;
    await service.saveWorkspace('user', w.conversations, w.currentId, w.revision);
  };
  const run = await f.client.prepareChatRequest('Retain rejected question', []); assert.ok(run); await run.done;
  assert.equal(durability.get('user').status, 'conflict');
  assert.match(durability.export('user'), /Retain rejected question/);
  assert.equal(f.counts().saves, 1); assert.equal(f.counts().posts, 0);
});

test('cross-app preparation never automatically resolves a retained candidate', async t => {
  const f = await fixture(t); store.setState({ lifecycle: 'ready' });
  durability.retain('user', store.getState().conversations, 'same');
  let loads = 0; f.hooks.beforeLoad = async () => { loads++; };
  assert.equal(await f.client.prepareChatRequest('Keep draft', []), null);
  assert.equal(loads, 0); assert.equal(f.counts().saves, 0); assert.equal(f.counts().posts, 0);
});
async function until(predicate: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!predicate()) { assert.ok(Date.now() < deadline, 'owned operation must settle'); await new Promise(r => setTimeout(r, 1)); }
}
async function waitForProviderAdmission(requestId: string, timeoutMs = 3_000) {
  const providerEntered = entered.promise;
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const admitted = await Promise.race([
      providerEntered.then(() => true),
      new Promise<false>(resolve => setTimeout(() => resolve(false), 5)),
    ]);
    if (admitted) return;
    const snapshot = chatRequestSnapshots(requestId)[0];
    if (snapshot && !['admitting', 'running'].includes(snapshot.status)) {
      throw new Error(`Provider admission failed with authoritative request snapshot: ${JSON.stringify(snapshot)}`);
    }
    if (Date.now() >= deadline) {
      throw new Error(`Provider admission timed out after ${timeoutMs}ms; authoritative request snapshot: ${JSON.stringify(snapshot ?? null)}`);
    }
  }
}

test('R17 A/H full access identity and canonical reply survive identical IDs and navigation', async t => {
  const f = await fixture(t); const request = f.client.startChatRequest('question', [])!; await entered.promise;
  store.getState().setAccess('advanced'); await store.getState().hydrateConversations('advanced');
  const other = structuredClone(store.getState().conversations), selection = store.getState().currentId;
  succeed(); await request.done;
  assert.deepEqual(messages('user').map(m => m.content), ['question', 'answer']);
  assert.deepEqual(store.getState().conversations, other); assert.equal(store.getState().currentId, selection);
  assert.equal(f.counts().calls, 1); assert.equal(f.counts().saves, 1); // server owns the reply write
  assert.equal((await service.loadWorkspace('user')).workspace.conversations[0].messages.length, 2);
});
test('R17 B latest unrelated edits, mode and selection survive completion and pane departure', async t => {
  const f = await fixture(t); const request = f.client.startChatRequest('question', [])!; await entered.promise;
  const off = f.client.chatRequestView.subscribe(() => {}); off(); store.getState().setNav('projects');
  store.getState().renameConversation('same', 'later title'); store.getState().pinConversation('same', true);
  await durability.settle('user'); store.getState().newConversation(); const selection = store.getState().currentId;
  store.getState().setCapability('reasoning'); succeed(); await request.done;
  assert.equal(store.getState().currentId, selection); assert.equal(store.getState().capability, 'reasoning');
  assert.equal(store.getState().conversations.find(c => c.id === 'same')?.title, 'later title');
  assert.equal(store.getState().conversations.find(c => c.id === 'same')?.pinned, true);
  assert.equal(messages().length, 2);
});
for (const phase of ['during', 'after completion before acknowledgement', 'lost acknowledgement'] as const) test(`S02 fresh page ${phase} recovers canonical reply without resubmitting`, async t => {
  const f = await fixture(t); const delivery = deferred<void>(), responseReady = deferred<void>();
  f.hooks.afterPost = async () => { responseReady.resolve(); await delivery.promise; if (phase === 'lost acknowledgement') throw new Error('response lost'); };
  const first = f.client.startChatRequest('question', [])!; await entered.promise;
  if (phase !== 'during') {
    // Model a departed page: its polling must not consume the marker first.
    f.client.setObservationEnabled(false);
    succeed(); await responseReady.promise; // persisted terminal reply, POST delivery still held
    assert.equal(JSON.parse(values.get('zeroos-active-chat-request')!).origin.id, first.origin.id);
  }
  const fresh = f.fresh(); await fresh.client.recoverChatRequest();
  if (phase === 'during') { assert.equal(fresh.client.chatRequestView.get().active?.id, first.origin.id); succeed(); }
  await until(() => fresh.client.chatRequestView.get().active === null);
  assert.deepEqual(fresh.store.getState().conversations[0].messages.map(m => m.content), ['question', 'answer']);
  assert.equal(fresh.store.getState().currentId, 'same');
  assert.equal(f.counts().posts, 1); assert.equal(f.counts().calls, 1);
  if (phase !== 'during') {
    const canonical = (await service.loadWorkspace('user')).workspace.conversations[0];
    assert.deepEqual(fresh.store.getState().conversations[0].messages, canonical.messages);
    assert.equal(canonical.messages[1].id, chatRequestSnapshots(first.origin.id)[0].assistant?.id);
    assert.equal(canonical.messages.filter(m => m.role === 'assistant').length, 1);
    f.client.setObservationEnabled(true); // the lost POST acknowledgement still throws below
  }
  delivery.resolve(); await first.done;
});
test('S02 refresh before question-save acknowledgement fences unaccepted work without replay', async t => {
  const f = await fixture(t), acknowledgement = deferred<void>(), saved = deferred<void>();
  f.hooks.afterSave = async () => { saved.resolve(); await acknowledgement.promise; };
  const first = f.client.startChatRequest('question', [])!; await saved.promise;
  const fresh = f.fresh(); await fresh.client.recoverChatRequest();
  assert.equal(f.counts().posts, 0); assert.equal(f.counts().calls, 0);
  acknowledgement.resolve(); await first.done;
  assert.equal(fresh.client.chatRequestView.get().active, null);
  assert.equal(f.counts().calls, 0);
  assert.match(fresh.durability.export('user'), /question/);
});
test('R17 C repeated attachment and stale cancellation never affect a following request', async t => {
  const f = await fixture(t); store.getState().setCapability('reasoning');
  const first = f.client.startChatRequest('one', [])!; await entered.promise;
  await Promise.all([f.client.recoverChatRequest(), f.client.recoverChatRequest()]); succeed(); await first.done;
  answer = deferred<ChatReply>(); entered = deferred<void>();
  const second = f.client.startChatRequest('two', [])!; await entered.promise;
  await f.client.cancelChatRequest(first.origin); assert.equal(f.counts().cancels, 0);
  assert.equal(f.client.chatRequestView.get().active, second.origin); succeed(); await second.done;
  assert.deepEqual(messages().map(m => m.content), ['one', 'answer', 'two', 'answer']);
});
test('R17 C cancellation remains owned through navigation until provider settles', async t => {
  const f = await fixture(t); store.getState().setCapability('reasoning');
  const request = f.client.startChatRequest('question', [])!; await entered.promise;
  store.getState().setAccess('admin'); await f.client.cancelChatRequest(request.origin);
  assert.equal(f.client.startChatRequest('overlap', []), null); assert.equal(durability.get('user').activeRequests, 1);
  succeed(); await request.done;
  assert.equal(messages('user').length, 1); assert.equal(messages('admin').length, 0); assert.equal(durability.get('user').activeRequests, 0);
});
test('R17 D stale save after backend completion retains edits and recovery rather than erasing reply', async t => {
  const f = await fixture(t), save = deferred<void>(), saveEntered = deferred<void>();
  const request = f.client.startChatRequest('question', [])!; await entered.promise;
  f.hooks.beforeSave = async () => { saveEntered.resolve(); await save.promise; };
  store.getState().renameConversation('same', 'unsaved edit'); await saveEntered.promise;
  succeed(); await until(() => chatRequestSnapshots(request.origin.id)[0]?.status === 'completed');
  save.resolve(); await request.done;
  assert.equal(durability.get('user').status, 'conflict');
  assert.match(durability.export('user'), /unsaved edit/); assert.equal(messages().filter(m => m.role === 'assistant').length, 1);
  assert.equal((await service.loadWorkspace('user')).workspace.conversations[0].messages.length, 2);
});
test('R17 E/F local deletion and recovery replacement stay blocked for an outstanding destination', async t => {
  const f = await fixture(t); const request = f.client.startChatRequest('question', [])!; await entered.promise;
  store.getState().deleteConversation('same'); assert.equal(messages().length, 1);
  await assert.rejects(store.getState().resolveConversations('user'), /outstanding/);
  const remote = (await service.loadWorkspace('user')).workspace;
  await assert.rejects(service.saveWorkspace('user', [], '', remote.revision), /Recently Deleted/);
  succeed(); await request.done;
});
for (const capability of ['auto', 'reasoning', 'vision', 'image'] as Capability[]) test(`R17 G ${capability} uses backend ownership and preserves reply/source/asset metadata`, async t => {
  const f = await fixture(t); store.getState().setCapability(capability);
  const files: Attachment[] = capability === 'vision' ? [{ id: 'image', name: 'pixel.png', kind: 'image', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }] : [];
  const request = f.client.startChatRequest('question', files)!; await entered.promise;
  store.getState().setAccess('admin'); store.getState().setCapability('reasoning'); succeed(); await request.done;
  const result = messages('user')[1]; assert.equal(result.capability, capability); assert.equal(result.model, 'synthetic'); assert.equal(result.runtime, 'fake');
  assert.equal(result.thinkingHidden, true);
  if (['auto', 'reasoning'].includes(capability)) {
    assert.equal(f.client.chatRequestView.get().context?.origin, request.origin);
    assert.equal(f.client.chatRequestView.get().context?.metrics.model, 'synthetic');
  }
  if (capability === 'image') { assert.ok(result.assetId); assert.match(result.imageUrl!, /^data:image\/png/); }
  else assert.deepEqual(result.sources, [source]);
  assert.equal(messages('admin').length, 0); assert.equal(f.counts().calls, 1);
  assert.equal((lastPayload as { requestId: string }).requestId, request.origin.id);
});
const post = (f: Awaited<ReturnType<typeof fixture>>, endpoint: string, body: unknown) => f.fetcher(`http://fixture.invalid${endpoint}`, { method: 'POST', body: JSON.stringify(body) });
test('S02 duplicate admission and reordered JSON join one provider execution and one canonical reply', async t => {
  const f = await fixture(t), first = f.client.startChatRequest('question', [])!; await entered.promise;
  const payload = lastPayload as Record<string, unknown>;
  const again = post(f, '/ai-runtime/chat', Object.fromEntries(Object.entries(payload).reverse()));
  succeed(); await first.done;
  const second = await (await again).json() as { request: ChatRequestSnapshot };
  assert.equal(second.request.status, 'completed'); assert.equal(f.counts().calls, 1);
  const replay = await (await post(f, '/ai-runtime/chat', payload)).json() as { request: ChatRequestSnapshot };
  assert.equal(replay.request.assistant?.id, second.request.assistant?.id);
  const remote = (await service.loadWorkspace('user')).workspace;
  assert.equal(remote.revision, 3); assert.equal(remote.conversations[0].messages.filter(m => m.role === 'assistant').length, 1);
});
test('S02 conflicting identity reuse rejects destination, turn, access, mode and input changes', async t => {
  const f = await fixture(t), first = f.client.startChatRequest('question', [])!; await entered.promise;
  const payload = structuredClone(lastPayload) as Record<string, unknown>;
  for (const change of [{ conversationId: 'other' }, { userMessageId: 'other' }, { access: 'admin' }, { maxTokens: 999 }, { capability: 'chat' }]) {
    assert.equal((await post(f, '/ai-runtime/chat', { ...payload, ...change })).status, 409);
  }
  assert.equal((await post(f, '/ai-runtime/reason', { ...payload, capability: 'reasoning' })).status, 409);
  assert.equal((await post(f, '/ai-runtime/chat', { ...payload, requestId: 'overlap' })).status, 409);
  succeed(); await first.done; assert.equal(f.counts().calls, 1);
});
test('S02 unsaved or changed canonical question cannot enter the provider', async t => {
  const f = await fixture(t);
  const response = await post(f, '/ai-runtime/chat', { requestId: 'not-canonical', userMessageId: 'missing', conversationId: 'same', access: 'user', capability: 'auto', messages: [{ id: 'missing', role: 'user', content: 'unsaved' }] });
  const data = await response.json() as { request: ChatRequestSnapshot };
  assert.equal(data.request.status, 'interrupted'); assert.match(data.request.message!, /Canonical question/); assert.equal(f.counts().calls, 0);
  f.hooks.beforeSave = async () => { throw new Error('question write failed'); };
  const first = f.client.startChatRequest('question', [])!; await first.done;
  assert.equal(f.client.chatRequestView.get().notice, PRODUCT05_COPY.notSaved); assert.match(durability.export('user'), /question/); assert.equal(f.counts().calls, 0);
});
test('S02 fresh discovery before POST admission fences that identity without replay', async t => {
  const f = await fixture(t), gate = deferred<void>(), atPost = deferred<void>();
  f.hooks.beforePost = async () => { atPost.resolve(); await gate.promise; };
  const first = f.client.startChatRequest('question', [])!; await atPost.promise;
  const fresh = f.fresh(); await fresh.client.recoverChatRequest();
  assert.match(fresh.client.chatRequestView.get().notice, /admission was not confirmed/);
  gate.resolve(); await first.done; assert.equal(f.counts().posts, 1); assert.equal(f.counts().calls, 0);
});
test('S02 scoped cancellation before POST admission never launches a queued inference', async t => {
  const f = await fixture(t), gate = deferred<void>(), atPost = deferred<void>();
  f.hooks.beforePost = async () => { atPost.resolve(); await gate.promise; };
  store.getState().setCapability('reasoning'); const first = f.client.startChatRequest('question', [])!; await atPost.promise;
  await f.client.cancelChatRequest(first.origin); gate.resolve(); await first.done;
  assert.equal(f.counts().calls, 0); assert.equal(messages().length, 1); const view = f.client.chatRequestView.get();
  assert.equal(view.chat05.outcome?.status, 'cancelled');
  assert.equal(view.chat05.outcome?.requestId, first.origin.id);
  assert.equal(view.notice, '');
});
test('S02 completion publication wins a later cancel and late cancellation cannot affect the next request', async t => {
  const f = await fixture(t), saving = deferred<void>(), promote = deferred<void>();
  store.getState().setCapability('reasoning'); const first = f.client.startChatRequest('one', [])!; await entered.promise;
  const rename = fs.rename.bind(fs); let held = false;
  t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
    if (!held && String(args[1]).endsWith('/conversations/user.json')) { held = true; saving.resolve(); await promote.promise; }
    return rename(...args);
  });
  succeed(); await saving.promise;
  assert.deepEqual(await (await post(f, '/ai-runtime/cancel', { requestId: first.origin.id })).json(), { ok: true, cancelled: false });
  promote.resolve(); await first.done;
  answer = deferred<ChatReply>(); entered = deferred<void>(); const second = f.client.startChatRequest('two', [])!; await entered.promise;
  assert.deepEqual(await (await post(f, '/ai-runtime/cancel', { requestId: first.origin.id })).json(), { ok: true, cancelled: false });
  succeed(); await second.done; assert.equal(messages().length, 4);
});
test('R17 delayed hydration cannot replace a completed turn or current selection', async t => {
  const f = await fixture(t), gate = deferred<void>(), read = deferred<void>(); let held = false;
  f.hooks.afterLoad = async () => { if (!held) { held = true; read.resolve(); await gate.promise; } };
  const hydration = store.getState().hydrateConversations('user'); await read.promise;
  const first = f.client.startChatRequest('question', [])!; await entered.promise;
  store.getState().newConversation(); const selected = store.getState().currentId;
  succeed(); await first.done; gate.resolve(); await hydration;
  assert.equal(messages().length, 2); assert.equal(store.getState().currentId, selected);
});
for (const missing of ['conversation', 'turn'] as const) test(`R17 missing local ${missing} keeps an export-only pair without resurrection`, async t => {
  const f = await fixture(t), first = f.client.startChatRequest('question', [])!; await entered.promise;
  store.setState({ conversations: missing === 'conversation' ? [] : [{ ...chat(), title: 'surviving local title', messages: [{ id: 'local-only', role: 'user', content: 'unrelated local work', createdAt: 2 }] }], currentId: missing === 'conversation' ? '' : 'same' });
  succeed(); await first.done;
  assert.equal(messages().length, missing === 'conversation' ? 0 : 1); assert.equal(durability.get('user').restored, true);
  if (missing === 'turn') { assert.match(durability.export('user'), /surviving local title/); assert.match(durability.export('user'), /unrelated local work/); }
  assert.match(durability.export('user'), /question/); assert.match(durability.export('user'), /answer/);
  assert.equal(f.client.startChatRequest('would overwrite', []), null);
  await store.getState().resolveConversations('user'); assert.match(durability.export('user'), /answer/);
});
test('S02 failed canonical promotion is never labelled saved; fresh recovery keeps prior edits and the reply', async t => {
  const f = await fixture(t), delivery = deferred<void>(); f.hooks.afterPost = () => delivery.promise;
  const first = f.client.startChatRequest('question', [])!; await entered.promise;
  // A recoverable copy can predate refresh independently of canonical reply ownership.
  durability.retain('user', [{ ...store.getState().conversations[0], title: 'retained local edit' }], 'same');
  const fresh = f.fresh(); await fresh.client.recoverChatRequest();
  const rename = fs.rename.bind(fs);
  const failure = t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
    if (String(args[1]).endsWith('/conversations/user.json')) throw new Error('synthetic promotion failure');
    return rename(...args);
  });
  succeed(); await until(() => fresh.client.chatRequestView.get().active === null);
  assert.equal(fresh.durability.get('user').status, 'error');
  assert.match(fresh.durability.export('user'), /retained local edit/); assert.match(fresh.durability.export('user'), /answer/);
  assert.equal((await service.loadWorkspace('user')).workspace.conversations[0].messages.length, 1);
  failure.mock.restore(); delivery.resolve(); await first.done;
});
test('S02 fresh attachment preserves existing recovery copies while displaying a saved canonical reply', async t => {
  const f = await fixture(t), delivery = deferred<void>(); f.hooks.afterPost = () => delivery.promise;
  const first = f.client.startChatRequest('question', [])!; await entered.promise;
  durability.retain('user', [{ ...store.getState().conversations[0], title: 'local recovery' }], 'same');
  const before = durability.export('user'), fresh = f.fresh(); await fresh.client.recoverChatRequest();
  await assert.rejects(fresh.durability.resolve('user', async () => (await service.loadWorkspace('user')).workspace as WorkspacePayload), /outstanding/);
  const remote = (await service.loadWorkspace('user')).workspace;
  await assert.rejects(service.saveWorkspace('user', [], '', remote.revision), /Recently Deleted/);
  succeed(); await until(() => fresh.client.chatRequestView.get().active === null);
  assert.equal(fresh.durability.export('user'), before); assert.equal(fresh.durability.get('user').restored, true);
  assert.equal(fresh.store.getState().conversations[0].messages.length, 2);
  delivery.resolve(); await first.done;
});
test('R17 provider admission barrier reports authoritative canonical failure without hanging', async t => {
  const f = await fixture(t);
  await canonicalProjects.create({ id: 'missing', name: 'Missing' });
  store.setState({ projects: [{ id: 'missing', name: 'Missing', note: '', updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0, state: 'active' }] });
  store.getState().moveConversationToProject('same', 'missing'); await durability.settle('user');
  f.hooks.beforePost = async () => {
    const destination = (await service.loadWorkspace('user')).workspace.conversations.find(conversation => conversation.id === 'same');
    assert.ok(destination);
    assert.equal(destination.projectId, 'missing');
    const file = (await canonicalProjects.list()).path;
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    raw.projects = raw.projects.filter((project: { id: string }) => project.id !== 'missing');
    await fs.writeFile(file, JSON.stringify(raw));
  };
  const first = f.client.startChatRequest('question', [])!;
  await assert.rejects(waitForProviderAdmission(first.origin.id, 1_000), /failed.*Project is unavailable/i);
  await first.done;
  assert.equal(f.counts().calls, 0);
  assert.equal(chatRequestSnapshots(first.origin.id)[0].status, 'interrupted');
  assert.equal((await service.loadWorkspace('user')).workspace.conversations[0].messages.some(message => message.role === 'assistant'), false);
});
test('S02 Project deletion review is rejected during admission; later reviewed detachment preserves the accepted reply', async t => {
  const f = await fixture(t);
  await canonicalProjects.create({ id: 'p', name: 'P' });
  store.setState({ projects: [{ id: 'p', name: 'P', note: '', updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0, state: 'active' }] });
  store.getState().moveConversationToProject('same', 'p'); await durability.settle('user');
  const first = f.client.startChatRequest('question', [])!; await waitForProviderAdmission(first.origin.id);
  const destination = (await service.loadWorkspace('user')).workspace.conversations.find(conversation => conversation.id === 'same');
  assert.ok(destination);
  assert.equal(destination.projectId, 'p');
  assert.equal((await post(f, '/projects/p/delete-review', {})).status, 409);
  assert.equal((await canonicalProjects.list()).projects.find(project => project.id === 'p')?.state, 'active');
  succeed(); await first.done; assert.equal(messages().length, 2);
  const reviewed = await (await post(f, '/projects/p/delete-review', {})).json() as { data: { token: string } };
  assert.equal((await post(f, '/projects/delete', { id: 'p', token: reviewed.data.token, selected: [], confirm: true })).status, 200);
  assert.equal((await service.loadWorkspace('user')).workspace.conversations.find(conversation => conversation.id === 'same')?.projectId, undefined);
});
test('S02 Supervisor shutdown closes new admission and drains the accepted route through truthful interruption', async t => {
  const f = await fixture(t), first = f.client.startChatRequest('question', [])!; await entered.promise;
  accepting = false; ordinaryOperations.close(); let drained = false;
  const draining = ordinaryOperations.drain(3000).then(() => { drained = true; });
  assert.equal((await post(f, '/ai-runtime/chat', lastPayload)).status, 409); assert.equal(drained, false);
  const fresh = f.fresh(); await fresh.client.recoverChatRequest(); assert.equal(fresh.client.chatRequestView.get().active?.id, first.origin.id);
  succeed(); await first.done; await draining; await until(() => fresh.client.chatRequestView.get().active === null);
  assert.equal(chatRequestSnapshots(first.origin.id)[0].status, 'interrupted'); assert.equal(messages().length, 1); assert.equal(f.counts().calls, 1);
});
test('S02 fresh page reports a changed Supervisor session without replaying unavailable work', async t => {
  const f = await fixture(t), first = f.client.startChatRequest('question', [])!; await entered.promise;
  f.hooks.newSession = true; const fresh = f.fresh(); await fresh.client.recoverChatRequest();
  assert.equal(fresh.client.chatRequestView.get().active, null); assert.match(fresh.client.chatRequestView.get().notice, /previous generation is unavailable/);
  f.hooks.newSession = false; succeed(); await first.done; assert.equal(f.counts().posts, 1);
});
test('R17 stale Coding normalizes to Reasoning and automatic image selection retains the accepted mode', async t => {
  const f = await fixture(t); store.setState({ capability: 'coding', reasoningChats: { same: true } });
  const first = f.client.startChatRequest('code question', [])!; await entered.promise;
  assert.equal(first.origin.mode, 'reasoning'); assert.equal(first.origin.capability, 'reasoning'); succeed(); await first.done;
  answer = deferred<ChatReply>(); entered = deferred<void>(); store.getState().setCapability('auto');
  const second = f.client.startChatRequest('generate an image', [])!; await entered.promise;
  assert.equal(second.origin.mode, 'image'); assert.equal(second.origin.capability, 'image'); succeed(); await second.done;
});
test('S33 successful Image is one shot; the next ordinary prompt is Chat and another Image requires selection', async t => {
  const f = await fixture(t); store.getState().setCapability('image');
  const first = f.client.startChatRequest('a red apple', [])!; await entered.promise;
  assert.equal(first.origin.mode, 'image'); succeed(); await first.done;
  const firstAsset = messages()[1].assetId;
  assert.ok(firstAsset); assert.equal(store.getState().capability, 'auto');

  answer = deferred<ChatReply>(); entered = deferred<void>();
  const followUp = f.client.startChatRequest('make it green now', [])!; await entered.promise;
  assert.equal(followUp.origin.mode, 'chat'); assert.equal((lastPayload as Record<string, unknown>).prompt, undefined);
  succeed(); await followUp.done;
  assert.equal(messages()[1].assetId, firstAsset); assert.equal(messages()[3].assetId, undefined);

  answer = deferred<ChatReply>(); entered = deferred<void>(); store.getState().setCapability('image');
  const another = f.client.startChatRequest('a green apple', [])!; await entered.promise;
  assert.equal(another.origin.mode, 'image');
  const payload = lastPayload as Record<string, unknown>;
  assert.equal(payload.prompt, 'a green apple');
  assert.equal(Object.hasOwn(payload, 'assetId'), false);
  assert.equal(Object.hasOwn(payload, 'imageUrl'), false);
  assert.equal(Object.hasOwn(payload, 'images'), false);
  succeed(); await another.done;
  assert.ok(messages()[5].assetId); assert.notEqual(messages()[5].assetId, firstAsset);
  assert.equal(store.getState().capability, 'auto');
});
test('Imagine admission occurs only on Send and two successive prompts use the existing Image route', async t => {
  const f = await fixture(t);
  const conversationId = store.getState().currentId;
  store.getState().setNav('imagine');
  assert.equal(f.counts().posts, 0);
  assert.equal(f.counts().calls, 0);
  assert.equal(store.getState().currentId, conversationId);
  const first = f.client.startChatRequest('a red apple', [])!; await entered.promise;
  assert.equal(first.origin.mode, 'image');
  assert.equal(first.origin.capability, 'image');
  assert.equal((lastPayload as Record<string, unknown>).prompt, 'a red apple');
  succeed(); await first.done;
  assert.equal(store.getState().nav, 'imagine');

  answer = deferred<ChatReply>(); entered = deferred<void>();
  const second = f.client.startChatRequest('a blue sky', [])!; await entered.promise;
  assert.equal(second.origin.mode, 'image');
  assert.equal((lastPayload as Record<string, unknown>).prompt, 'a blue sky');
  assert.equal(Object.hasOwn(lastPayload as object, 'assetId'), false);
  assert.equal(Object.hasOwn(lastPayload as object, 'imageUrl'), false);
  assert.equal(Object.hasOwn(lastPayload as object, 'images'), false);
  succeed(); await second.done;
  assert.equal(store.getState().nav, 'imagine');
  assert.equal(f.counts().posts, 2);
  assert.ok(messages()[1].assetId);
  assert.ok(messages()[3].assetId);
  assert.notEqual(messages()[1].assetId, messages()[3].assetId);
});
test('Imagine attachment does not change its Image route into Vision or an edit request', async t => {
  const f = await fixture(t); store.getState().setNav('imagine');
  const request = f.client.startChatRequest('a new landscape', [
    { id: 'synthetic', name: 'reference.png', kind: 'image', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' },
  ])!; await entered.promise;
  assert.equal(request.origin.mode, 'image');
  assert.equal(request.origin.capability, 'image');
  const payload = lastPayload as Record<string, unknown>;
  assert.equal(payload.prompt, 'a new landscape');
  assert.equal(Object.hasOwn(payload, 'images'), false);
  assert.equal(Object.hasOwn(payload, 'assetId'), false);
  succeed(); await request.done;
  assert.equal(store.getState().nav, 'imagine');
});
test('Imagine failure and cancellation preserve its route without automatic retry', async t => {
  const f = await fixture(t); store.getState().setNav('imagine');
  const failed = f.client.startChatRequest('first picture', [])!; await entered.promise;
  assert.equal(failed.origin.mode, 'image');
  answer.resolve({ ok: false, error: 'synthetic image failure' }); await failed.done;
  assert.equal(store.getState().nav, 'imagine');
  assert.equal(f.counts().posts, 1);

  answer = deferred<ChatReply>(); entered = deferred<void>();
  const cancelled = f.client.startChatRequest('second picture', [])!; await entered.promise;
  assert.equal(cancelled.origin.mode, 'image');
  await f.client.cancelChatRequest(cancelled.origin); succeed(); await cancelled.done;
  assert.equal(store.getState().nav, 'imagine');
  assert.equal(f.counts().posts, 2);
});
test('late Chat image completion cannot displace a newer Imagine or ordinary Chat selection', async t => {
  const f = await fixture(t); store.getState().setCapability('image');
  const old = f.client.startChatRequest('old image', [])!; await entered.promise;
  store.getState().setNav('imagine');
  succeed(); await old.done;
  assert.equal(store.getState().nav, 'imagine');
  answer = deferred<ChatReply>(); entered = deferred<void>();
  const next = f.client.startChatRequest('new image', [])!; await entered.promise;
  assert.equal(next.origin.mode, 'image');
  succeed(); await next.done;
  store.getState().selectConversation('same');
  assert.equal(store.getState().nav, 'imagine');
  store.getState().setCapability('auto'); // Explicit Chat remains available after reopening an image chat.
  assert.equal(store.getState().nav, 'chat');
  assert.equal(store.getState().capability, 'auto');
  answer = deferred<ChatReply>(); entered = deferred<void>();
  const chat = f.client.startChatRequest('ordinary question', [])!; await entered.promise;
  assert.equal(chat.origin.mode, 'chat');
  succeed(); await chat.done;
});
for (const laterChoice of ['reasoning', 'image'] as const) test(`S33 completed Image preserves a newer ${laterChoice} selection`, async t => {
  const f = await fixture(t); store.getState().setCapability('image');
  const request = f.client.startChatRequest('a red apple', [])!; await entered.promise;
  store.getState().setCapability(laterChoice);
  succeed(); await request.done;
  assert.equal(store.getState().capability, laterChoice);
  assert.ok(messages()[1].assetId);
});
test('S33 failed Image keeps Create image available for a truthful retry', async t => {
  const f = await fixture(t); store.getState().setCapability('image');
  const request = f.client.startChatRequest('a red apple', [])!; await entered.promise;
  answer.resolve({ ok: false, error: 'synthetic image failure' }); await request.done;
  assert.equal(chatRequestSnapshots(request.origin.id)[0].status, 'failed');
  assert.equal(store.getState().capability, 'image');
});
test('S33 cancelled Image does not count as a completed one-shot generation', async t => {
  const f = await fixture(t); store.getState().setCapability('image');
  const request = f.client.startChatRequest('a red apple', [])!; await entered.promise;
  await f.client.cancelChatRequest(request.origin); succeed(); await request.done;
  assert.equal(chatRequestSnapshots(request.origin.id)[0].status, 'cancelled');
  assert.equal(store.getState().capability, 'image');
});
test('S33 successful Image restores the current chat Reasoning preference', async t => {
  const f = await fixture(t); store.getState().setCapability('reasoning'); store.getState().setCapability('image');
  const request = f.client.startChatRequest('a red apple', [])!; await entered.promise;
  succeed(); await request.done;
  assert.equal(store.getState().capability, 'reasoning');
  answer = deferred<ChatReply>(); entered = deferred<void>();
  const next = f.client.startChatRequest('explain the scene', [])!; await entered.promise;
  assert.equal(next.origin.mode, 'reasoning'); succeed(); await next.done;
});
test('S33 reviewed Image completion preserves navigation away from Chat', async t => {
  const f = await fixture(t); store.getState().setCapability('image');
  const request = f.client.startChatRequest('a red apple', [])!; await entered.promise;
  store.getState().setNav('projects');
  assert.equal(store.getState().nav, 'projects');
  succeed(); await request.done;
  assert.equal(store.getState().nav, 'projects');
  assert.equal(store.getState().capability, 'auto');
});
test('S33 reviewed Chat A to Chat B selection during Image completion leaves ordinary mode', async t => {
  const f = await fixture(t);
  store.getState().newConversation(); const chatB = store.getState().currentId;
  store.getState().selectConversation('same'); store.getState().setCapability('image');
  const request = f.client.startChatRequest('a red apple', [])!; await entered.promise;
  store.getState().selectConversation(chatB);
  assert.equal(store.getState().capability, 'auto');
  succeed(); await request.done;
  assert.equal(store.getState().currentId, chatB);
  assert.equal(store.getState().capability, 'auto');
});
test('S33 reviewed Chat B retains its existing Reasoning preference after Image in Chat A', async t => {
  const f = await fixture(t);
  store.getState().newConversation(); const chatB = store.getState().currentId;
  store.getState().setCapability('reasoning');
  store.getState().selectConversation('same'); store.getState().setCapability('image');
  const request = f.client.startChatRequest('a red apple', [])!; await entered.promise;
  store.getState().selectConversation(chatB);
  assert.equal(store.getState().capability, 'reasoning');
  succeed(); await request.done;
  assert.equal(store.getState().currentId, chatB);
  assert.equal(store.getState().capability, 'reasoning');
  assert.equal(store.getState().nav, 'chat');
});
for (const laterChoice of ['reasoning', 'auto'] as const) test(`S33 reviewed completed Image preserves newer explicit ${laterChoice}`, async t => {
  const f = await fixture(t); store.getState().setCapability('image');
  const request = f.client.startChatRequest('a red apple', [])!; await entered.promise;
  store.getState().setCapability(laterChoice);
  succeed(); await request.done;
  assert.equal(store.getState().capability, laterChoice);
  assert.ok(messages()[1].assetId);
});
test('S33 reviewed recovered Image completion preserves a fresh page capability selection', async t => {
  const f = await fixture(t); store.getState().setCapability('image');
  const request = f.client.startChatRequest('a red apple', [])!; await entered.promise;
  const fresh = f.fresh(); await fresh.client.recoverChatRequest();
  fresh.store.setState({ capability: 'reasoning', nav: 'projects' });
  succeed(); await request.done;
  await until(() => fresh.client.chatRequestView.get().active === null);
  assert.equal(fresh.store.getState().capability, 'reasoning');
  assert.equal(fresh.store.getState().nav, 'projects');
});
for (const cancelled of [false, true]) test(`retired historical Coding fresh-page rejoin ${cancelled ? 'cancels' : 'completes'} without replay or origin normalization`, async t => {
  const f = await fixture(t);
  const question = { id: 'legacy-question', role: 'user' as const, content: 'historical code question', createdAt: 1, capability: 'coding' };
  await service.mutateWorkspace('user', current => ({ ...current, conversations: current.conversations.map(c => ({ ...c, messages: [question] })) }));
  const body = { requestId: 'legacy-' + (cancelled ? 'cancel' : 'complete'), conversationId: 'same', userMessageId: question.id, access: 'user', capability: 'coding', messages: [{ id: question.id, role: question.role, content: question.content }] };
  const origin = parseChatOrigin(body, '/ai-runtime/chat');
  const pending = runChatRequest(origin, body, () => true, signal => infer(signal));
  await entered.promise;
  values.set('zeroos-active-chat-request', JSON.stringify({ origin, sessionId: chatRequestSessionId }));
  const fresh = f.fresh(); await fresh.client.recoverChatRequest();
  assert.deepEqual(fresh.client.chatRequestView.get().active, origin);
  assert.equal(fresh.client.chatRequestView.get().active?.capability, 'coding');
  if (cancelled) await fresh.client.cancelChatRequest(fresh.client.chatRequestView.get().active);
  succeed(); await pending; await until(() => fresh.client.chatRequestView.get().active === null);
  assert.deepEqual(fresh.store.getState().conversations[0].messages.map(m => m.capability), cancelled ? ['coding'] : ['coding', 'coding']);
  assert.equal(chatRequestSnapshots(origin.id)[0].status, cancelled ? 'cancelled' : 'completed');
  assert.equal(f.counts().posts, 0); assert.equal(f.counts().calls, 1);
});
test('raw stale Coding in Imagine saves only Image tags and preserves its dedicated navigation', async t => {
  const f = await fixture(t); store.setState({ nav: 'imagine', capability: 'coding', reasoningChats: { same: true } });
  const request = f.client.startChatRequest('a synthetic lighthouse', [])!; await entered.promise;
  succeed(); await request.done;
  assert.equal(request.origin.mode, 'image'); assert.equal(request.origin.capability, 'image');
  assert.deepEqual(messages().map(m => m.capability), ['image', 'image']);
  assert.equal(store.getState().nav, 'imagine'); assert.equal(store.getState().capability, 'image');
  assert.equal(store.getState().reasoningChats.same, true);
});
test('R17 reentrant later admission retains its own browser marker and ignores duplicate old completion', async t => {
  const f = await fixture(t), first = f.client.startChatRequest('one', [])!; await entered.promise;
  const holder: { second: ReturnType<typeof f.client.startChatRequest> } = { second: null };
  const off = f.client.chatRequestView.subscribe(() => {
    if (f.client.chatRequestView.get().active === null && !holder.second) {
      off(); answer = deferred<ChatReply>(); entered = deferred<void>(); holder.second = f.client.startChatRequest('two', []);
    }
  });
  succeed(); await first.done; await entered.promise;
  assert.ok(holder.second); const next = holder.second;
  assert.equal((JSON.parse(values.get('zeroos-active-chat-request')!) as { origin: { id: string } }).origin.id, next.origin.id);
  assert.equal(await f.client.completeChatRequest(first.origin, chatRequestSnapshots(first.origin.id)[0]), false);
  succeed(); await next.done; assert.equal(messages().length, 4);
});
test('S02 a late rejected cancellation acknowledgement cannot alter a later request view', async t => {
  const f = await fixture(t), gate = deferred<void>(); store.getState().setCapability('reasoning');
  f.hooks.beforeCancel = async () => { await gate.promise; throw new Error('old cancellation connection lost'); };
  const first = f.client.startChatRequest('one', [])!; await entered.promise;
  const cancel = f.client.cancelChatRequest(first.origin); succeed(); await first.done;
  answer = deferred<ChatReply>(); entered = deferred<void>(); const second = f.client.startChatRequest('two', [])!; await entered.promise;
  const view = f.client.chatRequestView.get(); gate.resolve(); await cancel;
  assert.equal(f.client.chatRequestView.get(), view); succeed(); await second.done;
});
test('S02 fresh reattachment restores deliberate new-chat draft selection without losing owned destination', async t => {
  const f = await fixture(t), first = f.client.startChatRequest('question', [])!; await entered.promise;
  store.getState().newConversation(); const selected = store.getState().currentId;
  const fresh = f.fresh(); await fresh.client.recoverChatRequest();
  assert.equal(fresh.store.getState().currentId, selected); assert.equal(fresh.client.chatRequestView.get().active?.conversationId, 'same');
  succeed(); await first.done; await until(() => fresh.client.chatRequestView.get().active === null);
  assert.equal(fresh.store.getState().currentId, selected);
  assert.equal(fresh.store.getState().conversations.find(c => c.id === 'same')?.messages.length, 2);
});
test('S02 canonical publication preserves lexical Recall citations and fresh-page context metrics', async t => {
  const f = await fixture(t), delivery = deferred<void>(); f.hooks.afterPost = () => delivery.promise;
  const older = { ...chat('older'), title: 'Telescope discussion', messages: [{ id: 'evidence', role: 'user' as const, content: 'We discussed violet telescope calibration.', createdAt: 1 }] };
  const current = (await service.loadWorkspace('user')).workspace;
  await service.saveWorkspace('user', [...current.conversations, older], 'same', current.revision);
  await service.flushConversationWrites(); await store.getState().hydrateConversations('user');
  const first = f.client.startChatRequest('What did we discuss about violet telescope?', [])!; await entered.promise;
  const fresh = f.fresh(); await fresh.client.recoverChatRequest(); succeed();
  await until(() => fresh.client.chatRequestView.get().active === null);
  const reply = fresh.store.getState().conversations.find(c => c.id === 'same')!.messages[1];
  assert.ok(reply.recallSources?.some(source => source.conversationId === 'older' && source.sourceMessageIds.includes('evidence')));
  assert.equal(fresh.client.chatRequestView.get().context?.origin.id, first.origin.id);
  assert.equal(fresh.client.chatRequestView.get().context?.metrics.model, 'synthetic');
  delivery.resolve(); await first.done;
});
test('R17 structured provider failure is saved once to the original access and releases ownership', async t => {
  const f = await fixture(t), first = f.client.startChatRequest('question', [])!; await entered.promise;
  store.getState().setAccess('admin'); answer.resolve({ ok: false, error: { message: 'synthetic provider failure' } }); await first.done;
  assert.equal(messages('user')[1].error, 'synthetic provider failure'); assert.equal(messages('admin').length, 0);
  assert.equal(chatRequestSnapshots(first.origin.id)[0].status, 'failed'); assert.equal(durability.get('user').activeRequests, 0);
});
test('S02 correction canonical current-revision save cannot displace an accepted reply', async t => {
  const f = await fixture(t), first = f.client.startChatRequest('Q1', [])!; await entered.promise;
  const current = (await service.loadWorkspace('user')).workspace;
  const competing = current.conversations.map(c => c.id === 'same' ? { ...c, messages: [...c.messages,
    { id: 'q2', role: 'user' as const, content: 'Q2', createdAt: 2 }] } : c);
  const result = await Promise.allSettled([service.saveWorkspace('user', competing, current.currentId, current.revision)]);
  answer.resolve({ ok: true, text: 'A1' }); await first.done;
  const final = (await service.loadWorkspace('user')).workspace;
  const transcript = final.conversations.find(c => c.id === 'same')!.messages.map(m => m.content);
  t.diagnostic(JSON.stringify({ path: 'current-revision canonical save', competingSave: result[0].status, transcript, providerCalls: calls }));
  assert.deepEqual(transcript, ['Q1', 'A1']);
  assert.equal(result[0].status, 'rejected');
  if (result[0].status === 'rejected') assert.ok(result[0].reason instanceof service.WorkspaceConflict);
  assert.equal(calls, 1);
});
test('S02 correction already-open page B retains Q2 when page A owns the reply', async t => {
  const f = await fixture(t); // Page B is already open before A is admitted.
  const q1 = { id: 'q1', role: 'user' as const, content: 'Q1', createdAt: 1 };
  const canonical = await service.saveWorkspace('user', [{ ...chat(), messages: [q1] }], 'same', 1);
  // Page A has already saved its question and sends the real generation route.
  const pageA = post(f, '/ai-runtime/chat', { requestId: 'page-a-owned-reply', access: 'user', conversationId: 'same',
    userMessageId: 'q1', capability: 'auto', messages: [q1] });
  await entered.promise;
  await store.getState().resolveConversations('user');
  assert.equal(durability.get('user').revision, canonical.revision);
  store.getState().renameConversation('same', 'B metadata survives'); await durability.settle('user');
  const pageB = f.client.startChatRequest('Q2', [])!; await pageB.done;
  answer.resolve({ ok: true, text: 'A1' }); await pageA;
  const final = (await service.loadWorkspace('user')).workspace;
  const transcript = final.conversations[0].messages.map(m => m.content);
  t.diagnostic(JSON.stringify({ path: 'real page-B client and routes', transcript, providerCalls: calls,
    saveStatus: durability.get('user').status, notice: f.client.chatRequestView.get().notice, recovery: durability.export('user') }));
  assert.deepEqual(transcript, ['Q1', 'A1']);
  assert.equal(final.conversations[0].title, 'B metadata survives');
  assert.equal(calls, 1); assert.equal(f.counts().posts, 1);
  assert.equal(durability.get('user').status, 'conflict'); assert.match(durability.export('user'), /Q2/);
  assert.equal(f.client.chatRequestView.get().notice, PRODUCT05_COPY.notSaved);
  const retained = durability.export('user'); await store.getState().hydrateConversations('user');
  assert.equal(durability.export('user'), retained);
  await store.getState().resolveConversations('user');
  assert.deepEqual(messages().map(m => m.content), ['Q1', 'A1']); assert.match(durability.export('user'), /Q2/);
});
for (const firstWrite of ['competing save', 'owned publication'] as const) test(`S02 correction overlapping ${firstWrite} retains Q1/A1 and Q2 recovery`, async t => {
  const f = await fixture(t), gate = deferred<void>(), blocked = deferred<void>();
  const retainedProject = await canonicalProjects.create({ id: 'retained-project', name: 'Retained' });
  const q1 = { id: 'q1', role: 'user' as const, content: 'Q1', createdAt: 1 };
  await service.saveWorkspace('user', [{ ...chat(), messages: [q1] }, chat('other')], 'same', 1);
  const pageA = post(f, '/ai-runtime/chat', { requestId: `overlap-${firstWrite.replace(' ', '-')}`, access: 'user',
    conversationId: 'same', userMessageId: 'q1', capability: 'auto', messages: [q1] });
  await entered.promise;
  // These writes must remain available while A owns only its accepted turn.
  await service.mutateWorkspace('user', current => ({ currentId: 'other', conversations: current.conversations.map(c => c.id === 'same'
    ? { ...c, title: 'retained title', pinned: true, projectId: 'retained-project' }
    : { ...c, messages: [{ id: 'other-question', role: 'user', content: 'other conversation edit', createdAt: 1 }] }) }));
  await service.mutateWorkspace('admin', current => ({ currentId: 'same', conversations: current.conversations.map(c => ({ ...c,
    messages: [{ id: 'admin-question', role: 'user', content: 'same ID, different access', createdAt: 1 }] })) }));
  await store.getState().resolveConversations('user');
  store.setState({ projects: [retainedProject] });
  store.getState().selectConversation('same');
  let held = false;
  if (firstWrite === 'competing save') {
    const read = fs.readFile.bind(fs);
    t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
      const bytes = await read(...args);
      if (!held && String(args[0]).endsWith('/conversations/user.json')) { held = true; blocked.resolve(); await gate.promise; }
      return bytes;
    });
  } else {
    const rename = fs.rename.bind(fs);
    t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
      if (!held && String(args[1]).endsWith('/conversations/user.json')) { held = true; blocked.resolve(); await gate.promise; }
      return rename(...args);
    });
    answer.resolve({ ok: true, text: 'A1' }); await blocked.promise;
  }
  const pageB = f.client.startChatRequest('Q2', [])!;
  if (firstWrite === 'competing save') { await blocked.promise; answer.resolve({ ok: true, text: 'A1' }); }
  gate.resolve(); await Promise.all([pageA, pageB.done]);
  const final = (await service.loadWorkspace('user')).workspace;
  const owned = final.conversations.find(c => c.id === 'same')!;
  assert.deepEqual(owned.messages.map(m => m.content), ['Q1', 'A1']);
  assert.equal(owned.title, 'retained title'); assert.equal(owned.pinned, true); assert.equal(owned.projectId, 'retained-project');
  assert.equal(final.currentId, 'other'); assert.equal(final.conversations.find(c => c.id === 'other')?.messages[0].content, 'other conversation edit');
  assert.equal((await service.loadWorkspace('admin')).workspace.conversations[0].messages[0].content, 'same ID, different access');
  assert.equal(calls, 1); assert.equal(f.counts().posts, 1); assert.equal(durability.get('user').status, 'conflict');
  assert.match(durability.export('user'), /Q2/); assert.equal(f.client.chatRequestView.get().notice, PRODUCT05_COPY.notSaved);
  store.getState().newConversation(); const draft = store.getState().currentId;
  await store.getState().resolveConversations('user');
  assert.equal(store.getState().currentId, draft); assert.match(durability.export('user'), /Q2/);
});
test('S02 correction pending attachment rejects shifted Q1 and non-owner assistant publication', async t => {
  const f = await fixture(t), first = f.client.startChatRequest('Q1', [])!; await entered.promise;
  const current = (await service.loadWorkspace('user')).workspace, original = current.conversations[0];
  for (const messages of [
    [{ id: 'inserted', role: 'user' as const, content: 'Q2 before Q1', createdAt: 1 }, ...original.messages],
    [...original.messages, { id: 'forged-reply', role: 'assistant' as const, content: 'non-owner reply', createdAt: 1 }],
  ]) await assert.rejects(service.saveWorkspace('user', [{ ...original, messages }], current.currentId, current.revision), service.WorkspaceConflict);
  assert.deepEqual((await service.loadWorkspace('user')).workspace, current);
  answer.resolve({ ok: true, text: 'A1' }); await first.done;
  const final = (await service.loadWorkspace('user')).workspace;
  assert.deepEqual(final.conversations[0].messages.map(m => m.content), ['Q1', 'A1']); assert.equal(calls, 1);
  // Completion releases the turn guard; an explicit later question may save.
  await service.saveWorkspace('user', [{ ...final.conversations[0], messages: [...final.conversations[0].messages,
    { id: 'later', role: 'user', content: 'later explicit question', createdAt: 3 }] }], 'same', final.revision);
});
test('S02 correction preserves existing reply identity collision rejection', async t => {
  const f = await fixture(t);
  await service.saveWorkspace('user', [{ ...chat(), messages: [{ id: 'history', role: 'assistant', content: 'earlier history', createdAt: 1 }] }], 'same', 1);
  await store.getState().resolveConversations('user');
  const first = f.client.startChatRequest('Q1', [])!; await entered.promise;
  const replyId = `reply_${createHash('sha256').update(first.origin.id).digest('hex')}`;
  // Preserve Q1 bytes and position while colliding with the owned reply ID in
  // earlier history. The original S02 publisher rejected this collision.
  await service.mutateWorkspace('user', current => ({ currentId: current.currentId, conversations: current.conversations.map(c => ({ ...c,
    messages: c.messages.map(m => m.id === 'history' ? { ...m, id: replyId } : m) })) }));
  answer.resolve({ ok: true, text: 'A1' }); await first.done;
  const final = (await service.loadWorkspace('user')).workspace;
  assert.equal(chatRequestSnapshots(first.origin.id)[0].status, 'save_failed');
  assert.deepEqual(final.conversations[0].messages.map(m => m.content), ['earlier history', 'Q1']);
  assert.equal(final.conversations[0].messages.filter(m => m.id === replyId).length, 1);
  assert.match(durability.export('user'), /A1/); assert.equal(calls, 1);
});
test.after(async () => { await service.flushConversationWrites(); await fs.rm(home, { recursive: true, force: true }); });


test('reopened Imagine follow-up preserves canonical dragon wording after reload at the actual provider boundary', async t => {
  const f = await fixture(t); store.getState().setNav('imagine');
  const first = f.client.startChatRequest('A dragon walking on the ground', [])!;
  await entered.promise;
  assert.equal((await service.loadWorkspace('user')).workspace.conversations.find(row=>row.id===first.origin.conversationId)?.messages[0].capability,'image','effective Imagine intent is saved before the reply');
  assert.equal(store.getState().capability,'auto','stamping does not alter composer selection');
  succeed(); await first.done;
  assert.equal(imagePrompts[0], 'A dragon walking on the ground');
  // Re-adopt persisted records: context must not depend on a page-local prompt cache.
  await store.getState().hydrateConversations('user');
  store.getState().setCapability('auto'); store.getState().selectConversation(first.origin.conversationId);
  answer = deferred<ChatReply>(); entered = deferred<void>();
  const second = f.client.startChatRequest('now make it fly', [])!;
  await entered.promise; succeed(); await second.done;
  assert.equal(first.origin.conversationId, second.origin.conversationId);
  assert.equal(second.origin.mode, 'image');
  assert.equal(store.getState().nav, 'imagine');
  assert.match(imagePrompts[1], /A dragon walking on the ground/);
  assert.match(imagePrompts[1], /now make it fly/);
  assert.ok(imagePrompts[1].indexOf('A dragon') < imagePrompts[1].indexOf('now make it fly'));
  assert.equal((lastPayload as Record<string, unknown>).prompt, 'now make it fly');
  assert.equal(messages()[2].content, 'now make it fly');
  assert.notEqual(messages()[1].assetId, messages()[3].assetId);
  assert.equal(f.counts().calls, 2);
  const { assets } = await import('../server/assets');
  const metadata = (await assets.list()).find(asset => asset.id === messages()[3].assetId);
  assert.equal(metadata?.prompt, imagePrompts[1]);
  answer = deferred<ChatReply>(); entered = deferred<void>();
  const third = f.client.startChatRequest('same scene at night', [])!;
  await entered.promise; succeed(); await third.done;
  assert.match(imagePrompts[2], /A dragon walking on the ground/);
  assert.match(imagePrompts[2], /now make it fly/);
  assert.match(imagePrompts[2], /same scene at night/);
  // Normal Chat's explicitly selected one-shot Image remains independent.
  store.getState().setCapability('image');
  answer = deferred<ChatReply>(); entered = deferred<void>();
  const plain = f.client.startChatRequest('a standalone lighthouse', [])!;
  await entered.promise; succeed(); await plain.done;
  assert.equal(imagePrompts[3], 'a standalone lighthouse');
  assert.equal(store.getState().nav, 'chat');
  assert.equal(store.getState().capability, 'auto');
});

test('Imagine follow-up cannot import another conversation or ordinary Chat context', async t => {
  const f = await fixture(t); store.getState().setNav('imagine');
  const first = f.client.startChatRequest('A dragon walking on the ground', [])!;
  await entered.promise; succeed(); await first.done;
  store.getState().newConversation(); store.getState().setNav('imagine');
  answer = deferred<ChatReply>(); entered = deferred<void>();
  const second = f.client.startChatRequest('a lighthouse', [])!;
  await entered.promise; succeed(); await second.done;
  assert.notEqual(first.origin.conversationId, second.origin.conversationId);
  assert.equal(imagePrompts[1], 'a lighthouse');
  store.getState().setCapability('auto');
  answer = deferred<ChatReply>(); entered = deferred<void>();
  const chat = f.client.startChatRequest('ordinary unrelated conversation', [])!;
  await entered.promise; succeed(); await chat.done;
  store.getState().setNav('imagine');
  answer = deferred<ChatReply>(); entered = deferred<void>();
  const next = f.client.startChatRequest('a mountain', [])!;
  await entered.promise; succeed(); await next.done;
  assert.equal(imagePrompts[2], 'a mountain','Imagine navigation opens a new image conversation');
  assert.notEqual(next.origin.conversationId,second.origin.conversationId);
  assert.doesNotMatch(imagePrompts[2], /dragon|ordinary unrelated conversation|answer/);
});


test('Recents returns to the saved Imagine subject after a separate ordinary chat', async t => {
  const f = await fixture(t);
  store.getState().setNav('imagine');
  const first = f.client.startChatRequest('A blue dragon walking on the ground', [])!;
  await waitForProviderAdmission(first.origin.id);
  succeed();
  await first.done;

  store.getState().newConversation();
  answer = deferred<ChatReply>();
  entered = deferred<void>();
  const text = f.client.startChatRequest('A separate text question', [])!;
  await waitForProviderAdmission(text.origin.id);
  answer.resolve({ ok: true, text: 'PRIVATE_TEXT_CANARY', model: 'synthetic', runtime: 'fake', thinkingHidden: true });
  await text.done;
  assert.equal(text.origin.mode, 'chat');

  for (const wording of ['now make it fly', 'same dragon at night']) {
    await store.getState().hydrateConversations('user');
    store.getState().selectConversation(first.origin.conversationId);
    answer = deferred<ChatReply>();
    entered = deferred<void>();
    const next = f.client.startChatRequest(wording, [])!;
    await waitForProviderAdmission(next.origin.id);
    succeed();
    await next.done;
    assert.equal(next.origin.conversationId, first.origin.conversationId);
    assert.equal(next.origin.mode, 'image');
    assert.match(imagePrompts.at(-1)!, /A blue dragon walking on the ground/);
    assert.ok(imagePrompts.at(-1)!.includes(wording));
    assert.doesNotMatch(imagePrompts.at(-1)!, /separate text question|PRIVATE_TEXT_CANARY/);
  }
  assert.match(imagePrompts.at(-1)!, /now make it fly/);
  assert.equal(f.counts().calls, 4);
});


test('Imagine refuses unavailable prior image before dispatch and leaves the saved question recoverable', async t => {
  const f = await fixture(t);
  store.getState().setNav('imagine');
  const first = f.client.startChatRequest('A blue dragon', [])!;
  await waitForProviderAdmission(first.origin.id);
  succeed();
  await first.done;
  const { assets } = await import('../server/assets');
  const missingId = messages()[1].assetId;
  t.mock.method(assets, 'file', async (id: string) => {
    assert.equal(id, missingId);
    throw new Error('Synthetic missing or changed file');
  });
  answer = deferred<ChatReply>();
  entered = deferred<void>();
  const next = f.client.startChatRequest('now make it fly', [])!;
  await next.done;
  assert.equal(f.counts().calls, 1);
  assert.equal(imagePrompts.length, 1);
  assert.equal(messages().at(-1)?.content, 'now make it fly');
  assert.equal(messages().at(-1)?.role, 'user');
  const snapshot = chatRequestSnapshots(next.origin.id)[0];
  assert.equal(snapshot.status, 'interrupted');
  assert.match(JSON.stringify(snapshot), /previous image could not be verified/);
});

test('Send owns the canonical read over overlapping selection and focus refreshes', async t => {
  const f = await fixture(t);
  store.setState({ lifecycle: 'ready', nav: 'chat' });
  const loads=[deferred<void>(),deferred<void>()];
  let reads=0;
  f.hooks.beforeLoad=async()=>{ await loads[reads++]?.promise; };
  const earlier=store.getState().refreshSelectedConversation();
  assert.equal(reads,1);
  const send=f.client.prepareChatRequest('Send while checking',[]);
  assert.equal(reads,2);
  await store.getState().refreshSelectedConversation();
  assert.equal(reads,2,'no competing read during Send');
  loads[0].resolve(); await earlier;
  succeed(); loads[1].resolve();
  const run=await send;
  assert.ok(run);
  await run.done;
  assert.equal(f.counts().posts,1);
  assert.equal(f.counts().calls,1);
  assert.equal(durability.get('user').status,'saved');
});
