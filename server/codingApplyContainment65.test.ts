/** 217 #65 (ARE): approved edits land only inside the chosen folder. Synthetic temp folders only; no Coding store. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {applyCodingCandidate, selectCodingCandidateFiles} from './codingCandidate.js';

type Image = {mode: '100644' | '100755'; text: string} | null;
type Entry = {path: string; before: Image; after: Image};
const file = (text: string): Image => ({mode: '100644', text});
// Real review text from the product's own renderer: select a dummy entry out of the full candidate.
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
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c65-')));
  for (const d of ['x/proj', 'x/proj-evil', 'outside']) fs.mkdirSync(path.join(base, d), {recursive: true});
  fs.writeFileSync(path.join(base, 'outside/target.txt'), 'T');
  return {base, proj: path.join(base, 'x/proj'), evil: path.join(base, 'x/proj-evil'), outside: path.join(base, 'outside')};
}
type Env = ReturnType<typeof setup>;
function untouched(e: Env) {
  assert.deepEqual(list(e.evil), [], 'lookalike folder untouched');
  assert.deepEqual(list(e.outside), ['target.txt'], 'nothing created outside');
  assert.equal(fs.readFileSync(path.join(e.outside, 'target.txt'), 'utf8'), 'T', 'outside file unchanged');
}
const add = (p: string, text = 'x'): Entry => ({path: p, before: null, after: file(text)});

test('#65 containment: ".." into a lookalike folder is refused', async () => { const e = setup(); await assert.rejects(applyCodingCandidate(e.proj, candidate([add('../proj-evil/pwn.txt')]), false)); untouched(e); });
test('#65 containment: an absolute path is refused', async () => { const e = setup(); await assert.rejects(applyCodingCandidate(e.proj, candidate([add(e.outside + '/pwn.txt')]), false)); untouched(e); });
test('#65 containment: a symlinked directory inside the folder that points outside is refused', async () => { const e = setup(); fs.symlinkSync(e.outside, path.join(e.proj, 'link')); await assert.rejects(applyCodingCandidate(e.proj, candidate([add('link/pwn.txt')]), false)); untouched(e); });
test('#65 containment: a symlinked file is never modified through', async () => { const e = setup(); fs.symlinkSync(path.join(e.outside, 'target.txt'), path.join(e.proj, 'leaf.txt')); await assert.rejects(applyCodingCandidate(e.proj, candidate([{path: 'leaf.txt', before: file('T'), after: file('PWNED')}]), false)); untouched(e); });
test('#65 containment: a symlinked file is never replaced by a created file', async () => { const e = setup(); fs.symlinkSync(path.join(e.outside, 'target.txt'), path.join(e.proj, 'leaf.txt')); await assert.rejects(applyCodingCandidate(e.proj, candidate([add('leaf.txt', 'PWNED')]), false)); untouched(e); });
test('#65 containment: a symlinked folder root is refused', async () => { const e = setup(); const alias = path.join(e.base, 'x/proj-alias'); fs.symlinkSync(e.proj, alias); await assert.rejects(applyCodingCandidate(alias, candidate([add('a.txt')]), false)); assert.deepEqual(list(e.proj), []); untouched(e); });
test('#65 containment: a trailing-slash root writes only inside the chosen folder', async () => { const e = setup(); await applyCodingCandidate(e.proj + '/', candidate([add('a.txt')]), false); assert.deepEqual(list(e.proj), ['a.txt']); untouched(e); });
test('#65 containment: a case-variant root is refused and writes nothing', async () => { const e = setup(); await assert.rejects(applyCodingCandidate(path.join(e.base, 'x/PROJ'), candidate([add('a.txt')]), false), /symlinked/); assert.deepEqual(list(e.proj), []); untouched(e); });
test('#65 containment: a parent swapped to an outside symlink just before the write never receives the temporary file', async () => {
  const e = setup(); const seenOutside: string[] = []; let swapped = false, calls = 0;
  const fence = () => {
    calls++;
    const now = list(e.outside).filter(n => n !== 'target.txt'); if (now.length) seenOutside.push(calls + ':' + now.join(','));
    const sub = path.join(e.proj, 'sub');
    if (!swapped && fs.existsSync(sub) && fs.lstatSync(sub).isDirectory()) { swapped = true; fs.renameSync(sub, path.join(e.proj, 'sub-real')); fs.symlinkSync(e.outside, sub); }
  };
  await assert.rejects(applyCodingCandidate(e.proj, candidate([add('sub/a.txt', 'PWNED')]), false, fence));
  assert.ok(swapped, 'the swap happened during apply');
  assert.deepEqual(seenOutside, [], 'a temporary file was created outside the chosen folder');
  untouched(e);
});
