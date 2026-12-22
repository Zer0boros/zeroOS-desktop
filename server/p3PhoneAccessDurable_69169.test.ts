/** 69169 Security F2: the saved Phone access choice survives a crash. After the atomic rename of phone-access.json the
 *  parent directory is fsynced, so the new directory entry is durable. The fs layer is spied on; temp dirs only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {writeP3PhoneAccess, readP3PhoneAccess, P3_PHONE_ACCESS_FILE} from './p3PhoneLink.js';

const tempDir = (t: test.TestContext) => {const d = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-f2-')); fs.chmodSync(d, 0o700); t.after(() => fs.rmSync(d, {recursive: true, force: true})); return d;};
function spy(t: test.TestContext) {
  const events: string[] = [], paths = new Map<number, string>();
  const open = fs.openSync, fsync = fs.fsyncSync, rename = fs.renameSync, close = fs.closeSync;
  t.mock.method(fs, 'openSync', (p: fs.PathLike, ...rest: unknown[]) => {const fd = (open as (...a: unknown[]) => number)(p, ...rest); paths.set(fd, String(p)); events.push('open ' + path.basename(String(p))); return fd;});
  t.mock.method(fs, 'fsyncSync', (fd: number) => {events.push('fsync ' + path.basename(paths.get(fd) ?? '?')); return fsync(fd);});
  t.mock.method(fs, 'renameSync', (a: fs.PathLike, b: fs.PathLike) => {events.push('rename ' + path.basename(String(b))); return rename(a, b);});
  t.mock.method(fs, 'closeSync', (fd: number) => {events.push('close ' + path.basename(paths.get(fd) ?? '?')); return close(fd);});
  return events;
}

test('F2 Phone access write: temp fsync, rename, THEN fsync of the parent directory (and it is closed)', t => {
  const dir = tempDir(t), events = spy(t), name = path.basename(dir);
  writeP3PhoneAccess(dir, 'off');
  const rename = events.indexOf('rename ' + P3_PHONE_ACCESS_FILE);
  assert.ok(rename > 0, events.join(' | '));
  assert.ok(events.slice(0, rename).some(e => /^fsync \.phone-access-.*\.tmp$/.test(e)), 'the temp file is fsynced before the rename');
  const dirSync = events.indexOf('fsync ' + name, rename);
  assert.ok(dirSync > rename, 'the parent directory is fsynced after the rename: ' + events.join(' | '));
  assert.ok(events.indexOf('close ' + name, dirSync) > dirSync, 'the directory handle is closed');
  t.mock.restoreAll();
  assert.equal(readP3PhoneAccess(dir), 'off');
  assert.deepEqual(fs.readdirSync(dir), [P3_PHONE_ACCESS_FILE], 'no temp file left');
});

test('F2 a failed directory fsync is a failed save (no silent "saved"), and the new file content stays intact', t => {
  const dir = tempDir(t), fsync = fs.fsyncSync;
  const open = fs.openSync, dirs = new Set<number>();
  t.mock.method(fs, 'openSync', (p: fs.PathLike, ...rest: unknown[]) => {const fd = (open as (...a: unknown[]) => number)(p, ...rest); if (String(p) === dir) dirs.add(fd); return fd;});
  t.mock.method(fs, 'fsyncSync', (fd: number) => {if (dirs.has(fd)) throw Object.assign(Error('EIO'), {code: 'EIO'}); return fsync(fd);});
  assert.throws(() => writeP3PhoneAccess(dir, 'off'), /EIO/);
  t.mock.restoreAll();
  assert.equal(readP3PhoneAccess(dir), 'off', 'the renamed file is in place; only durability was not confirmed');
  assert.deepEqual(fs.readdirSync(dir), [P3_PHONE_ACCESS_FILE]);
});
