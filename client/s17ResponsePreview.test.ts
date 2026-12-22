import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { mock, test, type TestContext } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createStore } from 'zustand/vanilla';
import type { ChatReply } from '../shared/contracts/chatRequest';
import type { AccessLevel, Attachment, Conversation } from '../src/lib/zeroos/types';
import type { WorkspacePayload } from '../src/lib/zeroos/conversationDurability';
import { recentRequestActivity } from '../src/components/zeroos/RecentActivityMarker';

const home = await fs.mkdtemp('/private/tmp/zeroos-s17-client-');
process.env.HOME = home;
const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage, sessionStorage: storage, addEventListener: () => {} } });
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
let answer = deferred<ChatReply>(), entered = deferred<void>();
let calls = 0, accepting = true, qualified = true;
let emit: ((preview: { sequence: number; text: string; disabled?: boolean }) => void) | undefined;
const infer = async (signal?: AbortSignal) => { calls++; entered.resolve(); const result = await answer.promise; signal?.throwIfAborted(); return result; };
stub('supervisor', { canAcceptAIRequests: () => accepting, beginAIRequest: () => accepting, endAIRequest: () => {}, status: () => ({ lifecycle: accepting ? 'ready' : 'stopping' }) });
stub('modelProvider', { localMlxProvider: {
  status: () => ({ loaded: true, reasoningAvailable: true, model: 'synthetic', runtime: 'fake', contextWindowTokens: 10000 }),
  countTokens: async () => ({ promptTokens: 1 }),
  supportsPublicPreview: () => qualified,
  chat: async (_messages: unknown, _tokens: number, _mode: string, _budget: number, _admission: boolean, signal?: AbortSignal, onPreview?: typeof emit) => { emit = onPreview; return infer(signal); },
  vision: async (_messages: unknown, _images: unknown, _tokens: number, signal?: AbortSignal) => infer(signal),
  image: async (_prompt: string, output: string, _options: unknown, signal?: AbortSignal) => {
    const result = await infer(signal); await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.writeFile(output, Buffer.from('iVBORw0KGgo=', 'base64')); return { ...result, width: 512, height: 512, imagePath: output };
  },
} });
let includeSource = false;
const source = { ref: 'K1', sourceId: 'source', name: 'Synthetic', path: 'Synthetic', chunkId: 'chunk', ordinal: 0, score: 1, excerpt: 'evidence', sha256: 'synthetic' };
stub('memory', { buildMemoryContext: async () => '' });
stub('knowledge', { resolveExplicitSources: async () => { throw new Error('Unexpected explicit Library resolution'); }, retrieve: async () => ({ context: '', sources: includeSource ? [source] : [] }) });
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
const { chatRequestSnapshots, chatRequestSessionId } = await import('../server/chatRequests');
const levels = ['user', 'advanced', 'admin'] as const;
const chat = (id = 'same'): Conversation => ({ id, title: id, createdAt: 1, updatedAt: 1, messages: [] });

