import assert from 'node:assert/strict';
import test from 'node:test';
import {generateKeyPairSync, randomBytes, sign, type KeyObject} from 'node:crypto';
import {privateListenerFixture} from './privateListener.fixture.js';
import {authenticatorFixture} from './webauthn.fixture.js';
import {enrollmentStatus, EnrollmentStatusLimiter, EnrollmentNonces} from './enrollmentStatus.js';
import {enrollmentStatusMessage} from '../shared/contracts/enrollmentStatus.js';

// Delta 6 on a real identity runtime: the stored browserDigest written by /enroll/finish is what binds the check.
const browser = () => {
  const k = generateKeyPairSync('ec', {namedCurve: 'prime256v1'}), jwk = k.publicKey.export({format: 'jwk'});
  return {key: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url'), privateKey: k.privateKey as KeyObject};
};
test('delta 6 (real identity): pending, then approved after the Mac approves; declined after a decline; another browser gets 404', async t => {
  const f = await privateListenerFixture(t), identity = f.identity, person = (await f.ensurePerson()).id as never; // rb3-r5: a registered person
  const host = await identity.issueHostSession({description: 'delta 6 admin'}), admin = identity.admit(host.token, 'admin')!;
  t.after(() => admin.release());
  const deps = {limiter: new EnrollmentStatusLimiter(), nonces: new EnrollmentNonces(), store: () => identity.snapshot()};
  const join = async () => {
    const b = browser(), invite = await identity.prepareRemoteInvitation(admin, undefined, person), c = await identity.beginRemoteEnrollment(invite.secret, b.key);
    assert.ok(c.userHandle); const auth = authenticatorFixture(c.userHandle, f.authority);
    const done = await identity.finishRemoteEnrollment(c.id, auth.registration(c.challenge) as never);
    return {b, done};
  };
  const check = (b: {key: string; privateKey: KeyObject}, credentialId: string) => {
    const p = {credentialId, browserKey: b.key, at: Date.now(), nonce: randomBytes(16).toString('base64url')};
    const signature = sign('sha256', Buffer.from(enrollmentStatusMessage(f.authority.origin, p)), {key: b.privateKey, dsaEncoding: 'ieee-p1363'}).toString('base64url');
    return enrollmentStatus({header: Buffer.from(JSON.stringify({...p, signature})).toString('base64url'), origin: f.authority.origin, now: Date.now()}, deps);
  };
  const first = await join();
  const r = check(first.b, first.done.id); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((r.body as {data: {status: string}}).data.status, 'pending');
  const other = browser(), foreign = check(other, first.done.id), unknown = check(other, 'A'.repeat(43));
  assert.equal(foreign.status, 404); assert.deepEqual(foreign, unknown, 'another browser on a real pending request looks exactly like an unknown request');
  await identity.approveRemoteCredential(admin, first.done.id, first.done.readBack, undefined, person);
  assert.equal((check(first.b, first.done.id).body as {data: {status: string}}).data.status, 'approved');
  assert.equal(check(other, first.done.id).status, 404, 'still 404 for another browser after approval');
  const second = await join();
  assert.equal((check(second.b, second.done.id).body as {data: {status: string}}).data.status, 'pending');
  assert.equal(check(first.b, second.done.id).status, 404, "the first phone cannot read the second phone's request");
  await identity.revokeRemoteCredential(admin, second.done.id, undefined, person);
  assert.equal((check(second.b, second.done.id).body as {data: {status: string}}).data.status, 'declined');
});
