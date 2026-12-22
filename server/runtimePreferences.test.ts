import assert from 'node:assert/strict';
import test from 'node:test';
import {realpathSync} from 'node:fs';
import {mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRuntimePreferences} from './runtimePreferences.js';
import {effectiveReplyMode, replyQueueEnabled} from './parallelReplies.js';
import {codingWorkMemoryBlocked, defaultRamLimits, modelFitsWithReserve, modelLoadAdmission, modelLoadReserveGb} from '../shared/contracts/runtimePreferences.js';

const GIB = 1024 ** 3;
const owner = () => {};

async function setup(t: test.TestContext, memory = 24) {
  const parent = await mkdtemp(path.join(realpathSync(tmpdir()), 'zeroos-runtime-prefs-'));
  t.after(() => rm(parent, {recursive:true, force:true}));
  const directory = path.join(parent, 'settings');
  const create = () => createRuntimePreferences({directory:() => directory, totalMemory:()=>memory*GIB});
  return {create, directory, file:path.join(directory, 'runtime-preferences.json'), parent};
}

const DEFAULT_ROWS = [
  [24, [4, 6, 8, 6, .5]],
  [36, [4.5, 6.75, 9, 6, .5]],
  [64, [8, 9, 12, 6, .75]],
  [128, [8, 12, 16, 8, 1]],
  [256, [10, 16, 24, 12, 1]],
] as const;

test('fresh and reset RAM settings use the approved defaults on each Mac tier', async t => {
  for (const [memory, limits] of DEFAULT_ROWS) {
    const {create} = await setup(t, memory);
    const store = create();
    const fresh = (await store.get()).ram;
    assert.deepEqual(Object.values(fresh.defaults), [...limits]);
    assert.deepEqual(fresh.limits, fresh.defaults);
    assert.equal(fresh.adaptive, true);
    assert.equal(Object.hasOwn(fresh, 'enabled'), false, 'there is no RAM policy off state');
    await store.update({ram:{adaptive:false}}, owner);
    await store.update({ram:{thresholds:{sustainedSwapThresholdGb:0}}}, owner);
    const reset = (await store.update({ram:{thresholds:null}}, owner)).ram;
    assert.deepEqual(reset.limits, fresh.defaults);
    assert.equal(reset.adaptive, true, 'Restore defaults returns to Adaptive');
  }
});

test('defaults interpolate between tiers, retain small-machine floors and cap above 256 GiB', () => {
  const fields = (totalGb:number) => Object.values(defaultRamLimits(totalGb));
  assert.deepEqual(fields(8), [1.33, 2, 2.67, 1, .17]);
  assert.deepEqual(fields(1), [1, 1.5, 2, .5, .13]);
  assert.deepEqual(fields(20), [3.33, 5, 6.67, 4, .42]);
  assert.deepEqual(fields(48), [6, 7.71, 10.29, 6, .61]);
  assert.deepEqual(fields(96), [8, 10.5, 14, 7, .88]);
  assert.deepEqual(fields(192), [9, 14, 20, 10, 1]);
  assert.deepEqual(fields(512), [10, 16, 24, 12, 1]);
});

test('Manual values persist, Adaptive ON shows the defaults while keeping them, and a new store recovers both', async t => {
  const {create, file} = await setup(t);
  const store = create();
  assert.equal(Object.hasOwn(await store.get(), 'parallelReplies'), false, 'R2: no reply mode in the settings view');
  assert.equal(store.cached().imageIdleUnloadEnabled, true);
  const seen: unknown[] = [];
  const stop = store.subscribe(view => seen.push(view));
  await Promise.all([
    store.update({ram:{adaptive:false}}, owner),
    store.update({ram:{thresholds:{highHeadroomGb:7}}}, owner),
    store.update({imageIdleUnloadEnabled:false}, owner),
  ]);
  stop();
  const restarted = create();
  const fresh = await restarted.get();
  assert.deepEqual(fresh.ram.limits, {...defaultRamLimits(24), highHeadroomGb:7});
  assert.equal(fresh.ram.adaptive, false);
  assert.equal(fresh.imageIdleUnloadEnabled, false);
  assert.equal(seen.length, 3);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
    ram:{adaptive:false,thresholdShares:{highHeadroomGb:7 / 24}}, imageIdleUnloadEnabled:false,
  });
  const adaptive = await restarted.update({ram:{adaptive:true}}, owner);
  assert.deepEqual(adaptive.ram.limits, defaultRamLimits(24), 'Adaptive ON resolves to this Mac’s defaults');
  const manualAgain = await restarted.update({ram:{adaptive:false}}, owner);
  assert.equal(manualAgain.ram.limits.highHeadroomGb, 7, 'turning Adaptive off again brings back the Manual values');
});

