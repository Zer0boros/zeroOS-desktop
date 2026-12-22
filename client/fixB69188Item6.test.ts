// fix-b69188 item 6 (Owner's b69188 test, 21 Nov 2026): server-only timing marks for one Chat request, so the next
// slow first word can be split into admission, Recall, worker prompt, first token and first poll. Same harness as
// fixB69188Item4.test.ts (real routes, chatRequests and browser request client; the provider is a stub that stands for
// the worker dispatch and marks prompt_sent through the request's async context, as mlxRuntime.ts does).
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
const timing = await import('../server/requestTiming');

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'fix6-'));
process.env.HOME = home;
const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage, sessionStorage: storage, addEventListener: () => {} } });
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports });
type Outcome = { reply: ChatReply } | { error: Error };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
let answer = deferred<Outcome>(), entered = deferred<void>();
let emit: ((preview: { sequence: number; text: string; disabled?: boolean }) => void) | undefined;
const infer = async (signal?: AbortSignal) => { timing.timingMarkCurrent('prompt_sent'); entered.resolve(); const o = await answer.promise; signal?.throwIfAborted(); if ('error' in o) throw o.error; return o.reply; };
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
const service = await import('../server/conversations');
const { handle: ai } = await import('../server/routes/aiRuntime');
const { handleControl: controls } = await import('../server/routes/models');
const { handle: conversations } = await import('../server/routes/conversations');
const { dispatchRoutes } = await import('../server/routes/dispatch');
const { ordinaryOperations } = await import('../server/ordinaryOperations');
const levels = ['user', 'advanced', 'admin'] as const;
const chat = (): Conversation => ({ id: 'same', title: 'same', createdAt: 1, updatedAt: 1, messages: [] });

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
  t.mock.method(globalThis, 'fetch', fetcher);
  const client = createChatRequestClient({ store, durability, fetch: fetcher, storage, ...timing, readTimeoutMs: 8000 });
  await client.recoverChatRequest();
  t.after(async () => { answer.resolve({ reply: { ok: false, cancelled: true } }); await durability.settle('user'); await service.flushConversationWrites(); });
  return client;
}
async function until(predicate: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!predicate()) { assert.ok(Date.now() < deadline, 'owned operation must settle'); await new Promise(r => setTimeout(r, 1)); }
}
const SECRET_TEXT = 'PRIVATE-QUESTION-TEXT';
test('one Chat request logs every stage once, in order, with only the request id and ms since received', async t => {
  const lines: string[] = []; let now = 1000;
  timing.setTimingSinkForTests(line => lines.push(line), () => (now += 7));
  t.after(() => timing.setTimingSinkForTests());
  const client = await fixture(t, 'auto', { pollMs: 5, streamPollMs: 2 });
  const request = client.startChatRequest(SECRET_TEXT, [])!; await entered.promise;
  emit!({ sequence: 1, text: 'TYPED-REPLY-TEXT' });
  await until(() => lines.some(l => l.includes('stage=first_poll')));
  answer.resolve({ reply: { ok: true, text: 'TYPED-REPLY-TEXT done', model: 'synthetic', runtime: 'fake', completionReason: 'eos' } }); await request.done;
  await until(() => lines.some(l => l.includes('stage=settled')));
  const id = request.origin.id;
  const stages = lines.map(l => { const m = /^\[timing\] stage=([a-z_]+) request=([A-Za-z0-9_-]+) ms=(\d+)$/.exec(l); assert.ok(m, l); assert.equal(m[2], id); return [m[1], Number(m[3])] as const; });
  assert.deepEqual(stages.map(s => s[0]), ['received', 'admitted', 'recall_done', 'prompt_sent', 'first_token', 'first_poll', 'settled']);
  assert.equal(stages[0][1], 0);
  for (let i = 1; i < stages.length; i++) assert.ok(stages[i][1] > stages[i - 1][1], 'ms since received grows');
  for (const line of lines) { assert.doesNotMatch(line, /PRIVATE|TYPED|same|user|admin|synthetic/); }
});

