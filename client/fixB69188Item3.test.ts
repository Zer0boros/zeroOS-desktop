// fix-b69188 item 3 (Owner's b69188 test, 21 Nov 2026): the web page's Mac Chat posted maxTokens 768, so long answers
// were cut ("Reply was shortened"). Chat now sends no maxTokens and the server's Chat cap (PERSONAL_REPLY_LIMITS.maxTokens,
// 2700) reaches the provider. Reasoning keeps its request (server clamp). The phone path is not touched.
// Same harness as webTypingKeep.test.ts (real routes and browser request client; stub provider).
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

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'fix3-'));
process.env.HOME = home;
const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage, sessionStorage: storage, addEventListener: () => {} } });
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports });
type Outcome = { reply: ChatReply } | { error: Error };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
let answer = deferred<Outcome>(), entered = deferred<void>();
const providerMaxTokens: number[] = [], postedBodies: Record<string, unknown>[] = [];
const infer = async (signal?: AbortSignal) => { entered.resolve(); const o = await answer.promise; signal?.throwIfAborted(); if ('error' in o) throw o.error; return o.reply; };
stub('supervisor', { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {}, status: () => ({ lifecycle: 'ready' }) });
// The real provider's rule (modelProvider.ts): Mac preview for chat only.
stub('modelProvider', { localMlxProvider: {
  status: () => ({ loaded: true, model: 'synthetic', runtime: 'fake', contextWindowTokens: 10000, reasoningAvailable: true }),
  countTokens: async () => ({ promptTokens: 1 }),
  supportsPublicPreview: (mode: string) => mode === 'chat',
  chat: async (_m: unknown, _t: number, _mode: string, _b: number, _a: boolean, signal?: AbortSignal) => { providerMaxTokens.push(_t); return infer(signal); },
} });
stub('memory', { buildMemoryContext: async () => '' });
stub('knowledge', { resolveExplicitSources: async () => { throw new Error('Unexpected explicit Library resolution'); }, retrieve: async () => ({ context: '', sources: [] }) });
stub('continuity', { recordModelSeen: async () => {} });
const { useZeroOS: store } = await import('../src/lib/zeroos/store');
const { conversationDurability: durability } = await import('../src/lib/zeroos/conversationApi');
const { createChatRequestClient } = await import('../src/lib/zeroos/chatRequest');
const service = await import('../server/conversations');
const { handle: ai } = await import('../server/routes/aiRuntime');
const { handleControl: controls } = await import('../server/routes/models');
const { handle: conversations } = await import('../server/routes/conversations');
const { dispatchRoutes } = await import('../server/routes/dispatch');
const { ordinaryOperations } = await import('../server/ordinaryOperations');
const levels = ['user', 'advanced', 'admin'] as const;
const chat = (): Conversation => ({ id: 'same', title: 'same', createdAt: 1, updatedAt: 1, messages: [] });

async function fixture(t: TestContext, capability: 'auto' | 'reasoning' = 'auto', timing: { pollMs: number; streamPollMs?: number } = { pollMs: 1 }) {
  answer = deferred<Outcome>(); entered = deferred<void>(); values.clear();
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
    if (/^\/ai-runtime\/(chat|reason)$/.test(new URL(String(url)).pathname)) postedBodies.push(JSON.parse(String(init?.body)));
    return fetcher(url, init);
  };
  t.mock.method(globalThis, 'fetch', wrapped);
  const client = createChatRequestClient({ store, durability, fetch: wrapped, storage, ...timing, readTimeoutMs: 8000 });
  await client.recoverChatRequest();
  t.after(async () => { answer.resolve({ reply: { ok: false, cancelled: true } }); await durability.settle('user'); await service.flushConversationWrites(); });
  return client;
}


const { PERSONAL_REPLY_LIMITS } = await import('../shared/contracts/personalReply');

test('web Mac Chat posts no maxTokens and the provider gets the server Chat cap (2700)', async t => {
  const client = await fixture(t, 'auto');
  providerMaxTokens.length = 0; postedBodies.length = 0;
  const request = client.startChatRequest('Write a long essay', [])!; await entered.promise;
  assert.equal(postedBodies.length, 1); assert.equal(Object.hasOwn(postedBodies[0], 'maxTokens'), false, 'no client cap on the wire');
  assert.equal(PERSONAL_REPLY_LIMITS.maxTokens, 2700);
  assert.deepEqual(providerMaxTokens, [PERSONAL_REPLY_LIMITS.maxTokens]);
  answer.resolve({ reply: { ok: true, text: 'Done.', model: 'synthetic', runtime: 'fake', completionReason: 'eos' } }); await request.done;
});

test('Reasoning keeps its request; the server clamps it as before', async t => {
  const client = await fixture(t, 'reasoning');
  providerMaxTokens.length = 0; postedBodies.length = 0;
  const request = client.startChatRequest('Think it through', [])!;
  const first = await Promise.race([entered.promise.then(() => 'provider'), request.done.then(() => 'settled')]);
  assert.equal(first, 'provider', 'Reasoning must reach the capable provider before the request settles');
  assert.equal(postedBodies[0].maxTokens, 2048);
  assert.equal(providerMaxTokens.length, 1); assert.ok(providerMaxTokens[0] <= 2048);
  answer.resolve({ reply: { ok: true, text: 'Done.', model: 'synthetic', runtime: 'fake', completionReason: 'eos' } }); await request.done;
});

test('the phone path keeps its own fixed cap (source check)', async () => {
  const runtime = await fs.readFile(new URL('../server/mlxRuntime.ts', import.meta.url), 'utf8');
  assert.match(runtime, /dispatchReply\(\{op:'chat',messages:frozen,maxTokens:PERSONAL_REPLY_LIMITS\.maxTokens/);
  // 161fbae (29f8502) lets only the Mac/ZER0 caller pass its own settings; the phone batch path has none and keeps the cap.
  assert.match(runtime, /const maxTokens=settings\?\.maxTokens\?\?PERSONAL_REPLY_LIMITS\.maxTokens;/);
  assert.match(runtime, /batch:true,progressFrames:true,messages:frozen,maxTokens,mode:'chat'/);
  assert.match(runtime, /if\(batchEnabled\(\)\)return chatTextBatch\(messages,expectedModel,signal,check,phase,onPreview\);/, 'the phone call passes no settings');
  const page = await fs.readFile(new URL('../src/lib/zeroos/chatRequest.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /maxTokens: mode === 'reasoning' \? 2048 : 768,/, 'the old 768 Chat cap is gone');
});