test('Adaptive ON refuses edits to individual limits', async t => {
  const {create, file} = await setup(t);
  const store = create();
  await store.update({imageIdleUnloadEnabled:false}, owner);
  const before = await readFile(file, 'utf8');
  await assert.rejects(store.update({ram:{thresholds:{highHeadroomGb:7}}}, owner), /Turn off Adaptive/);
  await assert.rejects(store.update({ram:{enabled:false}}, owner), /valid runtime setting/, 'the old policy switch is gone');
  await assert.rejects(store.update({ram:{adaptive:false, thresholds:{highHeadroomGb:7}}}, owner), /RAM setting/);
  assert.equal(await readFile(file, 'utf8'), before);
});

test('invalid limits and lost authority leave the previous byte-exact preferences', async t => {
  const {create, file} = await setup(t);
  const store = create();
  await store.update({ram:{adaptive:false}}, owner);
  await store.update({ram:{thresholds:{sustainedSwapThresholdGb:0}}}, owner);
  const before = await readFile(file, 'utf8');
  for (const patch of [
    {ram:{thresholds:{emergencyReserveGb:9}}},
    {ram:{thresholds:{swapRiseThresholdGb:Infinity}}},
    {ram:{thresholds:{highHeadroomGb:-1}}},
    {ram:{thresholds:{optionalLoadHeadroomGb:24.1}}},
    {ram:{thresholds:{other:1}}},
    {parallelReplies:'auto',imageIdleUnloadEnabled:false},
  ]) await assert.rejects(store.update(patch, owner));
  let checks = 0;
  await assert.rejects(store.update({imageIdleUnloadEnabled:false}, () => {
    if (++checks >= 4) throw new Error('Owner access ended');
  }), /access ended/);
  assert.equal(await readFile(file, 'utf8'), before);
  assert.equal((await store.get()).ram.limits.sustainedSwapThresholdGb, 0);
});

test('an unsafe preferences file cannot be read or overwritten and bad bytes restore the protective runtime defaults', async t => {
  const {create, file, parent} = await setup(t);
  const store = create();
  await store.update({ram:{adaptive:false}}, owner);
  await rm(file);
  const other = path.join(parent, 'private-fixture');
  await writeFile(other, '{"ram":{"adaptive":false}}', {mode:0o600});
  await symlink(other, file);
  await assert.rejects(store.get(), /unavailable/);
  assert.equal(store.cached().ram.adaptive, true);
  assert.deepEqual(store.cached().ram.limits, defaultRamLimits(24));
  await assert.rejects(store.update({imageIdleUnloadEnabled:false}, owner), /unavailable/);
  assert.equal(await readFile(other, 'utf8'), '{"ram":{"adaptive":false}}');
});

test('copied Manual preferences keep their proportions on a larger Mac', async t => {
  const {create, directory, file} = await setup(t);
  await create().update({ram:{adaptive:false}}, owner);
  await create().update({ram:{thresholds:{highHeadroomGb:7, sustainedSwapThresholdGb:0}}}, owner);
  const saved = await readFile(file, 'utf8');
  const moved = (memory:number) => createRuntimePreferences({directory:() => directory, totalMemory:() => memory*GIB});
  const on36 = (await moved(36).get()).ram;
  assert.deepEqual(on36.limits, {...defaultRamLimits(36), highHeadroomGb:10.5, optionalLoadHeadroomGb:10.5, sustainedSwapThresholdGb:0});
  const on256 = moved(256);
  const beforeUpdate = (await on256.get()).ram;
  assert.deepEqual(beforeUpdate.limits, {...defaultRamLimits(256), highHeadroomGb:74.67, optionalLoadHeadroomGb:74.67, sustainedSwapThresholdGb:0});
  assert.equal(beforeUpdate.defaults.optionalLoadHeadroomGb, 24);
  assert.equal(beforeUpdate.adaptive, false);
  assert.equal(await readFile(file, 'utf8'), saved);
  const edited = await on256.update({imageIdleUnloadEnabled:false}, owner);
  assert.deepEqual(edited.ram, beforeUpdate);
  await assert.rejects(on256.update({ram:{thresholds:{optionalLoadHeadroomGb:20}}}, owner), /increasing order/);
  const reset = await on256.update({ram:{thresholds:null}}, owner);
  assert.deepEqual(reset.ram.limits, defaultRamLimits(256));
  assert.equal(reset.ram.adaptive, true);
  assert.equal(reset.imageIdleUnloadEnabled, false);
});

