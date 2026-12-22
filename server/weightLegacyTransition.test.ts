import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { createBioVaultService } from './biovault.js';

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp('/private/tmp/r15a-legacy-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const history = [{id:'older',type:'weight',values:{kg:82.3},unit:'kg',date:'2026-09-07',source:'manual',origin:'entered',createdAt:1}];
  const bytes = JSON.stringify({schemaVersion:1,body:{heightCm:183,weightKg:82.4},updatedAt:'2026-09-12T12:00:00Z',documents:[],measurements:history});
  await fs.mkdir(root+'/biovault');
  const file=root+'/biovault/vault.json';
  await fs.writeFile(file,bytes);
  return {service:createBioVaultService(async()=>root),root,file,bytes,history};
}

test('legacy Body remains current with unknown precision and byte-identical reads',async t=>{
  const f=await fixture(t);
  for(let i=0;i<2;i++) {
    const status=await f.service.status();
    assert.equal(status.body.weightKg,82.4);
    assert.deepEqual(status.currentWeight,{id:'legacy-profile',kg:82.4,date:null,precision:'unknown',source:'legacy'});
    assert.deepEqual(status.measurements,f.history);
    assert.equal(await fs.readFile(f.file,'utf8'),f.bytes);
  }
});

test('height-only edit and reload preserve legacy authority and history',async t=>{
  const f=await fixture(t);
  await f.service.saveBody({heightCm:185});
  const status=await createBioVaultService(async()=>f.root).status();
  assert.equal(status.body.heightCm,185);assert.equal(status.body.weightKg,82.4);
  assert.equal(status.currentWeight?.precision,'unknown');assert.equal(status.currentWeight?.date,null);
  assert.deepEqual(status.measurements,f.history);
  const disk=JSON.parse(await fs.readFile(f.file,'utf8'));
  assert.equal(Object.hasOwn(disk,'currentWeight'),false);
});

test('genuine new observation transitions to stable R15 identity without dating the legacy value',async t=>{
  const f=await fixture(t);
  await f.service.saveBody({heightCm:185});
  await f.service.saveWeight({weightKg:82.5,date:'2026-09-11',measurementId:'new-observation'});
  const status=await f.service.status();
  assert.equal(status.body.weightKg,82.5);assert.equal(status.currentWeight?.id,'new-observation');
  const legacy=status.weightObservations?.find(o=>o.id==='legacy-profile');
  assert.deepEqual(legacy,{id:'legacy-profile',kg:82.4,date:null,precision:'unknown',source:'legacy'});
  assert.deepEqual(status.measurements[0],f.history[0]);
  assert.deepEqual((await createBioVaultService(async()=>f.root).status()).currentWeight,status.currentWeight);
});

test('replaying a pre-existing historical observation is not a new transition',async t=>{
  const f=await fixture(t);
  await f.service.saveBody({weightKg:82.3},{recordMeasurement:true,measurementDate:'2026-09-07',measurementId:'older'});
  await f.service.saveWeight({weightKg:82.3,date:'2026-09-07',measurementId:'older'});
  const status=await createBioVaultService(async()=>f.root).status();
  assert.equal(status.body.weightKg,82.4);assert.equal(status.currentWeight?.precision,'unknown');
  assert.deepEqual(status.measurements,f.history);
});
