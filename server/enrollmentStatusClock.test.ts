// RB3 r3 (Helper1, on top of Helper2 delta 7 per A 02:17): X delta6 review I-2 (ZEROOS-ENROLL-401-CLOCK + Date) and (iii) (expired only past the stored time).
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

test('RB3 r3 I-2 and expiry: clock code with Date; expired only past the stored time', () => {
  const c = ask(proof(ANN, 'ann-wait', {at: NOW + 300_001}), fresh());
  assert.equal(c.status, 401); assert.equal((c.body as {code: string}).code, 'ZEROOS-ENROLL-401-CLOCK'); assert.equal(c.headers?.Date, 'Fri, 15 Jan 2027 08:00:00 GMT');
  const d = fresh();
  assert.equal(status(ask(proof(ANN, 'ann-late'), d)), 'expired');
  assert.equal(status(ask(proof(ANN, 'ann-edge'), d)), 'expired');
  assert.equal(status(ask(proof(ANN, 'ann-next'), d)), 'pending');
  assert.equal(status(ask(proof(ANN, 'ann-nan'), d)), 'pending', 'no known review time is never expired');
});

test('RB3 r3 I-2 e2e: a skewed phone clock gets 401 ZEROOS-ENROLL-401-CLOCK with a Date header through the private listener', async t => {
  const f = await privateListenerFixture(t), b = browser();
  const p = {credentialId: 'A'.repeat(43), browserKey: b.key, at: Date.now() - 400_000, nonce: randomBytes(16).toString('base64url')};
  const h = Buffer.from(JSON.stringify({...p, signature: sign('sha256', Buffer.from(enrollmentStatusMessage(f.authority.origin, p)), {key: b.privateKey, dsaEncoding: 'ieee-p1363'}).toString('base64url')})).toString('base64url');
  const before = Date.now();
  const r = await f.request('GET', '/enrollment/status', {}, {'x-zeroos-enrollment': h});
  assert.equal(r.status, 401); assert.equal(r.value.code, 'ZEROOS-ENROLL-401-CLOCK'); assert.equal(r.value.error.message, "Check this phone's clock.");
  const date = Date.parse(r.headers.Date ?? r.headers.date); assert.ok(Math.abs(date - before) < 5_000, 'Date is the server time');
});
