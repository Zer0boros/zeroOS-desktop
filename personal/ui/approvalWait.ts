/**
 * RB3 L2 (phone): the wait after "Create passkey" until the Mac admin approves this phone. RB3 delta3 (b), A 00:01:
 * while waiting the page shows only this plain message, not Use passkey (hidden, not blocked; the server enforces).
 * Framework-free; its only import is Helper2's import-free status contract (both allow-listed in scripts/build-personal.mjs).
 *
 * RB3 delta5 (Helper2 FINAL contract, 01:43): `enrollmentStatus` asks Helper2's GET /enrollment/status with a header
 * signed by this browser's enrolled key (no session, no cookie). The wait asks every 5 s while the page is visible;
 * when the answer is 'approved' it ends by itself and the page starts passkey sign-in (continueAfterApproval); if the
 * browser refuses a prompt the person did not tap for (Safari: NotAllowedError) it shows a one-tap Continue instead.
 * Only the server's own 'declined' or 'expired' status also ends the wait. 'pending', every failure (network, 401 after
 * one fresh retry, 403, 5xx, unreadable), 404 and 429 keep waiting with Check again (RB3 delta5, X M-2).
 * X delta6 review C-1..C-8 (A 01:59): only `status` and `checkedAt` are read; this module never computes an expiry and has
 * no review-time clock (C-6): 'expired' is shown only when the server says status 'expired'.
 * The route answers 403 until Helper2 delta6 AND Helper1 r3's wiring are integrated: until then the phone waits neutrally.
 */
import { ENROLLMENT_STATUS_BACKOFF_MS, ENROLLMENT_STATUS_HEADER, ENROLLMENT_STATUS_PATH, ENROLLMENT_STATUS_POLL_MS, enrollmentStatusMessage, type EnrollmentStatusValue } from '../../shared/contracts/enrollmentStatus';
export const WAITING_TITLE = 'Waiting for approval on the Mac';
export const WAITING_BODY = 'Your passkey is saved on this device. Keep this page open. The Mac admin checks that the code below matches the one in Users & Access and approves you. While this page is open it asks the Mac every few seconds; Check again asks now.';
export const APPROVED_LINE = 'You are approved. Signing you in with your passkey.';
/** Shown with the Continue button when the automatic passkey sign-in needs the person's tap. */
export const CONTINUE_LINE = 'You are approved. Tap Continue to sign in with your passkey.';
export const CONTINUE_LABEL = 'Continue';
export const DECLINED_LINE = 'The Mac admin declined this request. Ask the Mac admin for a new invitation.';
/** Shown ONLY when the server answers status 'expired' (X B-6 final; wording pending A, C-8). */
export const EXPIRED_LINE = 'This request has expired. Ask the Mac admin for a new invitation.';
/**
 * RB3 delta5 (X M-2): the outcome is not known (no answer yet, the status route answered 403, 429 or 5xx, or the
 * answer could not be read). Never 'expired' or 'not approved' here: only the server's
 * own 'declined' / 'expired' status ends the wait with those lines.
 */
export const STILL_WAITING_LINE = 'Still waiting for approval on the Mac.';
/** A 01:59: a 401 whose server Date is more than 300 s from this phone's clock (a stale proof). */
export const CLOCK_LINE = "Couldn't check — check this device's clock and try again";
/** A 01:59: 404 ZEROOS-ENROLL-404 (no such request for this browser key). Automatic checks stop; Check again stays. */
/** A ruling (02:13): one line for a request the Mac does not know and for one it removed (404 ZEROOS-ENROLL-404). */
export const NOT_FOUND_LINE = 'This request is no longer available. Ask the Mac admin to invite you again.';
/** A 01:59: 503 (the Mac's identity data is not loaded yet). Keeps retrying with the backoff. */
export const NOT_READY_LINE = "The Mac isn't ready yet, retrying.";
/** RB3 delta5: the button that runs the status check again (pending A's confirmation, REPORT open decision). */
export const CHECK_AGAIN_LABEL = 'Check again';
export type ApprovalStatus = 'pending' | 'approved' | 'declined' | 'expired' | 'unknown';
/** Helper2 FINAL: GET /enrollment/status -> 200 {ok:true,data:{status,checkedAt}} (checkedAt an ISO string). No 'removed'. */
export type EnrollmentStatus = EnrollmentStatusValue;
/**
 * Why the outcome is unknown. 'proof-refused' = 401 twice (fresh proof each time); 'clock' = 401 twice, the second with
 * ZEROOS-ENROLL-401-CLOCK or a server Date more than 300 s off this phone's clock; 'not-found' = 404 ZEROOS-ENROLL-404; 'not-ready' = 503; 'unavailable' = 403,
 * other 4xx/5xx, a 404 without that code, any other answer; 'network' = no answer.
 */
