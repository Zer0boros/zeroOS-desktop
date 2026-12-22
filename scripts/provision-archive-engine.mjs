#!/usr/bin/env node
// Offline, fixed-purpose provisioner for the one pinned archive helper.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const [bundle, requestedRoot] = process.argv.slice(2);
if (!bundle || process.argv.length > 4) {
  process.stderr.write('usage: provision-archive-engine.mjs unpacked-bundle-directory [target-repository]\n');
  process.exit(2);
}
const repo = requestedRoot ? path.resolve(requestedRoot) : fileURLToPath(new URL('../', import.meta.url));
const lock = JSON.parse(await fs.readFile(path.join(repo,'server/archiveEngine.lock.json'),'utf8'));
if (lock.version !== '3.8.9') throw new Error('Archive engine version identity mismatch.');
const sources = [
  ['archive-helper',lock.helperSha256],
  ['libarchive.a',lock.librarySha256],
  ['libarchive-3.8.9.tar.xz',lock.sourceSha256],
];
for (const [name, expected] of sources) {
  const file = path.join(bundle,name);
  const st = await fs.lstat(file);
  if (!st.isFile() || st.isSymbolicLink() || createHash('sha256').update(await fs.readFile(file)).digest('hex') !== expected)
    throw new Error(`Archive artifact hash/identity mismatch: ${name}`);
}
const destination = path.join(repo,'runtime/tools/archive/libarchive-3.8.9-arm64');
await fs.mkdir(destination,{recursive:true,mode:0o700});
const staged = path.join(destination,`.archive-helper-${process.pid}.tmp`);
try {
  await fs.copyFile(path.join(bundle,'archive-helper'),staged,fs.constants.COPYFILE_EXCL);
  await fs.chmod(staged,0o700);
  await fs.rename(staged,path.join(destination,'archive-helper'));
} finally { await fs.rm(staged,{force:true}); }
process.stdout.write('Pinned archive helper provisioned offline.\n');
