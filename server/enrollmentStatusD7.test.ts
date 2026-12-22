import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash, generateKeyPairSync, randomBytes, sign, type KeyObject} from 'node:crypto';
import {readFileSync} from 'node:fs';
import type {IdentityStore} from './identity.js';
import {verifyBrowserSignature} from './identityBrowserProof.js';
import {enrollmentStatus, EnrollmentStatusLimiter, EnrollmentNonces, type EnrollmentStatusDeps} from './enrollmentStatus.js';
import {enrollmentStatusMessage} from '../shared/contracts/enrollmentStatus.js';

// Delta 7: X review delta 6 L-1 (limit only verified requests), L-2 (golden vector), L-3 (nonce eviction, limiter keying,
// clock step-back), I-1 (503 while the identity store is not loaded).
const NOW = 1_800_000_000_000, ORIGIN = 'https://zeroos.home.arpa:8443';
type Browser = {key: string; privateKey: KeyObject};
const browser = (): Browser => {
  const k = generateKeyPairSync('ec', {namedCurve: 'prime256v1'}), jwk = k.publicKey.export({format: 'jwk'});
  return {key: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url'), privateKey: k.privateKey};
};
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const cred = (id: string, browserKey: string) => ({id, publicKey: 'pk', userHandle: 'uh-' + id, counter: 0, transports: [], backedUp: false, deviceType: 'singleDevice',
  state: 'pending', revision: 1, browserDigest: digest(browserKey), readBack: 'f'.repeat(64), invitationId: 'inv-' + id, expiresAt: NOW + 3_600_000, epoch: 1, generation: 2});
const VECTOR = JSON.parse(readFileSync(new URL('../shared/contracts/enrollmentStatus.vector.json', import.meta.url), 'utf8')) as
  {origin: string; path: string; proof: {credentialId: string; browserKey: string; at: number; nonce: string; signature: string}; message: string; messageSha256: string; browserDigest: string; header: string; serverNowForVector: number};
const VICTIM = browser(), OTHER = browser();
const storeWith = (...creds: [string, string][]) => ({schemaVersion: 5, kind: 'zeroos-identity', storeId: 's', epoch: 1, revision: 1, authRun: {generation: 2, state: 'open', openedAt: null, closedAt: null},
  recovery: null, activity: [], remote: {version: 2, revision: 1, blocked: false, userHandle: 'u', credentials: [], invitations: []},
  accounts: [{id: 'user-a', template: 'User', displayName: 'Ann', lifecycle: 'pending-confirmation', reason: null, hold: null, revision: 3, partitionId: 'p-a',
    remote: {version: 2, revision: 1, blocked: false, userHandle: 'u', credentials: creds.map(([id, k]) => cred(id, k)), invitations: []}}]}) as unknown as IdentityStore;
const STORE = storeWith(['victim-wait', VICTIM.key], ['other-wait', OTHER.key], [VECTOR.proof.credentialId, VECTOR.proof.browserKey]);
const fresh = (limiter = new EnrollmentStatusLimiter(), store: IdentityStore | null = STORE): EnrollmentStatusDeps & {reads: number} => {
  const d = {reads: 0, limiter, nonces: new EnrollmentNonces(), store: () => { d.reads++; return store ? structuredClone(store) : store; }};
  return d;
};
const signed = (b: Browser, credentialId: string, at = NOW, nonce = randomBytes(16).toString('base64url')) => {
  const p = {credentialId, browserKey: b.key, at, nonce};
  return Buffer.from(JSON.stringify({...p, signature: sign('sha256', Buffer.from(enrollmentStatusMessage(ORIGIN, p)), {key: b.privateKey, dsaEncoding: 'ieee-p1363'}).toString('base64url')})).toString('base64url');
};
/** Unsigned junk: a well-formed proof naming `browserKey` (any 87-char string) with a random signature. */
const junk = (browserKey: string, credentialId: string, at = NOW) =>
  Buffer.from(JSON.stringify({credentialId, browserKey, at, nonce: randomBytes(16).toString('base64url'), signature: randomBytes(64).toString('base64url')})).toString('base64url');
const randomKey = () => Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString('base64url');
const ask = (header: string, d: EnrollmentStatusDeps, now = NOW) => enrollmentStatus({header, origin: ORIGIN, now}, d);

test('delta 7 L-1: 25 unsigned requests naming the victim key do not use up its bucket; the victim still gets 200', () => {
  const d = fresh();
  for (let i = 0; i < 25; i++) assert.equal(ask(junk(VICTIM.key, 'victim-wait'), d).status, 401, 'junk ' + i);
  const r = ask(signed(VICTIM, 'victim-wait'), d);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(d.reads, 1, 'junk read nothing');
});

test('delta 7 L-1: 300 unsigned requests under random keys do not use up the shared 240; a valid phone still gets 200', () => {
  const d = fresh();
  for (let i = 0; i < 300; i++) assert.equal(ask(junk(randomKey(), 'x' + i), d).status, 401);
  assert.equal(ask(signed(VICTIM, 'victim-wait'), d).status, 200);
  assert.equal(ask(signed(OTHER, 'other-wait'), d).status, 200);
});

test('delta 7 L-1: a replayed (captured) valid proof is refused before any charge; 25 replays leave the victim at 200', () => {
  const d = fresh(), h = signed(VICTIM, 'victim-wait');
  assert.equal(ask(h, d).status, 200);
  for (let i = 0; i < 25; i++) assert.equal(ask(h, d).status, 401, 'replay ' + i);
  for (let i = 0; i < 19; i++) assert.equal(ask(signed(VICTIM, 'victim-wait'), d).status, 200, 'own check ' + i);
  assert.equal(ask(signed(VICTIM, 'victim-wait'), d).status, 429, 'the 21st verified check in the window is limited');
});

test('delta 7 L-1: the pre-verify flood cap still trips under a huge flood (429 + Retry-After), and frees with the window', () => {
  const d = fresh(new EnrollmentStatusLimiter({flood: 50}));
  for (let i = 0; i < 50; i++) assert.equal(ask(junk(randomKey(), 'x' + i), d).status, 401);
  const r = ask(signed(VICTIM, 'victim-wait'), d);
  assert.equal(r.status, 429); assert.equal(r.headers?.['Retry-After'], '60'); assert.equal((r.body as {code: string}).code, 'ZEROOS-ENROLL-429');
  assert.equal(ask(signed(VICTIM, 'victim-wait', NOW + 60_000), d, NOW + 60_000).status, 200);
  const def = new EnrollmentStatusLimiter() as unknown as {flood: number; global: number};
  assert.ok(def.flood >= 10 * def.global, 'the default flood cap is far above legitimate traffic (2400 vs 240 per minute)');
});

test('delta 7 L-1: verified requests are still limited per key (20) and host-wide (240)', () => {
  const d = fresh();
  for (let i = 0; i < 20; i++) assert.equal(ask(signed(VICTIM, 'victim-wait'), d).status, 200);
  assert.equal(ask(signed(VICTIM, 'victim-wait'), d).status, 429);
  const g = fresh(new EnrollmentStatusLimiter({global: 3}));
  for (let i = 0; i < 3; i++) assert.equal(ask(signed(browser(), 'nothing-' + i), g).status, 404);
  assert.equal(ask(signed(browser(), 'nothing-3'), g).status, 429, 'verified unknown-key checks count toward the shared budget');
  // RB3 r3 F-4 (Helper1, A 02:32): a bound key pays only its per-key budget, so throwaway keys cannot starve it.
  assert.equal(ask(signed(VICTIM, 'victim-wait'), g).status, 200, 'an enrolled key does not spend the shared budget');
});

test('delta 7 L-2: golden vector: the exact signed bytes, a fixed key and signature, and the header the route accepts', () => {
  assert.equal(VECTOR.path, '/enrollment/status');
  const {proof} = VECTOR;
  const expected = ['zeroos-enrollment-status-v1', 'GET', VECTOR.origin + '/enrollment/status', proof.credentialId, proof.browserKey, String(proof.at), proof.nonce].join('\n');
  assert.equal(VECTOR.message, expected, 'the committed vector itself has the documented layout');
  assert.equal(enrollmentStatusMessage(VECTOR.origin, proof), VECTOR.message, 'enrollmentStatusMessage produces exactly the committed bytes');
  assert.equal(createHash('sha256').update(VECTOR.message).digest('hex'), VECTOR.messageSha256);
  assert.equal(digest(proof.browserKey), VECTOR.browserDigest);
  assert.equal(verifyBrowserSignature(proof.browserKey, proof.signature, VECTOR.message), true, 'the fixed signature verifies over the fixed bytes');
  assert.deepEqual(JSON.parse(Buffer.from(VECTOR.header, 'base64url').toString('utf8')), proof);
  const r = enrollmentStatus({header: VECTOR.header, origin: VECTOR.origin, now: VECTOR.serverNowForVector}, fresh());
  assert.deepEqual(r, {status: 200, body: {ok: true, data: {status: 'pending', checkedAt: new Date(VECTOR.serverNowForVector).toISOString()}}});
});

test('delta 7 L-3: a nonce is never reusable while any proof carrying it could still be fresh', () => {
  // Worst case: a proof dated 300 s in the future, first used at u = at - 300 s, stays fresh until at + 300 s = u + 600 s.
  const u = NOW, at = u + 300_000, nonce = randomBytes(16).toString('base64url'), d = fresh();
  assert.equal(ask(signed(VICTIM, 'victim-wait', at, nonce), d, u).status, 200);
  for (const later of [1, 300_001, 450_000, 599_999, 600_000]) assert.equal(ask(signed(VICTIM, 'victim-wait', at, nonce), d, u + later).status, 401, 'replay at +' + later + ' ms');
  assert.equal(ask(signed(VICTIM, 'victim-wait', at, nonce), d, u + 600_001).status, 401, 'after eviction the proof itself is stale');
  // The cache (unit): an entry is dropped only after 2 x 300 s, never at 300 s.
  const n = new EnrollmentNonces();
  assert.equal(n.add('k', 'n', NOW), true);
  assert.equal(n.add('k', 'n', NOW + 300_001), false, 'still held after 300 s');
  assert.equal(n.add('k', 'n', NOW + 600_000), false, 'still held at 600 s');
  assert.equal(n.add('k', 'n', NOW + 600_001), true, 'dropped only after 600 s');
});

test('delta 7 L-3: the per-key bucket is keyed by the verified browser key, not by the credential id', () => {
  const d = fresh();
  for (let i = 0; i < 20; i++) ask(signed(VICTIM, 'id-' + i), d);
  assert.equal(ask(signed(VICTIM, 'victim-wait'), d).status, 429, 'one key, many credential ids: one bucket');
  assert.equal(ask(signed(OTHER, 'other-wait'), d).status, 200, 'another key naming ids is not limited by it');
  const e = fresh();
  for (let i = 0; i < 20; i++) ask(signed(browser(), 'victim-wait'), e);
  assert.equal(ask(signed(VICTIM, 'victim-wait'), e).status, 200, "other keys naming the victim's credential id do not use its bucket");
});

test('delta 7 L-3: a clock step back neither resets the buckets nor locks them beyond one window', () => {
  const d = fresh();
  for (let i = 0; i < 20; i++) assert.equal(ask(signed(VICTIM, 'victim-wait', NOW + 10_000), d, NOW + 10_000).status, 200);
  const back = NOW - 3_600_000;
  const r = ask(signed(VICTIM, 'victim-wait', back), d, back);
  assert.equal(r.status, 429, 'stepping the clock back one hour does not refill the bucket'); assert.equal(r.headers?.['Retry-After'], '60', 'Retry-After stays within one window');
  assert.equal(ask(signed(VICTIM, 'victim-wait', back + 59_999), d, back + 59_999).status, 429);
  assert.equal(ask(signed(VICTIM, 'victim-wait', back + 60_000), d, back + 60_000).status, 200, 'one window after the step back it serves again');
  const l = new EnrollmentStatusLimiter({perKey: 1});
  assert.equal(l.take('k', NOW), 0); assert.equal(l.take('k', NOW - 1), 60); const ra = l.take('k', NOW - 120_000);
  assert.ok(ra >= 1 && ra <= 60, 'Retry-After is 1..60 after a step back, got ' + ra);
});

test('delta 7 I-1: identity store not loaded gives 503 + Retry-After (not a final 404), still only after the proof holds', () => {
  const d = fresh(undefined, null);
  assert.equal(ask(junk(VICTIM.key, 'victim-wait'), d).status, 401); assert.equal(d.reads, 0);
  const r = ask(signed(VICTIM, 'victim-wait'), d);
  assert.deepEqual(r, {status: 503, body: {ok: false, code: 'ZEROOS-ENROLL-503', error: {message: 'Check unavailable right now. Try again shortly.'}}, headers: {'Retry-After': '5'}});
  assert.equal(ask(signed(VICTIM, 'victim-wait'), fresh(undefined, STORE)).status, 200);
});

test('delta 7: a full nonce cache fails closed through the route (401) after the proof verified', () => {
  const d = {...fresh(), nonces: new EnrollmentNonces(1)};
  assert.equal(ask(signed(VICTIM, 'victim-wait'), d).status, 200);
  const r = ask(signed(VICTIM, 'victim-wait'), d);
  assert.equal(r.status, 401); assert.equal((r.body as {code: string}).code, 'ZEROOS-ENROLL-401');
});
