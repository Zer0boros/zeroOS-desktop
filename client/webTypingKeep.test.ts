// server-fix-1120 web typing (Coordinator GO, 20 Nov 2026 18:24 CET): the web page's Mac Chat types live and keeps the
// typed part of a reply that ends early, like the phone. Real routes, chatRequests, conversations and the real browser
// request client; the provider is a stub that hands back the preview sink and settles on command. Covers:
// (a) the preview reaches the page and renders; a withdrawn preview shows no text (BGE N-1);
// (b) Stop / time-out / restart keep the typed text with the right id suffix (R-1), kind and approved line; nothing
//     typed (or a withdrawn preview, or Reasoning) keeps the old outcome exactly.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock, test, type TestContext } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatReply } from '../shared/contracts/chatRequest';
import type { Conversation } from '../src/lib/zeroos/types';
import type { WorkspacePayload } from '../src/lib/zeroos/conversationDurability';
import { PersonalReplyFailure, endedEarlyOfReplyId } from '../shared/contracts/personalReply';
Object.assign(globalThis, { React });

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'wtk-'));
process.env.HOME = home;
const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage, sessionStorage: storage, addEventListener: () => {} } });
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports });
type Outcome = { reply: ChatReply } | { error: Error };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
let answer = deferred<Outcome>(), entered = deferred<void>();
let emit: ((preview: { sequence: number; text: string; disabled?: boolean }) => void) | undefined;
const infer = async (signal?: AbortSignal) => { entered.resolve(); const o = await answer.promise; signal?.throwIfAborted(); if ('error' in o) throw o.error; return o.reply; };
stub('supervisor', { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {}, status: () => ({ lifecycle: 'ready' }) });
// The real provider's rule (modelProvider.ts): Mac preview for chat only.
stub('modelProvider', { localMlxProvider: {
  status: () => ({ loaded: true, reasoningAvailable: true, model: 'synthetic', runtime: 'fake', contextWindowTokens: 10000 }),
  countTokens: async () => ({ promptTokens: 1 }),
  supportsPublicPreview: (mode: string) => mode === 'chat',
  chat: async (_m: unknown, _t: number, _mode: string, _b: number, _a: boolean, signal?: AbortSignal, onPreview?: typeof emit) => { emit = onPreview; return infer(signal); },
} });
stub('memory', { buildMemoryContext: async () => '' });
stub('knowledge', { resolveExplicitSources: async () => { throw new Error('Unexpected explicit Library resolution'); }, retrieve: async () => ({ context: '', sources: [] }) });
stub('continuity', { recordModelSeen: async () => {} });
const { useZeroOS: store } = await import('../src/lib/zeroos/store');
const { conversationDurability: durability } = await import('../src/lib/zeroos/conversationApi');
const { createChatRequestClient } = await import('../src/lib/zeroos/chatRequest');
const { PRODUCT05_COPY, composerStatus, endedEarlyLine } = await import('../src/lib/zeroos/product05ChatState');
const { LiveReply } = await import('../src/components/zeroos/LiveReply');
const { liveReplyTarget } = await import('../src/lib/zeroos/liveTypingPacer');
const { EndedEarlyNotice } = await import('../src/components/zeroos/EndedEarlyNotice');
const service = await import('../server/conversations');
const { handle: ai } = await import('../server/routes/aiRuntime');
const { handleControl: controls } = await import('../server/routes/models');
const { handle: conversations } = await import('../server/routes/conversations');
const { dispatchRoutes } = await import('../server/routes/dispatch');
const { ordinaryOperations } = await import('../server/ordinaryOperations');
const { chatRequestSnapshots } = await import('../server/chatRequests');
const levels = ['user', 'advanced', 'admin'] as const;
const chat = (): Conversation => ({ id: 'same', title: 'same', createdAt: 1, updatedAt: 1, messages: [] });

