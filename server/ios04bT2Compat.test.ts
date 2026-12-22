// 04b-t2 optional pins from X 04b review I-5/I-6.
//  - R-P6 (D04b-1, exact string match): a fully upper-cased web or native origin is refused for both create and get, under
//    the legacy authority and under a stored profile authority.
//  - S3 (D04b-4/D04b-8): a mixed store whose legacy envelope handle is not 32 bytes (the reader admits up to 86 base64url
//    characters) still loads; the legacy-handle row and a 04b per-credential row both sign in after a restart.
// Synthetic keys and in-process transport only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {authenticatorFixture} from './webauthn.fixture.js';
import {verifyPersonalAuthentication,verifyPersonalRegistration} from './webauthn.js';
import {LEGACY,listener04b,openStore,type StoreJson} from './ios04b.fixture.js';
import {durableIdentityIO} from './identity.js';

const ch=()=>randomBytes(32).toString('base64url');
type Profile={origin:string;rpId:string};
async function create(clientOrigin:string,p:Profile){const a=authenticatorFixture(undefined,{origin:clientOrigin,rpId:p.rpId}),c=ch();try{await verifyPersonalRegistration(a.registration(c),c,a.userHandle,p);return true;}catch{return false;}}
async function get(clientOrigin:string,p:Profile){const a=authenticatorFixture(undefined,p),r=ch(),c=ch(),key=await verifyPersonalRegistration(a.registration(r),r,a.userHandle,p);try{await verifyPersonalAuthentication(a.authentication(c,{origin:clientOrigin}),c,key,p);return true;}catch{return false;}}

test('04b-t2 P6 D04b-1: fully upper-cased origins are refused under exact string match (create and get, legacy and profile authority)',async()=>{
 const profile={origin:'https://alpha.example.test:8443',rpId:'alpha.example.test'};
 for(const p of [LEGACY,profile]){
  const native=`https://${p.rpId}`;
  for(const f of [create,get]){
   assert.equal(await f(p.origin,p),true,`${f.name}: web origin accepted (control)`);assert.equal(await f(native,p),true,`${f.name}: native origin accepted (control)`);
   for(const o of [p.origin.toUpperCase(),native.toUpperCase()])assert.equal(await f(o,p),false,`${f.name} must refuse ${o}`);
  }
 }
});

// rb3-r5 ruling 16: 04b-t2 S3 seeded a store-level owner envelope as one of the two row kinds; that kind no longer exists; deleted.
