import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash, generateKeyPairSync, randomBytes, sign, type KeyObject} from 'node:crypto';
import type {IdentityStore} from './identity.js';
import {enrollmentStatus, EnrollmentStatusLimiter, EnrollmentNonces, type EnrollmentStatusDeps} from './enrollmentStatus.js';
import {enrollmentStatusMessage, ENROLLMENT_STATUS_HEADER} from '../shared/contracts/enrollmentStatus.js';

const NOW = 1_800_000_000_000, ORIGIN = 'https://zeroos.home.arpa:8443';
type Browser = {key: string; privateKey: KeyObject};
const browser = (): Browser => {
  const k = generateKeyPairSync('ec', {namedCurve: 'prime256v1'}), jwk = k.publicKey.export({format: 'jwk'});
  return {key: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url'), privateKey: k.privateKey};
};
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const ANN = browser(), BOB = browser(), OWNER = browser(), ANN2 = browser(), STRANGER = browser();
const cred = (id: string, b: Browser, state: 'pending' | 'active' | 'revoked', expiresAt = NOW + 600_000) =>
  ({id, publicKey: 'pk', userHandle: 'uh-' + id, counter: 0, transports: [], backedUp: false, deviceType: 'singleDevice', state, revision: 1,
    browserDigest: digest(b.key), readBack: 'f'.repeat(64), invitationId: 'inv-' + id, expiresAt, epoch: 1, generation: 2});
const env = (credentials: unknown[]) => ({version: 2, revision: 1, blocked: false, userHandle: 'u', credentials, invitations: []});
const STORE = {schemaVersion: 5, kind: 'zeroos-identity', storeId: 's', epoch: 1, revision: 1, authRun: {generation: 2, state: 'open', openedAt: null, closedAt: null}, recovery: null, activity: [],
  remote: env([cred('owner-wait', OWNER, 'pending')]),
  accounts: [{id: 'mac-admin', template: 'Mac admin', displayName: 'Admin', lifecycle: 'active', reason: null, hold: null, revision: 1},
    {id: 'user-a', template: 'User', displayName: 'Ann', lifecycle: 'pending-confirmation', reason: null, hold: null, revision: 3, partitionId: 'p-a',
      remote: env([cred('ann-wait', ANN, 'pending'), cred('ann-ok', ANN2, 'active'), cred('ann-no', ANN, 'revoked'), cred('ann-late', ANN, 'pending', NOW - 1), cred('ann-edge', ANN, 'pending', NOW)])},
    {id: 'user-b', template: 'User', displayName: 'Bob', lifecycle: 'active', reason: null, hold: null, revision: 3, partitionId: 'p-b', remote: env([cred('bob-wait', BOB, 'pending')])}],
} as unknown as IdentityStore;

type Proof = {credentialId: string; browserKey: string; at: number; nonce: string; signature: string};
const proof = (b: Browser, credentialId: string, o: Partial<Proof> & {origin?: string; signWith?: Browser} = {}): Proof => {
  const p = {credentialId, browserKey: o.browserKey ?? b.key, at: o.at ?? NOW, nonce: o.nonce ?? randomBytes(16).toString('base64url')};
  const signature = o.signature ?? sign('sha256', Buffer.from(enrollmentStatusMessage(o.origin ?? ORIGIN, p)), {key: (o.signWith ?? b).privateKey, dsaEncoding: 'ieee-p1363'}).toString('base64url');
  return {...p, signature};
};
const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const fresh = (): EnrollmentStatusDeps & {reads: number} => {
  const d = {reads: 0, limiter: new EnrollmentStatusLimiter(), nonces: new EnrollmentNonces(), store: () => { d.reads++; return structuredClone(STORE); }};
  return d;
};
const ask = (header: string | undefined, d = fresh(), now = NOW) => enrollmentStatus({header, origin: ORIGIN, now}, d);
const status = (r: {body: unknown}) => (r.body as {data: {status: string}}).data.status;

test('delta 6: the waiting phone gets only its own status: {ok, data:{status, checkedAt}} and nothing else', () => {
  const r = ask(encode(proof(ANN, 'ann-wait')));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {ok: true, data: {status: 'pending', checkedAt: new Date(NOW).toISOString()}});
  assert.equal(ENROLLMENT_STATUS_HEADER, 'x-zeroos-enrollment');
});

