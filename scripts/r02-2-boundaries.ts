import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { mock } from 'node:test';

const home = process.env.HOME!;
assert.ok(home.startsWith('/private/tmp/zeroos-r022/'));
let denied = '', failPromotion = false, tamperConversion = false;
mock.module('node:child_process', { namedExports: { spawn: () => { throw Error('Worker forbidden'); }, execFile: () => { throw Error('Host command forbidden'); } } });
mock.module('node:fs/promises', { defaultExport: { ...fs,
  statfs: async () => ({ bsize: 4096, blocks: 100000, bavail: 50000 }),
  access: async (file: string, mode?: number) => { if (file === denied) throw Object.assign(Error('Synthetic permission denied'), { code: 'EACCES' }); return fs.access(file, mode); },
  rename: async (from: string, to: string) => {
    if (failPromotion && to === path.join(home, '.zeroos/config.json')) throw Error('Synthetic config promotion failure');
    await fs.rename(from, to);
    if (tamperConversion && from.includes('.portable-')) {
      const value = JSON.parse(await fs.readFile(to, 'utf8')); value.sources[0].name = 'undeclared change';
      await fs.writeFile(to, JSON.stringify(value));
    }
  },
} });
const roots = await import('../server/dataRoot.js');
const config = await import('../server/config.js');
const relocation = await import('../server/relocationValidation.js');
const knowledge = await import('../server/knowledge.js');
const conversations = await import('../server/conversations.js');
const memory = await import('../server/memory.js');
const { projects, createProjectsService } = await import('../server/projects.js');
const { assets, createAssetsService } = await import('../server/assets.js');
const { bioVault, createBioVaultService } = await import('../server/biovault.js');
const { createAppleHealthService } = await import('../server/appleHealth.js');
const continuity = await import('../server/continuity.js');
let sequence = 0, groups = 0;
const pass = (message: string) => { console.log(`PASS ${++groups}: ${message}`); };
async function fixture(populated = false) {
  const base = path.join(home, `fixture-${++sequence}`), from = path.join(base, 'from'), to = path.join(base, 'to');
  await fs.mkdir(base, { recursive: true }); assert.equal((await roots.create(from)).ok, true);
  await config.writeConfig({ dataRoot: from });
  if (populated) {
    await continuity.ensureContinuityService();
    const project = await projects.create({ name: 'Synthetic project' });
    await memory.createMemory({ title: 'Synthetic preference', body: 'Retain the cobalt signal.', kind: 'preference', scope: 'personal' });
    await fs.mkdir(path.join(from, 'assets/generated'), { recursive: true });
    await fs.writeFile(path.join(from, 'assets/generated/synthetic.png'), Buffer.from('synthetic image bytes'));
    await assets.recordGenerated({ id: 'asset_img_fixture', filename: 'generated/synthetic.png', prompt: 'synthetic fixture' });
    await conversations.saveWorkspace('user', [{ id: 'c1', title: 'Synthetic chat', createdAt: 1, updatedAt: 2, projectId: project.id, messages: [{ id: 'm1', role: 'assistant', content: 'Synthetic reply', createdAt: 2, assetId: 'asset_img_fixture' }] }], 'c1', 0);
    await conversations.flushConversationWrites();
    await knowledge.importSource({ name: 'source.txt', base64: Buffer.from('This synthetic original preserves a stable source identity, citations, and provenance.').toString('base64') });
    const external = path.join(base, 'approved-external'); await fs.mkdir(external);
    await fs.writeFile(path.join(external, 'README.md'), '# Synthetic project\n\nApproved original remains external after data-root relocation.');
    await knowledge.syncProjectKnowledge(external, ['README.md']);
    const indexFile = path.join(from, 'knowledge/index.json');
    const index = JSON.parse(await fs.readFile(indexFile, 'utf8')); index.extensionMetadata = { unchanged: true }; index.sources[0].extensionMetadata = 'preserved';
    await fs.writeFile(indexFile, JSON.stringify(index));
    await bioVault.saveBody({ heightCm: 170, weightKg: 60 });
    await bioVault.importDocument({ title: 'Synthetic document', originalName: 'fixture.txt', source: 'synthetic', base64: Buffer.from('Synthetic vault contents').toString('base64') });
    const xml = path.join(base, 'export.xml');
    await fs.writeFile(xml, '<?xml version="1.0"?><HealthData><Record type="HKQuantityTypeIdentifierStepCount" sourceName="Fixture" unit="count" startDate="2026-09-01 10:00:00 +0000" endDate="2026-09-01 10:01:00 +0000" value="10"/></HealthData>');
    await createAppleHealthService(async () => from).importFile(xml, 'export.xml');
  }
  return { base, from, to };
}
async function move(from: string, to: string, options: Partial<NonNullable<Parameters<typeof roots.move>[2]>> = {}) {
  return roots.move(from, to, { lifecycle: 'off', configuredRoot: from, ...options });
}
async function rejectedUnchanged(f: Awaited<ReturnType<typeof fixture>>, options: Partial<NonNullable<Parameters<typeof roots.move>[2]>> = {}) {
  const before = await relocation.inventory(f.from), pointer = await fs.readFile(config.configFilePath());
  const result = await move(f.from, f.to, options);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.deepEqual(await relocation.inventory(f.from), before);
  assert.deepEqual(await fs.readFile(config.configFilePath()), pointer);
  assert.equal(roots.isDataRootMoveInProgress(), false); return result;
}

