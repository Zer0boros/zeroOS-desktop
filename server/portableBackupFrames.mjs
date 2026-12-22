import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export const PORTABLE_FRAME_BYTES = 1024 * 1024;
const MAX_DATA_FRAMES = 4_194_304;
const MAX_STREAM_BYTES = MAX_DATA_FRAMES * PORTABLE_FRAME_BYTES;
const MAGIC = Buffer.from('ZOSPORT1');
const KEY_CONTEXT = 'zeroOS portable backup version 1';
const HEADER_BYTES = 44;
const FRAME_HEADER_BYTES = 13;
const TAG_BYTES = 16;
const FINAL_BYTES = 16;

function invalid() {
  return new Error('Portable backup is invalid or its recovery code does not match.');
}

export function createPortableRecoveryCode() {
  const bytes = randomBytes(32);
  try { return bytes.toString('base64url'); }
  finally { bytes.fill(0); }
}

function archiveKey(code, header) {
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)) throw invalid();
  const secret = Buffer.from(code, 'base64url');
  try {
    if (secret.length !== 32 || secret.toString('base64url') !== code) throw invalid();
    return Buffer.from(hkdfSync('sha256', secret, header.subarray(8, 40), KEY_CONTEXT, 32));
  } finally { secret.fill(0); }
}

function nonce(header, frame) {
  return Buffer.concat([header.subarray(40), frame.subarray(1, 9)]);
}

function encryptFrame(header, key, kind, sequence, plaintext) {
  const frame = Buffer.alloc(FRAME_HEADER_BYTES);
  frame[0] = kind;
  frame.writeBigUInt64BE(BigInt(sequence), 1);
  frame.writeUInt32BE(plaintext.length, 9);
  const cipher = createCipheriv('aes-256-gcm', key, nonce(header, frame), { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.concat([header, frame]), { plaintextLength: plaintext.length });
  return Buffer.concat([frame, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

export async function* encryptPortableFrames(source, code) {
  const header = Buffer.concat([MAGIC, randomBytes(36)]);
  const key = archiveKey(code, header);
  const frame = Buffer.alloc(PORTABLE_FRAME_BYTES);
  let used = 0;
  let sequence = 0;
  let total = 0;
  try {
    yield Buffer.from(header);
    for await (const chunk of source) {
      if (!Buffer.isBuffer(chunk)) throw invalid();
      total += chunk.length;
      if (total > MAX_STREAM_BYTES) throw invalid();
      let offset = 0;
      while (offset < chunk.length) {
        const count = Math.min(frame.length - used, chunk.length - offset);
        chunk.copy(frame, used, offset, offset + count);
        offset += count;
        used += count;
        if (used === frame.length) {
          yield encryptFrame(header, key, 0, sequence++, frame);
          used = 0;
        }
      }
    }
    if (used > 0) yield encryptFrame(header, key, 0, sequence++, frame.subarray(0, used));
    const final = Buffer.alloc(FINAL_BYTES);
    final.writeBigUInt64BE(BigInt(sequence), 0);
    final.writeBigUInt64BE(BigInt(total), 8);
    yield encryptFrame(header, key, 1, sequence, final);
  } finally {
    frame.fill(0);
    key.fill(0);
  }
}

function frameReader(source) {
  const iterator = source[Symbol.asyncIterator]();
  let chunk = Buffer.alloc(0);
  let offset = 0;
  async function hasBytes() {
    while (offset === chunk.length) {
      const result = await iterator.next();
      if (result.done) return false;
      if (!Buffer.isBuffer(result.value)) throw invalid();
      chunk = result.value;
      offset = 0;
    }
    return true;
  }
  return {
    hasBytes,
    async read(count) {
      const output = Buffer.alloc(count);
      let written = 0;
      while (written < count) {
        if (!await hasBytes()) throw invalid();
        const available = Math.min(count - written, chunk.length - offset);
        chunk.copy(output, written, offset, offset + available);
        written += available;
        offset += available;
      }
      return output;
    },
    async close() { await iterator.return?.(); },
  };
}

function decryptFrame(header, key, frame, ciphertext, tag) {
  const decipher = createDecipheriv('aes-256-gcm', key, nonce(header, frame), { authTagLength: TAG_BYTES });
  decipher.setAAD(Buffer.concat([header, frame]), { plaintextLength: ciphertext.length });
  decipher.setAuthTag(tag);
  const plaintext = decipher.update(ciphertext);
  try { decipher.final(); return plaintext; }
  catch { plaintext.fill(0); throw invalid(); }
}

/** Yields authenticated frames to private staging; the consumer must exhaust the iterator before publication. */
export async function* decryptPortableFrames(source, code) {
  const reader = frameReader(source);
  let key;
  try {
    const header = await reader.read(HEADER_BYTES);
    if (!header.subarray(0, 8).equals(MAGIC)) throw invalid();
    key = archiveKey(code, header);
    let sequence = 0;
    let total = 0;
    for (;;) {
      const frame = await reader.read(FRAME_HEADER_BYTES);
      const kind = frame[0];
      const length = frame.readUInt32BE(9);
      if (frame.readBigUInt64BE(1) !== BigInt(sequence)) throw invalid();
      if (kind === 0) {
        if (length === 0 || length > PORTABLE_FRAME_BYTES || sequence >= MAX_DATA_FRAMES || total + length > MAX_STREAM_BYTES) throw invalid();
      } else if (kind !== 1 || length !== FINAL_BYTES) throw invalid();
      const ciphertext = await reader.read(length);
      const tag = await reader.read(TAG_BYTES);
      const plaintext = decryptFrame(header, key, frame, ciphertext, tag);
      if (kind === 1) {
        if (plaintext.readBigUInt64BE(0) !== BigInt(sequence) || plaintext.readBigUInt64BE(8) !== BigInt(total) || await reader.hasBytes()) throw invalid();
        return;
      }
      sequence++;
      total += length;
      yield plaintext;
    }
  } finally {
    key?.fill(0);
    await reader.close();
  }
}
