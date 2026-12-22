import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { mock } from 'node:test';

const home = process.env.HOME!;
assert.ok(home.startsWith('/private/tmp/zeroos-r021a/'));
mock.module('node:child_process', {
  namedExports: {
    execFile: () => { throw new Error('Host commands forbidden'); },
    spawn: () => { throw new Error('Worker launch forbidden'); },
  },
});

const config = await import('../server/config.js');
const knowledge = await import('../server/knowledge.js');

async function selectRoot(name: string): Promise<string> {
  const root = path.join(home, name);
  await fs.mkdir(root, { recursive: true });
  await config.writeConfig({ dataRoot: root });
  return root;
}

async function importText(name: string, text: string) {
  return knowledge.importSource({ name, mediaType: 'text/plain', base64: Buffer.from(text).toString('base64') });
}

async function readIndex(root: string) {
  return JSON.parse(await fs.readFile(path.join(root, 'knowledge', 'index.json'), 'utf8'));
}

const importedRoot = await selectRoot('imported-rebuild');
const imported = await importText('imported.txt', 'Imported rebuild source preserves identity, provenance, and a stable cobalt observation record.');
const importedBefore = { id: imported.id, sha256: imported.sha256, originalPath: imported.originalPath };
await fs.unlink(imported.extractedPath);
const importedResult = await knowledge.reindexAll();
assert.equal(importedResult.sources, 1);
assert.equal((await fs.readFile(imported.extractedPath, 'utf8')).includes('cobalt observation'), true);
const importedAfter = (await knowledge.listSources()).sources[0]!;
assert.deepEqual(
  { id: importedAfter.id, sha256: importedAfter.sha256, originalPath: importedAfter.originalPath },
  importedBefore,
);
assert.equal((await knowledge.validateKnowledgeStore()).ok, true);
console.log('PASS 1: imported reindex safely recreates missing extraction and preserves identity/provenance');

const projectDataRoot = await selectRoot('project-rebuild');
const projectRoot = path.join(home, 'approved-project');
await fs.mkdir(projectRoot, { recursive: true });
await fs.writeFile(path.join(projectRoot, 'README.md'), '# Approved source\n\nProject rebuild source retains its external identity and canonical silver record.\n');
await knowledge.syncProjectKnowledge(projectRoot, ['README.md']);
const projectBefore = (await knowledge.listSources()).sources[0]!;
await fs.unlink(projectBefore.extractedPath);
const projectResult = await knowledge.syncProjectKnowledge(projectRoot, ['README.md']);
assert.equal(projectResult.changed, 1);
const projectAfter = (await knowledge.listSources()).sources[0]!;
assert.equal(projectAfter.id, projectBefore.id);
assert.equal(projectAfter.originalPath, projectBefore.originalPath);
assert.equal(projectAfter.projectRoot, projectBefore.projectRoot);
assert.equal((await fs.readFile(projectAfter.extractedPath, 'utf8')).includes('silver record'), true);
assert.equal((await knowledge.validateKnowledgeStore()).ok, true);
assert.ok(projectDataRoot);
console.log('PASS 2: project sync reaches its existing missing-extraction reconstruction path');

const legacyRoot = await selectRoot('legacy-rebuild');
const legacy = await importText('legacy.txt', 'Legacy portable record rebuilds missing derived text without changing its source identity.');
const legacyIndex = await readIndex(legacyRoot);
delete legacyIndex.referenceRoot;
await fs.writeFile(path.join(legacyRoot, 'knowledge', 'index.json'), JSON.stringify(legacyIndex));
await fs.unlink(legacy.extractedPath);
await knowledge.reindexAll();
assert.equal((await fs.readFile(legacy.extractedPath, 'utf8')).includes('Legacy portable'), true);
const rebasedRoot = path.join(home, 'rebased-rebuild');
await fs.rename(legacyRoot, rebasedRoot);
await config.writeConfig({ dataRoot: rebasedRoot });
const rebased = (await knowledge.listSources()).sources[0]!;
await fs.unlink(rebased.extractedPath);
await knowledge.reindexAll();
assert.equal((await knowledge.listSources()).sources[0]?.id, legacy.id);
assert.equal((await knowledge.validateKnowledgeStore()).ok, true);
console.log('PASS 3: valid legacy and recorded-root rebased records share the safe rebuild path');

