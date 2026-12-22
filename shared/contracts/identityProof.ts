/** Wire binding only. Identity remains the sole server session authority. */
export const IDENTITY_PROOF_HEADER = 'x-zeroos-proof';
export const REMEMBERED_PAIRING_ENDED_CODE = 'ZEROOS-REMEMBERED-PAIRING-ENDED';
/** MAE-217: the trusted controller read its saved pairings and does not know this remembered key. */
export const REMEMBERED_KEY_UNKNOWN_CODE = 'ZEROOS-REMEMBERED-KEY-UNKNOWN';
export const REMEMBERED_PAIRINGS_FULL_CODE = 'ZEROOS-REMEMBERED-PAIRINGS-FULL';
/** 206 fix 6: the Owner approved, but zeroOS could not save the pairing (an Identity write failed). */
export const REMEMBERED_PAIRING_NOT_SAVED_CODE = 'ZEROOS-REMEMBERED-PAIRING-NOT-SAVED';
export const IDENTITY_PROOF_WINDOW_MS = 30_000;
/** rb3-r1 (AppArchitect 14:21 CET, R1): a phone request whose session is LIVE and whose proof verifies against that session's
 *  own key, but is refused by the proof window (outside the 30 s window, a reused nonce, a full nonce table, or a body digest
 *  that does not match the body sent), answers 401 with this code and a Date header. It is NOT a sign-out; only
 *  ZEROOS-IDENTITY-001 ends a phone session (Ruling 13). A mis-signed URL or body (a signature that does not verify for this
 *  request) stays on 001 for RB3 (AppArchitect 14:42 CET). */
export const IDENTITY_PROOF_REFUSED_CODE = 'ZEROOS-IDENTITY-005';
/** rb3-r1: the approved phone copy for the clock reason of IDENTITY_PROOF_REFUSED_CODE. */
export const IDENTITY_PROOF_CLOCK_COPY = "This iPhone's clock looks wrong. Check Date & Time settings, then try again.";
export type BrowserRequest = { method: string; url: string; contentType: string; filename: string };
export type BrowserProof = { sessionId: string; at: number; nonce: string; body: string; signature: string };
export function browserProofMessage(proof: Omit<BrowserProof, 'signature'>, request: BrowserRequest): string {
  return JSON.stringify(['zeroos-request-v1', proof.sessionId, request.method, request.url, proof.at, proof.nonce, request.contentType, request.filename, proof.body]);
}
export function browserRegistrationMessage(reservation: string, publicKey: string): string {
  return JSON.stringify(['zeroos-register-v1', reservation, publicKey]);
}
