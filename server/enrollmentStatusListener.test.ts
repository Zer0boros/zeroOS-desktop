import assert from 'node:assert/strict';
import test from 'node:test';
import {generateKeyPairSync, randomBytes, sign} from 'node:crypto';
import {privateListenerFixture} from './privateListener.fixture.js';
import {authenticatorFixture} from './webauthn.fixture.js';
import {enrollmentStatusMessage} from '../shared/contracts/enrollmentStatus.js';
import {ENROLLMENT_STATUS_IN_FLIGHT} from './privateListener.js';

// Helper2 NEEDS-r6 e2e (adopted by Helper1 r3 with the guard and listener hunks): the real private handler.
test('delta 6 e2e: GET /enrollment/status through the private listener', async t => {
  const f = await privateListenerFixture(t), id = f.identity, person = (await f.ensurePerson()).id as never; // rb3-r5: a registered person
  const host = await id.issueHostSession({description: 'd6 e2e'}), admin = id.admit(host.token, 'admin')!; t.after(() => admin.release());
  const k = generateKeyPairSync('ec', {namedCurve: 'prime256v1'}), jwk = k.publicKey.export({format: 'jwk'});
  const key = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  const invite = await id.prepareRemoteInvitation(admin, undefined, person);
  let r = await f.request('POST', '/enroll/begin', {invitation: invite.secret, browserKey: key}); assert.equal(r.status, 200, r.text);
  const c = r.value.data, auth = authenticatorFixture(c.userHandle, f.authority);
  r = await f.request('POST', '/enroll/finish', {id: c.id, response: auth.registration(c.challenge)}); assert.equal(r.status, 200, r.text);
  const done = r.value.data;
  const header = (credentialId: string, origin = f.authority.origin) => {
    const p = {credentialId, browserKey: key, at: Date.now(), nonce: randomBytes(16).toString('base64url')};
    return Buffer.from(JSON.stringify({...p, signature: sign('sha256', Buffer.from(enrollmentStatusMessage(origin, p)), {key: k.privateKey, dsaEncoding: 'ieee-p1363'}).toString('base64url')})).toString('base64url');
  };
  const get = (h: string | null, extra: Record<string, string | null> = {}) => f.request('GET', '/enrollment/status', {}, {'x-zeroos-enrollment': h, ...extra});
  r = await get(header(done.id)); assert.equal(r.status, 200, r.text); assert.equal(r.value.data.status, 'pending'); assert.deepEqual(Object.keys(r.value.data).sort(), ['checkedAt', 'status']);
  assert.equal(r.headers['Content-Type'] ?? r.headers['content-type'], 'application/json; charset=utf-8');
  r = await get(null); assert.equal(r.status, 401); assert.equal(r.value.code, 'ZEROOS-ENROLL-401');
  r = await get(header(done.id), {origin: null}); assert.equal(r.status, 200, 'a same-origin GET without Origin is served');
  await assert.rejects(get(header(done.id), {origin: 'https://other.home.arpa'}).then(x => { if (x.status !== 200) throw Error(String(x.status)); }), 'a foreign Origin is refused by the guard');
  r = await get(header('A'.repeat(43))); assert.equal(r.status, 404); assert.equal(r.value.code, 'ZEROOS-ENROLL-404');
  r = await f.request('GET', '/enrollment/status?id=' + done.id, {}, {'x-zeroos-enrollment': header(done.id)}); assert.notEqual(r.status, 200, 'no query-string form');
  await id.approveRemoteCredential(admin, done.id, done.readBack, undefined, person);
  r = await get(header(done.id)); assert.equal(r.value.data.status, 'approved');
  for (let i = 0; i < 30 && r.status !== 429; i++) r = await get(header(done.id));
  assert.equal(r.status, 429); assert.match(r.headers['Retry-After'], /^[1-9][0-9]*$/); assert.equal(r.value.code, 'ZEROOS-ENROLL-429');
});

