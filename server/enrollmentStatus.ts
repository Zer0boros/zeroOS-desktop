/**
 * RB3 L4 (Helper2 delta 6): GET /enrollment/status, the approval-status check of a phone that waits for the Mac admin.
 * Contract: incoming/helper2-rb3/D6-CONTRACT-PROPOSAL.md and shared/contracts/enrollmentStatus.ts.
 *
 * The waiting phone has no session (a pending passkey cannot sign in), so there is no ticket to check. Instead the
 * request proves it comes from the browser that enrolled: the credential's stored browserDigest is sha256 of the
 * browser key sent to /enroll/begin, and the request is signed with that key. Order (fail closed):
 *  1. parse the X-ZeroOS-Enrollment proof: malformed -> 401, nothing read;
 *  2. freshness (5 min either way) -> 401 ZEROOS-ENROLL-401-CLOCK + Date (Helper1 r3, X delta6 I-2);
 *  3. a large host-wide flood cap (2400/min) that only bounds the ECDSA work -> 429 + Retry-After;
 *  4. signature, then single-use nonce (looked up, not yet stored) -> 401;
 *  5. only for a verified proof, read the identity snapshot (not loaded -> 503 + Retry-After) and look the credential up
 *     with the constant walk: it is bound when it exists AND carries this browser key's digest;
 *  6. charge the buckets: the per-key one (20/min, keyed by the verified browser key) always, the host-wide one
 *     (240/min) only for an UNBOUND key (RB3 r3 F-4, A 02:32: throwaway keys cannot starve enrolled phones) -> 429 +
 *     Retry-After; only after a successful charge is the nonce stored (F-1: a 429 leaves the proof usable next window,
 *     and the cache grows only with charged checks); (delta 7, X review delta 6 L-1: unsigned junk must not use up a
 *     phone's bucket or the shared budget);
 *  7. an unknown credential, another device's or another person's all get the same 404 through the same steps.
 * Steps 1-4 read nothing.
 * The reply carries only {status, checkedAt}: no names, accounts, devices, ids or times of anyone.
 */
import {createHash, timingSafeEqual} from 'node:crypto';
import type {IdentityStore} from './identity.js';
import {verifyBrowserSignature} from './identityBrowserProof.js';
import {enrollmentStatusMessage, type EnrollmentStatusValue} from '../shared/contracts/enrollmentStatus.js';

export type EnrollmentStatusResult = {status: number; body: unknown; headers?: Record<string, string>};
const WINDOW_MS = 60_000, FRESH_MS = 300_000, MAX_HEADER = 4096;
const fail = (status: number, code: string, message: string, headers?: Record<string, string>): EnrollmentStatusResult =>
  ({status, body: {ok: false, code, error: {message}}, ...(headers ? {headers} : {})});
const unauthorized = () => fail(401, 'ZEROOS-ENROLL-401', 'Check unavailable.');
const notFound = () => fail(404, 'ZEROOS-ENROLL-404', 'Request not found.');
const tooMany = (retry: number) => fail(429, 'ZEROOS-ENROLL-429', 'Too many checks. Try again shortly.', {'Retry-After': String(retry)});
// RB3 r3 (Helper1; X delta6 review I-2, kept by A 02:17 on top of Helper2 delta 7): a stale or future proof is a clock
// problem, so it has its own code and the server's time in a Date header (the phone may offset `at` by it and sign again).
const clockSkew = (now: number) => fail(401, 'ZEROOS-ENROLL-401-CLOCK', "Check this phone's clock.", {Date: new Date(now).toUTCString()});
const notLoaded = () => fail(503, 'ZEROOS-ENROLL-503', 'Check unavailable right now. Try again shortly.', {'Retry-After': '5'});
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Fixed one-minute windows. admit() is the pre-verify flood cap (`flood` per window host-wide, counted before the
 *  signature check); take() charges `perKey` per verified browser key and, when `shared` (an unbound key, F-4), also
 *  `global` host-wide, for verified proofs only.
 *  Both return 0 when the check may run, else the whole seconds (1..60) until the window frees (Retry-After). The key
 *  table is bounded. A clock step back keeps the counts and ends the window at most one window after the new time. */
export class EnrollmentStatusLimiter {
  private readonly perKey: number; private readonly global: number; private readonly maxKeys: number; private readonly flood: number;
  private windowStart = -Infinity; private total = 0; private floods = 0; private readonly counts = new Map<string, number>();
  constructor(o: {perKey?: number; global?: number; maxKeys?: number; flood?: number} = {}) {
    this.perKey = o.perKey ?? 20; this.global = o.global ?? 240; this.maxKeys = o.maxKeys ?? 1024; this.flood = o.flood ?? 2400;
  }
  private roll(now: number): number {
    if (now - this.windowStart >= WINDOW_MS) { this.windowStart = now; this.total = 0; this.floods = 0; this.counts.clear(); }
    else if (now < this.windowStart) this.windowStart = now;
    return Math.min(WINDOW_MS / 1000, Math.max(1, Math.ceil((this.windowStart + WINDOW_MS - now) / 1000)));
  }
  admit(now: number): number {
    const retry = this.roll(now);
    if (this.floods >= this.flood) return retry;
    this.floods++; return 0;
  }
  take(key: string, now: number, shared = true): number {
    const retry = this.roll(now);
    const n = this.counts.get(key);
    if (shared && this.total >= this.global || (n ?? 0) >= this.perKey || n === undefined && this.counts.size >= this.maxKeys) return retry;
    this.counts.set(key, (n ?? 0) + 1); if (shared) this.total++; return 0;
  }
}
/** Single-use nonces per browser key. An entry is kept 2 x 300 s after first use: a proof is fresh for 300 s either
 *  side of its `at`, so a proof first used at u is stale by u + 600 s at the latest, and a nonce is never reusable while
 *  any proof carrying it could still be fresh. Full -> refuse (fail closed). */
