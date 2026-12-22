/** 217 #65 CR round 3 (ARE): swaps at the call itself (after every check, immediately before the system call) for the
 * delete, the emptied-folder rmdir, the new-folder mkdir, the replaced-folder rmdir and the final placement; plus guard
 * tests that fail when one guard is removed. Synthetic temp folders only. */
import {applyHelperHooks} from './codingApplyHelper.js';
import assert from 'node:assert/strict';
import {mock, test} from 'node:test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {applyCodingCandidate, selectCodingCandidateFiles} from './codingCandidate.js';

type Image = {mode: '100644' | '100755'; text: string} | null;
type Entry = {path: string; before: Image; after: Image};
const file = (text: string): Image => ({mode: '100644', text});
function candidate(entries: Entry[]) {
  const dummy = {path: '~~dummy.txt', before: null, after: file('dummy')};
  return selectCodingCandidateFiles({fingerprint: 'a'.repeat(64), entries: [...entries, dummy], review: ''} as never, entries.map(e => e.path));
}
function list(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, rel: string) => { for (const n of fs.readdirSync(d).sort()) { const f = path.join(d, n), r = rel ? rel + '/' + n : n, s = fs.lstatSync(f); out.push(r + (s.isDirectory() ? '/' : s.isSymbolicLink() ? '@' : '')); if (s.isDirectory()) walk(f, r); } };
  walk(dir, ''); return out;
}
function setup() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c65c-')));
  for (const d of ['proj', 'outside']) fs.mkdirSync(path.join(base, d), {recursive: true});
  return {base, proj: path.join(base, 'proj'), outside: path.join(base, 'outside')};
}
const put = (p: string, text: string) => { fs.mkdirSync(path.dirname(p), {recursive: true}); fs.writeFileSync(p, text); };
const leftovers = (proj: string) => fs.readdirSync(proj).filter(n => n.startsWith('.zeroos-apply'));
async function attempt(work: Promise<unknown>) { try { await work; return null; } catch (error) { return error as Error; } }
function atCall(root: string, op: string, target: string, act: () => void, when = 'before') {
  const previous = applyHelperHooks.at;
  let fired = false;
  applyHelperHooks.at = event => {
    if (!fired && event.when === when && event.op === op && path.join(root, ...event.dir, event.name) === target) {
      fired = true;
      act();
    }
  };
  return { fired: () => fired, restore: () => { applyHelperHooks.at = previous; } };
}
type Op = 'readdir';
/** Runs 'act' once, at the first matching call, either just before the real call ('before') or just after it ('after'). */
function hook(ops: Op[], match: (op: Op, args: unknown[]) => boolean, act: () => void, when: 'before' | 'after' = 'before') {
  let fired = false; const restores: Array<() => void> = [];
  for (const op of ops) {
    const original = (fsp as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[op];
    const m = mock.method(fsp as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>, op, async (...args: unknown[]) => {
      const hit = !fired && match(op, args);
      if (hit && when === 'before') { fired = true; act(); }
      const result = await original.apply(fsp, args);
      if (hit && when === 'after') { fired = true; act(); }
      return result;
    });
    restores.push(() => m.mock.restore());
  }
  return {fired: () => fired, restore: () => restores.reverse().forEach(r => r())};
}
/** The swap a racer makes: the project folder a is moved aside and a link to an outside folder takes its place. */
const swapTo = (e: ReturnType<typeof setup>, outsideFolder: string) => () => {
  fs.renameSync(path.join(e.proj, 'a'), path.join(e.base, 'a-aside')); fs.symlinkSync(outsideFolder, path.join(e.proj, 'a'));
};

test('#65 at-call (delete, was :489): the file is redirected at the call; nothing outside is deleted', async () => {
  const e = setup(); put(path.join(e.proj, 'a/b/f.txt'), 'F\n'); put(path.join(e.proj, 'a/b/keep.txt'), 'K\n');
  const victim = path.join(e.outside, 'victim'); put(path.join(victim, 'b/f.txt'), 'OUTSIDE\n');
  const target = path.join(e.proj, 'a/b/f.txt');
  const h = atCall(e.proj, 'unlink', target, swapTo(e, victim));
  let err: Error | null; try { err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/b/f.txt', before: file('F\n'), after: null}]), false)); } finally { h.restore(); }
  assert.ok(h.fired(), 'swap at the call');
  assert.equal(fs.readFileSync(path.join(e.base, 'a-aside/b/f.txt'), 'utf8'), 'F\n', 'the original must survive the folder move');
  assert.equal(fs.existsSync(path.join(victim, 'b/f.txt')) ? fs.readFileSync(path.join(victim, 'b/f.txt'), 'utf8') : 'DELETED', 'OUTSIDE\n', 'a file outside the chosen folder was deleted');
  assert.ok(err, 'Apply must refuse');
  assert.deepEqual(leftovers(e.proj), [], 'quarantine and temporary files cleaned up');
});

test('#65 at-call (emptied folder rmdir, was :493): the folder is redirected at the call; no outside folder is removed', async () => {
  const e = setup(); put(path.join(e.proj, 'a/b/f.txt'), 'F\n'); put(path.join(e.proj, 'a/keep.txt'), 'K\n');
  const victim = path.join(e.outside, 'victim'); fs.mkdirSync(path.join(victim, 'b'), {recursive: true});
  const folder = path.join(e.proj, 'a/b');
  const h = atCall(e.proj, 'rmdir', folder, swapTo(e, victim));
  let err: Error | null; try { err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/b/f.txt', before: file('F\n'), after: null}]), false)); } finally { h.restore(); }
  assert.ok(h.fired(), 'swap at the call');
  assert.ok(fs.existsSync(path.join(victim, 'b')), 'a folder outside the chosen folder was removed');
  assert.ok(err, 'Apply must refuse');
  assert.deepEqual(leftovers(e.proj), []);
});

test('#65 at-call (new folder mkdir, was :412): the parent is redirected at the call; no folder is left outside', async () => {
  const e = setup(); put(path.join(e.proj, 'a/keep.txt'), 'K\n');
  const victim = path.join(e.outside, 'victim'); fs.mkdirSync(victim, {recursive: true});
  const child = path.join(e.proj, 'a/new');
  const h = atCall(e.proj, 'mkdir', child, swapTo(e, victim));
  let err: Error | null; try { err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/new/f.txt', before: null, after: file('Z')}]), false)); } finally { h.restore(); }
  assert.ok(h.fired(), 'swap at the call');
  assert.deepEqual(list(victim), [], 'a folder was created outside the chosen folder and left there');
  assert.ok(err, 'Apply must refuse');
  assert.deepEqual(leftovers(e.proj), []);
});

test('#65 at-call (replaced folder rmdir in removeEmpty, was :510): the folder is redirected at the call; no outside folder is removed', async () => {
  const e = setup(); fs.mkdirSync(path.join(e.proj, 'a/x'), {recursive: true}); put(path.join(e.proj, 'a/keep.txt'), 'K\n');
  const victim = path.join(e.outside, 'victim'); fs.mkdirSync(path.join(victim, 'x'), {recursive: true});
  const folder = path.join(e.proj, 'a/x');
  const h = atCall(e.proj, 'rmdir', folder, swapTo(e, victim));
  let err: Error | null; try { err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/x', before: null, after: file('Z')}]), false)); } finally { h.restore(); }
  assert.ok(h.fired(), 'swap at the call');
  assert.ok(fs.existsSync(path.join(victim, 'x')), 'a folder outside the chosen folder was removed');
  assert.ok(err, 'Apply must refuse');
  assert.deepEqual(leftovers(e.proj), []);
});

test('#65 at-call (final placement, was :559): the parent moved outside and linked back at the call; no file lands outside and Apply refuses', async () => {
  const e = setup(); put(path.join(e.proj, 'a/keep.txt'), 'K\n');
  const full = path.join(e.proj, 'a/f.txt'), moved = path.join(e.outside, 'a-moved');
  const h = atCall(e.proj, 'place', full, () => { fs.renameSync(path.join(e.proj, 'a'), moved); fs.symlinkSync(moved, path.join(e.proj, 'a')); });
  let err: Error | null; try { err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/f.txt', before: null, after: file('Z')}]), false)); } finally { h.restore(); }
  assert.ok(h.fired(), 'swap at the call');
  assert.deepEqual(list(moved).filter(n => n !== 'keep.txt'), [], 'a file was placed outside the chosen folder');
  assert.ok(err, 'Apply must refuse');
  assert.deepEqual(leftovers(e.proj), []);
});

test('#65 guard (no-replace placement): a parent swapped at the final placement never replaces an outside file of the same name', async () => {
  const e = setup(); put(path.join(e.proj, 'a/keep.txt'), 'K\n');
  const victim = path.join(e.outside, 'victim'); put(path.join(victim, 'f.txt'), 'OUTSIDE\n');
  const full = path.join(e.proj, 'a/f.txt');
  const h = atCall(e.proj, 'place', full, swapTo(e, victim));
  let err: Error | null; try { err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/f.txt', before: null, after: file('NEW\n')}]), false)); } finally { h.restore(); }
  assert.ok(h.fired(), 'swap at the call');
  assert.equal(fs.existsSync(path.join(victim, 'f.txt')) ? fs.readFileSync(path.join(victim, 'f.txt'), 'utf8') : 'DELETED', 'OUTSIDE\n', 'an outside file was replaced');
  assert.ok(err, 'Apply must refuse');
});

test('#65 guard (new-folder inode confirm, was :417): a folder Apply made, replaced by another real folder right after it was created, is refused', async () => {
  const e = setup(); put(path.join(e.proj, 'a/keep.txt'), 'K\n');
  const child = path.join(e.proj, 'a/new');
  const h = atCall(e.proj, 'mkdir', child, () => { fs.renameSync(child, path.join(e.proj, 'a/new-made')); fs.mkdirSync(child); }, 'after');
  let err: Error | null; try { err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/new/f.txt', before: null, after: file('Z')}]), false)); } finally { h.restore(); }
  assert.ok(h.fired(), 'replacement after mkdir');
  assert.ok(err, 'Apply continued into a folder it did not make');
  assert.deepEqual(list(child), [], 'the replacement folder received the file');
});

test('#65 guard (pinned folder re-check before removal, was :509): a replaced folder is never moved or removed, even for a moment', async () => {
  const e = setup(); fs.mkdirSync(path.join(e.proj, 'a/x'), {recursive: true}); put(path.join(e.proj, 'a/keep.txt'), 'K\n');
  const folder = path.join(e.proj, 'a/x'); let reads = 0, replacement = -1;
  const h = hook(['readdir'], (_op, args) => args[0] === folder && ++reads === 2, () => {
    fs.renameSync(folder, path.join(e.proj, 'a/x-pinned')); fs.mkdirSync(folder); put(path.join(folder, 'owner.txt'), 'OWNER\n'); replacement = fs.lstatSync(folder).ino;
  }, 'after');
  const movedInodes: number[] = []; const rename = fsp.rename;
  const rec = mock.method(fsp, 'rename', async (from: fs.PathLike, to: fs.PathLike) => { try { movedInodes.push(fs.lstatSync(from).ino); } catch { /* missing */ } return rename.call(fsp, from, to); });
  let err: Error | null; try { err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/x', before: null, after: file('Z')}]), false)); } finally { rec.mock.restore(); h.restore(); }
  assert.ok(h.fired(), 'replacement after the listing');
  assert.ok(err, 'Apply must refuse');
  assert.equal(movedInodes.includes(replacement), false, 'the replacement folder was moved');
  assert.equal(fs.readFileSync(path.join(folder, 'owner.txt'), 'utf8'), 'OWNER\n');
});

test('#65 guard: redirecting the parent before temporary file creation leaves no outside file', async () => {
  const e = setup(), victim = path.join(e.outside, 'victim');
  fs.mkdirSync(victim);
  fs.mkdirSync(path.join(e.proj, 'a'), { recursive: true });
  const previous = applyHelperHooks.at;
  let fired = false;
  applyHelperHooks.at = event => {
    if (!fired && event.op === 'open' && event.when === 'before' && event.dir.join('/') === 'a') {
      fired = true;
      swapTo(e, victim)();
    }
  };
  try {
    const err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/f.txt', before: null, after: file('Z')}]), false));
    assert.ok(fired);
    assert.ok(err, 'Apply must refuse');
    assert.deepEqual(fs.readdirSync(victim), []);
    assert.deepEqual(fs.readdirSync(path.join(e.base, 'a-aside')), []);
  } finally { applyHelperHooks.at = previous; }
});

for (const replace of [true, false]) for (const op of ['unlink', 'place'] as const) {
  test('#65 concurrent edit during the final ' + op + ' confirmation keeps the ' + (replace ? 'replacement' : 'in-place edit'), async () => {
    const e = setup(), target = path.join(e.proj, 'a/f.txt');
    put(target, 'original\n');
    const h = atCall(e.proj, op, target, () => {
      if (replace) fs.renameSync(target, target + '.saved');
      put(target, 'modified\n');
    });
    try {
      const err = await attempt(applyCodingCandidate(e.proj, candidate([{
        path: 'a/f.txt', before: file('original\n'), after: op === 'unlink' ? null : file('proposed\n'),
      }]), false));
      assert.ok(h.fired());
      assert.equal(fs.readFileSync(target, 'utf8'), 'modified\n');
      assert.ok(err, 'Apply must refuse');
      assert.deepEqual(leftovers(e.proj), []);
    } finally { h.restore(); }
  });
}