// 69191 upgrade migration. Only a12937f/161fbae builds wrote runtime-preferences.json; b69190 had no such file.
async function upgraded(t: test.TestContext, saved: unknown, memory = 24) {
  const {create, file} = await setup(t, memory);
  await create().update({imageIdleUnloadEnabled:true}, owner);
  const bytes = JSON.stringify(saved) + '\n';
  await writeFile(file, bytes, {mode:0o600});
  const store = create();
  const view = await store.get();
  assert.equal(await readFile(file, 'utf8'), bytes, 'reading never rewrites the file');
  return {store, view, file, bytes};
}

test('migration: fresh install is Adaptive with the defaults and creates no file', async t => {
  const {create, file} = await setup(t);
  const view = await create().get();
  assert.equal(view.ram.adaptive, true);
  assert.deepEqual(view.ram.limits, defaultRamLimits(24));
  await assert.rejects(readFile(file, 'utf8'), /ENOENT/);
});

test('migration: an upgrade with no custom values is Adaptive', async t => {
  for (const saved of [
    {ram:{enabled:true}, imageIdleUnloadEnabled:false},
    {ram:{thresholdShares:{highHeadroomGb:6 / 24, emergencyReserveGb:4 / 24}}},
    {parallelReplies:'serial'},
    {},
  ]) {
    const {view, store, file} = await upgraded(t, saved);
    assert.equal(view.ram.adaptive, true, JSON.stringify(saved));
    assert.deepEqual(view.ram.limits, defaultRamLimits(24));
    await store.update({imageIdleUnloadEnabled:true}, owner);
    const written = JSON.parse(await readFile(file, 'utf8'));
    if (written.ram) assert.equal(written.ram.adaptive, true);
    assert.equal(Object.hasOwn(written.ram ?? {}, 'enabled'), false);
  }
});

test('migration: an upgrade with custom values is Manual and keeps the values exactly', async t => {
  const shares = {highHeadroomGb:7 / 24, optionalLoadHeadroomGb:0.4123456789};
  const {view, store, file} = await upgraded(t, {ram:{enabled:true, thresholdShares:shares}, imageIdleUnloadEnabled:false});
  assert.equal(view.ram.adaptive, false);
  assert.equal(view.ram.limits.highHeadroomGb, 7);
  assert.equal(view.ram.limits.optionalLoadHeadroomGb, Math.round(0.4123456789 * 24 * 100) / 100);
  assert.equal(view.ram.limits.emergencyReserveGb, defaultRamLimits(24).emergencyReserveGb);
  assert.equal(view.imageIdleUnloadEnabled, false);
  await store.update({imageIdleUnloadEnabled:true}, owner);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {ram:{adaptive:false, thresholdShares:shares}, imageIdleUnloadEnabled:true});
});

test('migration: an upgrade with zero values is Manual and keeps the zeros', async t => {
  const shares = {sustainedSwapThresholdGb:0, swapRiseThresholdGb:0, optionalLoadHeadroomGb:0};
  const {view, store, file} = await upgraded(t, {ram:{thresholdShares:shares}}, 256);
  assert.equal(view.ram.adaptive, false);
  assert.equal(view.ram.limits.sustainedSwapThresholdGb, 0);
  assert.equal(view.ram.limits.swapRiseThresholdGb, 0);
  assert.equal(view.ram.limits.optionalLoadHeadroomGb, 0);
  assert.equal(view.ram.limits.highHeadroomGb, 16);
  await store.update({imageIdleUnloadEnabled:false}, owner);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).ram, {adaptive:false, thresholdShares:shares});
});

