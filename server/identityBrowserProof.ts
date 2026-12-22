// Stateless wire/crypto checks. Session/key association and replay state belong to Identity.
import { createPublicKey, verify } from 'node:crypto';
import { browserProofMessage, type BrowserProof, type BrowserRequest } from '../shared/contracts/identityProof.js';
export function browserPublicKey(raw: string) {
  if (!/^[A-Za-z0-9_-]{87}$/.test(raw)) throw new Error('Invalid browser public key');
  const bytes = Buffer.from(raw, 'base64url');
  if (bytes.length !== 65 || bytes[0] !== 4 || bytes.toString('base64url') !== raw) throw new Error('Invalid browser public key');
  return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: bytes.subarray(1, 33).toString('base64url'), y: bytes.subarray(33).toString('base64url') }, format: 'jwk' });
}
export function verifyBrowserSignature(key: string, signature: string, message: string): boolean {
  try {
    if (!/^[A-Za-z0-9_-]{86}$/.test(signature)) return false;
    const bytes = Buffer.from(signature, 'base64url');
    return bytes.toString('base64url') === signature && verify('sha256', Buffer.from(message), { key: browserPublicKey(key), dsaEncoding: 'ieee-p1363' }, bytes);
  } catch { return false; }
}
export function parseBrowserProof(value: string | undefined): BrowserProof | null {
  try {
    if (!value || value.length > 1200 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
    const row = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as BrowserProof;
    if (!row || typeof row !== 'object' || Object.keys(row).sort().join(',') !== 'at,body,nonce,sessionId,signature' ||
      typeof row.sessionId !== 'string' || !/^s_[A-Za-z0-9_-]{12}$/.test(row.sessionId) || !Number.isSafeInteger(row.at) ||
      typeof row.nonce !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(row.nonce) ||
      typeof row.body !== 'string' || !/^[a-f0-9]{64}$/.test(row.body) || typeof row.signature !== 'string') return null;
    return row;
  } catch { return null; }
}
export function validBrowserProof(key: string, proof: BrowserProof, request: BrowserRequest) {
  return verifyBrowserSignature(key, proof.signature, browserProofMessage(proof, request));
}
