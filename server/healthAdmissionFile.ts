import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {HealthAdmissionRefusal, HealthSourceError} from './healthAdmission.js';

export type FileIdentity = Readonly<{dev: number; ino: number; size: number; mtimeMs: number}>;
export function fileIdentity(stat: Awaited<ReturnType<typeof fs.lstat>>): FileIdentity {
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || !Number.isSafeInteger(stat.size)) throw new HealthSourceError();
  return {dev: Number(stat.dev), ino: Number(stat.ino), size: Number(stat.size), mtimeMs: Number(stat.mtimeMs)};
}
export function sameFile(a: FileIdentity, b: FileIdentity) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

/** Never allocate or read more than the admitted cap, even if a file grows after stat. */
export async function readBoundedFile(file: string, cap: number, expected?: FileIdentity, check: () => void = () => undefined) {
  check();
  const before = fileIdentity(await fs.lstat(file));
  if (before.size > cap) throw new HealthAdmissionRefusal('source');
  if (expected && !sameFile(before, expected)) throw new HealthAdmissionRefusal('source_changed');
  const handle = await fs.open(file, 'r');
  try {
    if (!sameFile(fileIdentity(await handle.stat()), before)) throw new HealthAdmissionRefusal('source_changed');
    const chunks: Buffer[] = [];
    const hash = createHash('sha256');
    let bytes = 0;
    for (;;) {
      check();
      const chunk = Buffer.allocUnsafe(Math.min(65536, cap - bytes + 1));
      const {bytesRead} = await handle.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      bytes += bytesRead;
      if (bytes > cap) throw new HealthAdmissionRefusal('materialization');
      const part = chunk.subarray(0, bytesRead);
      hash.update(part);
      chunks.push(part);
    }
    if (bytes !== before.size || !sameFile(fileIdentity(await fs.lstat(file)), before)) throw new HealthAdmissionRefusal('source_changed');
    check();
    return {bytes: Buffer.concat(chunks, bytes), sha256: hash.digest('hex'), identity: before};
  } finally { await handle.close(); }
}
