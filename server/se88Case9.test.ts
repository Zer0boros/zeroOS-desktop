// se88 v3 MED + LOW (CR): lowercase miss with only an unrelated note; NFC both directions.
import assert from 'node:assert/strict';
import { test } from 'node:test';
const { earlier, ask, summary, ids } = await import('./se88Harness.fixture');
const u = (content: string) => [{ id: 'u', role: 'user' as const, content, createdAt: 1 }];
const heron = await earlier(u('The Heron vault phrase is LIMESTONE-31.'), 'Heron');
const composed = 'Caf\u00e9', decomposed = 'Cafe\u0301';
const cafeA = await earlier(u('The ' + composed + ' Lumen wifi password is 5521.'), 'Lumen');
const cafeB = await earlier(u('The ' + decomposed + ' Nimbus wifi password is 6632.'), 'Nimbus');
test('v3 MED lowercase "osprey vault phrase" with only a Heron note gives no source', async () => {
  const a = await ask('from previous chats, what is the osprey vault phrase?');
  assert.deepEqual(a.recallSources, [], 'UNRELATED NOTE ' + summary(a)); assert.doesNotMatch(a.system, /LIMESTONE/, summary(a));
});
test('v3 MED control: lowercase heron lookup still returns Heron', async () => {
  const a = await ask('from previous chats, what is the heron vault phrase?');
  assert.deepEqual(ids(a.recallSources), [heron], summary(a)); assert.match(a.system, /LIMESTONE-31/, summary(a));
});
test('v3 LOW decomposed question matches a composed record', async () => {
  const a = await ask('From previous chats, what is the ' + decomposed + ' Lumen wifi password?');
  assert.ok(ids(a.recallSources).includes(cafeA), 'NFC REFUSED ' + summary(a)); assert.match(a.system, /5521/, summary(a));
});
test('v3 LOW composed question matches a decomposed record', async () => {
  const a = await ask('From previous chats, what is the ' + composed + ' Nimbus wifi password?');
  assert.ok(ids(a.recallSources).includes(cafeB), 'NFC REFUSED ' + summary(a)); assert.match(a.system, /6632/, summary(a));
});
