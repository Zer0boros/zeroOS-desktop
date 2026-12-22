/** Fixed transport between the stopped Python owner and the packaged Node crypto. */
import { readSync, writeSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createPortableRecoveryCode, decryptPortableFrames, encryptPortableFrames } from '../server/portableBackupFrames.mjs';

function readControls(fd) {
  const bytes = Buffer.alloc(4097);
  try {
    let read = 0;
    for (;;) {
      const bytesRead = readSync(fd, bytes, read, bytes.length - read, null);
      if (!bytesRead) break;
      read += bytesRead;
      if (read >= bytes.length) throw new Error('Unbounded portable request.');
    }
    return JSON.parse(bytes.subarray(0, read).toString('utf8'));
  } finally { bytes.fill(0); }
}

function sendResult(fd, result) {
  const bytes = Buffer.from(JSON.stringify(result) + '\n');
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const written = writeSync(fd, bytes, offset, bytes.length - offset);
      if (!written) throw new Error('Private portable receipt channel closed.');
      offset += written;
    }
  } finally { bytes.fill(0); }
}

async function main() {
  const [action, inputFd, outputFd] = process.argv.slice(2);
  if (process.argv.length !== 5 || !/^[3-9]$|^\d{2,6}$/.test(inputFd) || !/^[3-9]$|^\d{2,6}$/.test(outputFd) || inputFd === outputFd) {
    throw new Error('Unrecognized portable operation.');
  }
  const resultFd = Number(outputFd);
  const controls = readControls(Number(inputFd));
  if (action === 'encrypt') {
    if (Object.keys(controls).length !== 0) throw new Error('Portable export takes no code.');
    const code = createPortableRecoveryCode();
    await pipeline(Readable.from(encryptPortableFrames(process.stdin, code)), process.stdout);
    sendResult(resultFd, { code });
  } else if (action === 'decrypt') {
    if (Object.keys(controls).join() !== 'code' || typeof controls.code !== 'string') throw new Error('Portable recovery code required.');
    await pipeline(Readable.from(decryptPortableFrames(process.stdin, controls.code)), process.stdout);
    sendResult(resultFd, { verified: true });
  } else throw new Error('Unrecognized portable operation.');
}

try { await main(); }
catch { process.stderr.write('Portable backup encryption or authentication failed.\n'); process.exitCode = 1; }
