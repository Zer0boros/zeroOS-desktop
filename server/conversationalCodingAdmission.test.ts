import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock, test } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ChatReply, ChatRequestSnapshot } from '../shared/contracts/chatRequest';

const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-coding-admission-')));
process.env.HOME = home;
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
const providerCalls: Array<{ messages: Array<{ content: string }>; mode: string }> = [];
let candidateCalls = 0;
let reasoningAvailable = false;
stub('codingRuntime', {
  executeCodingRuntimeTask: async () => { candidateCalls++; throw new Error('Chat cannot dispatch Coding'); },
  deliverCodingCandidate: async () => { candidateCalls++; throw new Error('Chat cannot invoke candidate capability'); },
});
stub('supervisor', { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest() {}, status: () => ({ lifecycle: 'ready' }) });
stub('modelProvider', { localMlxProvider: {
  status: () => ({ loaded: true, model: 'synthetic-main', runtime: 'fake', contextWindowTokens: 100000, reasoningAvailable }), countTokens: async () => ({ promptTokens: 1 }),
  chat: async (messages: Array<{ content: string }>, _maxTokens: number, mode: string) => {
    providerCalls.push({ messages, mode }); return { ok: true, text: 'answer', model: 'synthetic-main', runtime: 'fake' };
  },
} });
stub('memory', { buildMemoryContext: async () => '' });
stub('knowledge', { resolveExplicitSources: async () => [], retrieve: async () => ({ context: '', sources: [] }) });
stub('continuity', { recordModelSeen: async () => {} });
const { handle } = await import('./routes/aiRuntime');
const { handleControl } = await import('./routes/models');
const { ordinaryOperations } = await import('./ordinaryOperations');
const service = await import('./conversations');
const { parseChatOrigin, runChatRequest, chatRequestSnapshots } = await import('./chatRequests');
const { assistantCapabilityInstruction } = await import('./assistantPrompt');
const { readConfig } = await import('./config');
async function noCodingAuthority() {
  assert.equal(candidateCalls, 0);
  const root = (await readConfig()).dataRoot;
  for (const relative of ['agent-sessions', 'coding/store.json', 'permissions/store.json']) {
    await assert.rejects(fs.lstat(path.join(root, relative)), { code: 'ENOENT' });
  }
}
let sequence = 0;
async function fixture(capability: string, supportsReasoning = false) {
  reasoningAvailable = supportsReasoning;
  ordinaryOperations.open('running'); providerCalls.length = 0;
  const id = `case_${++sequence}`;
  const messages = [{ id: `user_${sequence}`, role: 'user' as const, content: 'Write a JavaScript function.', createdAt: 1, capability }];
  const remote = (await service.loadWorkspace('user')).workspace;
  await service.saveWorkspace('user', [{ id, title: 'Synthetic', createdAt: 1, updatedAt: 1, messages }, ...remote.conversations], id, remote.revision);
  return { requestId: `request_${sequence}`, conversationId: id, userMessageId: messages[0].id, access: 'user', capability, messages: messages.map(({ id, role, content }) => ({ id, role, content })) };
}
async function call(method: string, pathname: string, body: Record<string, unknown> = {}) {
  let response!: { status: number; body: { ok: boolean; error?: { message: string }; request?: ChatRequestSnapshot; requests?: ChatRequestSnapshot[] } };
  const context = { req: { method } as IncomingMessage, res: {} as ServerResponse, url: new URL('http://synthetic.invalid' + pathname), readJson: async () => body,
    streamUpload: async () => 0, sessionSecret: 'synthetic', sendJson: (_res: ServerResponse, status: number, value: unknown) => { response = { status, body: value as typeof response.body }; } };
  assert.ok(await handleControl(context) || await handle(context)); return response;
}
for (const endpoint of ['chat', 'reason']) test(`NEW public ${endpoint} Coding is refused without request ownership, generation or publication`, async () => {
  const body = await fixture('coding'); const before = JSON.stringify((await service.loadWorkspace('user')).workspace);
  const result = await call('POST', '/ai-runtime/' + endpoint, body);
  assert.equal(result.status, 400); assert.equal(result.body.ok, false);
  assert.equal(result.body.error?.message, 'Conversational Coding is retired. Use Chat or Reasoning.');
  assert.equal(providerCalls.length, 0); assert.deepEqual(chatRequestSnapshots(body.requestId), []);
  assert.equal(JSON.stringify((await service.loadWorkspace('user')).workspace), before);
});
for (const [capability, endpoint, mode, supportsReasoning] of [['auto', 'chat', 'chat', false], ['reasoning', 'reason', 'reasoning', true]] as const) test(`coding text remains ordinary ${mode} on the selected Main provider`, async () => {
  const body = await fixture(capability, supportsReasoning); const result = await call('POST', '/ai-runtime/' + endpoint, body);
  assert.equal(result.status, 200); assert.equal(result.body.request?.status, 'completed'); assert.equal(providerCalls.length, 1);
  assert.equal(providerCalls[0].mode, mode); assert.doesNotMatch(providerCalls[0].messages[0].content, /conversational coding assistant|answer as zeroOS/);
  if (mode === 'chat') assert.equal(providerCalls[0].messages[0].content, '');
  assert.equal(result.body.request?.assistant?.model, 'synthetic-main'); assert.equal(result.body.request?.assistant?.capability, capability);
  await noCodingAuthority();
});
test('a Chat-only Main provider refuses Reasoning on coding text without generation, publication or Coding authority', async () => {
  const body = await fixture('reasoning', false);
  const before = (await service.loadWorkspace('user')).workspace;
  const result = await call('POST', '/ai-runtime/reason', body);
  assert.equal(result.status, 200);
  assert.equal(result.body.request?.status, 'failed');
  assert.equal(result.body.request?.message, 'This model can chat. It does not support Reasoning.');
  assert.equal(result.body.request?.assistant, undefined);
  assert.equal(providerCalls.length, 0);
  assert.deepEqual((await service.loadWorkspace('user')).workspace, before);
  await noCodingAuthority();
});
for (const capability of ['bogus', 'video', null]) test(`unsupported capability ${capability} retains its existing invalid-capability error`, async () => {
  const body = await fixture('auto'); const result = await call('POST', '/ai-runtime/chat', { ...body, capability });
  assert.equal(result.status, 400); assert.match(result.body.error!.message, /Invalid conversational capability/); assert.equal(providerCalls.length, 0);
});
for (const cancel of [false, true]) test(`already-owned historical Coding remains observable and ${cancel ? 'cancellable' : 'publishable'} with exact origin and no replay`, async () => {
  const body = await fixture('coding'); const origin = parseChatOrigin(body, '/ai-runtime/chat');
  let entered!: () => void, release!: (reply: ChatReply) => void; let executions = 0;
  const arrived = new Promise<void>(resolve => { entered = resolve; });
  const answer = new Promise<ChatReply>(resolve => { release = resolve; });
  // Seed the accepted pre-retirement owner directly; public POST cannot create this now.
  const generation = () => { executions++; entered(); return answer; };
  const pending = runChatRequest(origin, body, () => true, generation); await arrived;
  const observed = await call('GET', '/ai-runtime/requests?requestId=' + origin.id);
  assert.equal(observed.status, 200); assert.equal(observed.body.requests?.[0].status, 'running'); assert.deepEqual(observed.body.requests?.[0].origin, origin);
  if (cancel) assert.equal((await call('POST', '/ai-runtime/cancel', { requestId: origin.id })).body.ok, true);
  release({ ok: true, text: 'historical answer', model: 'synthetic-main', runtime: 'fake' });
  const terminal = await pending; assert.equal(terminal.status, cancel ? 'cancelled' : 'completed');
  const after = await call('GET', '/ai-runtime/requests?requestId=' + origin.id);
  assert.deepEqual(after.body.requests?.[0], terminal); assert.deepEqual(terminal.origin, origin);
  assert.deepEqual(await runChatRequest(origin, body, () => true, generation), terminal); assert.equal(executions, 1);
  const messages = (await service.loadWorkspace('user')).workspace.conversations.find(row => row.id === body.conversationId)!.messages;
  assert.deepEqual(messages.map(message => message.capability), cancel ? ['coding'] : ['coding', 'coding']);
  assert.equal(providerCalls.length, 0);
  // A persisted retired record can be reloaded, but a follow-up cannot restore
  // Coding admission, repository authority, or human-control execution.
  const reloaded = await service.loadWorkspace('user');
  assert.ok(reloaded.workspace.conversations.find(row => row.id === body.conversationId));
  const followup = await call('POST', '/ai-runtime/chat', { ...body, requestId: `${body.requestId}_followup` });
  assert.equal(followup.status, 400);
  assert.equal(providerCalls.length, 0);
  await noCodingAuthority();
});
test('internal conversational profile helper remains available without restoring public admission', () => {
  assert.match(assistantCapabilityInstruction('coding'), /conversational coding assistant/);
});
test.after(async () => { await service.flushConversationWrites(); await fs.rm(home, { recursive: true, force: true }); });