async function fixture(t: TestContext, readTimeoutMs = 8000) {
  answer = deferred<ChatReply>(); entered = deferred<void>(); calls = 0; accepting = true; qualified = true; emit = undefined; values.clear();
  ordinaryOperations.open('running');
  await service.flushConversationWrites(); await fs.rm(path.join(home, 'ZeroOS'), { recursive: true, force: true });
  const saved = new Map<AccessLevel, Conversation[]>();
  for (const access of levels) {
    await durability.settle(access); durability.discardRecovery(access);
    const remote = await service.saveWorkspace(access, [chat()], 'same', 0);
    saved.set(access, structuredClone((remote as WorkspacePayload).conversations));
    await durability.resolve(access, async () => remote as WorkspacePayload); durability.discardRecovery(access);
  }
  const workspaces = Object.fromEntries(levels.map(a => [a, { conversations: saved.get(a)!, currentId: 'same' }])) as ReturnType<typeof store.getState>['workspaces'];
  store.setState({ access: 'user', ...workspaces.user, workspaces, sending: false, capability: 'auto', reasoningChats: {}, nav: 'chat', projects: [] });
  const hooks: { beforeSave?: () => Promise<void>; beforePost?: () => Promise<void>; beforeCancel?: () => Promise<void>; afterPost?: () => Promise<void>; afterSave?: () => Promise<void>; beforeLoad?: () => Promise<void>; afterLoad?: () => Promise<void>; newSession?: boolean; beforeLookup?: () => Promise<void>; lookupBody?: () => Promise<unknown> } = {};
  let posts = 0, cancels = 0, saves = 0, lookups = 0, abortedReads = 0;
  const fetcher: typeof fetch = async (url, init) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === '/ai-runtime/requests') {
      lookups++; init?.signal?.addEventListener('abort', () => { abortedReads++; }, { once: true });
      await hooks.beforeLookup?.();
    }
    if (parsed.pathname === '/conversations/save') { saves++; await hooks.beforeSave?.(); }
    if (parsed.pathname === '/conversations') await hooks.beforeLoad?.();
    if (['/ai-runtime/chat', '/ai-runtime/reason', '/ai-runtime/vision', '/ai-runtime/image'].includes(parsed.pathname)) { posts++; await hooks.beforePost?.(); }
    if (parsed.pathname === '/ai-runtime/cancel') { cancels++; await hooks.beforeCancel?.(); }
    let response!: Response;
    await dispatchRoutes({ req: { method: init?.method ?? 'GET' } as IncomingMessage, res: {} as ServerResponse, url: parsed,
      readJson: async () => JSON.parse(String(init?.body)) as Record<string, unknown>, streamUpload: async () => 0, sessionSecret: 'synthetic',
      sendJson: (_res, status, body) => { response = new Response(JSON.stringify(body), { status }); },
    }, [controls, ai, conversations]);
    if (['/ai-runtime/chat', '/ai-runtime/reason', '/ai-runtime/vision', '/ai-runtime/image'].includes(parsed.pathname)) await hooks.afterPost?.();
    if (parsed.pathname === '/conversations/save') await hooks.afterSave?.();
    if (parsed.pathname === '/conversations') await hooks.afterLoad?.();
    if (parsed.pathname === '/ai-runtime/requests' && hooks.newSession) return new Response(JSON.stringify({ ok: true, sessionId: 'new-session', requests: [] }));
    if (parsed.pathname === '/ai-runtime/requests' && hooks.lookupBody) return { ok: true, json: hooks.lookupBody } as Response;
    return response;
  };
  t.mock.method(globalThis, 'fetch', fetcher);
  const client = createChatRequestClient({ store, durability, fetch: fetcher, storage, pollMs: 1, readTimeoutMs });
  await client.recoverChatRequest();
  t.after(async () => { answer.resolve({ ok: false, cancelled: true }); await until(() => !ordinaryOperations.hasWork()); await durability.settle('user'); await service.flushConversationWrites(); });
  const fresh = () => {
    // New store, durability, request registry and view: no page-one state reuse.
    const blank = () => ({ conversations: [] as Conversation[], currentId: '' });
    const nextStore = createStore(() => ({ ...store.getState(), ...blank(), sending: false,
      workspaces: { user: blank(), advanced: blank(), admin: blank() } }));
    const nextDurability = new ConversationDurability(async () => { throw new Error('A fresh recovery must not save/replay.'); }, storage);
    const next = createChatRequestClient({ store: nextStore, durability: nextDurability, fetch: fetcher, storage, pollMs: 1, readTimeoutMs });
    return { client: next, store: nextStore, durability: nextDurability };
  };
  return { client, hooks, fetcher, fresh, counts: () => ({ posts, cancels, saves, calls, lookups, abortedReads }) };
}
const messages = (access: AccessLevel = 'user') => {
  const s = store.getState(); return (s.access === access ? s : s.workspaces[access]).conversations.find(c => c.id === 'same')?.messages ?? [];
};
const succeed = () => answer.resolve({ ok: true, text: 'answer', model: 'synthetic', runtime: 'fake', thinkingHidden: true });
async function until(predicate: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!predicate()) { assert.ok(Date.now() < deadline, 'owned operation must settle'); await new Promise(r => setTimeout(r, 1)); }
}


