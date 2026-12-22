import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import test, {type TestContext} from 'node:test';
import {createAppleHealthService, validateAppleHealthAtRoot, type HealthPublicationStage} from './appleHealth.js';
import {bindHealthGeneration, HEALTH_GENERATIONS, HEALTH_POINTER} from './appleHealthGeneration.js';
const execute = promisify(execFile);
const xml = (kg: number) => `<HealthData><Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Synthetic Watch" unit="kg" value="${kg}" startDate="2026-09-11 10:00:00 +0200"/><Workout workoutActivityType="HKWorkoutActivityTypeCycling" duration="${kg}" durationUnit="min" sourceName="Synthetic Watch" startDate="2026-09-11 11:00:00 +0200"/></HealthData>`;
const stages: HealthPublicationStage[] = ['directory', 'archive', 'daily', 'workouts', 'ecg', 'metadata', 'validated', 'pointer-synced'];
function barrier() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return {promise, release}; }
async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'r16-generation-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const source = path.join(root, 'input.xml');
  await fs.writeFile(source, xml(80));
  const service = createAppleHealthService(async () => root);
  return {root, source, service};
}
async function zipFixture(root: string) {
  const input = path.join(root, 'zip-input');
  await fs.mkdir(path.join(input, 'electrocardiograms'), {recursive: true});
  await fs.writeFile(path.join(input, 'export.xml'), xml(90));
  await fs.writeFile(path.join(input, 'electrocardiograms/ecg_2026-09-11.csv'), 'Recorded Date,2026-09-11T10:00:00Z\nClassification,Sinus Rhythm\n1,2\n');
  const file = path.join(root, 'synthetic.zip');
  await execute('/usr/bin/zip', ['-q', file, 'export.xml', 'electrocardiograms/ecg_2026-09-11.csv'], {cwd: input});
  return file;
}

for (const previous of [false, true]) for (const fail of stages) {
  test(`${fail} failure: fresh reader sees ${previous ? 'complete previous generation' : 'no committed generation'}`, async t => {
    const {root, source, service} = await fixture(t);
    const before = previous ? (await service.importFile(source, 'export.xml')).data : await service.status();
    const zip = await zipFixture(root);
    const failing = createAppleHealthService(async () => root, {stage: async stage => { if (stage === fail) throw new Error(`injected ${fail}`); }});
    await assert.rejects(failing.importFile(zip, 'export.zip'), new RegExp(`injected ${fail}`));
    await failing.flush();
    assert.deepEqual(await createAppleHealthService(async () => root).status(), before);
    assert.equal((await validateAppleHealthAtRoot(root)).present, previous);
  });
}

test('publication failure after rename retains complete new authority and old recovery copy; flush refuses unconfirmed durability', async t => {
  const {root, source, service} = await fixture(t);
  const old = await service.importFile(source, 'export.xml');
  await fs.writeFile(source, xml(90));
  let fail = true;
  const failing = createAppleHealthService(async () => root, {stage: async stage => { if (fail && stage === 'published') throw new Error('injected post-rename'); }});
  await assert.rejects(failing.importFile(source, 'export.xml'), /post-rename/);
  await assert.rejects(failing.flush(), /post-rename/);
  const current = await createAppleHealthService(async () => root).status();
  assert.equal(current.daily[0].weightKg, 90); assert.equal(current.workouts[0].durationMin, 90);
  assert.notEqual(current.import?.id, old.data.import?.id);
  await fs.access(path.join(root, 'biovault', HEALTH_GENERATIONS, old.data.import!.id, 'manifest.json'));
  fail = false; await failing.importFile(source, 'export.xml'); await failing.flush();
});

