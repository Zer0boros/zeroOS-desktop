// se88 v3 HIGH (CR): superset decoy, isolated workspace (one pair per file), correct note first.
import assert from 'node:assert/strict';
import { test } from 'node:test';
const { earlier, ask, summary, ids } = await import('./se88Harness.fixture');
const u = (content: string) => [{ id: 'u', role: 'user' as const, content, createdAt: 1 }];
const right = () => earlier(u('Project Alder: 400 euros.'), 'Alder note');
const wrong = () => earlier(u('Project Alderney budget is 900 euros. Project Alder is a different project.'), 'Alderney note');
let r = '', w = '';
r = await right(); w = await wrong();
test('v3 HIGH superset decoy keeps the correct note (correct first): From previous chats, what is the Project Alder budget?', async () => {
  const a = await ask('From previous chats, what is the Project Alder budget?');
  assert.ok(ids(a.recallSources).includes(r), 'CORRECT NOTE DROPPED ' + summary(a));
  assert.notDeepEqual(ids(a.recallSources), [w], 'DECOY IS THE ONLY SOURCE ' + summary(a));
  assert.match(a.system, /400 euros/, summary(a));
});
