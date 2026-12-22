// fix-b69188 item 4 (Owner's b69188 test, 21 Nov 2026): a web Stop must really stop the Mac Chat reply and be saved as
// stopped. Same harness as webTypingKeep.test.ts (real routes, chatRequests, conversations and the real browser request
// client; the provider is a stub). Covers: the Stop the page shows (chat05 origin) aborts the provider's signal (the
// worker channel turns that abort into its cancel op, mlxWorkerChannel.ts) and the reply is saved as reply_<64hex>_stopped;
// a cancel answer of cancelled:false is not an acknowledgement (Stop stays available, the next Stop still works); Stop
// follows every observation.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock, test, type TestContext } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as React from 'react';
import type { ChatReply } from '../shared/contracts/chatRequest';
import type { Conversation } from '../src/lib/zeroos/types';
import type { WorkspacePayload } from '../src/lib/zeroos/conversationDurability';
Object.assign(globalThis, { React });

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'fix4-'));
process.env.HOME = home;
const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage, sessionStorage: storage, addEventListener: () => {} } });
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports });
type Outcome = { reply: ChatReply } | { error: Error };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
let answer = deferred<Outcome>(), entered = deferred<void>();
let emit: ((preview: { sequence: number; text: string; disabled?: boolean }) => void) | undefined;
let providerSignal: AbortSignal | undefined;
// A function, so TypeScript does not narrow the closure-assigned signal to `never` after a reset.
const aborted = () => (providerSignal as AbortSignal | undefined)?.aborted;
const infer = async (signal?: AbortSignal) => { providerSignal = signal; entered.resolve(); const o = await answer.promise; signal?.throwIfAborted(); if ('error' in o) throw o.error; return o.reply; };
stub('supervisor', { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {}, status: () => ({ lifecycle: 'ready' }) });
// The real provider's rule (modelProvider.ts): Mac preview for chat only.
stub('modelProvider', { localMlxProvider: {
  status: () => ({ loaded: true, model: 'synthetic', runtime: 'fake', contextWindowTokens: 10000 }),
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
const { canStop } = await import('../src/lib/zeroos/product05ChatState');
const service = await import('../server/conversations');
const { handle: ai } = await import('../server/routes/aiRuntime');
const { handleControl: controls } = await import('../server/routes/models');
const { handle: conversations } = await import('../server/routes/conversations');
const { dispatchRoutes } = await import('../server/routes/dispatch');
const { ordinaryOperations } = await import('../server/ordinaryOperations');
const { chatRequestSnapshots } = await import('../server/chatRequests');
const levels = ['user', 'advanced', 'admin'] as const;
const chat = (): Conversation => ({ id: 'same', title: 'same', createdAt: 1, updatedAt: 1, messages: [] });

let refuseCancel = 0, cancelCalls = 0;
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
    await dispatchRoutes({ req: { method: init?.method ?? 'GET' } as IncomingMessage, res: {} as ServerResponse, url: parsed,
      readJson: async () => JSON.parse(String(init?.body)) as Record<string, unknown>, streamUpload: async () => 0, sessionSecret: 'synthetic',
      sendJson: (_res, status, body) => { response = new Response(JSON.stringify(body), { status }); },
    }, [controls, ai, conversations]);
    return response;
  };
  const wrapped: typeof fetch = async (url, init) => {
    if (refuseCancel > 0 && new URL(String(url)).pathname === '/ai-runtime/cancel') { refuseCancel--; cancelCalls++; return new Response(JSON.stringify({ ok: true, cancelled: false }), { status: 200 }); }
    if (new URL(String(url)).pathname === '/ai-runtime/cancel') cancelCalls++;
    return fetcher(url, init);
  };
  t.mock.method(globalThis, 'fetch', wrapped);
  const client = createChatRequestClient({ store, durability, fetch: wrapped, storage, ...timing, readTimeoutMs: 8000 });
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

const uiStop = (client: Awaited<ReturnType<typeof fixture>>) => client.chatRequestView.get().chat05.origin;

test('a web Stop (the origin the page shows) aborts the provider and saves the typed text as _stopped', async t => {
  const client = await fixture(t, 'auto', { pollMs: 5, streamPollMs: 2 });
  providerSignal = undefined; cancelCalls = 0;
  const request = await typed(client, 'Typed before Stop');
  assert.equal(client.chatRequestView.get().stopAvailable, true);
  assert.equal(aborted(), false);
  await client.cancelChatRequest(uiStop(client));
  assert.equal(cancelCalls, 1);
  assert.equal(aborted(), true, 'the provider (worker) signal is aborted at once');
  assert.equal(chatRequestSnapshots(request.origin.id)[0].cancellationRequested, true);
  // Even if the worker still hands back a full answer, the saved reply is the typed part, marked stopped.
  answer.resolve({ reply: { ok: true, text: 'Typed before Stop and the rest of a long answer', model: 'synthetic', runtime: 'fake', completionReason: 'eos' } }); await request.done;
  const saved = messages()[1];
  assert.match(saved.id, /^reply_[0-9a-f]{64}_stopped$/); assert.equal(saved.endedEarly, 'stopped'); assert.equal(saved.content, 'Typed before Stop');
  assert.equal(saved.completionReason, undefined);
  assert.equal(chatRequestSnapshots(request.origin.id)[0].status, 'cancelled');
});

test('cancelled:false is not an acknowledgement: Stop stays available and a second Stop really stops', async t => {
  const client = await fixture(t, 'auto', { pollMs: 5, streamPollMs: 2 });
  providerSignal = undefined; cancelCalls = 0; refuseCancel = 1;
  const request = await typed(client, 'Typed so far');
  await client.cancelChatRequest(uiStop(client));
  const view = client.chatRequestView.get();
  assert.equal(cancelCalls, 1); assert.equal(view.cancelling, false, 'not shown as stopping');
  assert.equal(view.chat05.phase, 'stop_unconfirmed'); assert.equal(view.chat05.cancelAcknowledged, false);
  assert.equal(aborted(), false, 'the server did not stop it');
  assert.equal(canStop(view.chat05, scope), true, 'Stop is offered again');
  await until(() => client.chatRequestView.get().stopAvailable);
  await client.cancelChatRequest(uiStop(client));
  assert.equal(cancelCalls, 2); assert.equal(aborted(), true);
  answer.resolve({ reply: { ok: true, text: 'late full answer', model: 'synthetic', runtime: 'fake' } }); await request.done;
  assert.match(messages()[1].id, /_stopped$/); assert.equal(messages()[1].content, 'Typed so far');
});

test('Stop follows every observation: available while running, gone once the reply is saved', async t => {
  const client = await fixture(t, 'auto', { pollMs: 5, streamPollMs: 2 });
  const request = await typed(client, 'Running');
  assert.equal(client.chatRequestView.get().stopAvailable, true);
  answer.resolve({ reply: { ok: true, text: 'Running, done.', model: 'synthetic', runtime: 'fake', completionReason: 'eos' } }); await request.done;
  assert.equal(client.chatRequestView.get().stopAvailable, false);
  assert.equal(messages()[1].endedEarly, undefined); assert.equal(messages()[1].content, 'Running, done.');
  const source = await fs.readFile(new URL('../src/lib/zeroos/chatRequest.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /if \(!request\.sessionId\) \{ request\.sessionId = state\.sessionId; publish\(\{ stopAvailable/, 'no first-read-only Stop');
});

test('a Stop the server declines (already saving) shows the saved full reply honestly, never Stopped', async t => {
  const client = await fixture(t, 'auto', { pollMs: 5, streamPollMs: 2 });
  cancelCalls = 0; refuseCancel = 1;
  const request = await typed(client, 'Almost done');
  await client.cancelChatRequest(uiStop(client));
  assert.equal(cancelCalls, 1); assert.equal(aborted(), false);
  assert.notEqual(client.chatRequestView.get().chat05.phase, 'stopping', 'no Stopping shown for a declined Stop');
  answer.resolve({ reply: { ok: true, text: 'Almost done, and here is the full reply.', model: 'synthetic', runtime: 'fake', completionReason: 'eos' } }); await request.done;
  const saved = messages()[1];
  assert.doesNotMatch(saved.id, /_stopped$/); assert.equal(saved.endedEarly, undefined);
  assert.equal(saved.content, 'Almost done, and here is the full reply.');
  const outcome = client.chatRequestView.get().chat05.outcome;
  assert.equal(outcome?.status, 'completed'); assert.equal(outcome?.endedEarly, undefined);
});

test('Stop and the first words are not held back by the slow read while a Chat reply is admitting', async t => {
  const client = await fixture(t, 'auto', { pollMs: 60_000, streamPollMs: 2 });
  const started = Date.now();
  const request = client.startChatRequest('question', [])!; await entered.promise;
  emit!({ sequence: 1, text: 'First words' });
  await until(() => client.chatRequestView.get().stopAvailable && client.chatRequestView.get().preview?.text === 'First words');
  assert.ok(Date.now() - started < 3000, 'well under the 60 s ordinary read');
  answer.resolve({ reply: { ok: true, text: 'First words, done.', model: 'synthetic', runtime: 'fake', completionReason: 'eos' } }); await request.done;
});
