// Code Reviewer N1 (REVIEW-SERVER-FIX-1120-434B331): the phone's Recall reserve and drop fallback
// (phoneWindowedPersonalText, server-fix-1120 18d42cd). Recall is a separate leading system block whose tokens come out
// of the same 16k window; when the newest turn cannot fit with it, Recall is dropped first, then Knowledge, then refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { conservativeTokenCount, phoneWindowedPersonalText, windowPhonePrompt, PHONE_HISTORY_BUDGET_TOKENS, PhoneHistoryTooLarge } from './phonePromptWindow.js';

type Msg = { id: string; role: 'user' | 'assistant'; content: string };
type Sent = { role: string; content: string };
const chat = (n: number, size: number, last: string): Msg[] => [...Array.from({ length: n }, (_, i) => ({ id: 'm' + i, role: (i % 2 ? 'assistant' : 'user') as Msg['role'], content: `turn ${i} ` + 'x'.repeat(size) })), { id: 'question', role: 'user', content: last }];
const recallBlock = (chars: number) => (turns: Sent[]) => [{ role: 'system', content: 'RECALL-FACT ' + 'r'.repeat(chars) }, ...turns];
async function send(full: Msg[], withRecall: (turns: Sent[]) => Sent[], knowledge?: string) {
  let sent: Sent[] = [];
  const w = phoneWindowedPersonalText<Sent, null>(full, withRecall, async m => { sent = m; return null; });
  const turns = w.messages.map(m => ({ ...m }));
  if (knowledge !== undefined) turns[turns.length - 1] = { ...turns.at(-1)!, content: knowledge };
  await w.personalText(turns);
  return sent;
}

test('Recall that fits leads as one system block and its tokens are reserved from the history window', async () => {
  const full = chat(120, 400, 'NEWEST'), recall = 3000;
  const sent = await send(full, recallBlock(recall));
  assert.equal(sent[0].role, 'system'); assert.match(sent[0].content, /^RECALL-FACT/);
  assert.equal(sent.filter(m => m.role === 'system').length, 1); assert.equal(sent.at(-1)!.content, 'NEWEST');
  const reserved = windowPhonePrompt(full, ['NEWEST'], conservativeTokenCount(sent[0].content)).messages;
  const unreserved = windowPhonePrompt(full, ['NEWEST']).messages;
  assert.deepEqual(sent.slice(1), reserved, 'the turns are the window built with the reserve');
  assert.ok(reserved.length < unreserved.length, 'the reserve trims history (it is not on top of the 16k budget)');
});

test('Recall too large for the window with the newest turn is dropped first; the turn is sent whole and raw', async () => {
  const big = 'Q '.repeat(20000), full = chat(2, 5, big);
  const sent = await send(full, recallBlock(30000));
  assert.ok(sent.every(m => m.role !== 'system' && !m.content.includes('RECALL-FACT')), 'Recall dropped');
  assert.equal(sent.at(-1)!.content, big);
});

test('then Knowledge is dropped (bare turn), and a bare turn over the window is refused', async () => {
  const big = 'Q '.repeat(20000), full = chat(2, 5, big);
  const sent = await send(full, recallBlock(30000), 'K'.repeat(60000) + big);
  assert.equal(sent.at(-1)!.content, big, 'Knowledge dropped after Recall');
  assert.throws(() => phoneWindowedPersonalText(chat(2, 5, 'Q'.repeat(60000)), recallBlock(10), async () => null), PhoneHistoryTooLarge);
});

test('no Recall: the plain window, no system block; nonsense reserves are refused', async () => {
  const full = chat(6, 50, 'NEWEST');
  const sent = await send(full, turns => turns);
  assert.ok(sent.every(m => m.role !== 'system')); assert.deepEqual(sent, windowPhonePrompt(full, ['NEWEST']).messages);
  for (const bad of [-1, 1.5, PHONE_HISTORY_BUDGET_TOKENS, Number.NaN]) assert.throws(() => windowPhonePrompt(full, ['NEWEST'], bad), PhoneHistoryTooLarge);
});
