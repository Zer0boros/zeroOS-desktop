import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';

type Area = 'assets' | 'projects';
type Fault = { area: Area; remaining: number; entered?: () => void; wait?: Promise<void> };
let fault: Fault | undefined;
const promotions = { assets: 0, projects: 0 };
mock.module('node:fs/promises', { defaultExport: {
  ...fs,
  rename: async (from: string, to: string) => {
    const area: Area | undefined = to.endsWith('/assets/index.json') ? 'assets' : to.endsWith('/projects/index.json') ? 'projects' : undefined;
    if (area) promotions[area] += 1;
    const active = fault;
    if (area && active?.area === area && active.remaining > 0) {
      active.entered?.();
      await active.wait;
      active.remaining -= 1;
      throw new Error(`synthetic ${area} promotion failure`);
    }
    return fs.rename(from, to);
  },
} });

const { createAssetsService } = await import('./assets.js');
const { createProjectsService } = await import('./projects.js');

async function fixture(t: test.TestContext) {
  fault = undefined;
  promotions.assets = 0;
  promotions.projects = 0;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-persistence-queue-'));
  t.after(async () => { fault = undefined; await fs.rm(root, { recursive: true, force: true }); });
  return root;
}

async function assetFile(root: string, id: string, bytes = id) {
  const file = path.join(root, 'assets', 'generated', `${id}.png`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, bytes);
  return `generated/${id}.png`;
}

test('asset promotion failure rejects only its mutation, preserves bytes, and recovers without restart', async (t) => {
  const root = await fixture(t);
  const service = createAssetsService(async () => root);
  await service.recordGenerated({ id: 'asset_img_good', prompt: 'good', filename: await assetFile(root, 'asset_img_good') });
  const canonical = path.join(root, 'assets', 'index.json');
  const before = await fs.readFile(canonical);
  fault = { area: 'assets', remaining: 1 };
  await assert.rejects(service.recordGenerated({ id: 'asset_img_rejected', prompt: 'rejected', filename: await assetFile(root, 'asset_img_rejected') }), /synthetic assets/);
  assert.deepEqual(await fs.readFile(canonical), before);
  fault = undefined;
  assert.deepEqual((await service.list()).map(item => item.id), ['asset_img_good']);
  assert.equal((await service.file('asset_img_good')).bytes.toString(), 'asset_img_good');
  await assert.rejects(service.flush(), /synthetic assets/);
  await service.recordGenerated({ id: 'asset_img_later', prompt: 'later', filename: await assetFile(root, 'asset_img_later') });
  await service.flush();
  assert.deepEqual((await service.list()).map(item => item.id), ['asset_img_later', 'asset_img_good']);
  assert.equal((await fs.readdir(path.dirname(canonical))).some(name => name.includes('.tmp-')), false);
});

test('project promotion failure preserves records and a later canonical mutation clears finalization failure', async (t) => {
  const root = await fixture(t);
  const service = createProjectsService(async () => root);
  const original = await service.create({ id: 'p_original', name: 'Original', note: 'preserved', files: 7 });
  const canonical = path.join(root, 'projects', 'index.json');
  const before = await fs.readFile(canonical);
  fault = { area: 'projects', remaining: 1 };
  await assert.rejects(service.update(original.id, { name: 'Rejected' }), /synthetic projects/);
  assert.deepEqual(await fs.readFile(canonical), before);
  fault = undefined;
  assert.deepEqual((await service.list()).projects, [original]);
  await assert.rejects(service.flush(), /synthetic projects/);
  const later = await service.create({ id: 'p_later', name: 'Later' });
  await service.flush();
  const listed = (await service.list()).projects;
  assert.deepEqual(listed.map(item => item.id), [later.id, original.id]);
  assert.equal(listed.find(item => item.id === original.id)?.files, 7);
});

