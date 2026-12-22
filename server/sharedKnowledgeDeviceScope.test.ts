/** RB3 N4 (the lead's call): the device knowledge scope leaves out zeroOS's own THREAT-MODEL, INCIDENTS and the incident reports
 *  it admits (docs/incidents/**). The rule is exact on the stored record (sourceType, workspaceId, relativePath): an imported
 *  source with the same name, path or workspace is still shared, and README, CHANGELOG and INVARIANTS stay shared. The Mac's own
 *  retrieval (scope {}) is unchanged. Synthetic store in temp dirs only. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), 'n4-device-scope-'));
const previousHome = process.env.HOME;
process.env.HOME = isolatedHome;
const knowledge = await import('./knowledge.js');
// Namespace access (not destructuring of new names) so this file also loads on a head without N4 and fails there (revert proof).
const shared = await import('./sharedKnowledge.js');
const {personalReplyWithKnowledge, sharedKnowledgeDeps} = shared;
const DEVICE_KNOWLEDGE_SCOPE = (shared as {DEVICE_KNOWLEDGE_SCOPE?: import('./knowledge.js').KnowledgeRetrievalScope}).DEVICE_KNOWLEDGE_SCOPE;
const {incidentProjectKnowledgePaths} = await import('./knowledgeIncidentSources.js');
const bound = await (await import('./phoneChatIsolation.fixture.js')).boundPhoneChat(isolatedHome);
const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'n4-project-'));
test.after(async () => {
  await knowledge.flushKnowledgeWrites(); process.env.HOME = previousHome;
  await fs.rm(isolatedHome, {recursive: true, force: true}); await fs.rm(projectRoot, {recursive: true, force: true});
});

const COMMON = 'zorblax quillmark';
// Excluded project docs repeat the common terms so they would outrank everything if they were candidates (fills-before-ranking proof).
const heavy = (marker: string) => `${marker} ${marker}. ` + Array(12).fill(`The ${COMMON} ${COMMON} record.`).join(' ');
const light = (marker: string) => `${marker} ${marker}. The ${COMMON} note is here for shared knowledge tests.`;
const INDEX = ['# zeroOS Incident Register', '', `${heavy('incidentindexmark')}`, '', '## Ongoing', '', '| ID | Title | Status | Link |', '|---|---|---|---|',
  '| B-02 | t | open | [B-02](incidents/ongoing/B-02.md) |', '', '## Fixed', '', '| ID | Title | Status | Date | Link |', '|---|---|---|---|---|',
  '| A-01 | t | fixed | d | [A-01](incidents/fixed/A-01.md) |', ''].join('\n');
const PROJECT: Record<string, {marker: string; text: string; shared: boolean}> = {
  'README.md': {marker: 'readmemark', text: light('readmemark'), shared: true},
  'docs/security/INVARIANTS.md': {marker: 'invariantmark', text: light('invariantmark'), shared: true},
  'CHANGELOG.md': {marker: 'changelogmark', text: light('changelogmark'), shared: true},
  'docs/security/THREAT-MODEL-v0.1.md': {marker: 'threatmark', text: heavy('threatmark'), shared: false},
  'docs/INCIDENTS.md': {marker: 'incidentindexmark', text: INDEX, shared: false},
  'docs/incidents/ongoing/B-02.md': {marker: 'ongoingreportmark', text: heavy('ongoingreportmark'), shared: false},
  'docs/incidents/fixed/A-01.md': {marker: 'fixedreportmark', text: heavy('fixedreportmark'), shared: false},
};
// The user's own imports, forged on disk to collide with the excluded records on name, relativePath AND workspaceId.
const IMPORTS = [
  {name: 'THREAT-MODEL-v0.1.md', marker: 'importthreatmark', relativePath: 'docs/security/THREAT-MODEL-v0.1.md'},
  {name: 'INCIDENTS.md', marker: 'importincidentsmark', relativePath: 'docs/INCIDENTS.md'},
  {name: 'A-01.md', marker: 'importreportmark', relativePath: 'docs/incidents/fixed/A-01.md'},
];
const ids = new Map<string, string>(); // marker -> sourceId

async function store() {
  for (const [rel, doc] of Object.entries(PROJECT)) {
    const file = path.join(projectRoot, ...rel.split('/')); await fs.mkdir(path.dirname(file), {recursive: true}); await fs.writeFile(file, doc.text);
  }
  await knowledge.syncProjectKnowledge(projectRoot, ['README.md', 'docs/security/INVARIANTS.md', 'docs/security/THREAT-MODEL-v0.1.md', 'docs/INCIDENTS.md', 'CHANGELOG.md']);
  for (const i of IMPORTS) ids.set(i.marker, (await knowledge.importSource({name: i.name, mediaType: 'text/markdown', base64: Buffer.from(light(i.marker)).toString('base64')})).id);
  await knowledge.flushKnowledgeWrites();
  const file = path.join(bound.root, 'knowledge', 'index.json'), raw = JSON.parse(await fs.readFile(file, 'utf8'));
  for (const s of raw.sources) {
    const imp = IMPORTS.find(i => ids.get(i.marker) === s.id);
    if (imp) Object.assign(s, {name: imp.relativePath, relativePath: imp.relativePath, workspaceId: 'zeroos-project'});
    if (s.sourceType === 'project') ids.set(PROJECT[s.relativePath].marker, s.id);
    // A project record whose display name collides with an excluded path but whose relativePath is README.md stays shared.
    if (s.sourceType === 'project' && s.relativePath === 'README.md') s.name = 'docs/security/THREAT-MODEL-v0.1.md';
  }
  await fs.writeFile(file, JSON.stringify(raw, null, 2));
}
const ready = store();
const sharedMarkers = [...Object.values(PROJECT).filter(d => d.shared).map(d => d.marker), ...IMPORTS.map(i => i.marker)];
const excludedMarkers = Object.values(PROJECT).filter(d => !d.shared).map(d => d.marker);
const device = (q: string, limit = 6) => knowledge.retrieve(q, limit, DEVICE_KNOWLEDGE_SCOPE, {root: bound.root});
const constants = knowledge as unknown as {DEVICE_EXCLUDED_PROJECT_KNOWLEDGE_PATHS?: readonly string[]; DEVICE_EXCLUDED_PROJECT_KNOWLEDGE_DIRECTORIES?: readonly string[]};

test('N4: the device scope constants are exact (two paths, one incidents directory switch)', () => {
  assert.deepEqual([...constants.DEVICE_EXCLUDED_PROJECT_KNOWLEDGE_PATHS!], ['docs/security/THREAT-MODEL-v0.1.md', 'docs/INCIDENTS.md']);
  assert.deepEqual([...constants.DEVICE_EXCLUDED_PROJECT_KNOWLEDGE_DIRECTORIES!], ['docs/incidents']);
  assert.deepEqual(DEVICE_KNOWLEDGE_SCOPE, {excludeProjectPaths: constants.DEVICE_EXCLUDED_PROJECT_KNOWLEDGE_PATHS!, excludeProjectDirectories: constants.DEVICE_EXCLUDED_PROJECT_KNOWLEDGE_DIRECTORIES!});
  for (const p of ['README.md', 'CHANGELOG.md', 'docs/security/INVARIANTS.md']) assert.equal(constants.DEVICE_EXCLUDED_PROJECT_KNOWLEDGE_PATHS!.includes(p), false);
});

test('N4: the store holds all 7 project records (2 incident reports admitted by the index) and 3 imports', async () => {
  await ready;
  const all = (await knowledge.listSources()).sources;
  assert.equal(all.filter(s => s.sourceType === 'project').length, 7);
  assert.equal(all.filter(s => s.sourceType === 'imported').length, 3);
});

for (const [rel, doc] of Object.entries(PROJECT)) {
  test(`N4: device scope ${doc.shared ? 'shares' : 'leaves out'} the project record ${rel}; the Mac scope {} still returns it`, async () => {
    await ready;
    const q = `zorblax ${doc.marker}`;
    const onDevice = (await device(q)).sources.map(s => s.sourceId);
    assert.equal(onDevice.includes(ids.get(doc.marker)!), doc.shared);
    assert.ok((await knowledge.retrieve(q, 6, {}, {root: bound.root})).sources.some(s => s.sourceId === ids.get(doc.marker)), 'Mac retrieval unchanged');
    assert.ok((await knowledge.retrieve(q)).sources.some(s => s.sourceId === ids.get(doc.marker)), 'Mac retrieval (default scope) unchanged');
  });
}

for (const imp of IMPORTS) {
  test(`N4: a user import at ${imp.relativePath} (same name, path and workspace as an excluded record) is still shared on devices`, async () => {
    await ready;
    const got = (await device(`zorblax ${imp.marker}`)).sources;
    assert.ok(got.some(s => s.sourceId === ids.get(imp.marker)), `import ${imp.name} must stay shared`);
  });
}

test('N4: exclusion happens before ranking, so the 4 device slots fill from allowed sources only', async () => {
  await ready;
  const got = await device(COMMON, 4);
  assert.equal(got.sources.length, 4);
  const allowed = new Set(sharedMarkers.map(m => ids.get(m)));
  assert.ok(got.sources.every(s => allowed.has(s.sourceId)));
  const mac = await knowledge.retrieve(COMMON, 4, {}, {root: bound.root});
  assert.ok(mac.sources.some(s => !allowed.has(s.sourceId)), 'on the Mac the heavy excluded docs rank first');
});

test('N4: a non-owner person on a device gets README/CHANGELOG/INVARIANTS and imports, never the excluded docs', async () => {
  await ready;
  for (const marker of [...sharedMarkers, ...excludedMarkers]) {
    let seen = '';
    const out = await bound.person(() => personalReplyWithKnowledge([{role: 'user', content: `zorblax ${marker}?`}], new AbortController().signal, () => {},
      async (m) => { seen = m.at(-1)!.content; return {ok: true, text: 'fine', model: 'synthetic', runtime: 'mlx-lm', mode: 'chat', thinkingHidden: false, completionReason: 'eos'}; }));
    const shared = sharedMarkers.includes(marker);
    assert.equal(seen.includes(`${marker} ${marker}`), shared, `${marker}: ${shared ? 'shared' : 'excluded'}`);
    if (shared) assert.equal(out.sharedKnowledge, true);
    for (const ex of excludedMarkers) assert.equal(seen.includes(`${ex} ${ex}`), false, `excluded ${ex} never reaches a device`);
  }
});

test('N4 switch: without the incidents directory entry the incident reports are shared again (one-entry switch)', async () => {
  await ready;
  const pathsOnly = {excludeProjectPaths: constants.DEVICE_EXCLUDED_PROJECT_KNOWLEDGE_PATHS!};
  for (const m of ['ongoingreportmark', 'fixedreportmark']) {
    assert.ok((await knowledge.retrieve(`zorblax ${m}`, 6, pathsOnly, {root: bound.root})).sources.some(s => s.sourceId === ids.get(m)));
    assert.equal((await device(`zorblax ${m}`)).sources.some(s => s.sourceId === ids.get(m)), false);
  }
});

test('N4: every incident report docs/INCIDENTS.md links (docs/incidents/**) lies under the excluded docs/incidents directory', async () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const index = await fs.readFile(path.join(repo, 'docs/INCIDENTS.md'), 'utf8');
  const linked = [...new Set([...index.matchAll(/\]\((incidents\/[^)\s]+)\)/g)].map(m => `docs/${m[1]}`))];
  assert.ok(linked.length >= 100, `the index links the incident reports (${linked.length})`);
  for (const p of [...linked, ...incidentProjectKnowledgePaths(INDEX)]) {
    assert.ok(constants.DEVICE_EXCLUDED_PROJECT_KNOWLEDGE_DIRECTORIES!.some(d => p.startsWith(`${d}/`)), p);
  }
});

// BA O-1 root cause paths: knowledge.ts APPROVED_PROJECT_KNOWLEDGE_PATHS and the incident links admit the docs; retrieve takes
// project sources when no project is set; the device call used an empty scope. Each path below is covered on its own.
test('N4 (BA O-1): with no project set, the device scope still leaves out every excluded record', async () => {
  await ready;
  assert.equal(DEVICE_KNOWLEDGE_SCOPE?.projectId, undefined, 'the device scope sets no project');
  for (const m of excludedMarkers) assert.equal((await device(`zorblax ${m}`)).sources.some(s => s.sourceId === ids.get(m)), false, m);
});

test('N4 (BA O-1): with the zeroOS project set, the device exclusion still holds and the shared project docs remain', async () => {
  await ready;
  const scoped = {...DEVICE_KNOWLEDGE_SCOPE, projectId: 'zeroos-project'};
  for (const m of excludedMarkers) assert.equal((await knowledge.retrieve(`zorblax ${m}`, 6, scoped, {root: bound.root})).sources.some(s => s.sourceId === ids.get(m)), false, m);
  for (const m of ['readmemark', 'invariantmark', 'changelogmark']) assert.ok((await knowledge.retrieve(`zorblax ${m}`, 6, scoped, {root: bound.root})).sources.some(s => s.sourceId === ids.get(m)), m);
});

test('N4 (BA O-1): the device reply never calls retrieve with an empty scope; it passes the exact device scope', async () => {
  await ready;
  const scopes: unknown[] = []; const real = sharedKnowledgeDeps.retrieve;
  sharedKnowledgeDeps.retrieve = async (q, l, s, b) => { scopes.push(s); return real(q, l, s, b); };
  try {
    await bound.person(() => personalReplyWithKnowledge([{role: 'user', content: 'zorblax threatmark?'}], new AbortController().signal, () => {},
      async () => ({ok: true, text: 'fine', model: 'synthetic', runtime: 'mlx-lm', mode: 'chat', thinkingHidden: false, completionReason: 'eos'})));
  } finally { sharedKnowledgeDeps.retrieve = real; }
  assert.equal(scopes.length, 1);
  assert.notDeepEqual(scopes[0], {}, 'never the empty scope');
  assert.deepEqual(scopes[0], {excludeProjectPaths: ['docs/security/THREAT-MODEL-v0.1.md', 'docs/INCIDENTS.md'], excludeProjectDirectories: ['docs/incidents']});
});

test('N4 (BA O-1): a direct retrieve with an empty scope is the Mac view and still returns the excluded docs (Mac unchanged)', async () => {
  await ready;
  for (const m of excludedMarkers) assert.ok((await knowledge.retrieve(`zorblax ${m}`, 6, {}, {root: bound.root})).sources.some(s => s.sourceId === ids.get(m)), m);
  for (const m of excludedMarkers) assert.ok((await knowledge.retrieve(`zorblax ${m}`, 6, {excludeProjectPaths: [], excludeProjectDirectories: []}, {root: bound.root})).sources.some(s => s.sourceId === ids.get(m)), m);
});
