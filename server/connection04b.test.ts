// Step-04b author tests (Connection04b) complementing Z's W62-r02 suites: exact-set boundaries the fixture matrix does not name.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {authenticatorFixture} from './webauthn.fixture.js';
import {verifyPersonalAuthentication,verifyPersonalRegistration} from './webauthn.js';
import {parseRemoteIdentity} from './identityRemoteStore.js';
import {credentials} from './ios04b.fixture.js';

const RP='zeroos.home.arpa',WEB=`https://${RP}:8443`,NATIVE=`https://${RP}`;
const challenge=()=>randomBytes(32).toString('base64url');
async function registers(clientOrigin:string,profile:{origin:string;rpId:string}){
 const a=authenticatorFixture(undefined,{origin:clientOrigin,rpId:RP}),c=challenge();
 try{await verifyPersonalRegistration(a.registration(c),c,a.userHandle,profile);return true;}catch{return false;}
}
async function authenticates(clientOrigin:string,profile:{origin:string;rpId:string}){
 const a=authenticatorFixture(undefined,{origin:profile.origin,rpId:RP}),reg=challenge(),c=challenge();
 const key=await verifyPersonalRegistration(a.registration(reg),reg,a.userHandle,profile);
 try{await verifyPersonalAuthentication(a.authentication(c,{origin:clientOrigin}),c,key,profile);return true;}catch{return false;}
}
test('PC1: the accepted clientData set is exactly {web origin, https://<rpId>}; no other port of the RP host is added',async()=>{
 const legacy={origin:WEB,rpId:RP};
 assert.equal(await registers(WEB,legacy),true);assert.equal(await registers(NATIVE,legacy),true);
 for(const o of [`https://${RP}:444`,`https://${RP}:8442`,`https://${RP}:18443`,`https://${RP}:443`])assert.equal(await registers(o,legacy),false,o);
 const portless={origin:NATIVE,rpId:RP};
 assert.equal(await registers(NATIVE,portless),true,'D04b-3 collapse keeps the one origin');
 for(const o of [WEB,`https://${RP}:444`,`https://${RP}:443`])assert.equal(await registers(o,portless),false,`portless profile never adds ${o}`);
});
test('PC1: assertion verification uses the same exact set',async()=>{
 const legacy={origin:WEB,rpId:RP};
 assert.equal(await authenticates(WEB,legacy),true);assert.equal(await authenticates(NATIVE,legacy),true);
 for(const o of [`https://${RP}:444`,`https://${RP}:443`])assert.equal(await authenticates(o,legacy),false,o);
});
test('PC7(a): stored per-credential handles must decode to exactly 32 bytes; legacy rows may share the envelope handle',()=>{
 const base=structuredClone(credentials.envelopes.pc7a) as unknown as {userHandle:string;credentials:{userHandle:string}[]};
 assert.doesNotThrow(()=>parseRemoteIdentity(structuredClone(base)));
 for(const n of [16,31,33,64]){const e=structuredClone(base);e.credentials[0].userHandle=randomBytes(n).toString('base64url');assert.throws(()=>parseRemoteIdentity(e),/remote-credential/,`${n}-byte handle`);}
 const padded=structuredClone(base);padded.credentials[0].userHandle=randomBytes(32).toString('base64');assert.throws(()=>parseRemoteIdentity(padded),/remote-credential/,'non-base64url handle');
 assert.doesNotThrow(()=>parseRemoteIdentity(structuredClone(credentials.envelopes.legacy)),'legacy rows share the envelope handle');
 assert.doesNotThrow(()=>parseRemoteIdentity(structuredClone(credentials.envelopes.legacyHandleOnOneRow)));
});
