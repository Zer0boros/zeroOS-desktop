// se88 step2: harden the named-subject rule. Decoys never returned; valid shapes never refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
const { earlier, ask, summary, ids } = await import('./se88Harness.fixture');
const alder = await earlier([{ id: 'u', role: 'user', content: 'Project Alder budget is 400 euros.', createdAt: 1 }], 'Alder');
const alderney = await earlier([{ id: 'u', role: 'user', content: 'Project Alderney budget is 900 euros.', createdAt: 2 }], 'Alderney');
const osprey = await earlier([{ id: 'u', role: 'user', content: "The OSPREY's access code is 7731.", createdAt: 3 }], 'Birds one');
const heron = await earlier([{ id: 'u', role: 'user', content: "The Heron's access code is 1188.", createdAt: 4 }], 'Birds two');
const valid = (a: any, right: string, wrong: string, yes: RegExp, no: RegExp) => {
  assert.ok(!ids(a.recallSources).includes(wrong), 'DECOY ' + summary(a)); assert.ok(!ids(a.sources).includes(wrong), summary(a));
  assert.doesNotMatch(a.system, no, 'DECOY TEXT ' + summary(a));
  assert.ok(ids(a.recallSources).includes(right), 'REFUSED VALID ' + summary(a)); assert.match(a.system, yes, summary(a));
};
const noDecoy = (a: any, right: string, wrong: string, no: RegExp, t: any) => {
  t.diagnostic('observed ' + summary(a));
  assert.ok(!ids(a.recallSources).includes(wrong), 'DECOY ' + summary(a)); assert.doesNotMatch(a.system, no, 'DECOY TEXT ' + summary(a));
  if (a.recallSources.length) assert.ok(ids(a.recallSources).includes(right), summary(a));
};
test('step2 lowercase name returns Alder only', async () => valid(await ask('from previous chats, what is the project alder budget?'), alder, alderney, /400/, /900/));
test('step2 lowercase Alderney returns Alderney only', async () => valid(await ask('from previous chats, what is the project alderney budget?'), alderney, alder, /900/, /400/));
test('step2 lowercase osprey returns Osprey only', async () => valid(await ask('from previous chats, what is the osprey access code?'), osprey, heron, /7731/, /1188/));
test('step2 name right after the prefix never returns the decoy: "From previous chats, Alder budget?"', async t => noDecoy(await ask('From previous chats, Alder budget?'), alder, alderney, /900/, t));
test('step2 "Previous chats: what was Osprey\'s code?" never returns the decoy', async t => noDecoy(await ask("Previous chats: what was Osprey's code?"), osprey, heron, /1188/, t));
test('step2 very short "From previous chats, Osprey?" never returns the decoy', async t => noDecoy(await ask('From previous chats, Osprey?'), osprey, heron, /1188/, t));
test('step2 capitalized month not in the record does not refuse a valid recall', async () => valid(await ask('From previous chats, what was the Osprey access code I gave you in March?'), osprey, heron, /7731/, /1188/));
test('step2 acronym not in the record does not refuse a valid recall', async () => valid(await ask('From previous chats, what is the Osprey VPN access code?'), osprey, heron, /7731/, /1188/));
test('step2 sentence-start and I words do not become required', async () => valid(await ask('Based on previous chats, What did I say the Osprey access code is?'), osprey, heron, /7731/, /1188/));
test('step2 different case and possessive in the record still match', async () => valid(await ask("From previous chats, what is Osprey's access code?"), osprey, heron, /7731/, /1188/));
test('step2 opt-out still refuses with zero sources', async () => {
  const a = await ask("From previous chats, what is the Osprey access code? Don't use previous chats.");
  assert.deepEqual(a.recallSources, [], summary(a)); assert.doesNotMatch(a.system, /7731/, summary(a));
});
