// fix-b69188 item 6: a long Mac Chat paid one worker count round trip per recent message on every reply
// (selectRecentMessages, server/context.ts): 244 sequential counts for a 400-message chat on the box. The opt-in
// single-message count cache keeps the counter's own exact answers, so assembly is identical, and the next reply in the
// same chat only counts what is new plus the whole-context checks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assembleActiveContext } from './context.ts';
import { SingleMessageCountCache } from './contextCountCache.ts';

const chat = (n: number) => Array.from({ length: n }, (_, j) => ({ id: `m${j}`, role: (j % 2 ? 'assistant' : 'user') as 'assistant' | 'user', content: `message ${j} ` + 'word '.repeat(40 + (j % 7)) }));
function counter() { const calls: number[] = []; return { calls, count: async (items: Array<{ content: string }>) => { calls.push(items.length); return items.reduce((n, i) => n + Math.ceil(i.content.length / 4), 0); } }; }
const runtime = { model: 'synthetic', contextWindowTokens: 32768 };
const assemble = (messages: ReturnType<typeof chat>, count: ReturnType<typeof counter>['count'], cache?: SingleMessageCountCache, model = runtime) =>
  assembleActiveContext({ baseSystemContext: 'sys', messages, mode: 'chat', maxTokens: 2700, runtime: model, countTokens: count, ...(cache ? { singleMessageCountCache: cache } : {}) });

test('the cache keeps assembly identical and removes the repeated per-message round trips', async () => {
  const messages = chat(400), cache = new SingleMessageCountCache();
  const plain = counter(), first = counter(), second = counter();
  const reference = await assemble(messages, plain.count);
  const a = await assemble(messages, first.count, cache);
  const grown = [...messages, { id: 'm400', role: 'user' as const, content: 'new question' }, { id: 'm401', role: 'assistant' as const, content: 'new answer' }];
  const referenceGrown = await assemble(grown, counter().count);
  const b = await assemble(grown, second.count, cache);
  assert.ok(plain.calls.filter(n => n === 1).length > 100, 'without the cache every recent message is its own round trip');
  assert.deepEqual(a.messages, reference.messages); assert.deepEqual({ ...a.summary, createdAt: 0 }, { ...reference.summary, createdAt: 0 });
  assert.deepEqual({ ...a.metrics, contextBuildMs: 0 }, { ...reference.metrics, contextBuildMs: 0 });
  assert.deepEqual(first.calls, plain.calls, 'the first reply counts exactly as before');
  assert.deepEqual(b.messages, referenceGrown.messages);
  assert.ok(second.calls.filter(n => n === 1).length <= 2, `next reply counts only new messages: ${second.calls.filter(n => n === 1).length}`);
  assert.ok(second.calls.filter(n => n > 1).length >= 2, 'whole-context counts stay fresh');
});

test('a different model, window or mode is counted again; the cache is bounded; without it nothing changes', async () => {
  const messages = chat(400), cache = new SingleMessageCountCache();
  await assemble(messages, counter().count, cache);
  const other = counter();
  await assemble(messages, other.count, cache, { model: 'other-model', contextWindowTokens: 32768 });
  assert.ok(other.calls.filter(n => n === 1).length > 100);
  const window = counter();
  await assemble(messages, window.count, cache, { model: 'synthetic', contextWindowTokens: 30000 });
  assert.ok(window.calls.filter(n => n === 1).length > 100);
  const small = new SingleMessageCountCache(10);
  await assemble(messages, counter().count, small);
  assert.equal(small.size, 10);
  const short = counter();
  await assemble(chat(10), short.count, cache);
  assert.deepEqual(short.calls, [11], 'a chat under the compaction line is one count, as before');
});

test('BA S-1: two callers with the same text never share a count entry; each caller still reuses its own', async () => {
  const shared = new SingleMessageCountCache(), messages = chat(400);
  const alice = shared.forCaller(JSON.stringify(['user', 'conv-a'])), bob = shared.forCaller(JSON.stringify(['admin', 'conv-a']));
  const otherChat = shared.forCaller(JSON.stringify(['user', 'conv-b']));
  const a1 = counter(), b1 = counter(), c1 = counter(), a2 = counter(), plain = counter();
  await assemble(messages, plain.count);
  await assemble(messages, a1.count, alice);
  const sizeAfterAlice = shared.size;
  await assemble(messages, b1.count, bob);
  await assemble(messages, c1.count, otherChat);
  assert.deepEqual(b1.calls, plain.calls, 'another access level counts everything itself (no shared hits)');
  assert.deepEqual(c1.calls, plain.calls, 'another conversation counts everything itself');
  assert.equal(shared.size, sizeAfterAlice * 3, 'separate entries per caller in one bounded store');
  const m = messages[0], r = { model: 'synthetic', contextWindowTokens: 32768 };
  assert.notEqual(alice.key(r, 'chat', m), bob.key(r, 'chat', m)); assert.notEqual(alice.key(r, 'chat', m), shared.key(r, 'chat', m));
  await assemble(messages, a2.count, alice);
  assert.ok(a2.calls.filter(n => n === 1).length === 0, 'the same caller still reuses its own counts');
  const src = await (await import('node:fs/promises')).readFile(new URL('./routes/aiRuntime.ts', import.meta.url), 'utf8');
  assert.match(src, /singleMessageCountCache: chatSingleMessageCounts\.forCaller\(JSON\.stringify\(\[access, typeof body\.conversationId === "string" \? body\.conversationId : null\]\)\)/);
});
