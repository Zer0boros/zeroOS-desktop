import assert from 'node:assert/strict';
import { test, afterEach } from 'node:test';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { rootIdentity } from './lifecycleStoreIO.js';
import { rootDataFacts, sameDirectory, sameRepository, sameRoot, setVolumeSourceForTesting, stableIdentity, stableRepository, verifiedRootData, type VolumeFacts } from './fsIdentity.js';
import { parseRootDataVolume } from '../shared/contracts/fsIdentity.js';
import { renumbered, renumberedRepository, simulateRootDataVolume, SIMULATED_UUID } from './fsIdentity.fixture.js';

const exec = promisify(execFile);
const temp = () => fs.mkdtemp(path.join(os.tmpdir(), 'fs-identity-'));
afterEach(() => setVolumeSourceForTesting(undefined));

test('without a bound helper every capture stays boot-scoped v1 and v2 records refuse', async () => {
  setVolumeSourceForTesting(null);
  const dir = await temp(), now = await rootIdentity(dir);
  assert.deepEqual(stableIdentity(now), now);
  assert.equal(verifiedRootData(), null);
  assert.equal(sameDirectory({ ...now, volume: { kind: 'root-data', uuid: SIMULATED_UUID } }, now), false);
  assert.equal(sameDirectory(now, now), true);
});

test('v2 survives simulated device renumbering; v1 keeps exact legacy semantics', async () => {
  simulateRootDataVolume();
  const dir = await temp(), now = await rootIdentity(dir), record = stableIdentity(now);
  assert.deepEqual(record.volume, { kind: 'root-data', uuid: SIMULATED_UUID });
  assert.equal(sameRoot(renumbered(record), now), true);
  assert.equal(sameRoot(renumbered(now), now), false, 'legacy v1 still refuses a renumbered device');
  assert.equal(sameRoot(now, now), true, 'legacy v1 unchanged in the same boot');
});

test('replacement, changed UUID, other path, symlink and wrong mount facts refuse', async () => {
  const sim = simulateRootDataVolume();
  const parent = await temp(), dir = path.join(parent, 'p'); await fs.mkdir(dir);
  const record = stableIdentity(await rootIdentity(dir));
  await fs.rename(dir, dir + '.old'); await fs.mkdir(dir);
  assert.equal(sameRoot(renumbered(record), await rootIdentity(dir)), false, 'replaced folder (new inode)');
  await fs.rmdir(dir); await fs.rename(dir + '.old', dir);
  assert.equal(sameRoot(renumbered(record), await rootIdentity(dir)), true);
  assert.equal(sameRoot(record, { ...(await rootIdentity(dir)), path: dir + '-moved' }), false, 'other path');
  sim.setUuid('AAAAAAAA-2222-4333-8444-555555555555');
  assert.equal(sameRoot(record, await rootIdentity(dir)), false, 'different Data volume UUID');
  const link = path.join(parent, 'link'); await fs.symlink(dir, link);
  assert.equal(stableIdentity({ path: link, dev: record.dev, ino: record.ino }).volume, undefined, 'symlink is never captured as v2');
  for (const change of [{ owner: 501 }, { flagsExt: 0 }, { flags: 0x1000 | 0x40000000 }, { flags: 0x1000 | 0x1 }, { flags: 0x1000 | 0x200 }, { flags: 0 }, { apfs: false }, { systemDataMount: false }] as Partial<VolumeFacts>[]) {
    simulateRootDataVolume({ facts: (target, base) => target === record.path ? { ...base, ...change } : base });
    assert.equal(stableIdentity(await rootIdentity(dir)).volume, undefined, JSON.stringify(change));
  }
  simulateRootDataVolume({ facts: (target, base) => target === '/System/Volumes/Data' ? { ...base, owner: 501 } : base });
  assert.equal(verifiedRootData(), null, 'Data volume not mounted by the system');
  assert.equal(sameRoot(record, await rootIdentity(dir)), false);
});

test('mount-over or clone in this boot has another device and refuses', async () => {
  simulateRootDataVolume();
  const dir = await temp(), now = await rootIdentity(dir), record = stableIdentity(now);
  assert.equal(sameDirectory(record, { dev: now.dev + 10, ino: now.ino }), false, 'different current device (mount-over / clone)');
  assert.equal(sameDirectory(record, { dev: now.dev, ino: now.ino + 1 }), false);
});

test('repository identity is v2 only when both directories are eligible', async () => {
  simulateRootDataVolume();
  const repo = await temp(), common = path.join(repo, '.git'); await fs.mkdir(common);
  const [a, b] = [await rootIdentity(repo), await rootIdentity(common)];
  const observed = { path: a.path, device: a.dev, inode: a.ino, commonPath: b.path, commonDevice: b.dev, commonInode: b.ino };
  const record = stableRepository(observed);
  assert.equal(record.volume?.uuid, SIMULATED_UUID);
  assert.equal(sameRepository(renumberedRepository(record), a, b), true);
  assert.equal(sameRepository(renumberedRepository(observed), a, b), false);
  simulateRootDataVolume({ facts: (target, base) => target === b.path ? { ...base, owner: 501 } : base });
  assert.equal(stableRepository(observed).volume, undefined);
});

