import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {MANAGEMENT_MARKER,parseManagementMarker} from '../shared/contracts/personalManagement.js';
import {registeredAdmissionFixture} from './registeredAdmission.fixture.js';

// Ruling 16/19/20 (rb3-r6 B1): the registered-store marker names no account. Only {version:1,state:'inactive'} parses; the
// earlier marker that named the removed account, a version-2 marker and any other shape are refused (fail closed, no migration).
const RETIRED=['owner','personal'].join('-');
test('management marker version 1 parses; the retired principal-carrying marker, version 2 and other shapes are refused',()=>{
 const v1={version:1,state:'inactive'};
 assert.deepEqual(parseManagementMarker(v1),v1);
 assert.notEqual(parseManagementMarker(v1),v1,'returns a copy');
 assert.deepEqual({...MANAGEMENT_MARKER},v1);assert.ok(Object.isFrozen(MANAGEMENT_MARKER));
 const retired={version:1,principal:RETIRED,state:'inactive'},v2={version:2,state:'active',revision:3,grants:['users.list']};
 for(const v of [retired,{...retired,principal:['stud','io'].join('')},v2,{...v2,state:'revoked',grants:[]},{...v1,version:2},{...v1,state:'active'},{...v1,extra:1},null,undefined,[]])
  assert.throws(()=>parseManagementMarker(v),(e:unknown)=>e instanceof Error&&e.message==='management');
});
test('a fresh registered store writes the neutral marker (no principal) on disk',async t=>{
 const f=await registeredAdmissionFixture(t,undefined,{},['Synthetic A']);
 const raw=await fs.readFile(path.join(f.root,'identity','store.json'),'utf8'),disk=JSON.parse(raw) as {management?:unknown};
 assert.deepEqual(disk.management,{version:1,state:'inactive'});assert.equal(raw.includes(RETIRED),false,'the retired id is not written');
 assert.deepEqual(f.identity.snapshot()!.management,{version:1,state:'inactive'});
});