test('successful/duplicate import and cleanup failure retain complete generations and stable R15 observations', async t => {
  const {root, source, service} = await fixture(t);
  const old = await service.importFile(source, 'export.xml');
  const zip = await zipFixture(root);
  const cleanup = createAppleHealthService(async () => root, {stage: async stage => { if (stage === 'cleanup') throw new Error('cleanup fault'); }});
  const imported = await cleanup.importFile(zip, 'export.zip');
  assert.equal(imported.cleanupPending, true); await cleanup.flush();
  const fresh = createAppleHealthService(async () => root);
  assert.deepEqual(await fresh.status(), imported.data);
  assert.equal(imported.data.ecgFiles.length, 1);
  assert.match((await fresh.ecgFile(imported.data.ecgFiles[0].name)).bytes.toString(), /Sinus Rhythm/);
  const duplicate = await fresh.importFile(zip, 'export.zip');
  assert.deepEqual(duplicate.weightObservations, imported.weightObservations);
  assert.equal(duplicate.weightObservations[0].precision, 'instant');
  assert.equal(duplicate.weightObservations[0].instant, '2026-09-11 10:00:00 +0200');
  assert.equal(duplicate.weightObservations[0].sourceName, 'Synthetic Watch');
  assert.equal((await fs.readdir(path.join(root, 'biovault', HEALTH_GENERATIONS))).length, 3);
  await fs.access(path.join(root, 'biovault', HEALTH_GENERATIONS, old.data.import!.id));
});

test('reader pins old daily/workouts/meta/ECG while another import publishes', async t => {
  const {root, service} = await fixture(t); const zip = await zipFixture(root);
  const old = await service.importFile(zip, 'export.zip');
  const entered = barrier(), resume = barrier(); let binds = 0;
  const reader = createAppleHealthService(async () => root, {bound: async id => { binds++; assert.equal(id, old.data.import?.id); entered.release(); await resume.promise; }});
  const pending = reader.status(); await entered.promise;
  const ecg = reader.ecgFile(old.data.ecgFiles[0].name);
  const next = await service.importFile(zip, 'export.zip');
  resume.release();
  assert.deepEqual(await pending, old.data);
  assert.equal((await ecg).meta.name, old.data.ecgFiles[0].name);
  assert.equal(binds, 2);
  assert.deepEqual(await service.status(), next.data);
});

test('import queue and flush own staging, publication and cleanup; concurrent readers see prior state', async t => {
  const {root, source, service} = await fixture(t); const old = await service.importFile(source, 'export.xml');
  const a = path.join(root, 'a.xml'), b = path.join(root, 'b.xml'); await fs.writeFile(a, xml(81)); await fs.writeFile(b, xml(82));
  const entered = barrier(), resume = barrier(), cleaned = barrier(), finish = barrier(); let imports = 0;
  const queued = createAppleHealthService(async () => root, {stage: async stage => {
    if (stage === 'directory') { imports++; if (imports === 1) { entered.release(); await resume.promise; } }
    if (stage === 'cleanup' && imports === 1) { cleaned.release(); await finish.promise; }
  }});
  const first = queued.importFile(a, 'export.xml'); await entered.promise;
  const second = queued.importFile(b, 'export.xml'); let flushed = false;
  const flushing = queued.flush().then(() => { flushed = true; });
  assert.deepEqual(await queued.status(), old.data); assert.equal(imports, 1); assert.equal(flushed, false);
  resume.release(); await cleaned.promise; assert.equal(flushed, false); assert.equal(imports, 1);
  assert.equal((await queued.status()).daily[0].weightKg, 81);
  finish.release(); await first; const last = await second; await flushing;
  assert.equal(imports, 2); assert.equal(flushed, true); assert.equal(last.data.daily[0].weightKg, 82);
  assert.deepEqual(await queued.status(), last.data);
});

