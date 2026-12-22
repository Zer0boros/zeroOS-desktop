/** RB3 phone-chat isolation (lane rb3-phone-isolation), scope items 1, 2 and 6. Temp dirs only; synthetic data only.
 *  HOME points at a temp dir whose ~/.zeroos is the bound configuration directory, so Mac-side imports land in the bound root. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const isolatedHome = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'phone-iso-')));
const previousHome = process.env.HOME;
process.env.HOME = isolatedHome;
const knowledge = await import('./knowledge.js');
const config = await import('./config.js');
const sk = await import('./sharedKnowledge.js');
const {RequiredRootBinding} = await import('./identitySelection.js');
const {boundPhoneChat, touchedPaths, under, syntheticReply, SYNTHETIC_PERSON} = await import('./phoneChatIsolation.fixture.js');
const bound = await boundPhoneChat(isolatedHome);
test.after(async () => { await knowledge.flushKnowledgeWrites(); process.env.HOME = previousHome; await fs.rm(isolatedHome, {recursive: true, force: true}); });

const MARK = 'zorblaxquince';
const NAME = 'Synthetic Bound Notes.txt';
const importDoc = () => knowledge.importSource({name: NAME, mediaType: 'text/plain', base64: Buffer.from(`The ${MARK} total for the synthetic plan is 7 tokens.`).toString('base64')});
const ask = (as: (run: () => Promise<unknown>) => Promise<unknown>, question = `What is the ${MARK} total?`) => {
  let seen: {role: string; content: string}[] | undefined;
  const done = as(() => sk.personalReplyWithKnowledge([{role: 'user', content: question}], new AbortController().signal, () => {}, async m => { seen = structuredClone(m); return syntheticReply('fine'); }));
  return {done: done as Promise<Awaited<ReturnType<typeof sk.personalReplyWithKnowledge>>>, seen: () => seen};
};

test('fixture control: the fs spy sees config.ts reading its configuration file', async () => {
  const {paths} = await touchedPaths(() => config.readConfig());
  assert.ok(paths.includes(config.configFilePath()), 'spy must observe node:fs/promises reads made by config.ts');
  assert.equal(config.configFilePath(), path.join(bound.configurationDirectory, 'config.json'), 'this file binds HOME/.zeroos');
});

test('item 1: the Owner phone reply reads knowledge only under the bound root and the bound configuration file', async () => {
  const src = await importDoc();
  try {
    const q = ask(bound.owner);
    const {paths, result, error} = await touchedPaths(() => q.done);
    assert.equal(error, undefined); assert.equal(result!.sharedKnowledge, true);
    assert.match(q.seen()!.at(-1)!.content, new RegExp(MARK), 'bound knowledge reaches the model');
    const allowed = (p: string) => p === bound.root || p.startsWith(bound.root + path.sep) || p === path.join(bound.configurationDirectory, 'config.json');
    assert.deepEqual(paths.filter(p => !allowed(p)), [], 'no read outside the bound root and bound config');
    assert.ok(under(paths, path.join(bound.root, 'knowledge')).length > 0, 'knowledge was read from the bound root');
  } finally { await knowledge.removeSource(src.id); }
});

test('item 1: knowledge.retrieve with a bound root reads that root only, never config.ts', async () => {
  const other = await boundPhoneChat(await fs.mkdtemp(path.join(isolatedHome, 'other-')));
  const src = await importDoc();
  try {
    // Copy the bound store into another root: an explicit root must be honoured (not replaced by the configured root).
    await fs.cp(path.join(bound.root, 'knowledge'), path.join(other.root, 'knowledge'), {recursive: true});
    await fs.rm(path.join(bound.root, 'knowledge', 'index.json'));
    const fromConfigured = await knowledge.retrieve(`${MARK} total`, 4, {});
    assert.equal(fromConfigured.sources.length, 0, 'the configured root no longer has the source');
    const {paths, result} = await touchedPaths(() => knowledge.retrieve(`${MARK} total`, 4, {}, {root: other.root}));
    assert.equal(result!.sources.length, 1, 'the explicit bound root is the one read');
    assert.deepEqual(paths.filter(p => !(p === other.root || p.startsWith(other.root + path.sep))), [], 'nothing outside the explicit root, config.ts included');
    for (const bad of ['', 'relative/root', other.root + '/', other.root + '/../x']) await assert.rejects(knowledge.retrieve('q', 4, {}, {root: bad}), /invalid|canonical/i, `bad bound root ${JSON.stringify(bad)}`);
  } finally { await knowledge.removeSource(src.id).catch(() => {}); }
});

test('item 2: root must equal the binding; every mismatch refuses before the model runs', async () => {
  const src = await importDoc();
  try {
    const otherRoot = path.join(isolatedHome, 'elsewhere'); await fs.mkdir(otherRoot, {recursive: true});
    const s = bound.binding.selection;
    const cases: Array<[string, (run: () => Promise<unknown>) => Promise<unknown>]> = [
      ['scope root differs from the binding root', run => bound.as('studio', run, {root: otherRoot})],
      ['binding root differs from the bound configuration dataRoot', run => bound.as('studio', run, {binding: new RequiredRootBinding({...s, root: otherRoot}), root: otherRoot})],
      ['binding root identity changed', run => bound.as('studio', run, {binding: new RequiredRootBinding({...s, rootIdentity: [0, 0]})})],
      ['binding configuration directory has no configuration', run => bound.as('studio', run, {binding: new RequiredRootBinding({...s, configurationDirectory: otherRoot})})],
      ['retired binding', run => { const b = new RequiredRootBinding({...s}); b.retireConfiguration(); return bound.as('studio', run, {binding: b}); }],
    ];
    for (const [label, as] of cases) {
      const q = ask(as);
      await assert.rejects(q.done, (e: Error & {code?: string}) => e.code === 'PHONE_CHAT_ROOT_CHANGED' && e.message === sk.PHONE_CHAT_ROOT_CHANGED, label);
      assert.equal(q.seen(), undefined, `${label}: the model never runs`);
    }
    assert.doesNotMatch(sk.PHONE_CHAT_ROOT_CHANGED + sk.PHONE_CHAT_UNBOUND, /\/|zeroos-|person_|studio/i, 'refusal text carries no paths, ids or account names');
  } finally { await knowledge.removeSource(src.id); }
});

test('item 2: a bound configuration that changes during the lookup refuses after it, before the model runs', async () => {
  const file = path.join(bound.configurationDirectory, 'config.json'), raw = await fs.readFile(file, 'utf8');
  const real = sk.sharedKnowledgeDeps.retrieve;
  sk.sharedKnowledgeDeps.retrieve = async () => { await fs.writeFile(file, JSON.stringify({dataRoot: path.join(isolatedHome, 'moved'), layoutVersion: 1})); return {sources: []}; };
  try {
    const q = ask(bound.owner);
    await assert.rejects(q.done, (e: Error & {code?: string}) => e.code === 'PHONE_CHAT_ROOT_CHANGED');
    assert.equal(q.seen(), undefined);
  } finally { sk.sharedKnowledgeDeps.retrieve = real; await fs.writeFile(file, raw); }
});

test('item 6: every registered phone person gets shared knowledge from the bound root, like the Owner', async () => {
  const src = await importDoc();
  try {
    let calls = 0; const real = sk.sharedKnowledgeDeps.retrieve; const roots: string[] = [];
    sk.sharedKnowledgeDeps.retrieve = async (...a) => { calls++; roots.push(a[3].root); return real(...a); };
    try {
      for (const principal of [SYNTHETIC_PERSON, 'person_' + 'f'.repeat(32)]) {
        const q = ask(run => bound.as(principal, run)), out = await q.done;
        assert.equal(out.sharedKnowledge, true, `shared knowledge for ${principal}`);
        assert.match(q.seen()!.at(-1)!.content, new RegExp(MARK), 'bound knowledge reaches the model for a person');
      }
      const owner = ask(bound.owner), mine = await owner.done;
      assert.equal(mine.sharedKnowledge, true);
      assert.equal(calls, 3); assert.deepEqual([...new Set(roots)], [bound.root], 'every lookup resolves through the bound root only');
    } finally { sk.sharedKnowledgeDeps.retrieve = real; }
  } finally { await knowledge.removeSource(src.id); }
});

test('item 6b: a person\'s shared knowledge is knowledge sources only: never admin conversations, Projects or Memory, and bound-root only', async () => {
  const ADMIN = 'qwyxadminsecret';
  const planted = ['conversations/admin.json', 'projects/admin-project.json', 'memory/memory.json', 'recall/index.json']
    .map(rel => path.join(bound.root, rel));
  for (const f of planted) { await fs.mkdir(path.dirname(f), {recursive: true}); await fs.writeFile(f, JSON.stringify({text: `The ${MARK} total is ${ADMIN}.`})); }
  const src = await importDoc();
  try {
    const q = ask(bound.person);
    const {paths, result, error} = await touchedPaths(() => q.done);
    assert.equal(error, undefined); assert.equal(result!.sharedKnowledge, true);
    const sent = JSON.stringify(q.seen());
    assert.match(sent, /7 tokens/, 'the knowledge source excerpt is used');
    assert.doesNotMatch(sent + JSON.stringify(result), new RegExp(ADMIN), 'no admin conversation, Project, Memory or Recall content');
    for (const f of planted) assert.equal(paths.includes(f), false, `never reads ${path.relative(bound.root, f)}`);
    for (const dir of ['conversations', 'projects', 'memory', 'recall']) assert.deepEqual(under(paths, path.join(bound.root, dir)), [], `never opens the ${dir} folder`);
    assert.ok(under(paths, path.join(bound.root, 'knowledge')).length > 0, 'control: the knowledge folder of the bound root is what was read');
    const allowed = (p: string) => p === bound.root || p.startsWith(bound.root + path.sep) || p === path.join(bound.configurationDirectory, 'config.json');
    assert.deepEqual(paths.filter(p => !allowed(p)), [], 'no read outside the bound root and bound config');
  } finally { await knowledge.removeSource(src.id); for (const f of planted) await fs.rm(path.dirname(f), {recursive: true, force: true}); }
});
