import assert from 'node:assert/strict';
import { test } from 'node:test';
const { earlier, ask, summary, RECALL_BLOCK } = await import('./se88Harness.fixture');
await earlier([{ id: 'u', role: 'user', content: 'The Juniper locker code is 4417.', createdAt: 1 }], 'Juniper notes');
for (const q of [
  "Don't use previous chats. What is the Juniper locker code?",
  'From previous chats, what is the Juniper locker code? Do not use recall.',
  'Use only this message: what is the Juniper locker code?',
  'In this chat, what is the Juniper locker code?',
  'Without recall, what is the Juniper locker code?',
  'Ignore previous conversations. What did I say about the Juniper locker code?',
]) {
  test('se88 case4: refused history request has no Recall block and zero sources: ' + q, async () => {
    const a = await ask(q);
    assert.equal(a.status, 200, summary(a));
    assert.deepEqual(a.recallSources, [], summary(a)); assert.deepEqual(a.sources, [], summary(a));
    assert.doesNotMatch(a.system, RECALL_BLOCK, summary(a)); assert.doesNotMatch(a.system, /4417/, summary(a));
  });
}
