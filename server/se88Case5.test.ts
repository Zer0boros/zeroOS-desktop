import assert from 'node:assert/strict';
import { test } from 'node:test';
const { earlier, ask, summary, ids } = await import('./se88Harness.fixture');
const alder = await earlier([{ id: 'u', role: 'user', content: 'Project Alder budget is 400 euros.', createdAt: 1 }], 'Project Alder');
const alderney = await earlier([{ id: 'u', role: 'user', content: 'Project Alderney budget is 900 euros.', createdAt: 2 }], 'Project Alderney');
const plan = await earlier([{ id: 'u', role: 'user', content: 'Launch day is Tuesday.', createdAt: 3 }], 'Kestrel plan');
const plans = await earlier([{ id: 'u', role: 'user', content: 'Launch day is Friday.', createdAt: 4 }], 'Kestrel plans');
const cases: Array<[string, string, string, RegExp, RegExp]> = [
  ['From previous chats, what is the Project Alder budget?', alder, alderney, /400/, /900/],
  ['From previous chats, what is the Project Alderney budget?', alderney, alder, /900/, /400/],
  ['From previous chats, in the chat called "Kestrel plan", what launch day did I set?', plan, plans, /Tuesday/, /Friday/],
  ['From previous chats, in the chat called "Kestrel plans", what launch day did I set?', plans, plan, /Friday/, /Tuesday/],
];
for (const [q, right, wrong, yes, no] of cases) {
  test('se88 case5: near-match name never returns the wrong note: ' + q, async () => {
    const a = await ask(q);
    assert.ok(!ids(a.recallSources).includes(wrong), 'WRONG NOTE ' + summary(a)); assert.ok(!ids(a.sources).includes(wrong), summary(a));
    assert.doesNotMatch(a.system, no, summary(a));
    assert.ok(ids(a.recallSources).includes(right), 'right note missing ' + summary(a)); assert.match(a.system, yes, summary(a));
  });
}
