// Synthetic host/native confirmation only; actual writer, parser and capture fence.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {registeredAdmissionFixture} from './registeredAdmission.fixture.js';
import {readIdentityCheckpoint} from './identity.js';
// RB3 r6 B2: the separate management-foundation setup is removed; the first registered provision writes the registered-store shape.
test('first and later registered provisions remain canonical for the owning capture fence',async t=>{
 const f=await registeredAdmissionFixture(t,undefined,{},[]);
 for(const stage of ['first','later']){
  await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Synthetic '+stage+' account',expectedRevision:f.identity.snapshot()!.revision});
  const stored=(await readIdentityCheckpoint(f.root))!.store;
  assert.ok(JSON.stringify(stored)===JSON.stringify(f.identity.snapshot()),stage+' must match the fresh canonical reader');
  const fence=await f.identity.beginBackupCapture(f.root);try{fence.assertCurrent();}finally{fence.release();}
 }
});
test('capture still refuses actual durable state divergence after canonical provisioning',async t=>{
 const f=await registeredAdmissionFixture(t,undefined,{},[]);
 await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Synthetic account',expectedRevision:f.identity.snapshot()!.revision});
 const file=path.join(f.root,'identity/store.json'),value=JSON.parse(await fs.readFile(file,'utf8'));value.revision++;await fs.writeFile(file,JSON.stringify(value));
 await assert.rejects(f.identity.beginBackupCapture(f.root),/durable state does not match/);
});
