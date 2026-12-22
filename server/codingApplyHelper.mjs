// 217 #65 (Coordinator and SA design, 17 Dec 2026): the Apply helper. Node has no directory-handle calls (openat,
// unlinkat, mkdirat, linkat, renameat), so this fixed child process stands in for one: it holds a folder as its working
// directory and acts only on single names inside it, so a parent swapped above the held folder cannot redirect a call.
// It is started by codingApplyHelper.ts with process.execPath, no flags, no shell and an empty environment; the plan
// arrives as JSON lines on stdin and every reply is one JSON line on stdout. It never prints paths or file contents.
import fs from 'node:fs';
import process from 'node:process';
import {Buffer} from 'node:buffer';
import { randomUUID } from 'node:crypto';

// Invariant 4: refuse to run with inherited Node or loader settings.
if (process.execArgv.length || process.argv.length !== 2
  || Object.keys(process.env).some(key => key === 'NODE_OPTIONS' || key.startsWith('NODE_') || key.startsWith('DYLD_'))) process.exit(70);

const LINE_LIMIT = 64 * 1024 * 1024;
const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants;
class Refusal extends Error {}
class Aborted extends Error {}
const same = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino;
const identity = value => ({ dev: value.dev, ino: value.ino });
const missing = name => { try { fs.lstatSync(name); return false; } catch (error) { if (error.code === 'ENOENT') return true; throw error; } };

// Invariant 3: every name is one entry of the held folder.
function segment(name) {
  if (typeof name !== 'string' || name === '' || name === '.' || name === '..' || name.includes('/') || name.includes('\0')
    || Buffer.byteLength(name) > 255) throw new Refusal('Application name is not a single folder entry; nothing was changed.');
  return name;
}

let buffer = '';
const inbox = [], waiting = [];
function deliver(message) { const next = waiting.shift(); if (next) next(message); else inbox.push(message); }
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  if (buffer.length > LINE_LIMIT) process.exit(71);
  for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
    const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
    let message; try { message = JSON.parse(line); } catch { process.exit(72); }
    deliver(message);
  }
});
process.stdin.on('end', () => { deliver(null); });
const next = () => inbox.length ? Promise.resolve(inbox.shift()) : new Promise(resolve => waiting.push(resolve));
const send = message => new Promise(resolve => process.stdout.write(JSON.stringify(message) + '\n', resolve));

let root = null, rootId = null;
let stack = [];          // the held folder's route below the pinned root: { name, id, parent }
let current = null;      // identity of the held folder
let trace = false;

async function ask(op, name) {
  await send({ ask: { op, name, dir: stack.map(s => s.name) } });
  const reply = await next();
  if (!reply || reply.go !== true) throw new Aborted('Application stopped before the next write; nothing further was changed.');
  // The parent may have waited for cancellation or approval. Revalidate
  // the pinned route after that wait, before acting on a bare name.
  if (!inPlace()) throw moved();
}
async function at(op, when, name) {
  if (!trace) return;
  await send({ at: { op, when, name, dir: stack.map(s => s.name) } });
  const reply = await next();
  if (!reply || reply.go !== true) throw new Aborted('Application stopped before the next write; nothing further was changed.');
}