// RB3 r3 (A 01:43 rulings a-c): the route's own in-flight cap, Identity's request status (cancelled or removed reads
// 'declined' at once; no new stored field) and no phone-route 401 ZEROOS-IDENTITY-001 for a phone without a session.
test('RB3 r3 (A 01:43): /enrollment/status reads Identity\'s request status; cancelled and removed read declined; never ZEROOS-IDENTITY-001', async t => {
  const f = await privateListenerFixture(t), id = f.identity, person = (await f.ensurePerson()).id as never; // rb3-r5: a registered person
  const host = await id.issueHostSession({description: 'd6 r3'}), admin = id.admit(host.token, 'admin')!; t.after(() => admin.release());
  const k = generateKeyPairSync('ec', {namedCurve: 'prime256v1'}), jwk = k.publicKey.export({format: 'jwk'});
  const key = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  const enroll = async () => {
    const invite = await id.prepareRemoteInvitation(admin, undefined, person);
    let r = await f.request('POST', '/enroll/begin', {invitation: invite.secret, browserKey: key}); assert.equal(r.status, 200, r.text);
    const c = r.value.data, auth = authenticatorFixture(c.userHandle, f.authority);
    r = await f.request('POST', '/enroll/finish', {id: c.id, response: auth.registration(c.challenge)}); assert.equal(r.status, 200, r.text);
    return {invite, done: r.value.data as {id: string; readBack: string}};
  };
  const header = (credentialId: string) => {
    const p = {credentialId, browserKey: key, at: Date.now(), nonce: randomBytes(16).toString('base64url')};
    return Buffer.from(JSON.stringify({...p, signature: sign('sha256', Buffer.from(enrollmentStatusMessage(f.authority.origin, p)), {key: k.privateKey, dsaEncoding: 'ieee-p1363'}).toString('base64url')})).toString('base64url');
  };
  const status = async (credentialId: string, extra: Record<string, string | null> = {}) => {
    const r = await f.request('GET', '/enrollment/status', {}, {'x-zeroos-enrollment': header(credentialId), ...extra});
    assert.equal(r.status, 200, r.text); assert.deepEqual(Object.keys(r.value.data).sort(), ['checkedAt', 'status']); return r.value.data.status as string;
  };
  assert.equal(ENROLLMENT_STATUS_IN_FLIGHT, 4, 'its own small in-flight cap, apart from the auth routes and the ordinary slots');
  assert.equal(id.remoteRequestStatus('A'.repeat(43)), null, 'unknown id: null (the route keeps its 404)');
  // (b) cancelled: the invitation is revoked after /enroll/finish (epoch/invitation mismatch). Helper2's snapshot mapping
  // alone reads 'pending' until expiry; Identity's status reads 'declined' at once.
  const one = await enroll();
  assert.equal(await status(one.done.id), 'pending'); assert.equal(id.remoteRequestStatus(one.done.id), 'pending');
  await id.revokeRemoteInvitation(admin, one.invite.id, undefined, person);
  assert.equal(id.remoteRequestStatus(one.done.id), 'declined');
  assert.equal(await status(one.done.id), 'declined', 'a cancelled request reads declined straight away');
  // (c) removal after approval reads the same wording as a decline (no new stored field).
  const two = await enroll();
  // A waiting phone has no session: a stale well-formed cookie and a signed-looking phone proof on this route change nothing
  // (it is not a phone route, so never 401 ZEROOS-IDENTITY-001).
  const stale = {cookie: '__Host-zeroos_personal=' + 'A'.repeat(43)};
  const r = await f.request('GET', '/enrollment/status', {}, {'x-zeroos-enrollment': header(two.done.id), ...stale});
  assert.equal(r.status, 200, r.text); assert.equal(r.value.data.status, 'pending'); assert.equal(r.value.code, undefined);
  await id.approveRemoteCredential(admin, two.done.id, two.done.readBack, undefined, person);
  assert.equal(await status(two.done.id), 'approved'); assert.equal(id.remoteRequestStatus(two.done.id), 'approved');
  await id.revokeRemoteCredential(admin, two.done.id, undefined, person);
  assert.equal(await status(two.done.id), 'declined', 'removed after approval: same wording as a decline');
  // A Mac decline of a pending request also reads declined (unchanged mapping).
  const three = await enroll();
  await id.revokeRemoteCredential(admin, three.done.id, undefined, person);
  assert.equal(await status(three.done.id), 'declined'); assert.equal(id.remoteRequestStatus(three.done.id), 'declined');
  // Bad proof: Helper2's own 401 code, never the phone-route sign-out code.
  const bad = await f.request('GET', '/enrollment/status', {}, {'x-zeroos-enrollment': 'x', ...stale});
  assert.equal(bad.status, 401); assert.equal(bad.value.code, 'ZEROOS-ENROLL-401');
});
