import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { createBioVaultService } from './biovault.js';
import { parseAppleHealthStream } from './appleHealth.js';
import { authoritativeWeight } from '../src/lib/zeroos/bioVaultApi.js';
import { selectWeight, type WeightObservation } from '../shared/contracts/weight.js';

async function fixture() {
 const root = await fs.mkdtemp('/private/tmp/r15-test-');
 return {root, service:createBioVaultService(async()=>root)};
}
test('Sep 10 observation, Sep 12 height mutation, Sep 11 observation selects Sep 11', async t => {
 const {root,service}=await fixture(); t.after(()=>fs.rm(root,{recursive:true,force:true}));
 t.mock.method(Date,'now',()=>Date.parse('2026-09-10T12:00:00Z'));
 await service.saveWeight({weightKg:80,date:'2026-09-10',measurementId:'sep10'});
 t.mock.method(Date,'now',()=>Date.parse('2026-09-12T12:00:00Z'));
 await service.saveBody({heightCm:180});
 await service.saveWeight({weightKg:79,date:'2026-09-11',measurementId:'sep11'});
 const status=await service.status(); assert.equal(status.body.weightKg,79);
 assert.equal(authoritativeWeight(status).date,'2026-09-11');
 assert.equal(status.updatedAt,'2026-09-12T12:00:00.000Z');
});
test('backdated profile weight entries select observation chronology and preserve equal-valued IDs and retry',async t=>{
 const {root,service}=await fixture(); t.after(()=>fs.rm(root,{recursive:true,force:true}));
 for(const [id,date,kg] of [['new','2026-09-11',79],['old','2026-09-10',80],['equal','2026-09-09',79]] as const)
  await service.saveBody({weightKg:kg},{recordMeasurement:true,measurementDate:date,measurementId:id});
 assert.equal((await service.status()).body.weightKg,79);
 await service.saveBody({weightKg:80},{recordMeasurement:true,measurementDate:'2026-09-10',measurementId:'old'});
 const status=await service.status(); assert.equal(status.measurements.length,3);assert.equal(status.body.weightKg,79);
 assert.deepEqual(status.measurements.map(m=>m.id),['new','old','equal']);
 assert.equal((await createBioVaultService(async()=>root).status()).currentWeight?.id,'new');
});
test('precise Health instants survive parsing and order across offset/midnight boundaries',async()=>{
 const xml='<HealthData>'+[
  ['2026-09-11 23:45:00 -0200','81'],['2026-09-12 01:00:00 +0000','82'],
 ].map(([startDate,value])=>`<Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Synthetic Watch" unit="kg" value="${value}" startDate="${startDate}" endDate="${startDate}"/>`).join('')+'</HealthData>';
 const parsed=await parseAppleHealthStream((async function*(){yield xml;})());
 assert.equal(parsed.weightObservations.length,2);assert.equal(selectWeight(parsed.weightObservations)?.kg,81);
 assert.equal(selectWeight(parsed.weightObservations)?.instant,'2026-09-11 23:45:00 -0200');
 assert.ok(parsed.weightObservations.every(o=>o.sourceName==='Synthetic Watch'&&o.precision==='instant'));
});
test('date-only same-day ambiguity uses stable ID without creating an instant',async t=>{
 const {root,service}=await fixture();t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await service.saveWeight({weightKg:80,date:'2026-09-11',measurementId:'z'});
 await service.saveWeight({weightKg:79,date:'2026-09-11',measurementId:'a'});
 const current=(await service.status()).currentWeight!;
 assert.equal(current.id,'a');assert.equal(current.precision,'date');assert.equal(current.instant,undefined);
 assert.equal(current.localTime,undefined);assert.equal(current.date,'2026-09-11');
});
test('manual and Health compete by observation chronology; same-day ambiguous manual precedence remains',async t=>{
 const {root,service}=await fixture();t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await service.saveWeight({weightKg:80,date:'2026-09-10',measurementId:'manual'});
 const health:WeightObservation={id:'health',kg:79,date:'2026-09-11',instant:'2026-09-11T12:00:00Z',precision:'instant',source:'apple_health',sourceName:'Synthetic'};
 await service.recordAppleWeights([health]);assert.equal((await service.status()).body.weightKg,79);
 await service.recordAppleWeights([health]);assert.equal((await service.status()).weightObservations?.length,2);
 await service.saveWeight({weightKg:78,date:'2026-09-11',measurementId:'same-day'});
 assert.equal((await service.status()).currentWeight?.source,'manual');
 await service.saveWeight({weightKg:77,date:'2026-09-12',measurementId:'next-day'});
 assert.equal((await service.status()).body.weightKg,77);
});
test('legacy profile mutation date is not converted into an observation and reading does not rewrite bytes',async t=>{
 const {root,service}=await fixture();t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await fs.mkdir(root+'/biovault');
 const bytes=JSON.stringify({schemaVersion:1,body:{heightCm:180,weightKg:80},updatedAt:'2026-09-12T12:00:00Z',documents:[],measurements:[]});
 await fs.writeFile(root+'/biovault/vault.json',bytes);
 const status=await service.status();assert.equal(status.currentWeight?.precision,'unknown');
 assert.equal(status.currentWeight?.date,null);assert.equal(authoritativeWeight(status).date,null);
 assert.equal(status.measurements.length,0);assert.equal(await fs.readFile(root+'/biovault/vault.json','utf8'),bytes);
});
test('height-only mutation preserves selected observation and historical daily inputs',async t=>{
 const {root,service}=await fixture();t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await service.saveWeight({weightKg:80,date:'2026-09-10',time:'08:30',measurementId:'timed'});
 const before=await service.status();await service.saveBody({heightCm:190});const after=await service.status();
 assert.deepEqual(after.currentWeight,before.currentWeight);assert.deepEqual(after.measurements,before.measurements);
 assert.equal(after.currentWeight?.precision,'local-time');assert.equal(after.currentWeight?.instant,undefined);
});
test('a weight observed through a present-time profile edit retains the real instant',async t=>{
 const {root,service}=await fixture();t.after(()=>fs.rm(root,{recursive:true,force:true}));
 t.mock.method(Date,'now',()=>Date.parse('2026-09-11T23:59:59.123Z'));
 await service.saveBody({weightKg:80});const current=(await service.status()).currentWeight!;
 assert.equal(current.instant,'2026-09-11T23:59:59.123Z');assert.equal(current.precision,'instant');
});

