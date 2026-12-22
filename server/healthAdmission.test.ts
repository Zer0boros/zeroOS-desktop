import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHealthAdmissionGate, HealthAdmissionRefusal, HealthSourceError } from './healthAdmission.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBioVaultService } from './biovault.js';
import { createAppleHealthService } from './appleHealth.js';

const policy = Object.freeze({
  revision: 'synthetic-v1', manifestBytes: 1024, vaultBytes: 512,
  metaBytes: 512, dailyBytes: 1024, workoutsBytes: 1024,
  sourceBytes: 3072, materializedBytes: 3072, contextBytes: 2048,
  envelopeBytes: 4096, concurrent: 1, deadlineMs: 5000,
});

test('an unarmed production gate refuses before any Health source is read', () => {
  const gate = createHealthAdmissionGate();
  assert.throws(() => gate.acquire(), (error: unknown) =>
    error instanceof HealthAdmissionRefusal && error.stage === 'policy');
});

test('a test profile is injected and exactly one simultaneous permit is owned', () => {
  const gate = createHealthAdmissionGate(policy);
  const permit = gate.acquire();
  assert.throws(() => gate.acquire(), (error: unknown) =>
    error instanceof HealthAdmissionRefusal && error.stage === 'concurrency');
  permit.release();
  const next = gate.acquire();
  next.release();
});

test('accounting refuses at a byte boundary without overflow or negative totals', () => {
  const permit = createHealthAdmissionGate(policy).acquire();
  permit.account('source', 3072);
  assert.throws(() => permit.account('source', 1), (error: unknown) =>
    error instanceof HealthAdmissionRefusal && error.stage === 'source');
  assert.throws(() => permit.account('source', -1), /safe non-negative/);
  assert.throws(() => permit.account('source', Number.MAX_SAFE_INTEGER), (error: unknown) =>
    error instanceof HealthAdmissionRefusal && error.stage === 'source');
  permit.release();
});

test('UTF-8 and exact envelope bytes are independently accounted', () => {
  const permit = createHealthAdmissionGate({...policy, contextBytes: 4, envelopeBytes: 12}).acquire();
  permit.appendContext('é');
  permit.appendContext('é');
  assert.equal(permit.used.contextBytes, 4);
  assert.throws(() => permit.appendContext('a'), (error: unknown) =>
    error instanceof HealthAdmissionRefusal && error.stage === 'context');
  permit.checkEnvelope('{"é":1}\n');
  assert.equal(permit.used.envelopeBytes, 9);
  assert.throws(() => permit.checkEnvelope('x'.repeat(13)), (error: unknown) =>
    error instanceof HealthAdmissionRefusal && error.stage === 'envelope');
  permit.release();
});

test('canonical BioVault and Health preflight bounds run before full materialization', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'b02-admission-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const vault = createBioVaultService(async () => root);
  await vault.saveBody({heightCm: 180});
  const health = createAppleHealthService(async () => root);
  const xml = path.join(root, 'synthetic.xml');
  await fs.writeFile(xml, '<HealthData><Record type="HKQuantityTypeIdentifierStepCount" sourceName="Synthetic" unit="count" value="12" startDate="2026-09-24 10:00:00 +0000"/><Workout workoutActivityType="HKWorkoutActivityTypeCycling" duration="30" durationUnit="min" sourceName="Synthetic" startDate="2026-09-24 11:00:00 +0000"/></HealthData>');
  await health.importFile(xml, 'synthetic.xml');
  const small = createHealthAdmissionGate({...policy, vaultBytes: 1}).acquire();
  await assert.rejects(vault.preflightAnswer(small), (error: unknown) => error instanceof HealthAdmissionRefusal && error.stage === 'source');
  small.release();
  const materialization = createHealthAdmissionGate({...policy, vaultBytes:100000, sourceBytes:100000, materializedBytes:1}).acquire();
  const boundedVault = await vault.preflightAnswer(materialization);
  await assert.rejects(boundedVault.materialize(), (error: unknown) => error instanceof HealthAdmissionRefusal && error.stage === 'materialization');
  materialization.release();
  const permit = createHealthAdmissionGate({...policy, sourceBytes: 100000, materializedBytes: 100000, dailyBytes: 1, workoutsBytes: 100000, metaBytes: 100000, vaultBytes: 100000}).acquire();
  await assert.rejects(health.preflightAnswer(permit), (error: unknown) => error instanceof HealthAdmissionRefusal && error.stage === 'source');
  permit.release();
  const admitted = createHealthAdmissionGate({...policy, sourceBytes: 100000, materializedBytes: 100000, dailyBytes: 100000, workoutsBytes: 100000, metaBytes: 100000, vaultBytes: 100000, manifestBytes: 100000}).acquire();
  const vaultSource = await vault.preflightAnswer(admitted);
  const healthSource = await health.preflightAnswer(admitted);
  const v = await vaultSource.materialize();
  const h = await healthSource.materialize();
  assert.equal(v.data.body.heightCm, 180);
  assert.equal(h.data.daily[0].steps, 12);
  assert.equal(h.data.workouts.length, 1);
  await vaultSource.confirm();
  await healthSource.confirm();
  admitted.release();
});

test('a changed BioVault snapshot is refused and malformed canonical JSON is a distinct source error', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'b02-source-change-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const vault=createBioVaultService(async()=>root);
  await vault.saveBody({heightCm:180});
  const permit=createHealthAdmissionGate({...policy,vaultBytes:100000,sourceBytes:100000,materializedBytes:100000}).acquire();
  const bound=await vault.preflightAnswer(permit);
  await vault.saveBody({heightCm:181});
  await assert.rejects(bound.materialize(),(error:unknown)=>error instanceof HealthAdmissionRefusal&&error.stage==='source_changed');
  permit.release();
  const malformedPermit=createHealthAdmissionGate({...policy,vaultBytes:100000,sourceBytes:100000,materializedBytes:100000}).acquire();
  await fs.writeFile(path.join(root,'biovault','vault.json'),'{malformed');
  const malformed=await vault.preflightAnswer(malformedPermit);
  await assert.rejects(malformed.materialize(),(error:unknown)=>error instanceof HealthSourceError);
  malformedPermit.release();
});

test('a newly published Health generation cannot be claimed as the admitted generation', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'b02-generation-change-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,'biovault'));
  const xml=path.join(root,'synthetic.xml');
  await fs.writeFile(xml,'<HealthData><Record type="HKQuantityTypeIdentifierStepCount" sourceName="Synthetic" unit="count" value="12" startDate="2026-09-24 10:00:00 +0000"/></HealthData>');
  const health=createAppleHealthService(async()=>root);
  await health.importFile(xml,'synthetic.xml');
  const permit=createHealthAdmissionGate({...policy,manifestBytes:100000,sourceBytes:100000,materializedBytes:100000,metaBytes:100000,dailyBytes:100000,workoutsBytes:100000}).acquire();
  const bound=await health.preflightAnswer(permit);
  const admitted=await bound.materialize();
  assert.equal(admitted.data.daily[0].steps,12);
  await fs.writeFile(xml,'<HealthData><Record type="HKQuantityTypeIdentifierStepCount" sourceName="Synthetic" unit="count" value="13" startDate="2026-09-24 10:00:00 +0000"/></HealthData>');
  await health.importFile(xml,'synthetic.xml');
  await assert.rejects(bound.confirm(),(error:unknown)=>error instanceof HealthAdmissionRefusal&&error.stage==='source_changed');
  permit.release();
});