// Invariant 1: chdir to the pinned root and compare stat('.') with its pinned (dev, ino) before anything else.
function anchor() {
  process.chdir(root);
  const here = fs.statSync('.');
  if (!same(here, rootId)) throw new Refusal('Application folder changed; nothing was changed.');
  stack = []; current = identity(here);
}
// Invariant 2: one level at a time; lstat must show a real folder (recorded), then after chdir stat('.') must be that
// folder and stat('..') the folder held before.
async function enter(name, expected) {
  segment(name);
  const seen = fs.lstatSync(name);
  if (!seen.isDirectory() || seen.isSymbolicLink()) throw new Refusal('Application parent is not a real folder; nothing was changed.');
  if (expected && !same(seen, expected)) throw new Refusal('Application parent changed during the write.');
  await at('enter', 'before', name);
  const parent = current;
  process.chdir(name);
  const here = fs.statSync('.'), above = fs.statSync('..');
  if (!same(here, seen) || !same(above, parent)) throw new Refusal('Application parent changed during the write.');
  stack.push({ name, id: identity(seen), parent }); current = identity(seen);
}
// Invariant 2 (up): after chdir('..'), stat('.') must be the saved parent, or the route is re-anchored from the root.
async function up() {
  const leaving = stack.at(-1);
  if (!leaving) throw new Refusal('Application cannot leave the chosen folder.');
  process.chdir('..');
  const here = fs.statSync('.');
  if (same(here, leaving.parent)) { stack.pop(); current = leaving.parent; return; }
  const route = stack.slice(0, -1);
  anchor();
  for (const step of route) await enter(step.name, step.id);
}
// The held folder is still where the plan says: the pinned root and every recorded folder, by path, with the same identity.
function inPlace() {
  let place = root;
  const top = fs.lstatSync(place);
  if (!top.isDirectory() || top.isSymbolicLink() || !same(top, rootId)) return false;
  for (const step of stack) {
    place = place + '/' + step.name;
    let value; try { value = fs.lstatSync(place); } catch { return false; }
    if (!value.isDirectory() || value.isSymbolicLink() || !same(value, step.id)) return false;
  }
  return same(fs.statSync('.'), current);
}
const moved = () => new Refusal('Application folder moved during the write; it was not followed.');
// Removes an entry this Apply created in the held folder, only if it is still that exact entry.
function takeBack(name, made, folder) {
  try {
    const value = fs.lstatSync(name);
    if (!same(value, made) || value.isSymbolicLink()) return;
    if (folder) { if (value.isDirectory()) fs.rmdirSync(name); } else if (value.isFile()) fs.unlinkSync(name);
  } catch { /* already gone */ }
}

// A file can change in place while the parent checks the grant. Compare the
// approved bytes through a bounded, non-following descriptor after the wait.
function confirmFile(name, expected, reason = 'Application before-image changed.') {
  const changed = () => new Refusal(reason);
  const matches = value => value.isFile() && same(value, expected) && value.mode === expected.mode;
  if (!matches(fs.lstatSync(name))) throw changed();
  const fd = fs.openSync(name, fs.constants.O_RDONLY | O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const bytes = Buffer.from(expected.text, 'utf8');
    const start = fs.fstatSync(fd);
    if (!matches(start) || start.size !== bytes.length) throw changed();
    const actual = Buffer.alloc(bytes.length);
    for (let offset = 0; offset < bytes.length;) {
      const n = fs.readSync(fd, actual, offset, bytes.length - offset, offset);
      if (!n) throw changed();
      offset += n;
    }
    const end = fs.lstatSync(name);
    if (!actual.equals(bytes) || !matches(end) || end.size !== start.size || end.ctimeMs !== start.ctimeMs) throw changed();
  } finally { fs.closeSync(fd); }
}