let lookups = 0;
async function fixture(t: TestContext, capability: 'auto' | 'reasoning' = 'auto', timing: { pollMs: number; streamPollMs?: number } = { pollMs: 1 }) {
  answer = deferred<Outcome>(); entered = deferred<void>(); emit = undefined; values.clear();
  ordinaryOperations.open('running');
  await service.flushConversationWrites(); await fs.rm(path.join(home, 'ZeroOS'), { recursive: true, force: true });
  const issued: Partial<Record<typeof levels[number], Conversation[]>> = {};
  for (const access of levels) {
    await durability.settle(access); durability.discardRecovery(access);
    const remote = await service.saveWorkspace(access, [chat()], 'same', 0);
    await durability.resolve(access, async () => remote as WorkspacePayload); durability.discardRecovery(access);
    // The server issues the experience fields; the page starts from its canonical copy.
    issued[access] = structuredClone((remote as unknown as { conversations: Conversation[] }).conversations);
  }
  const workspaces = Object.fromEntries(levels.map(a => [a, { conversations: issued[a]!, currentId: 'same' }])) as ReturnType<typeof store.getState>['workspaces'];
  store.setState({ access: 'user', ...workspaces.user, workspaces, sending: false, capability, reasoningChats: {}, nav: 'chat', projects: [] });
  const fetcher: typeof fetch = async (url, init) => {
    const parsed = new URL(String(url)); let response!: Response;
    if (parsed.pathname === '/ai-runtime/requests') lookups++;
    await dispatchRoutes({ req: { method: init?.method ?? 'GET' } as IncomingMessage, res: {} as ServerResponse, url: parsed,
      readJson: async () => JSON.parse(String(init?.body)) as Record<string, unknown>, streamUpload: async () => 0, sessionSecret: 'synthetic',
      sendJson: (_res, status, body) => { response = new Response(JSON.stringify(body), { status }); },
    }, [controls, ai, conversations]);
    return response;
  };
  t.mock.method(globalThis, 'fetch', fetcher);
  const client = createChatRequestClient({ store, durability, fetch: fetcher, storage, ...timing, readTimeoutMs: 8000 });
  await client.recoverChatRequest();
  t.after(async () => { answer.resolve({ reply: { ok: false, cancelled: true } }); await durability.settle('user'); await service.flushConversationWrites(); });
  return client;
}
const messages = () => store.getState().conversations.find(c => c.id === 'same')?.messages ?? [];
const scope = { access: 'user', conversationId: 'same' } as const;
async function until(predicate: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!predicate()) { assert.ok(Date.now() < deadline, 'owned operation must settle'); await new Promise(r => setTimeout(r, 1)); }
}
async function typed(client: Awaited<ReturnType<typeof fixture>>, text: string) {
  const request = client.startChatRequest('question', [])!; await entered.promise;
  assert.ok(emit, 'Mac Chat gets the preview sink');
  emit({ sequence: 1, text: text.slice(0, 4) }); emit({ sequence: 2, text });
  await until(() => client.chatRequestView.get().preview?.text === text);
  return request;
}
const timedOut = () => Object.assign(new Error('MLX worker timed out', { cause: new PersonalReplyFailure('PERSONAL_TIMED_OUT') }));
const restarted = () => Object.assign(new Error('MLX worker process failed', { cause: new PersonalReplyFailure('PERSONAL_RUNTIME_RESTARTED') }));

test('(a) the Mac Chat text so far reaches the web page and renders as a normal reply (web-stream-1121: no label)', async t => {
  const client = await fixture(t);
  const request = await typed(client, 'Partial answer so far');
  const view = client.chatRequestView.get();
  const text = liveReplyTarget(view.preview, true);
  assert.equal(text, 'Partial answer so far');
  const html = renderToStaticMarkup(React.createElement(LiveReply, { origin: view.active, access: 'user', conversationId: 'same', text: text ?? '' }));
  assert.match(html, /Partial answer so far/); assert.match(html, /zero-chat-assistant-message/);
  assert.doesNotMatch(html, /preview|not yet saved/i);
  answer.resolve({ reply: { ok: true, text: 'Partial answer so far, finished.', model: 'synthetic', runtime: 'fake', completionReason: 'eos' } }); await request.done;
  assert.equal(messages().length, 2); assert.equal(messages()[1].content, 'Partial answer so far, finished.');
  assert.equal(messages()[1].endedEarly, undefined); assert.equal(endedEarlyOfReplyId(messages()[1].id), undefined, 'a completed reply keeps the plain id');
});

