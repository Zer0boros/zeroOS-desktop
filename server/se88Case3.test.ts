import assert from 'node:assert/strict';
import { test } from 'node:test';
const { earlier, ask, summary, ids, RECALL_BLOCK } = await import('./se88Harness.fixture');
const juniper = await earlier([{ id: 'u', role: 'user', content: 'The Juniper locker code is 4417.', createdAt: 1 }, { id: 'a', role: 'assistant', content: 'Noted.', createdAt: 2 }], 'Juniper notes');
const milk = await earlier([{ id: 'u', role: 'user', content: 'I prefer oat milk in my coffee.', createdAt: 3 }], 'Coffee');
test('se88 case3: ordinary chat recalls nothing', async () => {
  for (const q of ['Hi there', 'Write a haiku about rain.', 'What is 7 times 6?', 'Give me three tips for sleeping better.', 'Translate good morning into French.']) {
    const a = await ask(q);
    assert.deepEqual(a.recallSources, [], q + ' ' + summary(a)); assert.deepEqual(a.sources, [], q + ' ' + summary(a)); assert.doesNotMatch(a.system, RECALL_BLOCK, q);
  }
});
test('se88 case3 (by design R23, observed only): a personal ordinary question may carry the matching user statement as background', async t => {
  const a = await ask('What milk do I prefer in coffee?');
  t.diagnostic('R23-observed ' + summary(a));
  assert.ok(ids(a.recallSources).every(id => id === milk), summary(a));
  assert.ok(!ids(a.recallSources).includes(juniper), summary(a));
});
