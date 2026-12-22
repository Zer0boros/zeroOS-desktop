// se88 v4 (CR): the subject may appear only in the chat title. Route level, stubbed provider, isolated HOME per file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
const { earlier, ask, summary, ids } = await import('./se88Harness.fixture');
const u = (content: string) => [{ id: 'u', role: 'user' as const, content, createdAt: 1 }];
const osprey = await earlier(u('Access code is 7731.'), 'Osprey');
const kestrel = await earlier(u('Launch date is March 3.'), 'Kestrel plan');
const heron = await earlier(u('The Heron vault phrase is LIMESTONE-31.'), 'Heron');
test('v4 lowercase subject only in the chat title still returns the note', async () => {
  const a = await ask('from previous chats, what is the osprey access code?');
  assert.ok(ids(a.recallSources).includes(osprey), 'TITLE-ONLY REFUSED ' + summary(a)); assert.match(a.system, /7731/, summary(a));
});
test('v4 capitalized name only in the chat title still returns the note', async () => {
  const a = await ask('From previous chats, what is the Kestrel launch date?');
  assert.ok(ids(a.recallSources).includes(kestrel), 'TITLE-ONLY REFUSED ' + summary(a)); assert.match(a.system, /March 3/, summary(a));
});
test('v4 MED: lowercase osprey vault phrase does not return the Heron note', async () => {
  const a = await ask('from previous chats, what is the osprey vault phrase?');
  assert.ok(!ids(a.recallSources).includes(heron), 'HERON LEAKED ' + summary(a)); assert.doesNotMatch(a.system, /LIMESTONE/, summary(a));
});