{
  const f = await fixture(true), before = await relocation.inventory(f.from);
  const oldWorkspace = (await conversations.loadWorkspace('user')).workspace;
  const oldMemory = await memory.listMemories(), oldProjects = await projects.list();
  const oldVault = await bioVault.status(), oldKnowledge = await knowledge.listSources();
  const pointer = await fs.readFile(config.configFilePath());
  const result = await move(f.from, f.to, { configWriter: async destination => {
    assert.deepEqual(await fs.readFile(config.configFilePath()), pointer);
    const target = await relocation.inventory(destination);
    await relocation.validateDestination(destination, target);
    assert.deepEqual(await relocation.inventory(destination), target, 'validation must not repair/write');
    assert.equal((await createProjectsService(async () => destination).list()).projects[0].id, oldProjects.projects[0].id);
    assert.equal((await createAssetsService(async () => destination).file('asset_img_fixture')).asset.id, 'asset_img_fixture');
    assert.equal((await createBioVaultService(async () => destination).document(oldVault.documents[0].id)).doc.hash, oldVault.documents[0].hash);
    await config.writeConfig({ dataRoot: destination });
  } });
  assert.equal(result.ok, true, JSON.stringify(result));
  if (result.ok) assert.equal(result.data.relocation?.previousRoot, f.from);
  assert.deepEqual(await relocation.inventory(f.from), before);
  assert.deepEqual((await conversations.loadWorkspace('user')).workspace, oldWorkspace);
  assert.deepEqual((await memory.listMemories()).memories, oldMemory.memories);
  assert.deepEqual((await projects.list()).projects, oldProjects.projects);
  assert.deepEqual((await bioVault.status()).documents, oldVault.documents);
  const nextKnowledge = await knowledge.listSources();
  assert.deepEqual(nextKnowledge.sources.map(s => s.id), oldKnowledge.sources.map(s => s.id));
  assert.equal(nextKnowledge.sources.find(s => s.sourceType === 'project')?.originalPath, oldKnowledge.sources.find(s => s.sourceType === 'project')?.originalPath);
  for (const file of ['manifest.json', 'chronicle.json', 'model-ledger.json', 'evolution.json']) {
    assert.deepEqual(await fs.readFile(path.join(f.to, 'continuity', file)), await fs.readFile(path.join(f.from, 'continuity', file)));
  }
  await conversations.saveWorkspace('user', oldWorkspace.conversations, oldWorkspace.currentId, oldWorkspace.revision);
  await conversations.flushConversationWrites();
  assert.deepEqual(await relocation.inventory(f.from), before, 'subsequent writes must not touch retained source');
  pass('populated canonical/Knowledge/BioVault/Health copy validates and reads at destination before publication; IDs, revisions, provenance and subsequent authority preserved');
}
for (const fault of ['missing', 'same-size', 'extra', 'type'] as const) {
  const f = await fixture(); await fs.writeFile(path.join(f.from, 'memory/memories.json'), '{"schemaVersion":1,"memories":[],"savedAt":1}');
  await rejectedUnchanged(f, { copySource: async (from, to) => {
    await fs.cp(from, to, { recursive: true }); const file = path.join(to, 'memory/memories.json');
    if (fault === 'missing') await fs.unlink(file);
    if (fault === 'same-size') await fs.writeFile(file, '{"schemaVersion":1,"memories":[],"savedAt":2}');
    if (fault === 'extra') await fs.writeFile(path.join(to, 'foreign.txt'), 'Unrelated concurrent content');
    if (fault === 'type') { await fs.unlink(file); await fs.mkdir(file); }
  } });
  if (fault === 'extra') assert.equal(await fs.readFile(path.join(f.to, 'foreign.txt'), 'utf8'), 'Unrelated concurrent content');
}
pass('nested omissions, equal-size byte changes, extra entries and object-type changes block publication; foreign staging contents retained');
for (const [name, contents] of [['memory/memories.json', '{}'], ['projects/index.json', '{"schemaVersion":2,"projects":[]}'], ['conversations/user.json', '{"schemaVersion":1,"access":"user","revision":-1,"conversations":[]}'], ['biovault/vault.json', '{}'], ['assets/index.json', '{}']] as const) {
  const f = await fixture(); await fs.writeFile(path.join(f.from, name), contents); await rejectedUnchanged(f);
}
{
  const f = await fixture(true); const file = path.join(f.from, 'knowledge/index.json');
  const value = JSON.parse(await fs.readFile(file, 'utf8')); value.sources[0].extractedPath = path.join(f.base, 'outside.txt');
  await fs.writeFile(file, JSON.stringify(value)); await rejectedUnchanged(f);
}
pass('malformed canonical schemas and invalid managed references fail honestly instead of empty-default repair');
for (const target of ['contained', 'escaping', 'dangling'] as const) {
  const f = await fixture(); await fs.writeFile(path.join(f.from, 'library/plain.txt'), 'Synthetic bytes');
  await fs.symlink(target === 'contained' ? 'plain.txt' : target === 'escaping' ? f.base : 'missing', path.join(f.from, 'library/link'));
  const result = await move(f.from, f.to); assert.equal(result.ok, false);
  assert.equal(await fs.stat(f.to).then(() => true, () => false), false);
}
{
  const f = await fixture(); const alias = path.join(f.base, 'alias'); await fs.symlink(f.from, alias);
  assert.equal((await move(f.from, path.join(alias, 'nested'))).ok, false);
  assert.equal((await move(f.from, alias)).ok, false);
  assert.equal((await move(alias, f.to, { configuredRoot: f.from })).ok, true);
}
pass('plain files/directories supported; every internal link rejected before copy; canonical aliases and nested roots handled');
{
  const f = await fixture(); await rejectedUnchanged(f, { copySource: async (_from, to) => { await fs.writeFile(path.join(to, 'owner-added.txt'), 'keep'); throw Error('interrupted copy'); } });
  assert.equal(await fs.readFile(path.join(f.to, 'owner-added.txt'), 'utf8'), 'keep');
  const permission = await fixture(); denied = permission.to; await rejectedUnchanged(permission); denied = '';
  const promotion = await fixture(); failPromotion = true; await rejectedUnchanged(promotion); failPromotion = false;
  const later = path.join(promotion.base, 'later'); assert.equal((await move(promotion.from, later)).ok, true);
}
pass('copy interruption, destination permission and atomic config promotion failure preserve pointer/source, release ownership, and permit later valid request');
{
  const f = await fixture(); const result = await move(f.from, f.to, { reportDestination: async () => { assert.equal(roots.acquireDataRootMutation(), null); throw Error('Synthetic post-publication report failure'); } });
  assert.equal(result.ok, true); if (result.ok) { assert.equal(result.data.path, f.to); assert.match(result.data.relocation?.warning ?? '', /post-publication/i); }
  assert.equal((await config.readConfig()).dataRoot, f.to); assert.ok(await fs.stat(f.from));
  const ack = await fixture(); const acknowledged = await move(ack.from, ack.to, { configWriter: async root => { await config.writeConfig({ dataRoot: root }); throw Error('late ack failure'); } });
  assert.equal(acknowledged.ok, true); assert.equal((await config.readConfig()).dataRoot, ack.to);
}
pass('post-publication report and acknowledgement failures truthfully report new authority and retained source under ownership');
{
  const f = await fixture(); let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(r => { release = r; }), ready = new Promise<void>(r => { entered = r; });
  const pending = move(f.from, f.to, { copySource: async (from, to) => { entered(); await gate; await fs.cp(from, to, { recursive: true }); } });
  await ready; assert.equal(roots.acquireDataRootMutation(), null);
  assert.equal((await move(f.from, path.join(f.base, 'competing'))).ok, false);
  release(); assert.equal((await pending).ok, true); const lease = roots.acquireDataRootMutation(); assert.ok(lease); lease();
}
pass('exclusive relocation lease rejects concurrent mutation/transition and reopens after full completion');
{
  const f = await fixture(true); tamperConversion = true;
  await rejectedUnchanged(f); tamperConversion = false;
  const valid = await fixture(true); const before = JSON.parse(await fs.readFile(path.join(valid.from, 'knowledge/index.json'), 'utf8'));
  assert.equal((await move(valid.from, valid.to)).ok, true);
  const after = JSON.parse(await fs.readFile(path.join(valid.to, 'knowledge/index.json'), 'utf8'));
  assert.deepEqual(after.extensionMetadata, before.extensionMetadata);
  assert.deepEqual(after.sources[0].extensionMetadata, before.sources[0].extensionMetadata);
}
pass('Knowledge conversion preserves extra metadata and rejects unrelated changes before publication');
for (const fault of ['asset-missing', 'vault-corrupt', 'original-corrupt', 'health-corrupt'] as const) {
  const f = await fixture(true);
  if (fault === 'asset-missing') await fs.unlink(path.join(f.from, 'assets/generated/synthetic.png'));
  if (fault === 'vault-corrupt') {
    const vault = await bioVault.status(); await fs.writeFile(path.join(f.from, 'biovault', vault.documents[0].id), 'corrupted');
  }
  if (fault === 'original-corrupt') {
    const source = (await knowledge.listSources()).sources.find(s => s.sourceType === 'imported')!;
    await fs.writeFile(source.originalPath, 'corrupted');
  }
  if (fault === 'health-corrupt') await fs.writeFile(path.join(f.from, 'biovault/series/daily.json'), '[{}]');
  await rejectedUnchanged(f);
}
pass('matching recursive copies still fail when source references are missing or canonical content is corrupt');
{
  const f = await fixture(); let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(r => { release = r; }), ready = new Promise<void>(r => { entered = r; });
  const pending = move(f.from, f.to, { reportDestination: async root => { entered(); await gate; return roots.status(root); } });
  await ready; assert.equal((await config.readConfig()).dataRoot, f.to); assert.equal(roots.acquireDataRootMutation(), null);
  assert.equal((await move(f.to, path.join(f.base, 'competing'), { configuredRoot: f.to })).ok, false);
  release(); assert.equal((await pending).ok, true); assert.equal(roots.isDataRootMoveInProgress(), false);
}
pass('ownership remains exclusive after publication until delayed reporting completes');
console.log(`COMPLETE ${groups} relocation groups`);
