// Row 30 (Chat follow-up uses earlier replies), 217 source-side evidence. Synthetic QA data only.
// Drives the REAL Mac Chat route (routes/aiRuntime.ts handle -> chatRequests canonical admission ->
// context.assembleActiveContext -> provider.chat). Only the model transport (modelProvider) is stubbed: it records the
// exact message array the server hands to the runtime and returns a scripted reply. Memory and Knowledge return
// nothing so that only conversation history and the server's own framing reach the capture.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, mock, test } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ChatRequestSnapshot } from '../shared/contracts/chatRequest';

const home = await fs.mkdtemp(path.join(await fs.realpath('/tmp'), 'zeroos-row30-'));
Object.assign(process.env, { HOME: home, TMPDIR: home, ZEROOS_RECALL_EMBEDDING_MODEL_DIR: path.join(home, 'no-model') });
after(() => fs.rm(home, { recursive: true, force: true, maxRetries: 3 }));
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL('./' + name + '.ts', import.meta.url).href, { namedExports });
type Wire = { role: string; content: string };
const calls: Array<{ messages: Wire[]; maxTokens: number; mode: string }> = [];
let script: string[] = [];
let windowTokens = 32768;
const tokens = (items: Wire[]) => Math.max(1, Math.ceil(items.reduce((n, m) => n + m.content.length + 8, 0) / 4));
stub('supervisor', { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest() {}, status: () => ({ lifecycle: 'ready' }) });
stub('modelProvider', { localMlxProvider: {
  status: () => ({ loaded: true, model: 'synthetic-main', runtime: 'fake', contextWindowTokens: windowTokens, reasoningAvailable: true }),
  countTokens: async (items: Wire[]) => ({ promptTokens: tokens(items) }),
  chat: async (messages: Wire[], maxTokens: number, mode: string) => {
    calls.push({ messages: structuredClone(messages), maxTokens, mode });
    const text = script.shift(); assert.ok(text, 'scripted reply available');
    return { ok: true, text, model: 'synthetic-main', runtime: 'fake' };
  },
} });
stub('memory', { buildMemoryContext: async () => '' });
stub('knowledge', { resolveExplicitSources: async () => [], retrieve: async (query: string) => ({ query, context: '', sources: [] }) });
stub('continuity', { recordModelSeen: async () => {} });
const semantic = await import('./semanticRecall');
semantic.setSemanticRecallTestHooksForTests({
  modelAvailability: async () => ({ available: false, reason: 'Synthetic unavailable model.' }),
  spawn: () => assert.fail('Routine Chat fixture must never start a worker.'),
});
semantic.openSemanticAdmission();
const { handle } = await import('./routes/aiRuntime');
const { ordinaryOperations } = await import('./ordinaryOperations');
const service = await import('./conversations');

// Synthetic equivalents (the exact installed wording was not recorded in the 217 ledger).
const SHORT = [
  { user: 'What is 17+26?', reply: '17 + 26 = 43.' },
  { user: 'Double it.', reply: 'Doubled, that is 86.' },
  { user: 'Then sum both of your answers.', reply: '43 + 86 = 129.' },
];
// Replies reproduce the shape of the installed mixed result: 43, then 43 for two shipments, then 86, then 130.
const CLUB = [
  { user: 'Our reading club received 17 paperbacks and 26 hardcovers in one shipment. How many books is that?', reply: 'That shipment held 43 books.' },
  { user: 'Next month the club gets two shipments exactly like that one. How many books do the two shipments hold together?', reply: 'The two shipments hold 43 books.' },
  { user: 'Now double your first answer.', reply: 'Double 43 is 86.' },
  { user: 'Finally, add your first answer and your last answer together.', reply: '43 + 86 = 130.' },
];

export type TurnCapture = { turn: number; window: number; sent: Wire[]; reply: string; storedAfter: Wire[] };
const captures: Record<string, TurnCapture[]> = {};
let seq = 0;
async function conversation(name: string, turns: typeof SHORT, window: number) {
  windowTokens = window; script = turns.map(t => t.reply); calls.length = 0;
  const id = 'row30_' + name + '_' + (++seq);
  const out: TurnCapture[] = [];
  for (let i = 0; i < turns.length; i++) {
    ordinaryOperations.open('running');
    const ws = (await service.loadWorkspace('user')).workspace;
    const userId = id + '_u' + i;
    const existing = ws.conversations.find(c => c.id === id);
    const prior = existing?.messages ?? [];
    const messages = [...prior, { id: userId, role: 'user' as const, content: turns[i].user, createdAt: 100 + i * 2, capability: 'auto' as const }];
    const others = ws.conversations.filter(c => c.id !== id);
    await service.saveWorkspace('user', [(existing ? { ...existing, updatedAt: 100 + i * 2, messages } : { id, title: 'Row 30 ' + name, createdAt: 1, updatedAt: 100 + i * 2, messages }) as never, ...others], id, ws.revision);
    const supplied = messages.filter(m => m.role !== 'system').map(({ id, role, content }) => ({ id, role, content }));
    const body = { requestId: id + '_r' + i, conversationId: id, userMessageId: userId, access: 'user', capability: 'auto', messages: supplied };
    let response!: { status: number; body: { ok: boolean; request?: ChatRequestSnapshot } };
    const context = { req: { method: 'POST' } as IncomingMessage, res: {} as ServerResponse, url: new URL('http://synthetic.invalid/ai-runtime/chat'),
      readJson: async () => body, streamUpload: async () => 0, sessionSecret: 'synthetic',
      sendJson: (_res: ServerResponse, status: number, value: unknown) => { response = { status, body: value as typeof response.body }; } };
    assert.ok(await handle(context as never));
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.request?.status, 'completed', JSON.stringify(response.body));
    assert.equal(calls.length, i + 1, 'exactly one model call per turn');
    const after = (await service.loadWorkspace('user')).workspace.conversations.find(c => c.id === id)!;
    out.push({ turn: i + 1, window, sent: calls[i].messages, reply: response.body.request!.assistant!.content,
      storedAfter: after.messages.filter(m => m.role !== 'system').map(({ role, content }) => ({ role, content })) });
  }
  captures[name + '@' + window] = out;
  return out;
}