export type UnknownReason = 'not-found' | 'rate-limited' | 'unreadable' | 'unavailable' | 'proof-refused' | 'clock' | 'not-ready' | 'network';
/** One status answer. `reason` says why the outcome is unknown; `retryAfterMs` comes from a 429 Retry-After. */
export interface StatusAnswer { status: ApprovalStatus; reason?: UnknownReason; retryAfterMs?: number; checkedAt?: number }
export const RETRY_AFTER_DEFAULT_MS = 10_000, RETRY_AFTER_MAX_MS = 60_000;
/** Retry-After as seconds or an HTTP date; missing or unreadable = the default; kept between 1 s and 60 s ("briefly"). */
export function retryAfterMs(value: string | null | undefined, now: number): number {
 const v = (value ?? '').trim();
 let ms = RETRY_AFTER_DEFAULT_MS;
 if (/^[0-9]{1,6}$/.test(v)) ms = Number(v) * 1000;
 else if (v) { const at = Date.parse(v); if (Number.isFinite(at)) ms = at - now; }
 return Math.min(RETRY_AFTER_MAX_MS, Math.max(1000, ms));
}
/** Map one received status answer. Only a 200 with ok:true and an exact status ends anything; nothing else is a verdict. */
export function readEnrollmentStatus(httpStatus: number, body: unknown, retryAfter: string | null, now: number): StatusAnswer {
 if (httpStatus === 429) return { status: 'unknown', reason: 'rate-limited', retryAfterMs: retryAfterMs(retryAfter, now) };
 if (httpStatus === 404) return { status: 'unknown', reason: codeOf(body) === 'ZEROOS-ENROLL-404' ? 'not-found' : 'unavailable' };
 if (httpStatus === 503) return { status: 'unknown', reason: 'not-ready', ...(retryAfter ? { retryAfterMs: retryAfterMs(retryAfter, now) } : {}) };
 if (httpStatus === 401) return { status: 'unknown', reason: 'proof-refused' };
 if (httpStatus !== 200 || !body || typeof body !== 'object' || Array.isArray(body) || (body as { ok?: unknown }).ok !== true) return { status: 'unknown', reason: 'unavailable' };
 const data = (body as { data?: unknown }).data;
 const status = approvalStatusOf(data);
 if (status === 'unknown') return { status, reason: 'unreadable' };
 /* X C-6 / A 01:59: checkedAt is informational only. An invalid or non-ISO checkedAt (Date.parse -> NaN) is dropped; it never
    changes the status, never makes 'expired', never throws. */
 const checkedAt = (data as { checkedAt?: unknown }).checkedAt, at = typeof checkedAt === 'string' ? Date.parse(checkedAt) : Number.NaN;
 return { status, ...(Number.isFinite(at) ? { checkedAt: at } : {}) };
}
const codeOf = (body: unknown): unknown => body && typeof body === 'object' && !Array.isArray(body) ? (body as { code?: unknown }).code : undefined;
/** Helper2 contract: `at` must be within 300 s of the server's clock (either way), else ZEROOS-ENROLL-401. */
export const ENROLLMENT_STATUS_SKEW_MS = 300_000;
export const ENROLL_CLOCK_CODE = 'ZEROOS-ENROLL-401-CLOCK';
/** A 401 is a clock problem when the server's Date header is more than 300 s from the `at` this phone signed. */
export function clockSkewed(serverDate: string | null | undefined, at: number): boolean {
 const server = serverDate ? Date.parse(serverDate) : Number.NaN;
 return Number.isFinite(server) && Math.abs(server - at) > ENROLLMENT_STATUS_SKEW_MS;
}
export type StatusInit = { method: 'GET'; headers: Record<string, string>; credentials: 'omit'; cache: 'no-store'; redirect: 'error'; referrerPolicy: 'no-referrer' };
type StatusFetch = (url: string, init: StatusInit) => Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;
/** What proves "I am the browser that enrolled": the raw P-256 public key sent to /enroll/begin, and a signer with its private half. */
export interface StatusProver { browserKey(): string | Promise<string>; sign(message: string): Promise<string>; nonce(): string }
const b64url = (bytes: Uint8Array): string => { let t = ''; for (const b of bytes) t += String.fromCharCode(b); return btoa(t).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
/** The prover for the page: ECDSA P-256 / SHA-256 with the enrolled browser key (WebCrypto gives P1363, 86 chars); nonce = 16 fresh random bytes (22 chars). */
export function browserKeyProver(browserKey: () => string | Promise<string>, privateKey: CryptoKey, c: Pick<Crypto, 'subtle' | 'getRandomValues'> = globalThis.crypto): StatusProver {
 return {
  browserKey,
  sign: async message => b64url(new Uint8Array(await c.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(message)))),
  nonce: () => b64url(c.getRandomValues(new Uint8Array(16))),
 };
}
/** X-ZeroOS-Enrollment = base64url(JSON {credentialId, browserKey, at, nonce, signature}); a fresh `at` and nonce every call. */
export async function enrollmentStatusHeader(origin: string, credentialId: string, prover: StatusProver, at: number): Promise<string> {
 const browserKey = await prover.browserKey(), nonce = prover.nonce();
 const signature = await prover.sign(enrollmentStatusMessage(origin, { credentialId, browserKey, at, nonce }));
 return b64url(new TextEncoder().encode(JSON.stringify({ credentialId, browserKey, at, nonce, signature })));
}
export interface StatusIo { fetch: StatusFetch; origin: string; prover: StatusProver; now?: () => number }
/** The line for a still-waiting reason (A 01:59 copy); everything not named here is the neutral STILL_WAITING_LINE. */
export function stillLine(reason: string): string {
 return reason === 'clock' ? CLOCK_LINE : reason === 'not-found' ? NOT_FOUND_LINE : reason === 'not-ready' ? NOT_READY_LINE : STILL_WAITING_LINE;
}
/**
 * Ask the status route about one credential: GET origin + /enrollment/status, exact path, no query, no body, no cookie.
 * This is NOT a PersonalClient request, so its 401 never signs anyone out (the waiting phone has no session):
 * a 401 (Helper2 ZEROOS-ENROLL-401 / -CLOCK: stale, replayed or unverifiable proof) is retried ONCE with a fresh proof;
 * a second 401 is 'clock' when it carries ZEROOS-ENROLL-401-CLOCK or its Date header is more than 300 s from `at`, else
 * 'proof-refused'. Either way the page keeps waiting with Check again. Without a prover
 * nothing is sent.
 */
