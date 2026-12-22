/** Pure transient ZOI1 codec. No provisioning, store writes, listener or authentication effects. */
import {createCipheriv, createDecipheriv, hkdfSync, randomBytes} from 'node:crypto';
import {P3CodecError} from '../shared/contracts/p3Wire.js';
import {decodeP3InvitationEnvelope, decodeP3Passphrase, encodeP3InvitationEnvelope, encodeP3Passphrase, parseP3InvitationContent, serializeP3InvitationContent, type P3InvitationContent} from '../shared/contracts/p3Invitation.js';
const info = Buffer.from('zeroos-invite-v1', 'utf8');
/** Production randomness is always CSPRNG. Deterministic construction belongs only in synthetic fixtures. */
export function sealP3Invitation(value: unknown): Readonly<{text: string; passphrase: string}> {
  const plaintext = Buffer.from(serializeP3InvitationContent(value)), secret = randomBytes(16), header = Buffer.alloc(38);
  header.set(Buffer.from('ZOI', 'ascii')); header[3] = 1; header[4] = 1; header[5] = 1;
  header.set(randomBytes(16), 10); header.set(randomBytes(12), 26);
  const key = Buffer.from(hkdfSync('sha256', secret, header.subarray(10, 26), info, 32));
  try {
    const cipher = createCipheriv('chacha20-poly1305', key, header.subarray(26, 38), {authTagLength: 16}); cipher.setAAD(header, {plaintextLength: plaintext.byteLength});
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Object.freeze({text: encodeP3InvitationEnvelope(Buffer.concat([header, ciphertext, cipher.getAuthTag()])), passphrase: encodeP3Passphrase(secret)});
  } finally { key.fill(0); secret.fill(0); plaintext.fill(0); }
}
export function openP3Invitation(text: unknown, passphrase: unknown): P3InvitationContent {
  const {header, ciphertext, tag} = decodeP3InvitationEnvelope(text), secret = decodeP3Passphrase(passphrase);
  const key = Buffer.from(hkdfSync('sha256', secret, header.subarray(10, 26), info, 32));
  let partial: Buffer | undefined, plaintext: Buffer | undefined;
  try {
    try {
      const decipher = createDecipheriv('chacha20-poly1305', key, header.subarray(26, 38), {authTagLength: 16});
      decipher.setAAD(header, {plaintextLength: ciphertext.byteLength}); decipher.setAuthTag(tag); partial = decipher.update(ciphertext);
      plaintext = Buffer.concat([partial, decipher.final()]);
    } catch { throw new P3CodecError('inviteOpenFailed'); }
    return parseP3InvitationContent(plaintext);
  } finally { key.fill(0); secret.fill(0); partial?.fill(0); plaintext?.fill(0); }
}
