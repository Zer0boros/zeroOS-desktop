import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { mock } from 'node:test';
const home = process.env.HOME!;
assert.ok(home.startsWith('/private/tmp/zeroos-r021/'));
mock.module('node:child_process', { namedExports: { execFile: () => { throw new Error('Host commands forbidden'); }, spawn: () => { throw new Error('Worker launch forbidden'); } } });
mock.module('node:fs/promises', { defaultExport: { ...fs, statfs: async () => ({ bsize: 4096, blocks: 100000, bavail: 50000 }) } });
const config = await import('../server/config.js');
const knowledge = await import('../server/knowledge.js');
const roots = await import('../server/dataRoot.js');
const main = await import('../server/mlxRuntime.js');
const semantic = await import('../server/semanticRecall.js');
const old = path.join(home, 'old'), next = path.join(home, 'next'), project = path.join(home, 'external-project');
await roots.create(old); await config.writeConfig({ dataRoot: old });
const text = 'Synthetic portable reference document: a cobalt meadow contains seven small observatories.';
const imported = await knowledge.importSource({ name: 'portable.txt', base64: Buffer.from(text).toString('base64') });
await fs.mkdir(project); await fs.writeFile(path.join(project, 'README.md'), '# External provenance\n\nApproved external project original retains its independent identity and source citation.');
await knowledge.syncProjectKnowledge(project, ['README.md']);
const before = await knowledge.listSources();
const projectBefore = before.sources.find(s => s.sourceType === 'project')!;
const citationBefore = await knowledge.retrieve('cobalt meadow seven observatories');
const mainBefore = main.mainRuntimeDependencies(), semanticBefore = semantic.semanticRuntimeDependencies();
assert.equal((await knowledge.validateKnowledgeStore()).ok, true);
await fs.rename(old, next); await config.writeConfig({ dataRoot: next });
const after = await knowledge.listSources();
assert.equal(after.sources.find(s => s.id === imported.id)?.originalPath, path.join(next, 'knowledge/sources', imported.id, 'original.txt'));
assert.equal(after.sources.find(s => s.id === projectBefore.id)?.originalPath, projectBefore.originalPath);
assert.equal(after.sources.find(s => s.id === projectBefore.id)?.projectRoot, project);
assert.equal(after.sources.find(s => s.id === projectBefore.id)?.sha256, projectBefore.sha256);
assert.deepEqual((await knowledge.retrieve('cobalt meadow seven observatories')).sources, citationBefore.sources);
assert.equal((await knowledge.validateKnowledgeStore()).ok, true);
await knowledge.reindexAll();
assert.deepEqual(main.mainRuntimeDependencies(), mainBefore); assert.deepEqual(semantic.semanticRuntimeDependencies(), semanticBefore);
console.log('PASS 1: managed originals/extractions rebase from recorded identity; external originals, IDs, citations and provenance survive; runtime placement unchanged');

const indexFile = path.join(next, 'knowledge/index.json');
const store = JSON.parse(await fs.readFile(indexFile, 'utf8'));
delete store.referenceRoot;
await fs.writeFile(indexFile, JSON.stringify(store));
assert.equal((await knowledge.validateKnowledgeStore()).ok, true);
const legacyDestination = path.join(home, 'legacy-copy');
const moved = await roots.move(next, legacyDestination, { lifecycle: 'off', configuredRoot: next });
assert.equal(moved.ok, true, JSON.stringify(moved));
assert.equal((await config.readConfig()).dataRoot, legacyDestination);
assert.equal((await knowledge.validateKnowledgeStore()).ok, true);
assert.equal((await knowledge.listSources()).sources.find(s => s.id === imported.id)?.sha256, imported.sha256);
console.log('PASS 2: valid legacy metadata reads at known root and converts only copied index under production move before publication');

const file = path.join(legacyDestination, 'knowledge/index.json');
const valid = JSON.parse(await fs.readFile(file, 'utf8'));
const invalid = [
  { ...valid, referenceRoot: null }, { ...valid, referenceRoot: '../wrong' },
  ...[null, {}, '../wrong', path.join(home, 'unrelated.txt'), valid.sources[0].extractedPath.replace('/knowledge/', '/knowledge/../knowledge/')].map(extractedPath => ({ ...valid, sources: valid.sources.map((s: object, i: number) => i === 0 ? { ...s, extractedPath } : s) })),
];
for (const record of invalid) {
  await fs.writeFile(file, JSON.stringify(record));
  await assert.rejects(knowledge.listSources());
  assert.equal((await knowledge.validateKnowledgeStore()).ok, false);
}
await fs.writeFile(file, JSON.stringify(valid));
const original = valid.sources.find((s: { id: string }) => s.id === imported.id).originalPath;
await fs.rename(original, original + '.held'); await fs.symlink(path.basename(original) + '.held', original);
await knowledge.reindexAll(); assert.equal((await knowledge.validateKnowledgeStore()).ok, true);
await fs.unlink(original); await fs.writeFile(path.join(home, 'outside.txt'), text); await fs.symlink(path.join(home, 'outside.txt'), original);
await assert.rejects(knowledge.reindexAll(), /escapes/);
await fs.unlink(original);
assert.equal((await knowledge.listSources()).sources.find(s => s.id === imported.id)?.id, imported.id);
assert.equal((await knowledge.validateKnowledgeStore()).ok, false);
await fs.rename(original + '.held', original);
assert.equal((await knowledge.validateKnowledgeStore()).ok, true);
console.log('PASS 3: invalid/traversing references never fall back; contained links work, escaping links fail, and missing files stay visible to validation without blocking metadata reads');