test('marks are first-only, ignore unknown or unsafe ids and never throw', () => {
  const lines: string[] = []; let now = 0;
  timing.setTimingSinkForTests(line => lines.push(line), () => (now += 1));
  try {
    timing.timingMark('r1', 'admitted'); // not received yet
    timing.timingMark('r1', 'received'); timing.timingMark('r1', 'received');
    timing.timingMark('r1', 'first_poll'); // before first_token: not a first poll
    timing.timingMark('r1', 'first_token'); timing.timingServed(['r1', 'r1']);
    timing.timingMark('has space/and text', 'received'); timing.timingMark(42, 'received');
    timing.timingMarkCurrent('prompt_sent'); // outside a request context
    assert.deepEqual(lines.map(l => l.replace(/ ms=\d+$/, '')), ['[timing] stage=received request=r1', '[timing] stage=first_token request=r1', '[timing] stage=first_poll request=r1']);
    for (let i = 0; i < 600; i++) timing.timingMark('bulk' + i, 'received');
    lines.length = 0; timing.timingMark('bulk0', 'admitted'); assert.deepEqual(lines, [], 'tracking is bounded');
  } finally { timing.setTimingSinkForTests(); }
});

test('prompt_sent is marked right before every worker chat dispatch (Mac and both phone paths)', async () => {
  const source = await fs.readFile(new URL('../server/mlxRuntime.ts', import.meta.url), 'utf8');
  assert.equal(source.match(/timingMarkCurrent\('prompt_sent'\)/g)?.length, 4);
  assert.match(source, /timingMarkCurrent\('prompt_sent'\);\n\s*try\{reply = await prepared\.dispatch\(timeout/);
  assert.match(source, /timingMarkCurrent\('prompt_sent'\);[^\n]*\n\s*reply = await request<AIRuntimeReply>\(payload/);
  assert.match(source, /timingMarkCurrent\('prompt_sent'\);\n\s*const reply=await operation\.dispatchReply\(\{op:'chat'/);
  assert.match(source, /timingMarkCurrent\('prompt_sent'\);\n\s*try\{reply=await prepared\.dispatch\(PERSONAL_REPLY_LIMITS/);
  const requests = await fs.readFile(new URL('../server/chatRequests.ts', import.meta.url), 'utf8');
  assert.match(requests, /recall\.fetchPassages\([^\n]*\n\s*timingMark\(origin\.id,'recall_done',timingKey\)/, 'phone Recall is marked too');
  assert.match(requests, /const timingKey=personal\?requestKey:undefined;\n\s*timingMark\(origin\.id,'received',timingKey\);/, 'BA N-1: phone tracks use personalRequestKey');
  assert.equal(requests.match(/timingMark\(origin\.id,'\w+',timingKey\)/g)?.length, 5, 'every chatRequests mark uses the track key');
  assert.match(requests, /withTimingRequest\(origin\.id,\(\)=>generate\([^\n]*\),timingKey\)/);
  const phone = await fs.readFile(new URL('../server/privateListener.ts', import.meta.url), 'utf8');
  assert.match(phone, /readPersonalChatRequest\(scope,id\);timingServedPersonal\(scope,snapshot\.origin\.id\)/);
  assert.match(requests, /export function timingServedPersonal\(scope:ContentScope,id:string\)\{try\{timingServed\(\[\[id,personalRequestKey\(scope,id\)\]\]\);\}catch/);
});

test('BA N-1: two phone accounts using the same request id keep separate tracks; the key is never logged', async () => {
  const lines: string[] = []; let now = 0;
  timing.setTimingSinkForTests(line => lines.push(line), () => (now += 10));
  try {
    const alice = JSON.stringify(['owner-a', 1, 'sess-a', 'same']), bob = JSON.stringify(['owner-b', 1, 'sess-b', 'same']);
    timing.timingMark('same', 'received', alice);
    timing.timingMark('same', 'received', bob); // before: suppressed, bob shared alice's track
    timing.timingMark('same', 'first_token', alice);
    timing.timingMark('same', 'first_token', bob);
    timing.timingServed([['same', alice]]); timing.timingServed([['same', bob]]);
    await timing.withTimingRequest('same', async () => { timing.timingMarkCurrent('prompt_sent'); }, bob);
    timing.timingMark('same', 'received'); // a Mac request with that id is a third track
    const stages = lines.map(l => l.replace(/ ms=\d+$/, ''));
    assert.equal(stages.filter(l => l === '[timing] stage=received request=same').length, 3);
    assert.equal(stages.filter(l => l === '[timing] stage=first_token request=same').length, 2);
    assert.equal(stages.filter(l => l === '[timing] stage=first_poll request=same').length, 2);
    assert.equal(stages.filter(l => l === '[timing] stage=prompt_sent request=same').length, 1);
    assert.equal(lines[1], '[timing] stage=received request=same ms=0', 'bob starts his own clock');
    for (const line of lines) assert.doesNotMatch(line, /owner|sess|"/);
  } finally { timing.setTimingSinkForTests(); }
});
