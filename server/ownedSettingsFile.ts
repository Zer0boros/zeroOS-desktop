import { constants, fstatSync, lstatSync, openSync, closeSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';

export function readOwnedSettingsFile(directory: string, name: string, maxBytes: number): string | null {
  const root = lstatSync(directory, {throwIfNoEntry:false});
  if (!root) return null;
  if (!root.isDirectory() || root.uid !== process.getuid?.() || (root.mode & 0o022)
    || realpathSync(directory) !== directory) throw new Error('Invalid runtime settings directory.');
  const file = path.join(directory, name);
  const entry = lstatSync(file, {throwIfNoEntry:false});
  if (!entry) return null;
  if (!entry.isFile() || entry.nlink !== 1 || entry.uid !== root.uid || (entry.mode & 0o022)
    || entry.size > maxBytes) throw new Error('Invalid runtime settings file.');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const held = fstatSync(fd);
    const same = (item: typeof entry) => item.dev === held.dev && item.ino === held.ino && item.mode === held.mode
      && item.uid === held.uid && item.nlink === held.nlink && item.size === held.size && item.ctimeMs === held.ctimeMs;
    if (!same(entry)) throw new Error('Runtime settings changed.');
    const bytes = Buffer.alloc(held.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (count === 0) break;
      offset += count;
    }
    const current = lstatSync(directory);
    if (offset !== held.size || !same(fstatSync(fd)) || !same(lstatSync(file))
      || current.dev !== root.dev || current.ino !== root.ino || current.mode !== root.mode || realpathSync(directory) !== directory) {
      throw new Error('Runtime settings changed.');
    }
    return bytes.toString('utf8', 0, offset);
  } finally { closeSync(fd); }
}
