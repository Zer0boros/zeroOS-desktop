import {P3CodecError, p3Require, p3Base64url, p3DecodeBase64url, p3Utf8} from './p3Wire.js';
/** Server-v6 default profile only. These fields are untrusted bootstrap data, never an account grant. */
export const P3_INVITATION_LIMITS = Object.freeze({textChars: 1200, plaintextBytes: 768, headerBytes: 38, tagBytes: 16, passphraseChars: 128});
export type P3InvitationContent = Readonly<{
  v: 1; kind: 'new-person' | 'add-device' | 'recovery'; serverId: string; origin: string;
  caPin: string; authKey: string; claim: string; inviteId: string; claimUntil: number; keyUntil: number;
}>;
const code = 'inviteContentInvalid' as const;
const fields = ['v', 'kind', 'serverId', 'origin', 'caPin', 'authKey', 'claim', 'inviteId', 'claimUntil', 'keyUntil'] as const;
const crockford = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const encoder = new TextEncoder();
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0);
function origin(value: unknown): string {
  p3Require(typeof value === 'string' && value.length <= 255, code);
  const match = /^https:\/\/([a-zA-Z0-9.-]+)(?::443)?$/.exec(value);
  p3Require(match, code);
  const host = match[1].toLowerCase();
  p3Require(host.length <= 253 && host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) && !/^\d+(?:\.\d+){3}$/.test(host), code);
  const canonical = 'https://' + host;
  try { p3Require(new URL(value).origin === canonical, code); }
  catch { throw new P3CodecError(code); }
  return canonical;
}
export function validateP3InvitationContent(value: unknown): P3InvitationContent {
  p3Require(value !== null && typeof value === 'object' && !Array.isArray(value), code);
  const v = value as Record<string, unknown>;
  p3Require(Object.keys(v).sort().join(',') === [...fields].sort().join(','), code);
  p3Require(v.v === 1 && ['new-person', 'add-device', 'recovery'].includes(v.kind as string), code);
  p3Require(typeof v.serverId === 'string' && /^srv[a-z2-7]{16}$/.test(v.serverId), code);
  p3Require(typeof v.caPin === 'string' && /^sha256:[0-9a-f]{64}$/.test(v.caPin), code);
  p3Require(typeof v.authKey === 'string' && /^[\x20-\x7e]{1,128}$/.test(v.authKey) && v.authKey.startsWith('tskey-auth-'), code);
  p3Require(p3DecodeBase64url(v.claim, 43, code).byteLength === 32 && p3DecodeBase64url(v.inviteId, 22, code).byteLength === 16, code);
  p3Require(integer(v.claimUntil) && integer(v.keyUntil), code);
  return Object.freeze({v: 1, kind: v.kind as P3InvitationContent['kind'], serverId: v.serverId, origin: origin(v.origin), caPin: v.caPin,
    authKey: v.authKey, claim: v.claim as string, inviteId: v.inviteId as string, claimUntil: v.claimUntil, keyUntil: v.keyUntil});
}
/** Flat grammar only: strings/numbers. Duplicate escaped aliases refuse before JSON.parse can erase them. */
function flatObject(raw: string): unknown {
  let at = 0;
  const white = () => { while (at < raw.length && /[\t\r\n ]/.test(raw[at])) at++; };
  const string = (): string => {
    p3Require(raw[at] === '"', code);
    const start = at++;
    while (at < raw.length) {
      const char = raw[at++];
      if (char === '\\') { at++; continue; }
      if (char === '"') { try { return JSON.parse(raw.slice(start, at)) as string; } catch { throw new P3CodecError(code); } }
    }
    throw new P3CodecError(code);
  };
  white(); p3Require(raw[at++] === '{', code); white();
  const result = Object.create(null) as Record<string, unknown>, seen = new Set<string>();
  if (raw[at] !== '}') for (;;) {
    const key = string(); p3Require(!seen.has(key) && seen.size < fields.length, code); seen.add(key);
    white(); p3Require(raw[at++] === ':', code); white();
    let value: string | number;
    if (raw[at] === '"') value = string();
    else {
      // Only unsigned decimal integer tokens: never round fractional/exponent input into a valid integer.
      const match = /^(?:0|[1-9]\d*)/.exec(raw.slice(at));
      p3Require(match, code); at += match[0].length; value = Number(match[0]); p3Require(Number.isFinite(value), code);
    }
    result[key] = value; white();
    if (raw[at] !== ',') break;
    at++; white();
  }
  p3Require(raw[at++] === '}', code); white(); p3Require(at === raw.length, code);
  return result;
}
export function parseP3InvitationContent(bytes: Uint8Array): P3InvitationContent {
  p3Require(bytes instanceof Uint8Array && bytes.byteLength <= P3_INVITATION_LIMITS.plaintextBytes, code);
  return validateP3InvitationContent(flatObject(p3Utf8(bytes, code)));
}
export function serializeP3InvitationContent(value: unknown): Uint8Array {
  const bytes = encoder.encode(JSON.stringify(validateP3InvitationContent(value)));
  p3Require(bytes.byteLength <= P3_INVITATION_LIMITS.plaintextBytes, code);
  return bytes;
}
/** Big-endian 128-bit integer, exactly 26 digits; never a randomness source. */
export function encodeP3Passphrase(bytes: Uint8Array): string {
  p3Require(bytes instanceof Uint8Array && bytes.byteLength === 16, 'invitePassphraseMalformed');
  let n = 0n;
  for (const byte of bytes) n = (n << 8n) | BigInt(byte);
  let text = '';
  for (let i = 0; i < 26; i++) { text = crockford[Number(n & 31n)] + text; n >>= 5n; }
  return [text.slice(0, 5), text.slice(5, 10), text.slice(10, 15), text.slice(15, 20), text.slice(20)].join('-');
}
export function decodeP3Passphrase(value: unknown): Uint8Array {
  const error = 'invitePassphraseMalformed' as const;
  p3Require(typeof value === 'string' && value.length <= P3_INVITATION_LIMITS.passphraseChars && /^[\x20-\x7e]*$/.test(value), error);
  const text = value.replace(/[ -]/g, '').toUpperCase().replaceAll('O', '0').replace(/[IL]/g, '1');
  p3Require(text.length === 26 && /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(text), error);
  let n = 0n;
  for (const char of text) { const digit = crockford.indexOf(char); p3Require(digit >= 0, error); n = (n << 5n) | BigInt(digit); }
  const bytes = new Uint8Array(16);
  for (let i = 15; i >= 0; i--) { bytes[i] = Number(n & 255n); n >>= 8n; }
  return bytes;
}
export type P3InvitationEnvelope = Readonly<{header: Uint8Array; ciphertext: Uint8Array; tag: Uint8Array}>;
export function decodeP3InvitationEnvelope(value: unknown): P3InvitationEnvelope {
  const error = 'inviteFormatUnsupported' as const;
  p3Require(typeof value === 'string' && value.length <= P3_INVITATION_LIMITS.textChars && value.startsWith('zoi1.'), error);
  const bytes = p3DecodeBase64url(value.slice(5), P3_INVITATION_LIMITS.textChars - 5, error);
  p3Require(bytes.byteLength >= 54 && bytes[0] === 0x5a && bytes[1] === 0x4f && bytes[2] === 0x49 && bytes[3] === 1 && bytes[4] === 1 && bytes[5] === 1 && bytes.slice(6, 10).every(b => b === 0), error);
  p3Require(bytes.byteLength - 54 <= P3_INVITATION_LIMITS.plaintextBytes, code);
  return {header: bytes.slice(0, 38), ciphertext: bytes.slice(38, -16), tag: bytes.slice(-16)};
}
export function encodeP3InvitationEnvelope(bytes: Uint8Array): string {
  // Prevent a caller from allocating/encoding an arbitrary-sized buffer through this helper.
  p3Require(bytes instanceof Uint8Array && bytes.byteLength <= P3_INVITATION_LIMITS.plaintextBytes + 54, 'inviteFormatUnsupported');
  const text = 'zoi1.' + p3Base64url(bytes); decodeP3InvitationEnvelope(text); return text;
}