test('delta 6: state mapping: pending, active = approved, revoked = declined, past its review time = expired (at the deadline too)', () => {
  assert.equal(status(ask(encode(proof(ANN, 'ann-wait')))), 'pending');
  assert.equal(status(ask(encode(proof(ANN2, 'ann-ok')))), 'approved');
  assert.equal(status(ask(encode(proof(ANN, 'ann-no')))), 'declined');
  assert.equal(status(ask(encode(proof(ANN, 'ann-late')))), 'expired');
  assert.equal(status(ask(encode(proof(ANN, 'ann-edge')))), 'expired', 'identity treats expiresAt <= now as expired');
  assert.equal(ask(encode(proof(OWNER, 'owner-wait'))).status, 404, 'rb3-r5 (Ruling 16): a request in the removed store-level envelope is not served');
});

test('delta 6: another device or another person cannot query it: foreign is exactly like unknown (404, same body)', () => {
  const unknown = ask(encode(proof(STRANGER, 'no-such-credential')));
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.body, {ok: false, code: 'ZEROOS-ENROLL-404', error: {message: 'Request not found.'}});
  const cases: [Browser, string, string][] = [[BOB, 'ann-wait', 'another person, own valid key'], [ANN2, 'ann-wait', "same person's other device"],
    [ANN, 'bob-wait', 'another person\'s pending request'], [STRANGER, 'ann-ok', 'a stranger on an approved device'], [OWNER, 'ann-wait', 'the owner phone'], [ANN, 'owner-wait', "the owner's request"]];
  for (const [b, id, why] of cases) {
    const r = ask(encode(proof(b, id)));
    assert.equal(r.status, 404, why); assert.deepEqual(r.body, unknown.body, why); assert.deepEqual(r.headers, unknown.headers, why);
  }
});

test('delta 6: 401 before any read when the proof is missing, malformed, stale, replayed, or signed by another key', () => {
  const d = fresh(), good = proof(ANN, 'ann-wait');
  const bad: [string | undefined, string][] = [
    [undefined, 'no header'], ['', 'empty'], ['%%%', 'not base64url'], [encode({...good, extra: 1}), 'extra key'], [encode({...good, at: String(good.at)}), 'at not a number'],
    [encode({credentialId: good.credentialId, browserKey: good.browserKey, at: good.at, nonce: good.nonce}), 'no signature'],
    [encode({...good, nonce: 'short'}), 'nonce shape'], [encode({...good, browserKey: 'A'.repeat(87)}), 'not a P-256 point'],
    [encode(proof(ANN, 'ann-wait', {signWith: BOB})), 'signed by another key'], [encode(proof(ANN, 'ann-wait', {origin: 'https://other.home.arpa'})), 'signed for another origin'],
    [encode({...proof(ANN, 'ann-wait'), credentialId: 'ann-ok'}), 'signature does not cover this credential'],
    [encode(proof(ANN, '')), 'empty credential id'], [encode(proof(ANN, 'a'.repeat(1367))), 'credential id too long'], ['A'.repeat(4097), 'header too long'],
  ];
  for (const [h, why] of bad) {
    const r = ask(h, d);
    assert.equal(r.status, 401, why); assert.deepEqual(r.body, {ok: false, code: 'ZEROOS-ENROLL-401', error: {message: 'Check unavailable.'}}, why);
  }
  // RB3 r3 (X delta6 review I-2): a stale or future proof is a clock problem, with its own code and a Date header.
  for (const [h, why] of [[encode(proof(ANN, 'ann-wait', {at: NOW - 300_001})), 'stale'], [encode(proof(ANN, 'ann-wait', {at: NOW + 300_001})), 'from the future']] as const) {
    const r = ask(h, d);
    assert.equal(r.status, 401, why); assert.deepEqual(r.body, {ok: false, code: 'ZEROOS-ENROLL-401-CLOCK', error: {message: "Check this phone's clock."}}, why);
    assert.equal(r.headers?.Date, new Date(NOW).toUTCString(), why);
  }
  assert.equal(d.reads, 0, 'nothing is read from the identity store before the proof holds');
  const first = ask(encode(good), d); assert.equal(first.status, 200);
  const again = ask(encode(good), d); assert.equal(again.status, 401, 'a replayed nonce is refused'); assert.equal(d.reads, 1);
  assert.equal(ask(encode(proof(ANN, 'ann-wait', {at: NOW - 300_000})), d).status, 200, 'five minutes of clock difference is accepted');
});

