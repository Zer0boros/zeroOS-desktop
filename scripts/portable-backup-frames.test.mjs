/** Isolated codec fixture. No owner paths, network, models or native GUI. */
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  PORTABLE_FRAME_BYTES, createPortableRecoveryCode, decryptPortableFrames, encryptPortableFrames,
} from '../server/portableBackupFrames.mjs';

const collect = async source => {
  const chunks = [];
  for await (const chunk of source) chunks.push(chunk);
  return Buffer.concat(chunks);
};

test('portable archive streams complete bytes and authenticates its final record', async () => {
  const source = Buffer.alloc(PORTABLE_FRAME_BYTES + 23, 0x38);
  const code = createPortableRecoveryCode();
  assert.match(code, /^[A-Za-z0-9_-]{43}$/);
  const encrypted = await collect(encryptPortableFrames(Readable.from([source]), code));
  assert.equal(encrypted.subarray(0, 8).toString(), 'ZOSPORT1');
  assert.equal(encrypted.includes(source.subarray(0, 256)), false);
  assert.deepEqual(await collect(decryptPortableFrames(Readable.from([encrypted]), code)), source);
  const chunks = Array.from({length: Math.ceil(encrypted.length / 32749)}, (_, i) => encrypted.subarray(i * 32749, (i + 1) * 32749));
  assert.deepEqual(await collect(decryptPortableFrames(Readable.from(chunks), code)), source);
  const empty = await collect(encryptPortableFrames(Readable.from([]), code));
  assert.deepEqual(await collect(decryptPortableFrames(Readable.from([empty]), code)), Buffer.alloc(0));
});

test('wrong code, malformed prefix, tampering, reordering, truncation and trailing bytes refuse', async () => {
  const data = Buffer.alloc(PORTABLE_FRAME_BYTES + 27, 0x3b);
  const code = createPortableRecoveryCode();
  const ciphertext = await collect(encryptPortableFrames(Readable.from([data]), code));
  const bad = Buffer.from(ciphertext); bad[100] ^= 1;
  const badMagic = Buffer.from(ciphertext); badMagic[0] ^= 1;
  const firstEnd = 44 + 13 + PORTABLE_FRAME_BYTES + 16;
  const secondEnd = firstEnd + 13 + 27 + 16;
  const reorder = Buffer.concat([ciphertext.subarray(0, 44), ciphertext.subarray(firstEnd, secondEnd),
    ciphertext.subarray(44, firstEnd), ciphertext.subarray(secondEnd)]);
  for (const [input, supplied] of [
    [ciphertext, createPortableRecoveryCode()], [ciphertext, code.slice(1)], [bad, code], [badMagic, code],
    [reorder, code], [ciphertext.subarray(0, -1), code], [Buffer.concat([ciphertext, Buffer.of(0)]), code],
  ]) {
    await assert.rejects(collect(decryptPortableFrames(Readable.from([input]), supplied)), /Portable backup/);
  }
});