test('S17 pre-admission GET observes without cancelling pending POST', async t => {
  const f = await fixture(t), admit = deferred<void>(); f.hooks.beforePost = () => admit.promise;
  const before = f.counts().lookups;
  const request = f.client.startChatRequest('question', [])!;
  try { await until(() => f.counts().posts === 1);
    await new Promise(r => setTimeout(r, 40));
    assert.ok(f.counts().lookups > before, 'observe during pending POST');
    assert.equal(f.counts().cancels, 0); assert.equal(f.counts().calls, 0);
  } finally { admit.resolve(); try { await until(() => calls > 0); } finally { succeed(); await request.done; } }
});
for (const mode of ['auto', 'reasoning'] as const) test(`S17 ${mode} preview is presentation until one publication`, async t => {
  const f = await fixture(t); store.setState({ capability: mode });
  const request = f.client.startChatRequest('question', [])!; await entered.promise;
  try {
    const before = JSON.stringify((await service.loadWorkspace('user')).workspace);
    emit?.({ sequence: 1, text: 'Public' });
    await new Promise(r => setTimeout(r, 30));
    const preview = (f.client.chatRequestView.get() as { preview?: { text: string } }).preview;
    assert.equal(preview?.text, 'Public');
    assert.equal(JSON.stringify((await service.loadWorkspace('user')).workspace), before);
    assert.equal(messages().length, 1);
  } finally { succeed(); await request.done; }
  assert.equal(messages().length, 2); assert.equal(messages()[1].provenanceOrigin, 'server-recorded');
  assert.equal((f.client.chatRequestView.get() as { preview?: unknown }).preview, null);
  assert.equal(f.counts().calls, 1);
});


test('S17 cumulative order, coalescing and invalid extension freeze the last public text', async t => {
  const f = await fixture(t); const request = f.client.startChatRequest('question', [])!; await entered.promise;
  try {
    emit?.({ sequence: 1, text: 'a' }); await until(() => f.client.chatRequestView.get().preview?.text === 'a');
    emit?.({ sequence: 2, text: 'ab' }); emit?.({ sequence: 3, text: 'abc' });
    assert.equal(chatRequestSnapshots(request.origin.id)[0].preview?.text, 'a');
    await until(() => f.client.chatRequestView.get().preview?.text === 'abc');
    emit?.({ sequence: 2, text: 'stale' });
    emit?.({ sequence: 4, text: 'replacement' }); emit?.({ sequence: 5, text: 'abc future' });
    await until(() => f.client.chatRequestView.get().preview?.disabled === true);
    assert.equal(f.client.chatRequestView.get().preview?.text, 'abc');
  } finally { succeed(); await request.done; }
});

test('S17 same-session fresh client rejoins preview with no additional inference', async t => {
  const f = await fixture(t); const request = f.client.startChatRequest('question', [])!; await entered.promise;
  emit?.({ sequence: 1, text: 'public' });
  const fresh = f.fresh(); await fresh.client.recoverChatRequest();
  await until(() => fresh.client.chatRequestView.get().preview?.text === 'public');
  assert.equal(f.counts().calls, 1); assert.equal(f.counts().posts, 1);
  succeed(); await request.done; await until(() => fresh.client.chatRequestView.get().active === null);
  assert.equal(fresh.store.getState().conversations.find(c => c.id === 'same')?.messages.length, 2);
});

test('S17 cancellation seals previews and late provider completion cannot publish', async t => {
  const f = await fixture(t); store.setState({ capability: 'reasoning' });
  const request = f.client.startChatRequest('question', [])!; await entered.promise;
  emit?.({ sequence: 1, text: 'public' }); await until(() => f.client.chatRequestView.get().preview?.text === 'public');
  await f.client.cancelChatRequest(request.origin); emit?.({ sequence: 2, text: 'public late' });
  assert.equal(f.client.chatRequestView.get().preview?.text, 'public'); assert.ok(f.client.chatRequestView.get().active);
  succeed(); await request.done; assert.equal(messages().length, 1);
});

test('S17 sourced responses remain final-only even with a preview-capable provider', async t => {
  const f = await fixture(t);
  includeSource = true;
  t.after(() => { includeSource = false; });
  const request = f.client.startChatRequest('question', [])!;
  try {
    await until(() => calls > 0);
    assert.equal(emit, undefined);
    assert.equal(f.client.chatRequestView.get().preview, null);
  } finally { succeed(); await request.done; }
  assert.equal(messages()[1].content, 'answer');
});