test('delta 6: rate limit: 429 with Retry-After per browser key and host-wide; other keys keep working; the window frees again', () => {
  const d = fresh();
  for (let i = 0; i < 20; i++) assert.equal(ask(encode(proof(ANN, 'ann-wait', {at: NOW + i})), d, NOW + i).status, 200, 'request ' + i);
  const limited = ask(encode(proof(ANN, 'ann-wait', {at: NOW + 20})), d, NOW + 20);
  assert.equal(limited.status, 429);
  assert.deepEqual(limited.body, {ok: false, code: 'ZEROOS-ENROLL-429', error: {message: 'Too many checks. Try again shortly.'}});
  assert.equal(limited.headers?.['Retry-After'], '60');
  const reads = d.reads;
  assert.equal(ask(encode(proof(ANN, 'ann-wait', {at: NOW + 21})), d, NOW + 21).status, 429); assert.equal(d.reads, reads + 1, 'RB3 r3 F-4: a limited request reads the snapshot once (lookup before the charge), nothing else');
  assert.equal(ask(encode(proof(BOB, 'bob-wait', {at: NOW + 22})), d, NOW + 22).status, 200, 'another phone is not limited by this one');
  assert.equal(ask(encode(proof(ANN, 'ann-wait', {at: NOW + 30_000})), d, NOW + 30_000).headers?.['Retry-After'], '30', 'Retry-After counts down');
  assert.equal(ask(encode(proof(ANN, 'ann-wait', {at: NOW + 60_000})), d, NOW + 60_000).status, 200, 'a new window serves again');
  // Unknown and foreign checks share the host-wide budget; RB3 r3 F-4 (A 02:32): an enrolled (bound) key does not spend it.
  const g = fresh(); g.limiter = new EnrollmentStatusLimiter({perKey: 1000, global: 3});
  for (let i = 0; i < 3; i++) ask(encode(proof(browser(), 'nothing-' + i)), g);
  const host = ask(encode(proof(browser(), 'nothing-3')), g); assert.equal(host.status, 429, 'host-wide cap'); assert.equal(host.headers?.['Retry-After'], '60');
  assert.equal(ask(encode(proof(ANN, 'ann-wait')), g).status, 200, 'F-4: an enrolled phone is not starved by unbound keys');
});

test('delta 6: the limiter and the nonce cache stay bounded', () => {
  const l = new EnrollmentStatusLimiter({perKey: 5, global: 100000, maxKeys: 3});
  for (const k of ['a', 'b', 'c']) assert.equal(l.take(k, NOW), 0);
  assert.equal(l.take('d', NOW), 60, 'a full key table refuses new keys until the window frees');
  assert.equal(l.take('d', NOW + 60_000), 0);
  const n = new EnrollmentNonces(2);
  assert.equal(n.add('k', 'n1', NOW), true); assert.equal(n.add('k', 'n1', NOW), false); assert.equal(n.add('k', 'n2', NOW), true);
  assert.equal(n.add('k', 'n3', NOW), false, 'a full nonce cache refuses (fail closed)');
  assert.equal(n.add('k', 'n3', NOW + 600_001), true, 'entries older than the freshness window are dropped');
});