// Missing legacy root identity after an unmanaged manual copy cannot be guessed.
const legacy = JSON.parse(await fs.readFile(file, 'utf8')); delete legacy.referenceRoot;
legacy.sources.find((s: { id: string }) => s.id === imported.id).originalPath = path.join(home, 'unknown-old/knowledge/sources', imported.id, 'original.txt');
await fs.writeFile(file, JSON.stringify(legacy)); await assert.rejects(knowledge.listSources(), /recorded source/);
await fs.writeFile(file, JSON.stringify(valid));
console.log('PASS 4: legacy records outside known authority are rejected, not guessed by suffix');

// Default interpreter is independent of config and cannot be deleted by a move.
const dependencyRoot = path.join(home, 'ZeroOS'); await roots.create(dependencyRoot);
await fs.mkdir(path.join(dependencyRoot, 'runtime/mlx/bin'), { recursive: true });
await fs.writeFile(path.join(dependencyRoot, 'runtime/mlx/bin/python'), 'synthetic interpreter placeholder');
await config.writeConfig({ dataRoot: dependencyRoot });
let copies = 0;
const rejected = await roots.move(dependencyRoot, path.join(home, 'forbidden-copy'), { lifecycle: 'off', configuredRoot: dependencyRoot, copySource: async () => { copies++; } });
assert.equal(rejected.ok, false); if (!rejected.ok) assert.equal(rejected.error.code, 'MOVE_RUNTIME_DEPENDENCY');
assert.equal(copies, 0); assert.equal((await config.readConfig()).dataRoot, dependencyRoot);
assert.ok(await fs.stat(path.join(dependencyRoot, 'runtime/mlx/bin/python')));
console.log('PASS 5: default runtime under old root blocks move before copy/removal; copied environments are never deemed portable');

// Semantic custom model and colocated interpreter keep their machine identities.
const custom = path.join(home, 'custom'); await roots.create(custom);
const model = path.join(custom, 'models/recall/synthetic'); await fs.mkdir(model, { recursive: true });
await fs.mkdir(path.join(custom, 'runtime/mlx/bin'), { recursive: true }); await fs.writeFile(path.join(custom, 'runtime/mlx/bin/python'), 'synthetic');
process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR = model;
const placement = semantic.semanticRuntimeDependencies(); assert.ok(placement.includes(path.join(custom, 'runtime/mlx/bin/python'))); assert.ok(placement.includes(model));
await config.writeConfig({ dataRoot: custom });
const blocked = await roots.move(custom, path.join(home, 'custom-copy'), { lifecycle: 'off', configuredRoot: custom });
assert.equal(blocked.ok, false); if (!blocked.ok) assert.equal(blocked.error.code, 'MOVE_RUNTIME_DEPENDENCY');
await config.writeConfig({ dataRoot: legacyDestination }); assert.deepEqual(semantic.semanticRuntimeDependencies(), placement);
console.log('PASS 6: custom semantic model/colocated interpreter stay independent and protect their containing root');

const externalRoot = path.join(home, 'external-containing-root'); await roots.create(externalRoot);
await fs.writeFile(path.join(externalRoot, 'README.md'), '# External file\n\nThis approved original remains external even though it happens to lie inside the selected data-root directory.');
await config.writeConfig({ dataRoot: externalRoot }); await knowledge.syncProjectKnowledge(externalRoot, ['README.md']);
const externalMove = await roots.move(externalRoot, path.join(home, 'external-copy'), { lifecycle: 'off', configuredRoot: externalRoot });
assert.equal(externalMove.ok, false); if (!externalMove.ok) assert.match(externalMove.error.message, /external approved project original/);
assert.equal((await config.readConfig()).dataRoot, externalRoot);
assert.ok(await fs.stat(path.join(externalRoot, 'README.md')));
console.log('PASS 7: approved external originals inside a selected root block removal instead of being relabelled as managed');
console.log('COMPLETE 7 groups');
