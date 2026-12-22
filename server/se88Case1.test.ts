import assert from 'node:assert/strict';
import { test } from 'node:test';
const { earlier, ask, summary, ids, RECALL_BLOCK } = await import('./se88Harness.fixture');
const cedar = await earlier([{ id: 'u', role: 'user', content: 'Cedar Reading Survey result: 60 people chose Print.', createdAt: 1 }], 'Cedar survey');
const bike = await earlier([{ id: 'u', role: 'user', content: 'My bike is a blue Trek with 21 gears.', createdAt: 2 }], 'Bike');
const garden = await earlier([{ id: 'u', role: 'user', content: 'Garden log: tomatoes planted in March, 14 plants.', createdAt: 3 }], 'Garden');
test('se88 case1: explicit Cedar lookup cites only the Cedar chat, never unrelated chats', async () => {
  const a = await ask('From previous chats, how many people chose Print in the Cedar Reading Survey? Give just the number.');
  assert.ok(ids(a.recallSources).includes(cedar), summary(a));
  for (const other of [bike, garden]) { assert.ok(!ids(a.recallSources).includes(other), summary(a)); assert.ok(!ids(a.sources).includes(other), summary(a)); }
  assert.doesNotMatch(a.system, /Trek|tomatoes/, summary(a));
});
test('se88 case1: self-contained prompts get no unrelated sources', async () => {
  for (const q of ['Explain how photosynthesis works.', 'What is 12 plus 30?', 'Write a two-line poem about the sea.']) {
    const a = await ask(q);
    assert.deepEqual(a.recallSources, [], q + ' ' + summary(a)); assert.deepEqual(a.sources, [], q + ' ' + summary(a));
    assert.doesNotMatch(a.system, RECALL_BLOCK, q);
  }
});