test('(b) Stop keeps the typed text: id reply_<64hex>_stopped, "Reply stopped", no "No reply was saved"', async t => {
  const client = await fixture(t);
  const request = await typed(client, 'Partial answer');
  await client.cancelChatRequest(request.origin);
  answer.resolve({ reply: { ok: true, text: 'late full answer', model: 'synthetic', runtime: 'fake' } }); await request.done;
  const saved = messages()[1];
  assert.equal(messages().length, 2); assert.equal(saved.content, 'Partial answer');
  assert.match(saved.id, /^reply_[0-9a-f]{64}_stopped$/); assert.equal(saved.endedEarly, 'stopped'); assert.equal(saved.error, undefined);
  assert.equal(saved.completionReason, undefined); assert.equal(saved.provenanceOrigin, 'server-recorded');
  const snapshot = chatRequestSnapshots(request.origin.id)[0];
  assert.equal(snapshot.status, 'cancelled'); assert.equal(snapshot.result?.endedEarly, 'stopped'); assert.equal(snapshot.assistant?.id, saved.id);
  assert.equal(renderToStaticMarkup(React.createElement(EndedEarlyNotice, { message: saved })), `<p data-transcript-noncontent="" data-reply-ended-early="stopped" class="mt-1.5 text-xs text-muted">${PRODUCT05_COPY.replyStopped}</p>`);
  assert.equal(composerStatus(client.chatRequestView.get().chat05, scope), null, 'the kept line replaces "Stopped. No reply was saved"');
  // R-1: the stored workspace carries only the id; endedEarly is derived on read.
  await service.flushConversationWrites();
  const files = (await fs.readdir(home, { recursive: true, withFileTypes: true })).filter(e => e.isFile()).map(e => path.join(e.parentPath, e.name));
  const raw = (await Promise.all(files.map(f => fs.readFile(f, 'utf8').catch(() => '')))).join('\n');
  assert.ok(raw.includes(saved.id), 'the kept reply is on disk under its marked id');
  assert.ok(!raw.includes('"endedEarly"'), 'no endedEarly field is written');
});

for (const [kind, error, line] of [['timed-out', timedOut, 'replyTimedOutKept'], ['restarted', restarted, 'replyRestartedKept']] as const) {
  test(`(b) a ${kind} Mac Chat keeps the typed text with the ${kind} line`, async t => {
    const client = await fixture(t);
    const request = await typed(client, 'Typed before the end');
    answer.resolve({ error: error() }); await request.done;
    const saved = messages()[1];
    assert.equal(saved.content, 'Typed before the end'); assert.equal(saved.id.endsWith(`_${kind}`), true); assert.equal(saved.endedEarly, kind);
    assert.equal(saved.error, undefined);
    const snapshot = chatRequestSnapshots(request.origin.id)[0];
    assert.equal(snapshot.status, 'failed'); assert.equal(snapshot.result?.endedEarly, kind); assert.equal(snapshot.message, undefined);
    assert.equal(endedEarlyLine(saved), PRODUCT05_COPY[line]);
    assert.match(renderToStaticMarkup(React.createElement(EndedEarlyNotice, { message: saved })), new RegExp(`data-reply-ended-early="${kind}"`));
    assert.equal(composerStatus(client.chatRequestView.get().chat05, scope), null);
  });
}

test('(b) a time-out with nothing typed keeps the old failure: the error reply, plain id, "The reply failed"', async t => {
  const client = await fixture(t);
  const request = client.startChatRequest('question', [])!; await entered.promise;
  answer.resolve({ error: timedOut() }); await request.done;
  const saved = messages()[1];
  assert.match(saved.id, /^reply_[0-9a-f]{64}$/); assert.equal(saved.endedEarly, undefined);
  assert.equal(saved.content, 'MLX worker timed out'); assert.equal(saved.error, 'MLX worker timed out');
  assert.equal(chatRequestSnapshots(request.origin.id)[0].result?.endedEarly, undefined);
  assert.equal(composerStatus(client.chatRequestView.get().chat05, scope)?.text, PRODUCT05_COPY.failed);
});

test('(b) Stop with nothing typed keeps the old outcome: no reply, "Stopped. No reply was saved"', async t => {
  const client = await fixture(t);
  const request = client.startChatRequest('question', [])!; await entered.promise;
  await until(() => client.chatRequestView.get().stopAvailable);
  await client.cancelChatRequest(request.origin); answer.resolve({ reply: { ok: false, cancelled: true } }); await request.done;
  assert.equal(messages().length, 1);
  const snapshot = chatRequestSnapshots(request.origin.id)[0];
  assert.equal(snapshot.status, 'cancelled'); assert.equal(snapshot.assistant, undefined); assert.equal(snapshot.result?.endedEarly, undefined);
  assert.equal(composerStatus(client.chatRequestView.get().chat05, scope)?.text, PRODUCT05_COPY.stopped);
});

