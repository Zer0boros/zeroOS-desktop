import {decodeP3InvitationEnvelope, decodeP3Passphrase, encodeP3Passphrase} from './p3Invitation.js';

/** Additive scanner transport, not a new invitation/enrollment protocol.
 * The QR contains BOTH secrets. Treat the whole string as a one-use bearer invitation.
 * Never put it in URLs, logs, telemetry, persistent storage or error messages. */
export const P3_INVITATION_QR_MAX_CHARS = 1130;
export type P3InvitationQrDelivery = Readonly<{text: string; passphrase: string}>;
const invalid = () => new Error('Invalid invitation QR.');

export function encodeP3InvitationQr(text: unknown, passphrase: unknown): string {
  try {
    decodeP3InvitationEnvelope(text);
    const canonical = encodeP3Passphrase(decodeP3Passphrase(passphrase)).replaceAll('-', '');
    const result = `zoiqr1.${canonical}.${(text as string).slice(5)}`;
    if (result.length > P3_INVITATION_QR_MAX_CHARS) throw invalid();
    return result;
  } catch { throw invalid(); }
}

export function decodeP3InvitationQr(value: unknown): P3InvitationQrDelivery {
  try {
    if (typeof value !== 'string' || value.length > P3_INVITATION_QR_MAX_CHARS) throw invalid();
    const match = /^zoiqr1\.([0-7][0-9A-HJKMNP-TV-Z]{25})\.([A-Za-z0-9_-]+)$/.exec(value);
    // JS $ can match before a final newline; exact re-encoding below also rejects it.
    if (!match) throw invalid();
    const text = 'zoi1.' + match[2];
    const passphrase = encodeP3Passphrase(decodeP3Passphrase(match[1]));
    if (encodeP3InvitationQr(text, passphrase) !== value) throw invalid();
    return Object.freeze({text, passphrase});
  } catch { throw invalid(); }
}