test('closed volume parser', () => {
  assert.deepEqual(parseRootDataVolume({ kind: 'root-data', uuid: SIMULATED_UUID }), { kind: 'root-data', uuid: SIMULATED_UUID });
  for (const bad of [null, {}, { kind: 'external', uuid: SIMULATED_UUID }, { kind: 'root-data', uuid: 'aaaaaaaa-2222-4333-8444-555555555555' }, { kind: 'root-data', uuid: SIMULATED_UUID, extra: 1 }]) assert.throws(() => parseRootDataVolume(bad));
});

test('native helper: compiles strictly, binds by hash, reports the real system Data volume', async () => {
  const dir = await temp(), binary = path.join(dir, 'zeroos-volume-identity');
  await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2', new URL('./native/zeroos-volume-identity.c', import.meta.url).pathname, '-o', binary]);
  await fs.chmod(binary, 0o700);
  const sha = createHash('sha256').update(await fs.readFile(binary)).digest('hex');
  const saved = [process.env.ZEROOS_VOLUME_IDENTITY_PATH, process.env.ZEROOS_VOLUME_IDENTITY_SHA256];
  try {
    process.env.ZEROOS_VOLUME_IDENTITY_PATH = binary; process.env.ZEROOS_VOLUME_IDENTITY_SHA256 = '0'.repeat(64);
    assert.equal(verifiedRootData(), null, 'hash mismatch never binds');
    process.env.ZEROOS_VOLUME_IDENTITY_SHA256 = sha;
    const root = verifiedRootData();
    assert.ok(root && /^[0-9A-F-]{36}$/.test(root.uuid));
    const work = await rootIdentity(dir);
    assert.equal(stableIdentity(work).volume?.uuid, root.uuid);
    assert.equal(stableIdentity(await rootIdentity('/')).volume, undefined, 'sealed System volume shares st_dev but is not root-data');
    const out = JSON.parse((await exec(binary, ['/System/Volumes/Data'])).stdout) as VolumeFacts;
    assert.equal(rootDataFacts(out), true);
    assert.deepEqual(JSON.parse((await exec(binary, ['relative'])).stdout), { available: false });
  } finally {
    if (saved[0] === undefined) delete process.env.ZEROOS_VOLUME_IDENTITY_PATH; else process.env.ZEROOS_VOLUME_IDENTITY_PATH = saved[0];
    if (saved[1] === undefined) delete process.env.ZEROOS_VOLUME_IDENTITY_SHA256; else process.env.ZEROOS_VOLUME_IDENTITY_SHA256 = saved[1];
  }
});

test('native helper: real disk-image mount-over and concurrent clone are never root-data (opt-in)', { skip: process.env.ZEROOS_VOLUME_DMG_TEST !== '1' }, async () => {
  const dir = await temp(), binary = path.join(dir, 'vid');
  await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2', new URL('./native/zeroos-volume-identity.c', import.meta.url).pathname, '-o', binary]);
  const sha = createHash('sha256').update(await fs.readFile(binary)).digest('hex');
  process.env.ZEROOS_VOLUME_IDENTITY_PATH = binary; process.env.ZEROOS_VOLUME_IDENTITY_SHA256 = sha;
  const granted = path.join(dir, 'granted'), clone = path.join(dir, 'clone'); await fs.mkdir(granted); await fs.mkdir(clone);
  const record = stableIdentity(await rootIdentity(granted));
  assert.ok(record.volume);
  const image = path.join(dir, 'a.dmg');
  await exec('/usr/bin/hdiutil', ['create', '-quiet', '-size', '32m', '-fs', 'APFS', '-volname', 'ZTEST', image]);
  await exec('/bin/cp', ['-c', image, image + '.clone.dmg']);
  try {
    await exec('/usr/bin/hdiutil', ['attach', '-quiet', '-nobrowse', '-owners', 'on', '-mountpoint', granted, image]);
    await exec('/usr/bin/hdiutil', ['attach', '-quiet', '-nobrowse', '-owners', 'on', '-mountpoint', clone, image + '.clone.dmg']);
    const over = await rootIdentity(granted), copy = await rootIdentity(clone);
    assert.equal(sameRoot(record, over), false, 'mount-over refused');
    assert.equal(stableIdentity(over).volume, undefined, 'user-mounted image is not root-data');
    assert.equal(stableIdentity(copy).volume, undefined, 'clone is not root-data');
    const facts = [over, copy].map(x => JSON.parse(execFileSync(binary, [x.path], { encoding: 'utf8' })) as VolumeFacts);
    assert.equal(facts[0].uuid, facts[1].uuid, 'clones share a UUID: UUID alone is insufficient');
    assert.notEqual(facts[0].owner, 0);
  } finally {
    for (const m of [granted, clone]) await exec('/usr/bin/hdiutil', ['detach', '-quiet', m]).catch(() => undefined);
  }
  try { assert.equal(sameRoot(record, await rootIdentity(granted)), true, 'original folder valid again after unmount'); }
  finally { delete process.env.ZEROOS_VOLUME_IDENTITY_PATH; delete process.env.ZEROOS_VOLUME_IDENTITY_SHA256; }
});
