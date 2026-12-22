/**
 * RB3 L4 (Helper2 delta 6): the phone's approval-status check while it waits for the Mac admin.
 * Import-free so the phone page can copy or import it. The server side is server/enrollmentStatus.ts.
 *
 * GET /enrollment/status on the private-personal listener, no query string, no body, no cookie needed.
 * The waiting phone has no session yet (a pending passkey cannot sign in), so it proves it is the browser that enrolled:
 * header `X-ZeroOS-Enrollment` = base64url(JSON {credentialId, browserKey, at, nonce, signature}), where
 *  - credentialId: the `id` returned by POST /enroll/finish (the WebAuthn credential id the phone itself created; not
 *    secret, the binding rests on the browser key);
 *  - browserKey: the same raw P-256 public key (87 base64url chars) sent to POST /enroll/begin;
 *  - at: the phone's Date.now() in ms; nonce: 16 random bytes, base64url (22 chars);
 *  - signature: ECDSA P-256 / SHA-256 over enrollmentStatusMessage(...), IEEE P1363 (64 bytes, 86 base64url chars),
 *    made with the browser key's private half (WebCrypto sign({name:'ECDSA',hash:'SHA-256'}) gives this format).
 * Golden vector (delta 7): shared/contracts/enrollmentStatus.vector.json holds a fixed origin, proof, the exact message
 * bytes, a signature that verifies over them, and the header the server accepts. A native or web client must reproduce
 * `message` byte for byte and verify `signature` with `proof.browserKey`.
 * Replies: 200 {ok:true,data:{status,checkedAt}}; 401 ZEROOS-ENROLL-401 bad or replayed proof (not a sign-out; re-sign
 * once with a fresh nonce); 401 ZEROOS-ENROLL-401-CLOCK + Date header (RB3 r3 Helper1, F-5): stale or future `at`, more
 * than 5 min from the server clock ("Check this phone's clock."; re-sign with `at` corrected by the Date header);
 * 404 ZEROOS-ENROLL-404 no such request for this key; 429 ZEROOS-ENROLL-429 + Retry-After; 503 ZEROOS-ENROLL-503 + Retry-After while the server's identity store
 * is not loaded (transient, keep waiting).
 */
export const ENROLLMENT_STATUS_PATH = '/enrollment/status';
export const ENROLLMENT_STATUS_HEADER = 'x-zeroos-enrollment';
export type EnrollmentStatusValue = 'pending' | 'approved' | 'declined' | 'expired';
export type EnrollmentStatusReply = {ok: true; data: {status: EnrollmentStatusValue; checkedAt: string}};
export type EnrollmentStatusProof = {credentialId: string; browserKey: string; at: number; nonce: string; signature: string};
/** The exact bytes the phone signs. `origin` is the private authority origin (the page's own origin). */
export function enrollmentStatusMessage(origin: string, p: {credentialId: string; browserKey: string; at: number; nonce: string}): string {
  return ['zeroos-enrollment-status-v1', 'GET', origin + ENROLLMENT_STATUS_PATH, p.credentialId, p.browserKey, String(p.at), p.nonce].join('\n');
}
/** Polling guidance: every 5 s while the page is visible; after a 429 or 503 wait Retry-After seconds; on a network error
 *  back off 5, 10, 20, 30 s (cap 30 s). A manual "Check again" sends one request at once (still rate-limited). */
export const ENROLLMENT_STATUS_POLL_MS = 5000;
export const ENROLLMENT_STATUS_BACKOFF_MS = [5000, 10000, 20000, 30000] as const;