export async function enrollmentStatus(credentialId: string, io?: StatusIo): Promise<StatusAnswer> {
 if (!io) return { status: 'unknown', reason: 'unavailable' };
 const now = io.now ?? Date.now;
 for (let attempt = 0; ; attempt++) {
  let header: string;
  const at = now();
  try { header = await enrollmentStatusHeader(io.origin, credentialId, io.prover, at); } catch { return { status: 'unknown', reason: 'unavailable' }; }
  let response: Awaited<ReturnType<StatusFetch>>;
  try { response = await io.fetch(io.origin + ENROLLMENT_STATUS_PATH, { method: 'GET', headers: { [ENROLLMENT_STATUS_HEADER]: header }, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' }); }
  catch { return { status: 'unknown', reason: 'network' }; }
  let body: unknown = null;
  try { body = await response.json(); } catch { body = null; }
  /* X B-3 (final): every 401 here (ZEROOS-ENROLL-401, or -CLOCK from Helper1 r3 33ea715) is re-signed with a fresh `at` and
     nonce and retried ONCE: a proof that went stale in transit (a suspended tab) is fixed by a fresh one. Only if the retry
     is refused too is it the clock line (the CLOCK code, or a Date more than 300 s from `at` for a server without the code);
     otherwise neutral. Never a sign-out, never the end of the wait. */
  if (response.status === 401 && attempt === 0) continue;
  if (response.status === 401 && (codeOf(body) === ENROLL_CLOCK_CODE || clockSkewed(response.headers.get('Date'), at))) return { status: 'unknown', reason: 'clock' };
  return readEnrollmentStatus(response.status, body, response.headers.get('Retry-After'), now());
 }
}
/** Map a status `data` member: exactly pending/approved/declined/expired; anything else is 'unknown' (keeps waiting). */
export function approvalStatusOf(data: unknown): ApprovalStatus {
 const status = (data && typeof data === 'object' && !Array.isArray(data)) ? (data as { status?: unknown }).status : undefined;
 return status === 'pending' || status === 'approved' || status === 'declined' || status === 'expired' ? status : 'unknown';
}
/** Without a prover the phone cannot prove itself: unknown, keep waiting (sends nothing). */
export async function checkApproval(handle: string): Promise<StatusAnswer> { return enrollmentStatus(handle); }
/**
 * After 'approved': start passkey sign-in at once. `signIn` resolves true when signed in. When it resolves false or
 * throws (the browser wanted a tap, the person cancelled), `showContinue` offers the one-tap fallback. Runs once.
 */
export async function continueAfterApproval(c: { signIn(): Promise<boolean>; showContinue(): void }): Promise<void> {
 let ok = false;
 try { ok = await c.signIn(); } catch { ok = false; }
 if (!ok) c.showContinue();
}
export interface WaitTimers { setInterval(fn: () => void, ms: number): unknown; clearInterval(id: unknown): void }
/** Why the page is still waiting. 'pending' = the server said pending; the rest are unknown outcomes. */
export type StillReason = 'pending' | 'unknown' | UnknownReason;
export interface ApprovalWait {
 credentialId: string;
 timers: WaitTimers;
 onEnd(status: 'approved' | 'declined' | 'expired'): void;
 /** Called after each check that did not end the wait. `manual` = it came from Check again. */
 onStill?(still: { reason: StillReason; manual: boolean; retryUntil: number; line: string }): void;
 check?: (credentialId: string) => Promise<ApprovalStatus | StatusAnswer>;
 /** Automatic checks run only while this says true (the page passes document visibility). Check again always may. */
 visible?: () => boolean;
 now?: () => number;
}
/** stop() ends the wait; checkNow() is Check again (refused while a check runs or while a 429/503 Retry-After lasts). */
export type ApprovalWaitHandle = (() => void) & { checkNow(): Promise<boolean>; retryUntil(): number; nextAt(): number };
/** Helper2 FINAL: ask every 5 s; on failures back off 5/10/20/30 s; a 429 waits Retry-After. */
export const WAIT_POLL_MS = ENROLLMENT_STATUS_POLL_MS;
export const WAIT_BACKOFF_MS: readonly number[] = ENROLLMENT_STATUS_BACKOFF_MS;
/** The scheduler's clock tick: a due check starts at most this late (a 429 is never asked before Retry-After). */
export const WAIT_TICK_MS = 250;
/**
 * Start waiting. Only one check runs at a time; the first runs at once. A 404 ZEROOS-ENROLL-404 stops the automatic checks
 * (Check again still asks); a 429, or a 503 with Retry-After, pauses both until exactly Retry-After; any other failure
 * backs off 5, 10, 20, 30, 30... s; 'pending' resets that. No local expiry: only the server ends the wait.
 */
export function startApprovalWait(w: ApprovalWait): ApprovalWaitHandle {
 const check = w.check ?? checkApproval, now = w.now ?? Date.now, visible = w.visible ?? (() => true);
 let stopped = false, running = false, auto = true, retryUntil = 0, nextAt = 0, failures = 0;
 const end = (status: 'approved' | 'declined' | 'expired') => { if (stopped) return; stop(); w.onEnd(status); };
 const still = (reason: StillReason, manual: boolean) => { if (!stopped) w.onStill?.({ reason, manual, retryUntil, line: stillLine(reason) }); };
 const failed = (reason: StillReason, manual: boolean, atLeastMs = 0) => { failures++; nextAt = now() + Math.max(WAIT_BACKOFF_MS[Math.min(failures, WAIT_BACKOFF_MS.length) - 1], atLeastMs); still(reason, manual); };
 const run = (manual: boolean): Promise<boolean> => {
  if (stopped || running || now() < retryUntil) return Promise.resolve(false);
  running = true;
  return check(w.credentialId).then(raw => {
   running = false;
   const answer: StatusAnswer = typeof raw === 'string' ? { status: raw } : raw && typeof raw === 'object' ? raw : { status: 'unknown' };
   if (answer.status === 'approved' || answer.status === 'declined' || answer.status === 'expired') { end(answer.status); return true; }
   if (answer.reason === 'rate-limited') { retryUntil = nextAt = now() + (answer.retryAfterMs ?? RETRY_AFTER_DEFAULT_MS); still('rate-limited', manual); return true; }
   /* 503 ZEROOS-ENROLL-503 with Retry-After is treated like a 429: wait exactly Retry-After (automatic checks and Check again). */
   if (answer.reason === 'not-ready' && answer.retryAfterMs !== undefined) { retryUntil = nextAt = now() + answer.retryAfterMs; still('not-ready', manual); return true; }
   if (answer.reason === 'not-found') { auto = false; still('not-found', manual); return true; }
   if (answer.status === 'pending') { failures = 0; nextAt = now() + WAIT_POLL_MS; still('pending', manual); return true; }
   failed(answer.reason ?? 'unknown', manual, answer.retryAfterMs); return true;
  }, () => { running = false; failed('unknown', manual); return true; });
 };
 const tick = () => { if (!stopped && auto && visible() && now() >= nextAt) void run(false); };
 const id = w.timers.setInterval(tick, WAIT_TICK_MS);
 function stop() { if (stopped) return; stopped = true; w.timers.clearInterval(id); }
 tick();
 return Object.assign(stop, { checkNow: () => run(true), retryUntil: () => retryUntil, nextAt: () => nextAt });
}
