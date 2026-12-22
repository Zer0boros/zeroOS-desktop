// se80: self-contained prompts must get no Recall block, 0 sources and 0 recallSources, even when earlier chats share words, numbers or names.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
const { earlier, ask, summary, ids, RECALL_BLOCK, service, handle, ordinaryOperations, providerCalls } = await import('./se88Harness.fixture');
const FENCE = String.fromCharCode(96).repeat(3);
await earlier([{ id: 'u', role: 'user', content: '17 times 3 came up in the math quiz: the answer was 51.', createdAt: 1 }], 'Math quiz');
await earlier([{ id: 'u', role: 'user', content: 'The Osprey project kickoff is on Monday. Osprey uses the blue logo.', createdAt: 2 }], 'Osprey kickoff');
await earlier([{ id: 'u', role: 'user', content: 'Hello! Good morning team.', createdAt: 3 }], 'Greeting');
await earlier([{ id: 'u', role: 'user', content: 'For the sky question I said it is blue because of Rayleigh scattering.', createdAt: 4 }], 'Sky');
await earlier([{ id: 'u', role: 'user', content: 'The Python snippet sorts a list: numbers.sort().', createdAt: 5 }], 'Python sort');
const alder = await earlier([{ id: 'u', role: 'user', content: 'Project Alder budget is 400 euros.', createdAt: 6 }], 'Alder');
const milk = await earlier([{ id: 'u', role: 'user', content: 'I prefer oat milk in my coffee.', createdAt: 8 }], 'Coffee');

const clean = (a: any, label: string) => {
  assert.equal(a.status, 200, label + ' ' + summary(a));
  assert.deepEqual(a.recallSources, [], 'RECALL SOURCES ' + label + ' ' + summary(a));
  assert.deepEqual(a.sources, [], 'SOURCES ' + label + ' ' + summary(a));
  assert.doesNotMatch(a.system, RECALL_BLOCK, 'RECALL BLOCK ' + label + ' ' + summary(a));
  assert.doesNotMatch(a.system, /400 euros|came up in the math quiz|kickoff is on Monday|Rayleigh|numbers\.sort/, 'EARLIER TEXT ' + label + ' ' + summary(a));
};
const groups: Record<string, string[]> = {
  'arithmetic with an earlier chat mentioning 51': ['What is 17 times 3?'],
  'rewrite/translate/summarize of pasted text naming an earlier chat subject': [
    'Translate to French: The Osprey project kickoff went well.',
    'Rewrite this sentence politely: The Osprey project kickoff is delayed.',
    'Summarize in five words: The Osprey project kickoff is on Monday and everyone is ready.',
  ],
  greeting: ['Hello!', 'Good morning'],
  'general-knowledge question': ['Why is the sky blue?', 'What is the capital of France?'],
  'code in the message': ['What does this do?\n' + FENCE + 'python\nnumbers = [3, 17]\nnumbers.sort()\nprint(numbers)\n' + FENCE],
  'self-contained question naming an earlier subject with all facts supplied': ["Given Alder's budget is 40, what is double it?"],
};
for (const [name, prompts] of Object.entries(groups)) {
  test('se80 self-contained: ' + name, async () => { for (const q of prompts) clean(await ask(q), JSON.stringify(q)); });
}

let seq = 0;
async function send(conversationId: string | undefined, content: string) {
  ordinaryOperations.open('running'); providerCalls.length = 0;
  const remote = (await service.loadWorkspace('user')).workspace;
  let id = conversationId; const messages: any[] = []; let stored: any;
  if (id) { stored = remote.conversations.find((x: any) => x.id === id); messages.push(...stored.messages.map((m: any) => ({ ...m }))); }
  else id = 'carry_' + (++seq);
  const user = { id: id + '_u' + (messages.length + 1), role: 'user', content, createdAt: 100 + messages.length }; messages.push(user);
  const existing = remote.conversations.filter((x: any) => x.id !== id);
  await service.saveWorkspace('user', [{ ...(stored ?? {}), id, title: 'Carry', createdAt: 1, updatedAt: 1, messages }, ...existing], id, remote.revision);
  const body = { requestId: 'carry_req_' + (++seq) + '_' + Date.now(), conversationId: id, userMessageId: user.id, access: 'user', capability: 'auto', messages };
  let response!: any;
  await (handle as any)({ req: { method: 'POST' } as IncomingMessage, res: {} as ServerResponse, url: new URL('http://synthetic.invalid/ai-runtime/chat'), readJson: async () => body,
    streamUpload: async () => 0, sessionSecret: 'synthetic', sendJson: (_r: unknown, status: number, value: unknown) => { response = { status, body: value }; } });
  const reply = response?.body?.request?.assistant;
  return { id: id!, status: response?.status, recallSources: reply?.recallSources ?? [], sources: reply?.sources ?? [], system: providerCalls[0]?.messages?.[0]?.content ?? '', carried: providerCalls[0]?.messages?.slice(1, -1).map((m: any) => m.content) ?? [] };
}
test('se80 self-contained prompt right after an explicit Recall turn in the same chat has no carry-over', async () => {
  const first = await send(undefined, 'From previous chats, what is the Project Alder budget?');
  assert.ok(ids(first.recallSources).includes(alder), 'precondition: explicit turn gets Alder ' + JSON.stringify(ids(first.recallSources)));
  const second = await send(first.id, 'What is 17 times 3?');
  assert.equal(second.status, 200);
  assert.deepEqual(second.recallSources, [], 'CARRY recallSources ' + JSON.stringify(ids(second.recallSources)));
  assert.deepEqual(second.sources, [], 'CARRY sources');
  assert.doesNotMatch(second.system, /HISTORICAL CONVERSATION EVIDENCE|OPTIONAL BACKGROUND/, 'CARRY block');
});
test('se80 control: explicit Recall question still gets its source', async () => {
  const a = await ask('From previous chats, what is the Project Alder budget?');
  assert.ok(ids(a.recallSources).includes(alder), summary(a)); assert.match(a.system, /400 euros/, summary(a));
});
test('se80 control (R23 by design, observed): personal question gets its matching background', async t => {
  const a = await ask('What milk do I prefer in coffee?');
  t.diagnostic('R23-observed ' + summary(a));
  assert.deepEqual(ids(a.recallSources), [milk], summary(a));
});
