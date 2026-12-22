import { execFile } from 'node:child_process';
import { lstatSync, type Stats } from 'node:fs';
import { lstat, mkdtemp, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parseGeneratedDocument } from './generatedChatDocument.js';
import type { GeneratedDocument } from '../shared/contracts/generatedDocument.js';

const openFile = promisify(execFile);
let copies = 0;
function same(actual: Stats, expected: Stats | undefined) {
  return expected && actual.dev === expected.dev && actual.ino === expected.ino;
}

export async function openGeneratedDocument(document: GeneratedDocument, verify: () => Promise<void>) {
  if (process.platform !== 'darwin' || copies >= 16) throw new Error('Open is unavailable. Download the document instead.');
  const current = parseGeneratedDocument(document);
  copies += 1;
  let folder: string | undefined, directory: Stats | undefined;
  let file: string | undefined, source: Stats | undefined;
  const retireCopy = async () => {
    try {
      if (folder && same(await lstat(folder), directory)) {
        if (file && source && same(await lstat(file), source)) await unlink(file);
        if (same(await lstat(folder), directory)) await rmdir(folder);
      }
    } catch { /* Retain any unrelated directory entries or replacement file. */ }
    finally { copies -= 1; }
  };
  try {
    folder = await mkdtemp(join(await realpath(tmpdir()), 'zeroos-document-'));
    directory = await lstat(folder);
    file = join(folder, current.name);
    await writeFile(file, Buffer.from(current.data, 'base64'), { flag: 'wx', mode: 0o400 });
    source = await lstat(file);
    await verify();
    const latest = lstatSync(file);
    if (!same(lstatSync(folder), directory) || !latest.isFile() || latest.nlink !== 1 || !same(latest, source) ||
        latest.ctimeMs !== source.ctimeMs || latest.size !== current.sizeBytes) throw new Error('Document copy changed.');
    await openFile('/usr/bin/open', ['--', file], { timeout: 5000, maxBuffer: 8192 });
    setTimeout(() => void retireCopy(), 60 * 60_000).unref();
  } catch {
    await retireCopy();
    throw new Error('Could not open the document. Download it instead.');
  }
}