test('S17 midstream failure publishes only terminal error; final-only fallback has no preview', async t => {
  const f = await fixture(t); qualified = false;
  const request = f.client.startChatRequest('question', [])!; await entered.promise;
  assert.equal(emit, undefined); assert.equal(f.client.chatRequestView.get().preview, null);
  answer.resolve({ ok: false, error: 'synthetic failure' }); await request.done;
  assert.equal(messages()[1].content, 'synthetic failure');
  assert.equal(messages()[1].provenanceOrigin, 'server-recorded');
  assert.equal(recentRequestActivity(f.client.chatRequestView.get(), 'user', 'same'), false);
});

test('S17 publication failure retains only complete server recovery, never preview', async t => {
  const f = await fixture(t); const request = f.client.startChatRequest('question', [])!; await entered.promise;
  emit?.({ sequence: 1, text: 'partial preview' }); await until(() => !!f.client.chatRequestView.get().preview);
  const failure = t.mock.method(fs, 'rename', async () => { throw new Error('synthetic publication failure'); });
  succeed(); await request.done; failure.mock.restore();
  assert.equal(chatRequestSnapshots(request.origin.id)[0].status, 'save_failed');
  const canonical = (await service.loadWorkspace('user')).workspace.conversations.find(c => c.id === 'same')!;
  assert.equal(canonical.messages.length, 1);
  const recovered = durability.get('user').candidate?.conversations.find(c => c.id === 'same')?.messages;
  assert.equal(recovered?.at(-1)?.content, 'answer');
  assert.ok(!JSON.stringify(recovered).includes('partial preview'));
  assert.equal(recentRequestActivity(f.client.chatRequestView.get(), 'user', 'same'), false);
});

test('S17 GET-first terminal adoption completes once while POST delivery remains pending', async t => {
  const f = await fixture(t), post = deferred<void>(); f.hooks.afterPost = () => post.promise;
  const request = f.client.startChatRequest('question', [])!; await entered.promise; succeed();
  await until(() => f.client.chatRequestView.get().active === null); await request.done;
  const adopted = JSON.stringify(messages()); post.resolve(); await new Promise(r => setTimeout(r, 20));
  assert.equal(JSON.stringify(messages()), adopted); assert.equal(messages().length, 2);
});

test('S17 POST-first adoption fences a delayed observation and stops further reads', async t => {
  const f = await fixture(t), lookup = deferred<void>(); f.hooks.beforeLookup = () => lookup.promise;
  const request = f.client.startChatRequest('question', [])!; await entered.promise; succeed(); await request.done;
  const count = f.counts().lookups; lookup.resolve(); await new Promise(r => setTimeout(r, 30));
  assert.equal(f.counts().lookups, count); assert.equal(messages().length, 2); assert.equal(f.client.chatRequestView.get().preview, null);
});

test('S17 complete-read timeout preserves last preview and recovers sequentially', async t => {
  const f = await fixture(t, 20); const request = f.client.startChatRequest('question', [])!; await entered.promise;
  emit?.({ sequence: 1, text: 'public' }); await until(() => !!f.client.chatRequestView.get().preview);
  const body = deferred<unknown>(); f.hooks.lookupBody = () => body.promise;
  await until(() => f.client.chatRequestView.get().previewStale);
  assert.equal(f.client.chatRequestView.get().preview?.text, 'public'); assert.equal(f.counts().posts, 1);
  f.hooks.lookupBody = undefined; emit?.({ sequence: 2, text: 'public restored' });
  await until(() => f.client.chatRequestView.get().preview?.text === 'public restored');
  assert.equal(f.client.chatRequestView.get().previewStale, false);
  succeed(); await request.done; body.resolve({ sessionId: 'late', requests: [] });
});

test('S17 navigation and observer unmount preserve request; changed session clears preview', async t => {
  const f = await fixture(t); const request = f.client.startChatRequest('question', [])!; await entered.promise;
  emit?.({ sequence: 1, text: 'public' }); await until(() => !!f.client.chatRequestView.get().preview);
  store.getState().setAccess('advanced');
  assert.equal(f.client.chatRequestView.get().active?.access, 'user');
  f.client.setObservationEnabled(false); const count = f.counts().lookups;
  await new Promise(r => setTimeout(r, 20)); assert.equal(f.counts().lookups, count); assert.equal(f.counts().cancels, 0);
  f.hooks.newSession = true; f.client.setObservationEnabled(true);
  await until(() => f.client.chatRequestView.get().active === null); assert.equal(f.client.chatRequestView.get().preview, null);
  succeed(); await request.done;
});