test('migration: a saved RAM policy Off becomes Manual with its saved values and every bound enforced', async t => {
  const plain = await upgraded(t, {ram:{enabled:false}});
  assert.equal(plain.view.ram.adaptive, false, 'policy Off without custom values: Manual at the defaults');
  assert.deepEqual(plain.view.ram.limits, defaultRamLimits(24));
  assert.equal(Object.hasOwn(plain.view.ram, 'enabled'), false);
  const shares = {emergencyReserveGb:40 / 256, optionalLoadHeadroomGb:0, swapRiseThresholdGb:0};
  const custom = await upgraded(t, {ram:{enabled:false, thresholdShares:shares}, parallelReplies:'serial'}, 256);
  assert.equal(custom.view.ram.adaptive, false);
  assert.deepEqual(custom.view.ram.limits, {
    ...defaultRamLimits(256), emergencyReserveGb:40, highHeadroomGb:40, optionalLoadHeadroomGb:0, swapRiseThresholdGb:0,
  });
  const edited = await custom.store.update({ram:{thresholds:{sustainedSwapThresholdGb:0}}}, owner);
  assert.equal(edited.ram.limits.emergencyReserveGb, 40);
  assert.deepEqual(JSON.parse(await readFile(custom.file, 'utf8')),
    {ram:{adaptive:false, thresholdShares:{...shares, sustainedSwapThresholdGb:0}}}, 'enabled and parallelReplies are dropped on write');
});

test('migration: an explicit Adaptive choice wins over saved Manual values', async t => {
  const {view, store} = await upgraded(t, {ram:{adaptive:true, enabled:false, thresholdShares:{highHeadroomGb:7 / 24}}});
  assert.equal(view.ram.adaptive, true);
  assert.deepEqual(view.ram.limits, defaultRamLimits(24));
  assert.equal((await store.update({ram:{adaptive:false}}, owner)).ram.limits.highHeadroomGb, 7);
});

test('R2 guard: a saved serial/off/auto mode resolves to Automatic, other settings survive, and no write can set a mode', async t => {
  const previous = process.env.ZEROOS_PARALLEL_REPLIES;
  t.after(() => {
    if (previous === undefined) delete process.env.ZEROOS_PARALLEL_REPLIES;
    else process.env.ZEROOS_PARALLEL_REPLIES = previous;
  });
  delete process.env.ZEROOS_PARALLEL_REPLIES;
  for (const mode of ['serial', 'off', 'auto', 'bogus']) {
    const {create, file, directory} = await setup(t);
    await create().update({imageIdleUnloadEnabled:false}, owner);
    const saved = JSON.stringify({ram:{thresholdShares:{highHeadroomGb:7 / 24}}, parallelReplies:mode, imageIdleUnloadEnabled:false}) + '\n';
    await writeFile(file, saved, {mode:0o600});
    const store = create();
    const view = await store.get();
    assert.equal(Object.hasOwn(view, 'parallelReplies'), false, mode);
    assert.equal(view.ram.limits.highHeadroomGb, 7, mode);
    assert.equal(view.imageIdleUnloadEnabled, false, mode);
    assert.equal(await readFile(file, 'utf8'), saved, 'reading never rewrites the file');
    assert.equal(effectiveReplyMode(), 'auto', mode);
    assert.equal(replyQueueEnabled(), true);
    for (const value of ['auto', 'serial', 'off']) {
      await assert.rejects(store.update({parallelReplies:value}, owner), /automatic/);
    }
    assert.equal(await readFile(file, 'utf8'), saved);
    await store.update({imageIdleUnloadEnabled:true}, owner);
    const written = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(Object.hasOwn(written, 'parallelReplies'), false, 'the next write drops the legacy mode');
    assert.deepEqual(written.ram, {adaptive:false, thresholdShares:{highHeadroomGb:7 / 24}});
    assert.ok(directory);
  }
  process.env.ZEROOS_PARALLEL_REPLIES = 'serial';
  assert.equal(effectiveReplyMode(), 'serial', 'the admin launch escape hatch still works');
  delete process.env.ZEROOS_PARALLEL_REPLIES;
});