test('same-day precise observations use instants without source priority overriding time',()=>{
 const earlier:WeightObservation={id:'manual',kg:80,date:'2026-09-11',precision:'instant',instant:'2026-09-11T09:00:00Z',source:'manual'};
 const later:WeightObservation={id:'health',kg:79,date:'2026-09-11',precision:'instant',instant:'2026-09-11T10:00:00Z',source:'apple_health'};
 assert.equal(selectWeight([later,earlier])?.id,'health');assert.equal(selectWeight([earlier,later])?.id,'health');
});

test('ambiguous mixed precision is insertion-order independent and old backfill precision remains unknown',async t=>{
 const records:WeightObservation[]=[
  {id:'z',kg:80,date:'2026-09-11',precision:'date',source:'manual'},
  {id:'a',kg:81,date:'2026-09-11',precision:'local-time',localTime:'08:00',source:'manual'},
  {id:'b',kg:82,date:'2026-09-11',precision:'local-time',localTime:'09:00',source:'manual'},
 ];
 for (const order of [records,[...records].reverse(),[records[1],records[0],records[2]]]) assert.equal(selectWeight(order)?.id,'a');
 const {root,service}=await fixture();t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.mkdir(root+'/biovault');
 const legacy={schemaVersion:1,body:{heightCm:180,weightKg:80},updatedAt:'2026-09-12T12:00:00Z',documents:[],profileBackfillVersion:1,
 measurements:[{id:'old-backfill',type:'weight',values:{kg:80},unit:'kg',date:'2026-09-12',source:'manual',origin:'profile-backfill',createdAt:1}]};
 const bytes=JSON.stringify(legacy);await fs.writeFile(root+'/biovault/vault.json',bytes);
 assert.equal((await service.status()).currentWeight?.precision,'unknown');
 assert.equal((await service.status()).currentWeight?.date,null);
 assert.equal(await fs.readFile(root+'/biovault/vault.json','utf8'),bytes);
});
