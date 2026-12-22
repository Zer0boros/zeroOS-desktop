import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createBioVaultService } from './biovault.js';
import { authoritativeWeight, vaultAnswer } from '../src/lib/zeroos/bioVaultApi.js';
import { buildTimeline, mergeMeasurements, recentTimelineChanges, seriesOf } from '../src/lib/zeroos/biovault.js';

test('BioVault survives a fresh service, validates writes, and verifies copied bytes', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-biovault-test-'));
  try {
    const service = createBioVaultService(async () => root);
    assert.equal((await service.status()).body.heightCm, null);
    await Promise.all([service.saveBody({heightCm: 180}), service.saveBody({weightKg: 80})]);
    const content = Buffer.from('Synthetic acceptance fixture; not a health record.\n');
    await service.importDocument({title: 'Acceptance fixture', originalName:'fixture.txt',source:'Synthetic test',base64:content.toString('base64')});
    await service.flush();
    const restarted = createBioVaultService(async () => root);
    const status = await restarted.status();
    assert.deepEqual(status.body, {heightCm:180,weightKg:80});
    assert.equal(status.bmi, 80 / 1.8 ** 2);
    assert.equal(status.documents.length, 1);
    const doc = status.documents[0];
    assert.equal(doc.hash, createHash('sha256').update(content).digest('hex'));
    assert.deepEqual((await restarted.document(doc.id)).bytes, content);
    for (const input of [{age:40}, {heightCm:0}, {weightKg:-1}, {weightKg:'80'}]) await assert.rejects(restarted.saveBody(input));
    await assert.rejects(restarted.importDocument({title:'x',originalName:'x',source:'x',base64:'!!'}));
    await assert.rejects(restarted.document('../../config.json'));
    await restarted.importDocument({title:'Large fixture',originalName:'large.bin',source:'Synthetic test',base64:Buffer.alloc(1024*1024, 1).toString('base64')});
    assert.match(vaultAnswer(status), /contents have not been extracted/);
    assert.doesNotMatch(vaultAnswer(status), /fracture|diagnosed/);
    await fs.writeFile(path.join(root,'biovault',doc.id), 'tampered');
    await assert.rejects(restarted.document(doc.id), /integrity/);
    await restarted.saveBody({weightKg:null});
    assert.equal((await restarted.status()).bmi,null);
    await fs.writeFile(path.join(root,'biovault','vault.json'), '{corrupt');
    await assert.rejects(restarted.saveBody({heightCm:175}));
    assert.equal(await fs.readFile(path.join(root,'biovault','vault.json'),'utf8'),'{corrupt');
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});

test('BioVault refuses a symlinked store directory', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-biovault-link-test-'));
  try {
    await fs.mkdir(path.join(root,'outside'));
    await fs.symlink(path.join(root,'outside'),path.join(root,'biovault'));
    await assert.rejects(createBioVaultService(async () => root).status(), /symbolic link/);
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});

test('current weight uses the persisted Body profile over an older measurement', () => {
  const current = authoritativeWeight({
    body: { heightCm: 183, weightKg: 82.3 },
    updatedAt: '2026-09-08T18:00:00.000Z',
    bmi: 24.6,
    documents: [],
    measurements: [{
      id: 'manual-old', type: 'weight', values: { kg: 84.1 }, unit: 'kg', date: '2026-08-01', source: 'manual', origin: 'entered', createdAt: 1,
    }],
  });
  assert.deepEqual(current, { kg: 82.3, date: null, source: 'body_profile', precision:'unknown' });
});