// 206 fix 4 (Owner, plan item 4): one model-load rule, "model + reserve", with the reserve set per Mac size.
test('206 fix 4: the model reserve is 4 GB on a 24 GB Mac and follows the per-size emergency reserve column', () => {
  const reserves = [8, 16, 24, 36, 64, 128, 256].map(gb => [gb, modelLoadReserveGb(defaultRamLimits(gb))]);
  assert.deepEqual(reserves, [[8, 1.33], [16, 2.67], [24, 4], [36, 4.5], [64, 8], [128, 8], [256, 10]]);
  const mac24 = defaultRamLimits(24);
  // The Owner's example: 7.5 GB free and a 3 GB model loads (3 + 4 = 7).
  assert.equal(modelFitsWithReserve(3, 7.5, mac24), true);
  assert.equal(modelFitsWithReserve(3.5, 7.5, mac24), true, 'exactly the reserve left still fits');
  assert.equal(modelFitsWithReserve(3.6, 7.5, mac24), false);
  // A Manual reserve of 0 turns the check off; an unreadable number never admits.
  assert.equal(modelFitsWithReserve(7.5, 7.5, {...mac24, emergencyReserveGb: 0}), true);
  for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
    assert.equal(modelFitsWithReserve(3, 7.5, {...mac24, emergencyReserveGb: bad}), false, String(bad));
  }
  assert.equal(modelFitsWithReserve(Number.NaN, 7.5, mac24), false);
  assert.equal(modelFitsWithReserve(3, Number.NaN, mac24), false);
});

// 206 review F1/F3: the load's swap checks use the same per-Mac reserve, and they stay in force.
test('206 F1/F3: heavy steady swap no longer brings back the 8 GB rule; rising, missing or swap-plus-shortfall still refuse', () => {
  const mac24 = defaultRamLimits(24), mac256 = defaultRamLimits(256);
  const reading = (headroomGb: number, usedGb: number | null, rising = false, policy = mac24) =>
    ({headroomGb, swapRisingFast: rising, swap: {usedGb}, policy});
  // F1: 6.5 GB of steady swap (over the 6 GB limit) with 7.5 GB free: 3 + 4 still fits.
  assert.equal(modelLoadAdmission(reading(7.5, 6.5), 3), 'fits');
  assert.equal(modelLoadAdmission(reading(20, 13, false, mac256), 5), 'fits', '256 GB: 20 free, 13 swap, 5 GB model');
  // Heavy swap and a load that would leave less than the reserve: refused because of swap.
  assert.equal(modelLoadAdmission(reading(7.5, 6.5), 3.6), 'swap');
  // The same shortfall without heavy swap is plain memory.
  assert.equal(modelLoadAdmission(reading(7.5, 0), 3.6), 'short');
  // F3: swap rising fast refuses whatever the free memory; a rise limit of 0 turns that check off.
  assert.equal(modelLoadAdmission(reading(20, 1, true), 3), 'swap');
  assert.equal(modelLoadAdmission(reading(20, 1, true, {...mac24, swapRiseThresholdGb: 0}), 3), 'fits');
  // F3: no swap reading while a swap limit is on: the load cannot be confirmed.
  assert.equal(modelLoadAdmission({headroomGb: 20, swapRisingFast: false, policy: mac24}, 3), 'unconfirmed');
  assert.equal(modelLoadAdmission(reading(20, null), 3), 'unconfirmed');
});

// 206 review F2: a "high" level caused by a loaded model that still leaves the reserve free does not stop Coding work.
test('206 F2: Coding work waits only below the per-Mac reserve, when critical, or while swap rises fast', () => {
  const mac24 = defaultRamLimits(24);
  const status = (pressureLevel: string, headroomGb?: number, swapRisingFast = false, policy: object = mac24) =>
    ({pressureLevel, headroomGb, swapRisingFast, policy});
  assert.equal(codingWorkMemoryBlocked(status('high', 4.5)), false, '24 GB: a model left 4.5 GB free');
  assert.equal(codingWorkMemoryBlocked(status('high', 12, false, defaultRamLimits(256))), false, '256 GB: one load left 12 GB free');
  assert.equal(codingWorkMemoryBlocked(status('normal', 12)), false);
  assert.equal(codingWorkMemoryBlocked(status('elevated', 7)), false);
  assert.equal(codingWorkMemoryBlocked(status('critical', 3.9)), true);
  assert.equal(codingWorkMemoryBlocked(status('critical', 12)), true, 'critical from heavy swap');
  assert.equal(codingWorkMemoryBlocked(status('high', 5, true)), true, 'high because swap is rising');
  assert.equal(codingWorkMemoryBlocked(status('high', 3.9)), true, 'below the reserve');
  assert.equal(codingWorkMemoryBlocked({pressureLevel: 'high'}), true, 'an unreadable reading waits');
  assert.equal(codingWorkMemoryBlocked(status('high', 4.5, false, {})), true, 'no reserve known: waits');
});