test('(a)/(b) a withdrawn preview shows no text on the wire or the page, and a Stop after it keeps nothing', async t => {
  const client = await fixture(t);
  const request = await typed(client, 'SECRET prelude');
  emit!({ sequence: 3, text: 'SECRET prelude', disabled: true });
  await until(() => client.chatRequestView.get().preview?.disabled === true);
  assert.equal(chatRequestSnapshots(request.origin.id)[0].preview?.text, '', 'the server never re-serves withdrawn text');
  const view = client.chatRequestView.get();
  assert.equal(liveReplyTarget(view.preview, true), null, 'a withdrawn reply has no live text');
  const html = renderToStaticMarkup(React.createElement(LiveReply, { origin: view.active, access: 'user', conversationId: 'same', text: liveReplyTarget(view.preview, true) ?? '' }));
  assert.equal(html, ''); assert.doesNotMatch(html, /SECRET|Preview paused/);
  await client.cancelChatRequest(request.origin); answer.resolve({ reply: { ok: false, cancelled: true } }); await request.done;
  assert.equal(messages().length, 1);
  assert.equal(composerStatus(client.chatRequestView.get().chat05, scope)?.text, PRODUCT05_COPY.stopped);
});

test('(b) Reasoning gets no preview sink and a Stop keeps nothing (unchanged)', async t => {
  const client = await fixture(t, 'reasoning');
  const request = client.startChatRequest('question', [])!; await entered.promise;
  assert.equal(emit, undefined);
  await until(() => client.chatRequestView.get().stopAvailable);
  await client.cancelChatRequest(request.origin); answer.resolve({ reply: { ok: false, cancelled: true } }); await request.done;
  assert.equal(messages().length, 1);
});

// web-stream-1121: a running Chat reply is read every streamPollMs (150 ms in the product), not at the 750 ms idle
// cadence, so its text reaches the pacer in small pieces. Reasoning (no live text) keeps the idle cadence.
const lookupsDuring = async (ms: number) => { const start = lookups; await new Promise(r => setTimeout(r, ms)); return lookups - start; };
test('web-stream-1121: a running Mac Chat reply is read at the stream cadence', async t => {
  const client = await fixture(t, 'auto', { pollMs: 400, streamPollMs: 20 });
  const request = await typed(client, 'Typing live');
  const reads = await lookupsDuring(400);
  assert.ok(reads >= 6, `expected frequent reads while typing, got ${reads}`);
  answer.resolve({ reply: { ok: true, text: 'Typing live, done.', model: 'synthetic', runtime: 'fake', completionReason: 'eos' } }); await request.done;
  assert.equal(client.chatRequestView.get().preview, null, 'the live text is cleared once the saved reply is shown');
});
test('web-stream-1121: Reasoning keeps the idle read cadence', async t => {
  const client = await fixture(t, 'reasoning', { pollMs: 400, streamPollMs: 20 });
  const request = client.startChatRequest('question', [])!; await entered.promise;
  await until(() => client.chatRequestView.get().modelWorking);
  const reads = await lookupsDuring(400);
  assert.ok(reads <= 2, `expected idle reads for Reasoning, got ${reads}`);
  await client.cancelChatRequest(request.origin); answer.resolve({ reply: { ok: false, cancelled: true } }); await request.done;
});
test('web-stream-1121: the CHAT_STREAM_POLL_MS default is 150 ms and never slower than the idle cadence', async () => {
  const { CHAT_STREAM_POLL_MS } = await import('../src/lib/zeroos/liveTypingPacer');
  assert.equal(CHAT_STREAM_POLL_MS, 150);
  const source = await fs.readFile(new URL('../src/lib/zeroos/chatRequest.ts', import.meta.url), 'utf8');
  assert.match(source, /streamPollMs = CHAT_STREAM_POLL_MS/);
  assert.match(source, /streaming \? Math\.min\(pollMs, streamPollMs\) : pollMs/);
});
