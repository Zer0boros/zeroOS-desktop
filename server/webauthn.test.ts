import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {verifyPersonalRegistration,verifyPersonalAuthentication} from './webauthn.js';
import {authenticatorFixture} from './webauthn.fixture.js';
const challenge=()=>randomBytes(32).toString('base64url');
test('real verifier accepts synthetic none enrollment and signed UV authentication',async()=>{
 const f=authenticatorFixture(),c=challenge();const key=await verifyPersonalRegistration(f.registration(c),c,f.userHandle,LEGACY_PRIVATE_AUTHORITY);
 assert.equal(key.id,f.id);assert.equal(key.userHandle,f.userHandle);
 assert.equal((await verifyPersonalAuthentication(f.authentication(c),c,key,LEGACY_PRIVATE_AUTHORITY)).counter,1);
});
test('strict client boundary refuses every cross-origin/topOrigin form for both ceremonies',async()=>{
 const f=authenticatorFixture(),c=challenge(),key=await verifyPersonalRegistration(f.registration(c),c,f.userHandle,LEGACY_PRIVATE_AUTHORITY);
 for(const extra of [{crossOrigin:true},{crossOrigin:true,topOrigin:'https://zeroos.home.arpa:8443'},{topOrigin:'https://zeroos.home.arpa:8443'},{crossOrigin:'false'},{origin:'https://wrong.home.arpa:8443'},{challenge:challenge()}]){
  await assert.rejects(verifyPersonalRegistration(f.registration(c,extra),c,f.userHandle,LEGACY_PRIVATE_AUTHORITY),/Passkey refused/);
  await assert.rejects(verifyPersonalAuthentication(f.authentication(c,extra),c,key,LEGACY_PRIVATE_AUTHORITY),/Passkey refused/);
 }
});
test('real verifier refuses missing presence/verification and wrong RP',async()=>{
 const f=authenticatorFixture(),c=challenge(),key=await verifyPersonalRegistration(f.registration(c),c,f.userHandle,LEGACY_PRIVATE_AUTHORITY);
 for(const flags of [0,1,4]){
  await assert.rejects(verifyPersonalRegistration(f.registration(c,{},flags|64),c,f.userHandle,LEGACY_PRIVATE_AUTHORITY));
  await assert.rejects(verifyPersonalAuthentication(f.authentication(c,{},flags),c,key,LEGACY_PRIVATE_AUTHORITY));
 }
 await assert.rejects(verifyPersonalRegistration(f.registration(c,{},0x45,'wrong.home.arpa'),c,f.userHandle,LEGACY_PRIVATE_AUTHORITY));
 await assert.rejects(verifyPersonalAuthentication(f.authentication(c,{},5,1,'wrong.home.arpa'),c,key,LEGACY_PRIVATE_AUTHORITY));
});
test('credential and userHandle substitution, replay counter and signature tampering refuse',async()=>{
 const f=authenticatorFixture(),other=authenticatorFixture(),c=challenge(),key=await verifyPersonalRegistration(f.registration(c),c,f.userHandle,LEGACY_PRIVATE_AUTHORITY);
 await assert.rejects(verifyPersonalAuthentication(other.authentication(c),c,key,LEGACY_PRIVATE_AUTHORITY));
 for(const userHandle of [other.userHandle,undefined,'']){
  const r=f.authentication(c);r.response.userHandle=userHandle;await assert.rejects(verifyPersonalAuthentication(r,c,key,LEGACY_PRIVATE_AUTHORITY));
 }
 await assert.rejects(verifyPersonalAuthentication(f.authentication(c),c,{...key,counter:1},LEGACY_PRIVATE_AUTHORITY));
 const r=f.authentication(c);r.response.signature=Buffer.alloc(64).toString('base64url');await assert.rejects(verifyPersonalAuthentication(r,c,key,LEGACY_PRIVATE_AUTHORITY));
});
test('adapter never fetches metadata and refuses oversized or malformed ceremony',async()=>{
 const saved=globalThis.fetch;globalThis.fetch=async()=>{throw Error('Network forbidden');};
 try{const f=authenticatorFixture(),c=challenge();await verifyPersonalRegistration(f.registration(c),c,f.userHandle,LEGACY_PRIVATE_AUTHORITY);
 const r=f.registration(c);r.response.clientDataJSON='a'.repeat(100000);await assert.rejects(verifyPersonalRegistration(r,c,f.userHandle,LEGACY_PRIVATE_AUTHORITY));
 }finally{globalThis.fetch=saved;}
});
