/** live-typing-1: replies that use Knowledge excerpts get no live typing (and so keep no partial text), because source
 *  names are redacted only after generation. personalReplyWithKnowledge tells its caller `typing` = true only when no
 *  excerpt was added. Temp dirs only; synthetic data only (same isolated-HOME setup as phoneChatIsolation.test.ts). */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const isolatedHome = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'live-typing-k-')));
const previousHome = process.env.HOME;
process.env.HOME = isolatedHome;
const knowledge = await import('./knowledge.js');
const sk = await import('./sharedKnowledge.js');
const {boundPhoneChat, syntheticReply} = await import('./phoneChatIsolation.fixture.js');
const bound = await boundPhoneChat(isolatedHome);
test.after(async () => { await knowledge.flushKnowledgeWrites(); process.env.HOME = previousHome; await fs.rm(isolatedHome, {recursive: true, force: true}); });

const MARK = 'quindlewhorf';
const typingFor = async (question: string) => {
  const flags: (boolean | undefined)[] = [];
  const result = await bound.owner(() => sk.personalReplyWithKnowledge([{role: 'user', content: question}], new AbortController().signal, () => {},
    async (_m, _s, _c, typing) => { flags.push(typing); return syntheticReply('fine'); })) as Awaited<ReturnType<typeof sk.personalReplyWithKnowledge>>;
  return {flags, result};
};

test('no Knowledge excerpt: typing is allowed (the reply is published exactly as generated)', async () => {
  const {flags, result} = await typingFor('Hello there, nothing in the shared sources matches this.');
  assert.deepEqual(flags, [true]); assert.equal(result.sharedKnowledge, undefined);
});

test('Knowledge excerpts used: no typing (the final reply is redacted after generation)', async () => {
  const src = await knowledge.importSource({name: 'Synthetic Live Notes.txt', mediaType: 'text/plain', base64: Buffer.from(`The ${MARK} total is 7.`).toString('base64')});
  try {
    const {flags, result} = await typingFor(`What is the ${MARK} total?`);
    assert.equal(result.sharedKnowledge, true); assert.deepEqual(flags, [false]);
  } finally { await knowledge.removeSource(src.id); }
});

test('the installed and the dev provider connect the preview sink only when typing is true', async () => {
  const app = await fs.readFile(new URL('./applicationIdentity.ts', import.meta.url), 'utf8');
  const wired = app.match(/typing===true\?context\.publicPreview:undefined/g) ?? [];
  assert.equal(wired.length, 2, 'both phone reply providers');
  assert.equal(/context\.publicPreview(?!:undefined)/.test(app.replace(/typing===true\?context\.publicPreview:undefined/g, '')), false, 'no other use of the sink');
});
