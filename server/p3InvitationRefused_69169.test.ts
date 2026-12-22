/** 69169 B5 (server LOW-1): a phone's /enroll/begin with a refused invitation gets one machine code and one plain line. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {p3PrivateFixture,p3Client,p3Peer} from './p3Private.fixture.js';
import {P3_INVITATION_REFUSED_CODE,P3_INVITATION_REFUSED_COPY} from './privateListener.js';

const refused={ok:false,code:'ZEROOS-ENROLL-401',error:{message:"This invitation isn't working. Contact your Admin."}};

test('B5: the reply constants are the ERROR-MANUAL ZP-220 code and the plain copy',()=>{
 assert.equal(P3_INVITATION_REFUSED_CODE,'ZEROOS-ENROLL-401');
 assert.equal(P3_INVITATION_REFUSED_COPY,"This invitation isn't working. Contact your Admin.");
 assert.doesNotMatch(P3_INVITATION_REFUSED_COPY,/mac|device|iphone|passkey/i);
});

test('B5: an invite already used by one phone, redeemed from another phone, gets ZEROOS-ENROLL-401 and never says who used it',async t=>{
 const f=await p3PrivateFixture(t),used=await f.enroll();
 const other=f.a.issue({stableId:'fixture-node-other',nodeKey:'nodekey:'+'b'.repeat(64),tag:p3Peer.tag}),phone=p3Client(input=>f.invoke(input,other.handle));
 const before=f.identity.snapshot(),r=await phone.begin(used.invitation.secret);
 assert.equal(r.status,401,r.text);assert.deepEqual(r.value,refused);
 for(const secret of [f.accounts[0].id,f.accounts[0].displayName,p3Peer.stableId,used.done.credentialId,used.invitation.id])assert.ok(!r.text.includes(secret));
 assert.deepEqual(f.identity.snapshot(),before);
 // The same phone that used it, a cancelled/unknown invite: the very same body (no oracle for used vs unknown).
 const again=await f.client.begin(used.invitation.secret),unknown=await phone.begin(randomBytes(32).toString('base64url'));
 assert.equal(again.status,401);assert.equal(again.text,r.text);assert.equal(unknown.status,401);assert.equal(unknown.text,r.text);
 assert.deepEqual(f.identity.snapshot(),before);
});

test('B5: a bad bootstrap proof keeps the opaque 403 (only invitation refusals get the code)',async t=>{
 const f=await p3PrivateFixture(t),invitation=await f.identity.prepareDeviceInvitation(f.admin,f.accounts[0].id,f.binding);
 const bad=await f.client.request('POST','/enroll/begin',{kind:'device-key',invitation:invitation.secret,browserKey:f.client.proofKey.spki},{'x-zeroos-bootstrap':'AAAA'});
 assert.equal(bad.status,403,bad.text);assert.equal(bad.value.code,undefined);
 const ok=await f.client.begin(invitation.secret);assert.equal(ok.status,200,ok.text);
});
