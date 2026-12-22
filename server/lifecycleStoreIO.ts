import fs from 'node:fs/promises';
import sync from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
// The native D-JOB gate starts plain Node, whose type stripping resolves .ts literally.
import { creationFacts, verifyFileRename, type PortableCreation } from './portableCreation.ts';

/** On failed publication, reclaim only the file identified through this writer’s exclusive descriptor. */
export function discardOwnedStage(file: string, owned: sync.BigIntStats): void {
  // Without a creation time, a closed descriptor's inode could have been recycled.
  if (owned.birthtimeNs === 0n) return;
  const matches = (name: string) => {
    const item = sync.lstatSync(name, { bigint: true, throwIfNoEntry: false });
    return item?.isFile() && item.nlink === 1n && item.dev === owned.dev && item.ino === owned.ino && item.birthtimeNs === owned.birthtimeNs;
  };
  if (!matches(file)) return;
  // Claim the directory entry first. A concurrent replacement between inspection
  // and rename must never be unlinked as if it had the original descriptor.
  const claim = sync.mkdtempSync(path.join(path.dirname(file), '.zeroos-save-cleanup-'));
  const held = path.join(claim, 'stage');
  try {
    sync.renameSync(file, held);
    if (!matches(held)) {
      // Restore a raced regular file without overwriting a newer name. If that
      // is impossible, the entry stays in the private claim directory.
      if (!sync.lstatSync(held).isFile()) return;
      sync.linkSync(held, file);
    }
    sync.unlinkSync(held);
  } finally {
    try { sync.rmdirSync(claim); } catch { /* Nonempty claim retains the entry. */ }
  }
}

/** Read only regular files through real directories; never follow owner-store symlinks. */
export async function read(root: string, relative: string): Promise<string | null> {
  let current = root;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    try { if ((await fs.lstat(current)).isSymbolicLink()) throw new Error('Project transition refuses symbolic links.'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  }
  if (!(await fs.lstat(current)).isFile()) throw new Error('Project transition requires regular store files.');
  return fs.readFile(current, 'utf8');
}
export async function rootIdentity(root: string) {
  const info = await fs.lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Project transition root is invalid.');
  return { path: await fs.realpath(root), dev: info.dev, ino: info.ino };
}
export async function durableWrite(root: string, relative: string, bytes: string) {
  await read(root, relative); // Existing target must be regular, parent must not be a link.
  const file = path.join(root, relative), directory = path.dirname(file);
  const info = await fs.lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Project transition directory is invalid.');
  const temp = `${file}.tmp-${randomUUID()}`;
  const handle = await fs.open(temp, 'wx', 0o600);
  // SSE #7: a failed write or rename removes the temporary this call created (wx: it is ours); the target is untouched.
  try {
    try { await handle.writeFile(bytes); await handle.sync(); }
    finally { await handle.close(); }
    await fs.rename(temp, file);
  } catch (error) { await fs.unlink(temp).catch(() => undefined); throw error; }
  const dir = await fs.open(directory, 'r');
  try { await dir.sync(); } finally { await dir.close(); }
}

/** Connection08 (C08-Q19/Q10): identity-scoped durable write with a compare-and-swap on the exact bytes this writer last
 * read or wrote. `expected` undefined skips the compare (evidence files); null means "must be absent". The compare runs
 * before the temp is created and again immediately before the rename; on any mismatch or failure the temp this call
 * created is removed and the target is untouched. A writer outside this process between the second compare and the
 * rename remains a residual (documented); the launcher locks (Layer 1) are the primary guard. */
export const IDENTITY_STORE_CHANGED = 'identity-store-changed-externally';
export async function durableWriteChecked(root: string, relative: string, bytes: string, expected?: string | null, beforeCommit?: () => void, portableCreation?: PortableCreation, beforeRename?: () => void) {
  const compare = async () => { if (expected !== undefined && await read(root, relative) !== expected) throw new Error(`${IDENTITY_STORE_CHANGED}: the identity file changed outside this zeroOS; nothing was saved.`); };
  await read(root, relative);
  await compare();
  const file = path.join(root, relative), directory = path.dirname(file);
  const info = await fs.lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Project transition directory is invalid.');
  const temp = `${file}.tmp-${randomUUID()}`;
  let created = false, renamed = false;
  try {
    beforeCommit?.();
    const handle = await fs.open(temp, 'wx', 0o600);
    created = true;
    try {
      await handle.writeFile(bytes);
      await handle.sync();
      if (portableCreation) {
        const createdFact = await handle.stat({bigint:true});
        const original = creationFacts(createdFact);
        portableCreation.add(temp, createdFact);
        await compare();
        beforeCommit?.();
        portableCreation.require(file);
        portableCreation.require(temp);
        sync.renameSync(temp, file);
        renamed = true;
        portableCreation.forget(temp);
        portableCreation.forget(file);
        const published = sync.fstatSync(handle.fd,{bigint:true});
        verifyFileRename(original,creationFacts(published));
        portableCreation.add(file,published);
      }
    } finally { await handle.close(); }
    if (!portableCreation) {
      await compare();
      // Synchronous caller authority check after the awaited content CAS.
      beforeCommit?.();
      if (beforeRename) {
        // A guarded replacement claims publication in the same event-loop turn as the rename.
        beforeRename();
        sync.renameSync(temp, file);
      } else {
        await fs.rename(temp, file);
      }
      renamed = true;
    }
  } finally {
    // C08-Q10: never leave our own temp behind when the rename did not happen.
    if (created && !renamed && !portableCreation) await fs.unlink(temp).catch(() => undefined);
  }
  const dir = await fs.open(directory, 'r');
  try { await dir.sync(); } finally { await dir.close(); }
}

/** Connection08 F-R1: the exact name durableWriteChecked gives its temp (`<file>.tmp-<randomUUID()>`, lowercase v4). */
const CHECKED_TEMP = /^\.tmp-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const isCheckedTempOf = (file: string, name: string) => name.startsWith(file) && CHECKED_TEMP.test(name.slice(file.length));
/** Connection08 F-R1: a writer killed between its temp and the rename (a crash cannot unlink) leaves `<file>.tmp-<uuid>`.
 * At startup, remove only names matching exactly that pattern, directly inside a real (non-symlink) directory, that are
 * unlinked regular files owned by this user. Symlinks, directories, special or hard-linked entries are left alone; unlink
 * never follows a link. Best effort: a leftover that cannot be removed is still never read as data. */
export async function removeStaleCheckedTemps(directory: string, file: string): Promise<string[]> {
  const removed: string[] = [];
  const info = await fs.lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) return removed;
  for (const name of await fs.readdir(directory)) {
    if (!isCheckedTempOf(file, name)) continue;
    const item = await fs.lstat(path.join(directory, name));
    if (!item.isFile() || item.isSymbolicLink() || item.nlink !== 1 || item.uid !== process.getuid?.()) continue;
    await fs.unlink(path.join(directory, name));
    removed.push(name);
  }
  return removed;
}
