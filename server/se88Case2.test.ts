import assert from 'node:assert/strict';
import { test } from 'node:test';
const { earlier, ask, summary, ids } = await import('./se88Harness.fixture');
const juniper = await earlier([{ id: 'u', role: 'user', content: 'The Juniper locker code is 4417.', createdAt: 1 }], 'Juniper notes');
const maple = await earlier([{ id: 'u', role: 'user', content: 'The Maple shed code is 9902.', createdAt: 2 }], 'Maple notes');
for (const q of ['From previous chats, what is the Juniper locker code?', 'What did I say about the Juniper locker code?', 'In previous chats, what did I say the Juniper locker code is?']) {
  test('se88 case2: explicit recall returns the named item: ' + q, async () => {
    const a = await ask(q);
    assert.equal(a.status, 200, summary(a));
    assert.ok(ids(a.recallSources).includes(juniper), summary(a));
    assert.ok(!ids(a.recallSources).includes(maple), summary(a));
    assert.match(a.system, /4417/, summary(a)); assert.doesNotMatch(a.system, /9902/, summary(a));
  });
}
test('se88 case2: a named chat title returns that chat', async () => {
  const a = await ask('From previous chats, in the chat called "Juniper notes", what code did I give?');
  assert.ok(ids(a.recallSources).includes(juniper), summary(a)); assert.ok(!ids(a.recallSources).includes(maple), summary(a));
});