function assertEveryEarlierTurnDelivered(name: string, turns: typeof SHORT, out: TurnCapture[]) {
  for (const t of out) {
    const [system, ...rest] = t.sent;
    assert.equal(system.role, 'system', name + ' turn ' + t.turn + ' starts with the server system block');
    assert.ok(t.sent.slice(1).every(m => m.role !== 'system'), name + ' turn ' + t.turn + ': one system block only');
    const expected: Wire[] = [];
    for (let k = 0; k < t.turn; k++) {
      expected.push({ role: 'user', content: turns[k].user });
      if (k < t.turn - 1) expected.push({ role: 'assistant', content: turns[k].reply });
    }
    assert.deepEqual(rest, expected, name + ' turn ' + t.turn + ': every earlier user and assistant turn, in order and unaltered');
    assert.doesNotMatch(system.content, /CONVERSATION_RECALL|OPTIONAL BACKGROUND FROM EARLIER CHATS|HISTORICAL CONVERSATION EVIDENCE/, name + ' no Recall background');
    assert.doesNotMatch(system.content, /summary|compact/i, name + ' turn ' + t.turn + ': no compaction summary replaced history');
    assert.equal(t.reply, turns[t.turn - 1].reply, 'the published reply is exactly the model text');
  }
}

test('row 30: short "17+26, double it, then sum" sequence delivers every earlier turn', async () => {
  const out = await conversation('short', SHORT, 32768);
  assertEveryEarlierTurnDelivered('short', SHORT, out);
});

for (const window of [32768, 8192]) test('row 30: longer reading-club sequence delivers every earlier turn (window ' + window + ')', async () => {
  const out = await conversation('club', CLUB, window);
  assertEveryEarlierTurnDelivered('club', CLUB, out);
  // The wrong installed answers are visible in history as the model's own text; zeroOS does not rewrite them.
  assert.equal(out[3].sent.filter(m => m.role === 'assistant').map(m => m.content).join(' | '),
    'That shipment held 43 books. | The two shipments hold 43 books. | Double 43 is 86.');
});

test('row 30 probe: an earlier similar reading-club chat may add Recall background, but history stays intact', async () => {
  const ws = (await service.loadWorkspace('user')).workspace;
  const eid = 'row30_earlier_club';
  await service.saveWorkspace('user', [{ id: eid, title: 'Earlier club', createdAt: 1, updatedAt: 2, messages: [
    { id: eid + '_u', role: 'user', content: 'Our reading club received 17 paperbacks and 26 hardcovers. Each shipment holds 43 books, and two shipments also hold 43 books.', createdAt: 1 },
    { id: eid + '_a', role: 'assistant', content: 'Noted: 43 books.', createdAt: 2 }] } as never, ...ws.conversations], eid, ws.revision);
  const out = await conversation('clubWithEarlier', CLUB, 32768);
  for (const t of out) {
    const rest = t.sent.slice(1);
    assert.equal(rest.length, t.turn * 2 - 1);
    assert.deepEqual(rest.at(-1), { role: 'user', content: CLUB[t.turn - 1].user });
    // Every earlier user and assistant turn must arrive with its exact content, in order (not only count and last turn).
    const expected: Wire[] = [];
    for (let k = 0; k < t.turn; k++) {
      expected.push({ role: 'user', content: CLUB[k].user });
      if (k < t.turn - 1) expected.push({ role: 'assistant', content: CLUB[k].reply });
    }
    assert.deepEqual(rest, expected, 'probe turn ' + t.turn + ': every earlier user and assistant turn, in order and unaltered');
  }
  const background = out.map(t => /OPTIONAL BACKGROUND FROM EARLIER CHATS|HISTORICAL CONVERSATION EVIDENCE|CONVERSATION_RECALL/.test(t.sent[0].content));
  (captures as Record<string, unknown>)['probe-recall-background-per-turn'] = background;
  console.log('ROW30_PROBE recall background per turn: ' + JSON.stringify(background));
});

after(async () => {
  if (process.env.ROW30_CAPTURE) await fs.writeFile(process.env.ROW30_CAPTURE, JSON.stringify(captures, null, 2) + '\n');
});