test('S17 midstream provider failure never publishes or recovers the preview', async t => {
  const f = await fixture(t); const request = f.client.startChatRequest('question', [])!; await entered.promise;
  emit?.({ sequence: 1, text: 'partial' }); await until(() => !!f.client.chatRequestView.get().preview);
  answer.resolve({ ok: false, error: 'synthetic terminal failure' }); await request.done;
  assert.equal(messages()[1].content, 'synthetic terminal failure');
  assert.equal(messages()[1].provenanceOrigin, 'server-recorded');
  assert.ok(!JSON.stringify(messages()).includes('partial'));
});

test('S17 stale request snapshots cannot replace the current public prefix', async t => {
  const f = await fixture(t); const request = f.client.startChatRequest('question', [])!; await entered.promise;
  emit?.({ sequence: 1, text: 'public' }); await until(() => !!f.client.chatRequestView.get().preview);
  f.hooks.lookupBody = async () => ({ sessionId: chatRequestSessionId, requests: [{ ...chatRequestSnapshots(request.origin.id)[0],
    origin: { ...request.origin, userMessageId: 'previous-question' }, preview: { sequence: 99, text: 'stale' } }] });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(f.client.chatRequestView.get().preview?.text, 'public'); assert.equal(f.counts().cancels, 0);
  f.hooks.lookupBody = undefined; succeed(); await request.done;
});

test('S17 observer disposal aborts pending fetch without cancelling generation', async t => {
  const f = await fixture(t), held = deferred<void>();
  const before = f.counts().lookups; f.hooks.beforeLookup = () => held.promise;
  const request = f.client.startChatRequest('question', [])!; await entered.promise;
  await until(() => f.counts().lookups > before);
  f.client.setObservationEnabled(false);
  assert.ok(f.counts().abortedReads > 0); assert.equal(f.counts().cancels, 0);
  const count = f.counts().lookups; await new Promise(r => setTimeout(r, 20)); assert.equal(f.counts().lookups, count);
  f.hooks.beforeLookup = undefined; held.resolve(); f.client.setObservationEnabled(true);
  succeed(); await request.done; assert.equal(messages().length, 2);
});

test('S17 fresh discovery read is cancellable on disposal and can resume', async t => {
  const f = await fixture(t), held = deferred<void>();
  f.hooks.beforeLookup = () => held.promise;
  const fresh = f.fresh(); const discovering = fresh.client.recoverChatRequest();
  fresh.client.setObservationEnabled(false);
  await assert.rejects(discovering, /cancelled/); assert.equal(f.counts().cancels, 0);
  f.hooks.beforeLookup = undefined; held.resolve(); fresh.client.setObservationEnabled(true);
  await fresh.client.recoverChatRequest(); assert.equal(fresh.client.chatRequestView.get().active, null);
});

test('S17 lifecycle interruption cannot accept later previews or publish', async t => {
  const f = await fixture(t); const request = f.client.startChatRequest('question', [])!; await entered.promise;
  emit?.({ sequence: 1, text: 'public' }); await until(() => !!f.client.chatRequestView.get().preview);
  accepting = false; emit?.({ sequence: 2, text: 'public after interruption' });
  succeed(); await request.done;
  assert.equal(chatRequestSnapshots(request.origin.id)[0].status, 'interrupted'); assert.equal(messages().length, 1);
  assert.equal(recentRequestActivity(f.client.chatRequestView.get(), 'user', 'same'), false);
});

for (const capability of ['auto', 'reasoning', 'vision', 'image'] as const) test(`owner Stop ${capability} stays pending until canonical cancellation settles`, async t => {
  const f = await fixture(t), held = deferred<void>();
  store.setState({ capability }); f.hooks.beforeCancel = () => held.promise;
  const files: Attachment[] = capability === 'vision' ? [{ id: 'pixel', name: 'pixel.png', kind: 'image', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }] : [];
  const request = f.client.startChatRequest('question', files)!; await entered.promise;
  try {
    const first = f.client.cancelChatRequest(request.origin);
    const duplicate = f.client.cancelChatRequest(request.origin);
    assert.equal(f.counts().cancels, 1);
    assert.equal(f.client.chatRequestView.get().cancelling, true);
    assert.equal(chatRequestSnapshots(request.origin.id)[0].status, 'running');
    held.resolve(); await Promise.all([first, duplicate]);
    assert.equal(chatRequestSnapshots(request.origin.id)[0].cancellationRequested, true);
    assert.equal(f.client.chatRequestView.get().cancelling, true);
    succeed(); await request.done;
    assert.equal(chatRequestSnapshots(request.origin.id)[0].status, 'cancelled');
    assert.equal(f.client.chatRequestView.get().active, null);
    assert.deepEqual(messages().map(m => m.role), ['user']);
    assert.equal(f.counts().cancels, 1);
  } finally { held.resolve(); succeed(); await request.done; }
});