await selectRoot('missing-original-management');
const healthy = await importText('healthy.txt', 'Healthy source remains retrievable while unavailable records receive explicit management.');
const deactivate = await importText('deactivate.txt', 'Unavailable source can be explicitly deactivated without inventing replacement content.');
const remove = await importText('remove.txt', 'Unavailable source can be explicitly removed without damaging unrelated healthy records.');
await fs.unlink(deactivate.originalPath);
await fs.unlink(deactivate.extractedPath);
await fs.unlink(remove.originalPath);
await fs.unlink(remove.extractedPath);
await assert.rejects(knowledge.reindexAll(), /ENOENT/);
assert.equal((await knowledge.setSourceActive(deactivate.id, false)).state, 'inactive');
await knowledge.removeSource(remove.id);
const managed = await knowledge.listSources();
assert.equal(managed.sources.find(source => source.id === deactivate.id)?.state, 'inactive');
assert.equal(managed.sources.some(source => source.id === remove.id), false);
assert.equal(managed.sources.some(source => source.id === healthy.id), true);
assert.equal((await knowledge.retrieve('Healthy source remains retrievable')).sources[0]?.sourceId, healthy.id);
console.log('PASS 4: missing originals fail rebuild honestly while inactivation/removal preserve healthy records');

const unsafeRoot = await selectRoot('unsafe-destinations');
const unsafe = await importText('unsafe.txt', 'Unsafe rebuild destinations must never redirect derived Knowledge writes beyond managed storage.');
const unsafeIndexFile = path.join(unsafeRoot, 'knowledge', 'index.json');
const validUnsafeIndex = await readIndex(unsafeRoot);
const outside = path.join(home, 'outside-write-target');
await fs.mkdir(outside);
const outsideFile = path.join(outside, 'extracted.txt');
const unsafeDir = path.dirname(unsafe.extractedPath);

const traversal = structuredClone(validUnsafeIndex);
traversal.sources[0].extractedPath = `${unsafeDir}/../${unsafe.id}/extracted.txt`;
await fs.writeFile(unsafeIndexFile, JSON.stringify(traversal));
await assert.rejects(knowledge.reindexAll(), /invalid/);
assert.equal(await fs.stat(outsideFile).then(() => true, () => false), false);

const escaping = structuredClone(validUnsafeIndex);
escaping.sources[0].extractedPath = path.join(unsafeDir, 'escape', 'extracted.txt');
await fs.unlink(unsafe.extractedPath);
await fs.symlink(outside, path.join(unsafeDir, 'escape'));
await fs.writeFile(unsafeIndexFile, JSON.stringify(escaping));
await assert.rejects(knowledge.reindexAll(), /escapes/);
assert.equal(await fs.stat(outsideFile).then(() => true, () => false), false);
await fs.unlink(path.join(unsafeDir, 'escape'));

const dangling = structuredClone(validUnsafeIndex);
dangling.sources[0].extractedPath = path.join(unsafeDir, 'dangling', 'extracted.txt');
await fs.symlink(path.join(unsafeDir, 'absent-target'), path.join(unsafeDir, 'dangling'));
await fs.writeFile(unsafeIndexFile, JSON.stringify(dangling));
await assert.rejects(knowledge.reindexAll(), /dangling/);
assert.equal(await fs.stat(outsideFile).then(() => true, () => false), false);
await fs.unlink(path.join(unsafeDir, 'dangling'));

const invalidIdentity = structuredClone(validUnsafeIndex);
invalidIdentity.sources[0].id = '../outside';
invalidIdentity.chunks = [];
invalidIdentity.sources[0].chunks = 0;
await fs.writeFile(unsafeIndexFile, JSON.stringify(invalidIdentity));
await assert.rejects(knowledge.reindexAll(), /identity/);
assert.equal(await fs.stat(outsideFile).then(() => true, () => false), false);
console.log('PASS 5: traversal, escaping/dangling ancestors, and invalid identity remain rejected without outside writes');

await fs.writeFile(unsafeIndexFile, JSON.stringify(validUnsafeIndex));
await fs.writeFile(unsafe.extractedPath, 'restored strict relocation fixture\n');
const incompleteCopy = path.join(home, 'incomplete-copy');
await fs.cp(unsafeRoot, incompleteCopy, { recursive: true });
const copiedExtraction = path.join(incompleteCopy, 'knowledge', 'sources', unsafe.id, 'extracted.txt');
await fs.unlink(copiedExtraction);
const copiedIndex = path.join(incompleteCopy, 'knowledge', 'index.json');
const copiedBefore = createHash('sha256').update(await fs.readFile(copiedIndex)).digest('hex');
await assert.rejects(knowledge.prepareKnowledgeRelocation(unsafeRoot, incompleteCopy), /ENOENT/);
const copiedAfter = createHash('sha256').update(await fs.readFile(copiedIndex)).digest('hex');
assert.equal(copiedAfter, copiedBefore);
assert.equal(await fs.stat(copiedExtraction).then(() => true, () => false), false);
console.log('PASS 6: incomplete relocation copy remains rejected before index publication');

console.log('COMPLETE 6 R02.1-A groups');