async function unlink(step) {
  const name = segment(step.name);
  await ask('unlink', name);
  confirmFile(name, step.id);
  fs.unlinkSync(name);
  await at('unlink', 'after', name);
  if (!inPlace()) throw moved();
  return { op: 'unlink' };
}
async function rmdir(step) {
  const name = segment(step.name);
  await ask('rmdir', name);
  const value = fs.lstatSync(name);
  if (!value.isDirectory() || value.isSymbolicLink() || !same(value, step.id)) throw new Refusal('Application directory changed.');
  try { fs.rmdirSync(name); } catch (error) {
    if (step.ifEmpty && (error.code === 'ENOTEMPTY' || error.code === 'EEXIST')) return { op: 'rmdir', notEmpty: true };
    throw error;
  }
  await at('rmdir', 'after', name);
  if (!inPlace()) throw moved();
  return { op: 'rmdir' };
}
async function mkdir(step) {
  const name = segment(step.name);
  if (!missing(name)) throw new Refusal('Application addition already exists.');
  await ask('mkdir', name);
  // Made under a private name, then renamed into place, so the folder entered next is the one made here.
  const temporary = '.zeroos-apply-d-' + randomUUID();
  fs.mkdirSync(temporary);
  const made = identity(fs.lstatSync(temporary));
  try {
    if (!missing(name)) throw new Refusal('Application addition already exists.');
    fs.renameSync(temporary, name);
  } catch (error) { takeBack(temporary, made, true); throw error; }
  await at('mkdir', 'after', name);
  if (!inPlace()) { takeBack(name, made, true); throw moved(); }
  await enter(name, made);
  if (step.mode !== undefined && step.mode !== null) fs.chmodSync('.', step.mode);
  return { op: 'mkdir', id: made };
}
async function place(step) {
  const name = segment(step.name), temporary = segment(step.temp);
  if (!temporary.startsWith('.zeroos-apply-') || typeof step.text !== 'string' || !Number.isInteger(step.mode)) throw new Refusal('Application plan is invalid.');
  let old = null;
  if (step.old) {
    old = fs.lstatSync(name);
    if (!old.isFile() || old.isSymbolicLink() || !same(old, step.old)) throw new Refusal('Application before-image changed.');
  } else if (!missing(name)) throw new Refusal('Application addition already exists.');
  await ask('open', temporary);
  const descriptor = fs.openSync(temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, step.mode);
  let created = null, placed = false;
  try {
    try {
      created = identity(fs.fstatSync(descriptor));
      fs.writeFileSync(descriptor, step.text, 'utf8');
      fs.fchmodSync(descriptor, step.mode);
    } finally { fs.closeSync(descriptor); }
    await ask('place', name);
    // The staged inode can be modified in place while waiting for permission.
    confirmFile(temporary, { ...created, text: step.text, mode: fs.constants.S_IFREG | step.mode }, 'Application temporary file changed.');
    if (old) confirmFile(name, step.old);
    if (old) fs.renameSync(temporary, name);   // replaces only the verified before-image, in the held folder (as before C)
    else {
      try { fs.linkSync(temporary, name); }    // never replaces an existing name
      catch (error) {
        if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(error.code)) throw error;
        if (!missing(name)) throw new Refusal('Application target appeared during the write.');
        fs.renameSync(temporary, name);
      }
    }
    placed = true;
    await at('place', 'after', name);
    if (!same(fs.lstatSync(name), created)) throw new Refusal('Application file did not land in the approved folder.');
    if (!inPlace()) throw moved();
    placed = false;
    return { op: 'place', id: created };
  } catch (error) {
    if (placed && created && !old) takeBack(name, created, false);
    throw error;
  } finally {
    if (created) takeBack(temporary, created, false);
  }
}

async function run(request) {
  trace = request.trace === true;
  anchor();
  const results = [];
  for (const step of request.steps) {
    if (step.op === 'enter') { await enter(step.name, step.id); results.push({ op: 'enter' }); continue; }
    if (step.op === 'up') { await up(); results.push({ op: 'up' }); continue; }
    const result = step.op === 'unlink' ? await unlink(step) : step.op === 'rmdir' ? await rmdir(step)
      : step.op === 'mkdir' ? await mkdir(step) : step.op === 'place' ? await place(step) : null;
    if (!result) throw new Refusal('Application plan is invalid.');
    results.push(result);
    if (result.notEmpty) break;
  }
  return results;
}

const first = await next();
if (!first || typeof first.root !== 'string' || !first.root.startsWith('/') || !first.rootId) process.exit(73);
root = first.root; rootId = { dev: first.rootId.dev, ino: first.rootId.ino };
await send({ ready: true });
for (;;) {
  const request = await next();
  if (request === null) break;
  if (!request || !Number.isInteger(request.id) || !Array.isArray(request.steps)) process.exit(74);
  let reply;
  try { reply = { id: request.id, ok: true, results: await run(request) }; }
  catch (error) {
    reply = { id: request.id, ok: false, aborted: error instanceof Aborted,
      error: error instanceof Refusal || error instanceof Aborted ? error.message : 'Application write failed.', code: typeof error?.code === 'string' ? error.code : null };
  }
  try { process.chdir('/'); } catch { /* the next request anchors again */ }
  await send(reply);
}
process.exit(0);
