/** 217 #65 CR follow-up (ARE): parent-folder swap races on delete, rmdir and nested mkdir, plus guards proving each
 * parent check (canonical path, pinned inode) is load-bearing on its own. Synthetic temp folders only. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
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
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c65r-')));
  for (const d of ['proj', 'outside']) fs.mkdirSync(path.join(base, d), {recursive: true});
  return {base, proj: path.join(base, 'proj'), outside: path.join(base, 'outside')};
}

async function attempt(work: Promise<unknown>) { try { await work; return null; } catch (error) { return error as Error; } }

test('#65 race: a parent swapped for an outside link just before a delete never deletes the outside file', async () => {
  const e = setup(); fs.mkdirSync(path.join(e.proj, 'sub')); fs.writeFileSync(path.join(e.proj, 'sub/del.txt'), 'X');
  fs.mkdirSync(path.join(e.outside, 'victim')); fs.writeFileSync(path.join(e.outside, 'victim/del.txt'), 'X');
  let swapped = false;
  const fence = () => { if (!swapped) { swapped = true; fs.renameSync(path.join(e.proj, 'sub'), path.join(e.proj, 'sub-real')); fs.symlinkSync(path.join(e.outside, 'victim'), path.join(e.proj, 'sub')); } };
  const err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'sub/del.txt', before: file('X'), after: null}]), false, fence));
  assert.ok(swapped);
  assert.equal(fs.existsSync(path.join(e.outside, 'victim/del.txt')), true, 'the outside file was deleted through the swapped parent');
  assert.ok(err, 'Apply must refuse after the swap');
});

test('#65 race: an ancestor swapped for an outside link just before rmdir never removes an outside folder', async () => {
  const e = setup(); fs.mkdirSync(path.join(e.proj, 'a/sub'), {recursive: true}); fs.writeFileSync(path.join(e.proj, 'a/sub/only.txt'), 'Y');
  fs.mkdirSync(path.join(e.outside, 'victim/sub'), {recursive: true});
  let calls = 0, swapped = false;
  const fence = () => { calls++; if (!swapped && !fs.existsSync(path.join(e.proj, 'a/sub/only.txt'))) { swapped = true; fs.renameSync(path.join(e.proj, 'a'), path.join(e.proj, 'a-real')); fs.symlinkSync(path.join(e.outside, 'victim'), path.join(e.proj, 'a')); } };
  const err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/sub/only.txt', before: file('Y'), after: null}]), false, fence));
  assert.ok(swapped, 'the swap happened after the delete (fence calls ' + calls + ')');
  assert.equal(fs.existsSync(path.join(e.outside, 'victim/sub')), true, 'an outside folder was removed through the swapped ancestor');
  assert.ok(err, 'Apply must refuse after the swap');
});

test('#65 race: a parent swapped for an outside link just before a nested mkdir leaves nothing outside', async () => {
  const e = setup(); fs.mkdirSync(path.join(e.proj, 'n1')); fs.mkdirSync(path.join(e.outside, 'victim'));
  let swapped = false;
  const fence = () => { if (!swapped) { swapped = true; fs.renameSync(path.join(e.proj, 'n1'), path.join(e.proj, 'n1-real')); fs.symlinkSync(path.join(e.outside, 'victim'), path.join(e.proj, 'n1')); } };
  const err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'n1/n2/f.txt', before: null, after: file('Z')}]), false, fence));
  assert.ok(swapped);
  assert.deepEqual(list(path.join(e.outside, 'victim')), [], 'a folder was created outside the chosen folder');
  assert.ok(err, 'Apply must refuse after the swap');
});

test('#65 guard (canonical-path check): an ancestor moved outside and linked back, same inode, never receives the temporary file', async () => {
  const e = setup(); fs.mkdirSync(path.join(e.proj, 'a/sub'), {recursive: true});
  const seen: string[] = []; let swapped = false;
  const fence = () => {
    const outsideNow = list(e.outside).filter(n => n.includes('.zeroos-apply-')); if (outsideNow.length) seen.push(outsideNow.join(','));
    if (!swapped) { swapped = true; fs.renameSync(path.join(e.proj, 'a'), path.join(e.outside, 'a-moved')); fs.symlinkSync(path.join(e.outside, 'a-moved'), path.join(e.proj, 'a')); }
  };
  const err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/sub/f.txt', before: null, after: file('Z')}]), false, fence));
  assert.ok(swapped); assert.ok(err, 'Apply must refuse');
  assert.deepEqual(seen, [], 'temporary file created outside through a same-inode, non-canonical parent');
  assert.equal(fs.existsSync(path.join(e.outside, 'a-moved/sub/f.txt')), false);
});

test('#65 guard (pinned-inode check): a parent replaced by another real folder at the same path is refused', async () => {
  const e = setup(); fs.mkdirSync(path.join(e.proj, 'a/sub'), {recursive: true});
  let swapped = false;
  const fence = () => { if (!swapped && fs.readdirSync(path.join(e.proj, 'a/sub')).length === 0) { swapped = true; fs.renameSync(path.join(e.proj, 'a/sub'), path.join(e.proj, 'a/sub-old')); fs.mkdirSync(path.join(e.proj, 'a/sub')); } };
  const err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/sub/f.txt', before: null, after: file('Z')}]), false, fence));
  assert.ok(swapped); assert.ok(err, 'Apply continued into a replaced parent folder');
  assert.deepEqual(list(path.join(e.proj, 'a/sub')), [], 'the replacement folder received the file');
});