async function rewriteManifest(root: string, relative: string, value: unknown) {
  const base = path.join(root, 'biovault'); const binding = await bindHealthGeneration(base);
  await fs.writeFile(path.join(binding.root, relative), typeof value === 'string' ? value : JSON.stringify(value));
  const manifestFile = path.join(binding.root, 'manifest.json'); const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
  const entry = manifest.files.find((item: {path: string}) => item.path === relative);
  const bytes = await fs.readFile(path.join(binding.root, relative)); entry.bytes = bytes.length; entry.sha256 = createHash('sha256').update(bytes).digest('hex');
  const raw = JSON.stringify(manifest); await fs.writeFile(manifestFile, raw);
  await fs.writeFile(path.join(base, HEALTH_POINTER), JSON.stringify({schemaVersion: 1, id: binding.id, manifestSha256: createHash('sha256').update(raw).digest('hex')}));
}
for (const name of ['daily', 'workouts', 'meta']) test(`valid JSON wrong ${name} shape is rejected even with valid manifest hashes`, async t => {
  const {root, source, service} = await fixture(t); await service.importFile(source, 'export.xml');
  await rewriteManifest(root, `series/${name}.json`, {});
  await assert.rejects(service.status(), /invalid/); await assert.rejects(validateAppleHealthAtRoot(root), /invalid/);
});
for (const kind of ['missing-generation', 'wrong-identity', 'missing-daily', 'archive-meta', 'raw-digest', 'ecg-digest', 'pointer-shape', 'manifest-digest', 'traversal', 'symlink']) test(`committed ${kind} fails rather than falling back`, async t => {
  const {root, service} = await fixture(t); const zip = await zipFixture(root); await service.importFile(zip, 'export.zip');
  const base = path.join(root, 'biovault'), binding = await bindHealthGeneration(base);
  const pointerFile = path.join(base, HEALTH_POINTER), pointer = JSON.parse(await fs.readFile(pointerFile, 'utf8'));
  if (kind === 'missing-generation') {pointer.id = 'missing'; await fs.writeFile(pointerFile, JSON.stringify(pointer));}
  if (kind === 'wrong-identity') {await fs.rename(binding.root, path.join(base, HEALTH_GENERATIONS, 'wrong')); pointer.id = 'wrong'; await fs.writeFile(pointerFile, JSON.stringify(pointer));}
  if (kind === 'missing-daily') await fs.unlink(path.join(binding.root, 'series/daily.json'));
  if (kind === 'archive-meta') {const info = (await service.status()).import!; await rewriteManifest(root, `imports/${info.id}/meta.json`, {...info, recordCount: 999});}
  if (kind === 'raw-digest') {const info = (await service.status()).import!; await rewriteManifest(root, `imports/${info.id}/${info.fileName}`, 'different archive');}
  if (kind === 'ecg-digest') {const info = (await service.status()).import!; await rewriteManifest(root, `files/ecg/${info.ecgFiles[0].name}`, 'different ECG');}
  if (kind === 'pointer-shape') await fs.writeFile(pointerFile, '{}');
  if (kind === 'manifest-digest') await fs.appendFile(path.join(binding.root, 'manifest.json'), ' ');
  if (kind === 'traversal') {pointer.id = '../outside'; await fs.writeFile(pointerFile, JSON.stringify(pointer));}
  if (kind === 'symlink') {await fs.rename(path.join(binding.root, 'series'), path.join(root, 'escape')); await fs.symlink(path.join(root, 'escape'), path.join(binding.root, 'series'));}
  await assert.rejects(service.status()); await assert.rejects(validateAppleHealthAtRoot(root));
});

test('legacy valid layout is read without mutation, then transitions; malformed/incomplete legacy fails', async t => {
  const {root, source, service} = await fixture(t); const imported = await service.importFile(source, 'export.xml');
  const base = path.join(root, 'biovault'), binding = await bindHealthGeneration(base);
  for (const name of ['series', 'imports', 'files']) await fs.cp(path.join(binding.root, name), path.join(base, name), {recursive: true});
  await fs.unlink(path.join(base, HEALTH_POINTER));
  const before = await fs.readFile(path.join(base, 'series/meta.json')); const dirs = await fs.readdir(base);
  assert.deepEqual(await service.status(), imported.data); assert.equal((await validateAppleHealthAtRoot(root)).present, true);
  assert.deepEqual(await fs.readFile(path.join(base, 'series/meta.json')), before); assert.deepEqual(await fs.readdir(base), dirs);
  await fs.writeFile(path.join(base, 'series/daily.json'), '{}'); await assert.rejects(service.status(), /invalid/);
  await fs.unlink(path.join(base, 'series/daily.json')); await assert.rejects(service.status(), /incomplete/);
  await fs.copyFile(path.join(binding.root, 'series/daily.json'), path.join(base, 'series/daily.json'));
  const next = await service.importFile(source, 'export.xml'); assert.notEqual(next.data.import?.id, imported.data.import?.id);
  assert.deepEqual(await fs.readFile(path.join(base, 'series/meta.json')), before);
});