test('manual Body weight updates become durable history without duplicating replayed entries', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-biovault-weight-history-test-'));
  try {
    const service = createBioVaultService(async () => root);
    await service.saveBody({ heightCm: 183, weightKg: 82.3 }, { measurementDate: '2026-09-07', measurementId: 'manual-2026-09-07' });
    await service.saveBody({ weightKg: 82.4 }, { measurementDate: '2026-09-11', measurementId: 'manual-2026-09-11' });

    const status = await service.status();
    assert.equal(status.body.weightKg, 82.4);
    assert.equal(status.bmi, 82.4 / (1.83 ** 2));
    assert.deepEqual(status.measurements.map((measurement) => [measurement.date, measurement.values.kg, measurement.source, measurement.origin]), [
      ['2026-09-07', 82.3, 'manual', 'entered'],
      ['2026-09-11', 82.4, 'manual', 'entered'],
    ]);

    const weights = seriesOf(status.measurements, 'weight');
    assert.deepEqual(weights.map((measurement) => [measurement.date, measurement.values.kg]), [['2026-09-07', 82.3], ['2026-09-11', 82.4]]);
    const timeline = buildTimeline(status.measurements, [], [], []);
    const latestChange = recentTimelineChanges(timeline).find((item) => item.title === 'Weight 82.4 kg');
    assert.ok(latestChange);
    assert.equal(latestChange?.date, '2026-09-11');
    assert.equal(latestChange?.source, 'manual');
    assert.equal(latestChange?.origin, 'entered');
    assert.equal(authoritativeWeight(status).kg, 82.4);

    const duplicateView = { ...status.measurements[1] };
    assert.equal(mergeMeasurements(status.measurements, [duplicateView]).length, 2);

    await service.saveBody({ weightKg: 82.4 }, { recordMeasurement: true, measurementDate: '2026-09-11', measurementId: 'manual-2026-09-11' });
    const reloaded = createBioVaultService(async () => root);
    const afterReload = await reloaded.status();
    assert.equal(afterReload.measurements.length, 2);
    assert.deepEqual(afterReload.measurements.map((measurement) => measurement.id), ['manual-2026-09-07', 'manual-2026-09-11']);

    await reloaded.saveBody({ weightKg: 82.4 }, { recordMeasurement: true, measurementDate: '2026-09-12', measurementId: 'manual-2026-09-12' });
    assert.equal((await reloaded.status()).measurements.length, 3);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('legacy Body reads do not invent observations and dedicated weight records preserve ordering', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-biovault-weight-backfill-test-'));
  try {
    const legacyUpdatedAt = '2026-09-08T07:30:00.000Z';
    await fs.mkdir(path.join(root, 'biovault'), { recursive: true });
    await fs.writeFile(path.join(root, 'biovault', 'vault.json'), JSON.stringify({
      schemaVersion: 1,
      body: { heightCm: 183, weightKg: 82.4 },
      updatedAt: legacyUpdatedAt,
      documents: [],
      measurements: [{
        id: 'manual-2026-09-07', type: 'weight', values: { kg: 82.3 }, unit: 'kg', date: '2026-09-07', source: 'manual', origin: 'entered', createdAt: Date.parse('2026-09-07T07:30:00.000Z'),
      }],
    }, null, 2));

    const service = createBioVaultService(async () => root);
    const first = await service.status();
    const backfills = first.measurements.filter((measurement) => measurement.origin === 'profile-backfill');
    assert.equal(backfills.length, 0);

    const persisted = JSON.parse(await fs.readFile(path.join(root, 'biovault', 'vault.json'), 'utf8')) as { measurements: { origin: string }[] };
    assert.equal(persisted.measurements.filter((measurement) => measurement.origin === 'profile-backfill').length, 0);

    const reloaded = createBioVaultService(async () => root);
    const second = await reloaded.status();
    assert.equal(second.measurements.filter((measurement) => measurement.origin === 'profile-backfill').length, 0);
    assert.equal(second.measurements.length, 1);

    await reloaded.saveWeight({ weightKg: 82.5, date: '2026-09-10', time: '08:15', measurementId: 'manual-2026-09-10' });
    const newer = await reloaded.status();
    assert.equal(newer.body.weightKg, 82.5);
    assert.deepEqual(newer.measurements.find((measurement) => measurement.id === 'manual-2026-09-10') && [
      newer.measurements.find((measurement) => measurement.id === 'manual-2026-09-10')?.date,
      newer.measurements.find((measurement) => measurement.id === 'manual-2026-09-10')?.time,
      newer.measurements.find((measurement) => measurement.id === 'manual-2026-09-10')?.origin,
    ], ['2026-09-10', '08:15', 'entered']);

    await reloaded.saveWeight({ weightKg: 81.1, date: '2026-09-01', measurementId: 'manual-2026-09-01' });
    assert.equal((await reloaded.status()).body.weightKg, 82.5);
    await reloaded.saveWeight({ weightKg: 82.5, date: '2026-09-11', measurementId: 'manual-2026-09-11' });
    const final = await reloaded.status();
    assert.equal(final.body.weightKg, 82.5);
    assert.deepEqual([...final.measurements].map((measurement) => measurement.date).sort(), ['2026-09-01', '2026-09-07', '2026-09-10', '2026-09-11']);
    await assert.rejects(reloaded.saveWeight({ weightKg: 82.6, date: '2026-09-12', extra: true }), /Only weight/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