test('work admitted behind a failing predecessor cannot overtake it', async (t) => {
  const root = await fixture(t);
  const service = createProjectsService(async () => root);
  await service.create({ id: 'p_original', name: 'Original' });
  let entered!: () => void;
  let release!: () => void;
  const atPromotion = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  fault = { area: 'projects', remaining: 1, entered, wait: held };
  const rejected = service.update('p_original', { name: 'Rejected' });
  await atPromotion;
  let laterSettled = false;
  const later = service.create({ id: 'p_later', name: 'Later' }).finally(() => { laterSettled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(laterSettled, false);
  fault = undefined;
  release();
  await assert.rejects(rejected, /synthetic projects/);
  await later;
  assert.deepEqual((await service.list()).projects.map(item => [item.id, item.name]), [['p_later', 'Later'], ['p_original', 'Original']]);
  await service.flush();
});

test('concurrent first accesses produce coherent stores without lost mutations', async (t) => {
  const root = await fixture(t);
  const projects = createProjectsService(async () => root);
  const projectResults = await Promise.all([
    projects.list(),
    projects.create({ id: 'p_first', name: 'First' }),
    projects.create({ id: 'p_second', name: 'Second' }),
  ]);
  assert.equal(Array.isArray(projectResults[0].projects), true);
  assert.deepEqual((await projects.list()).projects.map(item => item.id), ['p_second', 'p_first']);
  assert.equal(promotions.projects, 2);

  const assets = createAssetsService(async () => root);
  await Promise.all([
    assets.list(),
    assets.recordGenerated({ id: 'asset_img_first', prompt: 'first', filename: await assetFile(root, 'asset_img_first') }),
    assets.recordGenerated({ id: 'asset_img_second', prompt: 'second', filename: await assetFile(root, 'asset_img_second') }),
  ]);
  assert.deepEqual((await assets.list()).map(item => item.id), ['asset_img_second', 'asset_img_first']);
  assert.equal(promotions.assets, 2);
});

test('malformed canonical data is never initialized over by reads or mutations', async (t) => {
  const root = await fixture(t);
  const assetCanonical = path.join(root, 'assets', 'index.json');
  const projectCanonical = path.join(root, 'projects', 'index.json');
  await fs.mkdir(path.dirname(assetCanonical), { recursive: true });
  await fs.mkdir(path.dirname(projectCanonical), { recursive: true });
  await fs.writeFile(assetCanonical, '{malformed');
  await fs.writeFile(projectCanonical, JSON.stringify({ schemaVersion: 1, projects: [{ id: '../../bad' }], savedAt: 1 }));
  const assets = createAssetsService(async () => root);
  const projects = createProjectsService(async () => root);
  await assert.rejects(assets.list());
  await assert.rejects(assets.recordGenerated({ id: 'asset_img_new', prompt: 'new', filename: await assetFile(root, 'asset_img_new') }));
  await assert.rejects(projects.list(), /Project/);
  await assert.rejects(projects.create({ id: 'p_new', name: 'New' }), /Project/);
  assert.equal(await fs.readFile(assetCanonical, 'utf8'), '{malformed');
  assert.match(await fs.readFile(projectCanonical, 'utf8'), /\.\.\/\.\.\/bad/);
});

test('repeated failed promotions leave one settled queue and no duplicate canonical publication', async (t) => {
  const root = await fixture(t);
  const service = createAssetsService(async () => root);
  await service.recordGenerated({ id: 'asset_img_good', prompt: 'good', filename: await assetFile(root, 'asset_img_good') });
  const canonical = path.join(root, 'assets', 'index.json');
  const before = await fs.readFile(canonical);
  const failures = 8;
  fault = { area: 'assets', remaining: failures };
  const results = await Promise.allSettled(Array.from({ length: failures }, async (_, index) => service.recordGenerated({
    id: `asset_img_fail${index}`,
    prompt: `fail ${index}`,
    filename: await assetFile(root, `asset_img_fail${index}`),
  })));
  assert.equal(results.every(result => result.status === 'rejected'), true);
  assert.deepEqual(await fs.readFile(canonical), before);
  fault = undefined;
  assert.deepEqual((await service.list()).map(item => item.id), ['asset_img_good']);
  await assert.rejects(service.flush(), /synthetic assets/);
  await service.recordGenerated({ id: 'asset_img_recovered', prompt: 'recovered', filename: await assetFile(root, 'asset_img_recovered') });
  await service.flush();
  assert.equal(promotions.assets, failures + 2);
  assert.equal((await fs.readdir(path.dirname(canonical))).some(name => name.includes('.tmp-')), false);
});