for (const failure of ['pointer-write', 'pointer-fsync', 'pointer-rename']) test(`real filesystem ${failure} rejection preserves prior authority`, async t => {
  const {root, source, service} = await fixture(t);
  const before = (await service.importFile(source, 'export.xml')).data;
  await fs.writeFile(source, xml(90));
  const open = fs.open.bind(fs), rename = fs.rename.bind(fs);
  t.mock.method(fs, 'open', async (file: Parameters<typeof fs.open>[0], flags: Parameters<typeof fs.open>[1], mode?: Parameters<typeof fs.open>[2]) => {
    if (String(file).includes('.health-current-') && failure === 'pointer-write') throw new Error('synthetic write');
    const handle = await open(file, flags, mode);
    if (String(file).includes('.health-current-') && failure === 'pointer-fsync') handle.sync = async () => {throw new Error('synthetic fsync');};
    return handle;
  });
  t.mock.method(fs, 'rename', async (from: Parameters<typeof fs.rename>[0], to: Parameters<typeof fs.rename>[1]) => {
    if (String(to).endsWith(HEALTH_POINTER) && failure === 'pointer-rename') throw new Error('synthetic rename');
    return rename(from, to);
  });
  await assert.rejects(service.importFile(source, 'export.xml'), /synthetic/);
  t.mock.restoreAll();
  assert.deepEqual(await createAppleHealthService(async () => root).status(), before);
});

test('durability order: every generation artifact is synced before pointer promotion, parent sync precedes cleanup', async t => {
  const {root, source, service} = await fixture(t);
  const events: string[] = [];
  const open = fs.open.bind(fs), rename = fs.rename.bind(fs);
  t.mock.method(fs, 'open', async (file: Parameters<typeof fs.open>[0], flags: Parameters<typeof fs.open>[1], mode?: Parameters<typeof fs.open>[2]) => {
    const handle = await open(file, flags, mode), sync = handle.sync.bind(handle);
    handle.sync = async () => {await sync(); events.push(`sync:${path.relative(root, String(file))}`);};
    return handle;
  });
  t.mock.method(fs, 'rename', async (from: Parameters<typeof fs.rename>[0], to: Parameters<typeof fs.rename>[1]) => {
    await rename(from, to); events.push(`rename:${path.relative(root, String(to))}`);
  });
  const imported = await service.importFile(source, 'export.xml');
  const published = events.indexOf('rename:biovault/health-current.json'); assert.ok(published > 0);
  for (const suffix of ['series/daily.json', 'series/workouts.json', 'series/meta.json', `imports/${imported.data.import!.id}/meta.json`, `imports/${imported.data.import!.id}/export.xml`, 'manifest.json']) {
    assert.ok(events.some((event, index) => event.startsWith('sync:') && event.endsWith(suffix) && index < published), suffix);
  }
  assert.ok(events.slice(0, published).some(event => event.includes('.health-current-') && event.startsWith('sync:')));
  assert.ok(events.slice(published + 1).includes('sync:biovault'));
});

test('crash-like abandoned private staging cannot supply status or ECG, and a later import remains possible', async t => {
  const {root, source, service} = await fixture(t);
  const dir = path.join(root, 'biovault/.health-staging/abandoned/series');
  await fs.mkdir(dir, {recursive: true}); await fs.writeFile(path.join(dir, 'daily.json'), '{');
  assert.deepEqual(await service.status(), {import: null, daily: [], workouts: [], ecgFiles: []});
  await assert.rejects(service.ecgFile('ecg_fake.csv'), /not found/);
  const imported = await service.importFile(source, 'export.xml');
  assert.deepEqual(await createAppleHealthService(async () => root).status(), imported.data);
  assert.equal(await fs.readFile(path.join(dir, 'daily.json'), 'utf8'), '{');
});