test('owner Stop failure keeps the request owned and allows its canonical completion', async t => {
  const f = await fixture(t); f.hooks.beforeCancel = async () => { throw new Error('synthetic connection loss'); };
  const request = f.client.startChatRequest('question', [])!; await entered.promise;
  await f.client.cancelChatRequest(request.origin);
  assert.equal(f.counts().cancels, 1);
  assert.equal(f.client.chatRequestView.get().cancelling, false);
  assert.equal(f.client.chatRequestView.get().active, request.origin);
  assert.match(f.client.chatRequestView.get().notice, /could not be confirmed/);
  succeed(); await request.done;
  assert.equal(chatRequestSnapshots(request.origin.id)[0].status, 'completed');
  assert.deepEqual(messages().map(m => m.role), ['user', 'assistant']);
});

test('same-session rejoin retains stopping state and cannot duplicate cancellation', async t => {
  const f = await fixture(t); store.setState({ capability: 'reasoning' });
  const request = f.client.startChatRequest('question', [])!; await entered.promise;
  await f.client.cancelChatRequest(request.origin);
  const fresh = f.fresh(); await fresh.client.recoverChatRequest();
  assert.equal(fresh.client.chatRequestView.get().active?.id, request.origin.id);
  assert.equal(fresh.client.chatRequestView.get().cancelling, true);
  await fresh.client.cancelChatRequest(fresh.client.chatRequestView.get().active);
  assert.equal(f.counts().cancels, 1);
  succeed(); await request.done;
  await until(() => fresh.client.chatRequestView.get().active === null);
  assert.deepEqual(messages().map(m => m.role), ['user']);
});

test('old Supervisor session cannot cancel a newer owned request', async t => {
  const f = await fixture(t); const request = f.client.startChatRequest('question', [])!; await entered.promise;
  const response = await f.fetcher('http://fixture.invalid/ai-runtime/cancel', {
    method: 'POST', body: JSON.stringify({ requestId: request.origin.id, sessionId: 'old-session' }),
  });
  assert.equal(response.status, 409);
  assert.equal(chatRequestSnapshots(request.origin.id)[0].status, 'running');
  assert.equal(chatRequestSnapshots(request.origin.id)[0].cancellationRequested, undefined);
  succeed(); await request.done;
  assert.equal(chatRequestSnapshots(request.origin.id)[0].status, 'completed');
});

for (const capability of ['auto', 'reasoning', 'vision', 'image'] as const) test(`S18 canonical ${capability} activity follows its Recent across navigation and clears at terminal`, async t => {
  const f = await fixture(t);
  store.setState({ capability });
  const files: Attachment[] = capability === 'vision' ? [{ id: 'pixel', name: 'pixel.png', kind: 'image', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }] : [];
  const request = f.client.startChatRequest('question', files)!;
  await entered.promise;
  await until(() => f.client.chatRequestView.get().stopAvailable);
  try {
    const activity = (access: AccessLevel, id: string) => recentRequestActivity(f.client.chatRequestView.get(), access, id);
    assert.equal(activity('user', 'same'), true);
    store.getState().newConversation();
    assert.equal(activity('user', 'same'), true);
    assert.equal(activity('user', store.getState().currentId), false);
    assert.equal(activity('admin', 'same'), false);
    assert.equal(f.counts().posts, 1);
    succeed(); await request.done;
    assert.equal(activity('user', 'same'), false);
  } finally { succeed(); await request.done; }
});

