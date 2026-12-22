// RB3 r3 (Helper1, A 02:32, X REVIEW-helper2-rb3-delta7 F-1/F-2/F-4): tests ported from Helper1's dropped
// enrollmentStatusR3.test.ts (2713703), adapted to Helper2's delta 7 limiter ('flood'); the code under test is Helper2 delta 7 + Helper1 33ea715 + F-4.
import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash, generateKeyPairSync, randomBytes, sign, type KeyObject} from 'node:crypto';
import type {IdentityStore} from './identity.js';
import {enrollmentStatus, EnrollmentStatusLimiter, EnrollmentNonces, type EnrollmentStatusDeps} from './enrollmentStatus.js';
import {verifyBrowserSignature} from './identityBrowserProof.js';
import {enrollmentStatusMessage} from '../shared/contracts/enrollmentStatus.js';
import {privateListenerFixture} from './privateListener.fixture.js';

// RB3 r3 (X review of Helper2 delta 6, A 01:58): L-1 limiter after the proof, L-2 golden signed-bytes vector,
// L-3 nonce eviction and limiter keying, I-1 503 when the store is not loaded, I-2 clock code + Date, 'expired' rule.
const NOW = 1_800_000_000_000, ORIGIN = 'https://zeroos.home.arpa:8443';
type Browser = {key: string; privateKey: KeyObject};
const browser = (): Browser => {
  const k = generateKeyPairSync('ec', {namedCurve: 'prime256v1'}), jwk = k.publicKey.export({format: 'jwk'});
  return {key: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url'), privateKey: k.privateKey};
};
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const ANN = browser(), BOB = browser(), STRANGER = browser();
const cred = (id: string, b: Browser | string, state: 'pending' | 'active' | 'revoked', expiresAt: number = NOW + 600_000) =>
  ({id, publicKey: 'pk', userHandle: 'uh-' + id, counter: 0, transports: [], backedUp: false, deviceType: 'singleDevice', state, revision: 1,
    browserDigest: digest(typeof b === 'string' ? b : b.key), readBack: 'f'.repeat(64), invitationId: 'inv-' + id, expiresAt, epoch: 1, generation: 2});
const env = (credentials: unknown[]) => ({version: 2, revision: 1, blocked: false, userHandle: 'u', credentials, invitations: []});
const storeWith = (credentials: unknown[]) => ({schemaVersion: 5, kind: 'zeroos-identity', storeId: 's', epoch: 1, revision: 1, authRun: {generation: 2, state: 'open', openedAt: null, closedAt: null}, recovery: null, activity: [],
  remote: env([]), accounts: [{id: 'mac-admin', template: 'Mac admin', displayName: 'Admin', lifecycle: 'active', reason: null, hold: null, revision: 1},
    {id: 'user-a', template: 'User', displayName: 'Ann', lifecycle: 'active', reason: null, hold: null, revision: 3, partitionId: 'p-a', remote: env(credentials)}]}) as unknown as IdentityStore;
const STORE = storeWith([cred('ann-wait', ANN, 'pending'), cred('ann-no', ANN, 'revoked'), cred('ann-late', ANN, 'pending', NOW - 1), cred('ann-edge', ANN, 'pending', NOW),
  cred('ann-next', ANN, 'pending', NOW + 1), cred('ann-nan', ANN, 'pending', Number.NaN), cred('bob-wait', BOB, 'pending')]);
type Proof = {credentialId: string; browserKey: string; at: number; nonce: string; signature: string};
const proof = (b: Browser, credentialId: string, o: Partial<Proof> = {}): Proof => {
  const p = {credentialId, browserKey: o.browserKey ?? b.key, at: o.at ?? NOW, nonce: o.nonce ?? randomBytes(16).toString('base64url')};
  return {...p, signature: o.signature ?? sign('sha256', Buffer.from(enrollmentStatusMessage(ORIGIN, p)), {key: b.privateKey, dsaEncoding: 'ieee-p1363'}).toString('base64url')};
};
const junk = (browserKey: string, at = NOW): Proof => ({credentialId: 'ann-wait', browserKey, at, nonce: randomBytes(16).toString('base64url'), signature: randomBytes(64).toString('base64url')});
const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const fresh = (o: ConstructorParameters<typeof EnrollmentStatusLimiter>[0] = {}, store: IdentityStore | null = STORE): EnrollmentStatusDeps & {reads: number} => {
  const d = {reads: 0, limiter: new EnrollmentStatusLimiter(o), nonces: new EnrollmentNonces(), store: () => { d.reads++; return store ? structuredClone(store) : null; }};
  return d;
};
const ask = (p: Proof | string, d: EnrollmentStatusDeps, now = NOW) => enrollmentStatus({header: typeof p === 'string' ? p : encode(p), origin: ORIGIN, now}, d);
const status = (r: {body: unknown}) => (r.body as {data: {status: string}}).data.status;

test('RB3 r3 F-1: the nonce is stored only after the charge: a proof refused with 429 is accepted unchanged in the next minute', () => {
  const k = fresh({perKey: 1}), later = proof(ANN, 'ann-wait', {at: NOW + 30_000});
  assert.equal(ask(proof(ANN, 'ann-wait'), k).status, 200);
  assert.equal(ask(later, k, NOW + 1).status, 429, 'per-key bucket refuses');
  assert.equal(ask(later, k, NOW + 60_000).status, 200, 'the same proof (same nonce) is served in the next window');
  assert.equal(ask(later, k, NOW + 60_001).status, 401, 'and only then is it a replay');
  // The host-wide bucket (unbound keys): same rule.
  const g = fresh({global: 1}), s1 = browser(), s2 = browser(), held = proof(s2, 'nothing-2', {at: NOW + 30_000});
  assert.equal(ask(proof(s1, 'nothing-1'), g).status, 404);
  assert.equal(ask(held, g, NOW + 1).status, 429, 'host-wide bucket refuses');
  assert.equal(ask(held, g, NOW + 60_000).status, 404, 'the same proof is checked in the next window, not refused as a replay');
  // Many refused proofs do not fill the nonce cache: with room for 2 nonces, 50 refused checks leave the next ones usable.
  const c = fresh({perKey: 1}); c.nonces = new EnrollmentNonces(2);
  assert.equal(ask(proof(ANN, 'ann-wait'), c).status, 200);
  for (let i = 0; i < 50; i++) assert.equal(ask(proof(ANN, 'ann-wait'), c, NOW + 1).status, 429);
  assert.equal(ask(proof(ANN, 'ann-wait', {at: NOW + 60_000}), c, NOW + 60_000).status, 200, 'the cache only holds charged checks');
});

test('RB3 r3 F-2: the flood cap is spent only after the freshness check, and its default is 2400 per minute', () => {
  const d = fresh({flood: 3});
  for (let i = 0; i < 100; i++) { const r = ask(encode({...junk(browser().key), at: NOW - 300_001}), d); assert.equal((r.body as {code: string}).code, 'ZEROOS-ENROLL-401-CLOCK', 'stale ' + i); }
  assert.equal(ask(proof(ANN, 'ann-wait'), d).status, 200, 'stale junk beyond the cap did not spend it');
  assert.equal((ask(encode({...junk(ANN.key), at: NOW + 300_001}), fresh({flood: 0})).body as {code: string}).code, 'ZEROOS-ENROLL-401-CLOCK', 'freshness is checked before the cap');
  for (let i = 0; i < 2; i++) assert.equal(ask(junk(browser().key), d).status, 401);
  const r = ask(proof(ANN, 'ann-wait'), d); assert.equal(r.status, 429, 'fresh junk does spend it'); assert.equal(r.headers?.['Retry-After'], '60');
  const big = new EnrollmentStatusLimiter(); let n = 0; while (big.admit(NOW) === 0 && n < 100_000) n++;
  assert.equal(n, 2400, 'default flood cap 2400 per minute');
  const e = fresh(); let ok = 0;
  for (let i = 0; i < 2401; i++) if (ask(junk(browser().key), e).status === 401) ok++;
  assert.equal(ok, 2400); assert.equal(ask(proof(ANN, 'ann-wait'), e).status, 429, 'check #2402 in the window is refused by the default cap');
});

test('RB3 r3 F-4 (A 02:32): after a verified proof the credential is looked up first; only unbound keys spend the shared 240/min', () => {
  const d = fresh();
  for (let i = 0; i < 240; i++) assert.equal(ask(proof(browser(), 'nothing-' + i), d).status, 404, 'throwaway ' + i);
  assert.equal(ask(proof(browser(), 'nothing-x'), d).status, 429, 'the 241st unbound key is refused host-wide');
  assert.equal(ask(proof(STRANGER, 'ann-wait'), d).status, 429, "a stranger naming Ann's id is unbound: shared budget");
  assert.equal(ask(proof(ANN, 'ann-wait'), d).status, 200, 'an enrolled phone is not starved by throwaway keys');
  assert.equal(ask(proof(BOB, 'bob-wait'), d).status, 200);
  assert.equal(status(ask(proof(ANN, 'ann-no'), d)), 'declined', 'a declined (revoked) credential is still bound to its key');
  for (let i = 0; i < 18; i++) assert.equal(ask(proof(ANN, 'ann-wait'), d).status, 200, 'own ' + i);
  assert.equal(ask(proof(ANN, 'ann-wait'), d).status, 429, 'a bound key still has its own 20/min');
  assert.equal(ask(proof(BOB, 'bob-wait'), d).status, 200, "another enrolled phone is not limited by Ann's");
  // Bound checks do not spend the shared budget either.
  const g = fresh({global: 1});
  for (let i = 0; i < 10; i++) assert.equal(ask(proof(ANN, 'ann-wait'), g).status, 200);
  assert.equal(ask(proof(browser(), 'nothing-y'), g).status, 404, 'the shared budget is still unspent');
  const none = fresh({}, null); assert.equal(ask(proof(browser(), 'nothing-z'), none).status, 503, 'not loaded -> 503 before any charge');
});
