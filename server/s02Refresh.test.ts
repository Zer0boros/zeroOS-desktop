import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { mock, test } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RouteContext } from './routes/types.js';
import { ConversationDurability } from '../src/lib/zeroos/conversationDurability.js';
import type { WorkspacePayload } from '../src/lib/zeroos/conversationDurability.js';

const home = await fs.mkdtemp('/private/tmp/zeroos-s02-refresh-');
process.env.HOME = home;
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
let release!: () => void;
let entered!: () => void;
const started = new Promise<void>(resolve => { entered = resolve; });
const delayed = new Promise<void>(resolve => { release = resolve; });
let executions = 0;
stub('supervisor', { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {} });
stub('modelProvider', { localMlxProvider: {
  status: () => ({ loaded: true, model: 'synthetic', runtime: 'fake', contextWindowTokens: 10000 }),
  countTokens: async () => ({ promptTokens: 1 }),
  chat: async () => { executions++; entered(); await delayed; return { ok: true, text: 'survives a fresh page', model: 'synthetic', runtime: 'fake' }; },
} });
stub('memory', { buildMemoryContext: async () => '' });
stub('knowledge', { resolveExplicitSources: async () => { throw new Error('Unexpected explicit Library resolution'); }, retrieve: async () => ({ context: '', sources: [] }) });
stub('continuity', { recordModelSeen: async () => {} });
const conversations = await import('./conversations.js');
const { handle } = await import('./routes/aiRuntime.js');

test('S02 refresh during generation: backend saves without the original page and fresh durability discovers the reply', async () => {
  const question = { id: 'question', role: 'user' as const, content: 'keep this question', createdAt: 1 };
  const conversation = { id: 'destination', title: 'Synthetic', createdAt: 1, updatedAt: 1, messages: [question] };
  await conversations.saveWorkspace('user', [conversation], conversation.id, 0);
  // Page one is abandoned while the provider is still pending. No browser
  // response callback or browser save is invoked after this POST.
  const posted = handle({ req: { method: 'POST' } as IncomingMessage, res: {} as ServerResponse,
    url: new URL('http://fixture.invalid/ai-runtime/chat'), sessionSecret: 'synthetic', streamUpload: async () => 0,
    readJson: async () => ({ requestId: 'refresh-request', userMessageId: question.id, conversationId: conversation.id,
      access: 'user', capability: 'auto', messages: [question] }), sendJson: () => {},
  } as RouteContext);
  await started;
  // A genuinely new durability instance has no page-one module/request state.
  const freshPage = new ConversationDurability(async () => { throw new Error('Recovery must not save or replay'); });
  const pending = (await conversations.loadWorkspace('user')).workspace;
  assert.equal(freshPage.accept('user', pending as WorkspacePayload, freshPage.ticket('user')), true);
  release(); await posted;
  const terminal = (await conversations.loadWorkspace('user')).workspace;
  assert.equal(freshPage.accept('user', terminal as WorkspacePayload, freshPage.ticket('user')), true);
  assert.deepEqual(terminal.conversations[0].messages.map(message => message.content), ['keep this question', 'survives a fresh page']);
  assert.equal(executions, 1);
});
test.after(async () => { await conversations.flushConversationWrites(); await fs.rm(home, { recursive: true, force: true }); });