export class EnrollmentNonces {
  private readonly seen = new Map<string, number>();
  constructor(private readonly max = 8192) {}
  private prune(now: number) { for (const [k, at] of this.seen) if (now - at > 2 * FRESH_MS) this.seen.delete(k); else break; }
  has(key: string, nonce: string, now: number): boolean { this.prune(now); return this.seen.has(key + ':' + nonce); }
  add(key: string, nonce: string, now: number): boolean {
    this.prune(now);
    const k = key + ':' + nonce;
    if (this.seen.has(k) || this.seen.size >= this.max) return false;
    this.seen.set(k, now); return true;
  }
}
export type EnrollmentStatusDeps = {limiter: EnrollmentStatusLimiter; nonces: EnrollmentNonces; store: () => IdentityStore | null | undefined; resolve?: (credentialId:string,browserKey:string)=>{kind:'bound';status:EnrollmentStatusValue}|{kind:'unbound'|'unavailable'}};

type Proof = {credentialId: string; browserKey: string; at: number; nonce: string; signature: string};
function parse(header: string | undefined): Proof | null {
  try {
    if (!header || header.length > MAX_HEADER || !/^[A-Za-z0-9_-]+$/.test(header)) return null;
    const v = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'at,browserKey,credentialId,nonce,signature') return null;
    const {credentialId, browserKey, at, nonce, signature} = v;
    if (typeof credentialId !== 'string' || !/^[A-Za-z0-9_-]{1,1366}$/.test(credentialId) || typeof browserKey !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(browserKey)
      || !Number.isSafeInteger(at) || typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(nonce) || typeof signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return null;
    return {credentialId, browserKey, at: at as number, nonce, signature};
  } catch { return null; }
}
const DUMMY = Buffer.from('0'.repeat(64));
/** Every personal envelope, scanned in full (no early exit) so an unknown id and a known one cost the same walk. */
function find(store: IdentityStore, credentialId: string) {
  let hit: {state: string; expiresAt: number; browserDigest: string} | undefined;
  for (const a of store.accounts) {
    const env = (a as {remote?: IdentityStore['remote']}).remote;
    for (const c of env?.credentials ?? []) if (c.id === credentialId && !hit) hit = c;
  }
  return hit;
}
function value(c: {state: string; expiresAt: number}, now: number): EnrollmentStatusValue | null {
  if (c.state === 'active') return 'approved';
  if (c.state === 'revoked') return 'declined';
  // RB3 r3 (Helper1; X delta6 review iii): 'expired' only when the server's stored review time has passed.
  if (c.state === 'pending') return Number.isFinite(c.expiresAt) && c.expiresAt <= now ? 'expired' : 'pending';
  return null;
}

export function enrollmentStatus(req: {header: string | undefined; origin: string; now: number}, deps: EnrollmentStatusDeps): EnrollmentStatusResult {
  const p = parse(req.header);
  if (!p) return unauthorized();
  if (Math.abs(req.now - p.at) > FRESH_MS) return clockSkew(req.now);
  const flood = deps.limiter.admit(req.now);
  if (flood) return tooMany(flood);
  if (!verifyBrowserSignature(p.browserKey, p.signature, enrollmentStatusMessage(req.origin, p))) return unauthorized();
  const keyDigest = sha(p.browserKey);
  if (deps.nonces.has(keyDigest, p.nonce, req.now)) return unauthorized();
  const scoped=deps.resolve?.(p.credentialId,p.browserKey);
  if(scoped?.kind==='unavailable')return notLoaded();
  const store = scoped?undefined:deps.store();
  if (!scoped&&!store) return notLoaded();
  const c = store?find(store, p.credentialId):undefined;
  const stored = c && /^[a-f0-9]{64}$/.test(c.browserDigest) ? Buffer.from(c.browserDigest) : DUMMY;
  const bound = scoped?scoped.kind==='bound':timingSafeEqual(stored, Buffer.from(keyDigest)) && c !== undefined;
  // RB3 r3 F-4 (A 02:32, X review delta 7): a bound (enrolled) key pays only its own per-key budget.
  const retry = deps.limiter.take(keyDigest, req.now, !bound);
  if (retry) return tooMany(retry);
  // F-1: the nonce is stored only after the charge succeeded.
  if (!deps.nonces.add(keyDigest, p.nonce, req.now)) return unauthorized();
  const status = scoped?.kind==='bound'?scoped.status:bound&&c?value(c, req.now):null;
  if (!status) return notFound();
  return {status: 200, body: {ok: true, data: {status, checkedAt: new Date(req.now).toISOString()}}};
}
/** The listener's process instance (privateListener hunk, NEEDS-r6). */
export const enrollmentStatusLimiter = new EnrollmentStatusLimiter();
export const enrollmentNonces = new EnrollmentNonces();