test('S18 same-session rejoin restores the origin marker through pending cancellation and clears on terminal', async t => {
  const f = await fixture(t);
  const request = f.client.startChatRequest('question', [])!; await entered.promise;
  const fresh = f.fresh(); await fresh.client.recoverChatRequest();
  const activity = () => recentRequestActivity(fresh.client.chatRequestView.get(), 'user', 'same');
  assert.equal(activity(), true);
  assert.equal(f.counts().posts, 1);
  await fresh.client.cancelChatRequest(fresh.client.chatRequestView.get().active);
  assert.equal(fresh.client.chatRequestView.get().cancelling, true);
  assert.equal(activity(), true);
  succeed(); await request.done;
  await until(() => fresh.client.chatRequestView.get().active === null);
  assert.equal(activity(), false);
});

test('S18 changed Supervisor session does not restore stale activity', async t => {
  const f = await fixture(t);
  const request = f.client.startChatRequest('question', [])!; await entered.promise;
  f.hooks.newSession = true;
  const fresh = f.fresh(); await fresh.client.recoverChatRequest();
  assert.equal(recentRequestActivity(fresh.client.chatRequestView.get(), 'user', 'same'), false);
  assert.equal(f.counts().posts, 1);
  f.hooks.newSession = false;
  succeed(); await request.done;
});

test('S18 origin marker clears on terminal observation while navigation leaves POST delivery pending', async t => {
  const f = await fixture(t), held = deferred<void>();
  f.hooks.afterPost = () => held.promise;
  const request = f.client.startChatRequest('question', [])!; await entered.promise;
  const activity = () => recentRequestActivity(f.client.chatRequestView.get(), 'user', 'same');
  try {
    assert.equal(activity(), true);
    store.getState().setNav('settings');
    assert.equal(activity(), true);
    succeed();
    await until(() => !activity());
    assert.equal(f.counts().posts, 1);
    assert.equal(f.counts().cancels, 0);
    await until(() => messages().length === 2);
    assert.deepEqual(messages().map(m => m.role), ['user', 'assistant']);
  } finally { held.resolve(); succeed(); await request.done; }
});

test('composer work light waits for matching server running status, and clears stale/missing observations', async t => {
  const f = await fixture(t), saving = deferred<void>(), posting = deferred<void>();
  f.hooks.beforeSave = () => saving.promise; f.hooks.beforePost = () => posting.promise;
  const request = f.client.startChatRequest('question', [])!;
  try {
    assert.equal(f.client.chatRequestView.get().modelWorking, false, 'local attach/save is not model work');
    saving.resolve(); await until(() => f.counts().posts === 1);
    assert.equal(f.client.chatRequestView.get().modelWorking, false, 'pending POST is not model work');
    posting.resolve(); await entered.promise;
    await until(() => f.client.chatRequestView.get().modelWorking === true);
    const lookups = f.counts().lookups;
    f.hooks.lookupBody = async () => ({ sessionId: chatRequestSessionId, requests: [{ ...chatRequestSnapshots(request.origin.id)[0], status: 'admitting' }] });
    await until(() => f.counts().lookups > lookups && !f.client.chatRequestView.get().modelWorking);
    f.hooks.lookupBody = undefined; await until(() => f.client.chatRequestView.get().modelWorking);
    f.hooks.beforeLookup = async () => { throw new Error('synthetic observation lost'); };
    await until(() => f.client.chatRequestView.get().previewStale);
    assert.equal(f.client.chatRequestView.get().modelWorking, false);
    f.hooks.beforeLookup = undefined; await until(() => f.client.chatRequestView.get().modelWorking);
    f.hooks.lookupBody = async () => ({ sessionId: chatRequestSessionId, requests: [{ ...chatRequestSnapshots(request.origin.id)[0], origin: { ...request.origin, userMessageId: 'other-question' } }] });
    await until(() => !f.client.chatRequestView.get().modelWorking);
    f.hooks.lookupBody = undefined; await until(() => f.client.chatRequestView.get().modelWorking);
    f.client.setObservationEnabled(false);
    assert.equal(f.client.chatRequestView.get().modelWorking, false, 'paused observation cannot advertise live work');
    f.client.setObservationEnabled(true);
  } finally {
    saving.resolve(); posting.resolve(); f.hooks.beforeLookup = undefined; f.hooks.lookupBody = undefined;
    await entered.promise; succeed(); await request.done;
  }
  assert.equal(f.client.chatRequestView.get().modelWorking, false);
  assert.equal(f.counts().calls, 1); assert.equal(f.counts().posts, 1);
});
