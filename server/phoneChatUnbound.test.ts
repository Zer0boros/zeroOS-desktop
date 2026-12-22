/** RB3 phone-chat isolation (lane rb3-phone-isolation), scope item 3: an unbound phone chat refuses and never reaches
 *  config.ts's ~/.zeroos fallback (config.ts:16-17). HOME is a temp dir standing in for a real account: its ~/.zeroos
 *  names a "real" data root holding a sentinel knowledge source. Temp dirs only; synthetic data only. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const fakeHome = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'phone-unbound-')));
const previousHome = process.env.HOME;
process.env.HOME = fakeHome;
const fallbackDir = path.join(fakeHome, '.zeroos'), realRoot = path.join(fakeHome, 'RealLooking');
await fs.mkdir(fallbackDir, {mode: 0o700}); await fs.mkdir(realRoot);
await fs.writeFile(path.join(fallbackDir, 'config.json'), JSON.stringify({dataRoot: realRoot, layoutVersion: 1}), {mode: 0o600});
const knowledge = await import('./knowledge.js');
const config = await import('./config.js');
const sk = await import('./sharedKnowledge.js');
const {boundPhoneChat, touchedPaths, under, syntheticReply} = await import('./phoneChatIsolation.fixture.js');
const SENTINEL = 'quillfernsentinel';
// The "real" store, written the way the Mac writes it today (through config.ts's process-wide configuration).
const sentinelSource = await knowledge.importSource({name: 'Real Account Notes.txt', mediaType: 'text/plain', base64: Buffer.from(`The ${SENTINEL} code is private to the Mac account.`).toString('base64')});
const sentinelBytes = await fs.readFile(path.join(realRoot, 'knowledge', 'index.json'), 'utf8');
test.after(async () => { await knowledge.flushKnowledgeWrites(); process.env.HOME = previousHome; await fs.rm(fakeHome, {recursive: true, force: true}); });

const untouched = (paths: string[]) => [...under(paths, fallbackDir), ...under(paths, realRoot)];
const question = [{role: 'user', content: `What is the ${SENTINEL} code?`}];

test('control: the fallback is live in this process (config.ts resolves ~/.zeroos and the sentinel store answers)', async () => {
  assert.equal(config.configFilePath(), path.join(fallbackDir, 'config.json'));
  assert.equal((await knowledge.retrieve(`${SENTINEL} code`, 4, {})).sources[0]?.sourceId, sentinelSource.id);
});

test('item 3: unbound (no phone chat request at all) refuses chat and never touches ~/.zeroos or its data root', async () => {
  let modelRan = false;
  const {paths, error} = await touchedPaths(() => (sk.personalReplyWithKnowledge(question, new AbortController().signal, () => {}, async () => { modelRan = true; return syntheticReply('x'); })));
  assert.equal((error as {code?: string})?.code, 'PHONE_CHAT_UNBOUND'); assert.equal((error as Error).message, sk.PHONE_CHAT_UNBOUND);
  assert.equal(modelRan, false, 'the model never runs');
  assert.deepEqual(paths, [], 'refuses before any file access');
  assert.equal(await fs.readFile(path.join(realRoot, 'knowledge', 'index.json'), 'utf8'), sentinelBytes);
});

test('item 3: a phone chat account with no binding refuses the same way, for the Owner and for a person', async () => {
  const b = await boundPhoneChat(await fs.mkdtemp(path.join(os.tmpdir(), 'phone-unbound-b-')));
  try {
    for (const principal of ['studio', 'person_' + 'b'.repeat(32)]) {
      let modelRan = false;
      const {paths, error} = await touchedPaths(() => b.as(principal, () => sk.personalReplyWithKnowledge(question, new AbortController().signal, () => {}, async () => { modelRan = true; return syntheticReply('x'); }), {binding: null}));
      assert.equal((error as {code?: string})?.code, 'PHONE_CHAT_UNBOUND', principal); assert.equal(modelRan, false); assert.deepEqual(untouched(paths), []);
    }
  } finally { await fs.rm(b.base, {recursive: true, force: true}); }
});

test('item 3: a bound Owner phone chat in a process whose config.ts fell back to ~/.zeroos reads only its bound root', async () => {
  const b = await boundPhoneChat(await fs.mkdtemp(path.join(os.tmpdir(), 'phone-unbound-c-')));
  try {
    let seen = '';
    const {paths, result, error} = await touchedPaths(() => b.owner(() => sk.personalReplyWithKnowledge(question, new AbortController().signal, () => {}, async m => { seen = m.at(-1)!.content; return syntheticReply('fine'); })));
    assert.equal(error, undefined); assert.equal(result!.sharedKnowledge, undefined, 'the bound root has no knowledge, so none is used');
    assert.equal(seen, question[0].content, 'the sentinel never reaches the model');
    assert.deepEqual(untouched(paths), [], '~/.zeroos and the real-looking root are never touched');
    assert.ok(paths.includes(path.join(b.configurationDirectory, 'config.json')), 'the bound configuration is the one read');
  } finally { await fs.rm(b.base, {recursive: true, force: true}); }
});
