/** Pure P3 wire primitives. No identity, network, persistence or admission authority. */
export type P3CodecErrorCode = 'inviteFormatUnsupported' | 'invitePassphraseMalformed' | 'inviteOpenFailed' | 'inviteContentInvalid' | 'sidecarHeaderInvalid';
const messages: Record<P3CodecErrorCode, string> = {
  inviteFormatUnsupported: 'Invitation format is unsupported.',
  invitePassphraseMalformed: 'Invitation passphrase is malformed.',
  inviteOpenFailed: 'Invitation could not be opened.',
  inviteContentInvalid: 'Invitation content is invalid.',
  sidecarHeaderInvalid: 'Sidecar header is invalid.',
};
/** Messages/cause never contain attacker-supplied text, plaintext or key material. */
export class P3CodecError extends Error {
  constructor(readonly code: P3CodecErrorCode) { super(messages[code]); this.name = 'P3CodecError'; }
}
export function p3Require(condition: unknown, code: P3CodecErrorCode): asserts condition {
  if (!condition) throw new P3CodecError(code);
}
export function p3Base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
export function p3DecodeBase64url(value: unknown, maxChars: number, code: P3CodecErrorCode): Uint8Array {
  p3Require(typeof value === 'string' && value.length > 0 && value.length <= maxChars && /^[A-Za-z0-9_-]+$/.test(value) && value.length % 4 !== 1, code);
  let binary: string;
  try { binary = atob(value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4)); }
  catch { throw new P3CodecError(code); }
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  p3Require(p3Base64url(bytes) === value, code);
  return bytes;
}
export function p3Utf8(bytes: Uint8Array, code: P3CodecErrorCode): string {
  try { return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes); }
  catch { throw new P3CodecError(code); }
}
