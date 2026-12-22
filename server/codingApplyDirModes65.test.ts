/** 217 #65 G4d (ARE, Coordinator ruling): folders removed by Apply come back with their exact modes on Cancel/revert. */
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

test('#65 G4d: forward Apply then exact inverse restores removed folders with their exact modes', async () => {
  const e = setup(); const w = (p: string, t: string) => { fs.mkdirSync(path.dirname(path.join(e.proj, p)), {recursive: true}); fs.writeFileSync(path.join(e.proj, p), t); };
  w('deldir/only.txt', 'only\n'); w('deep/inner/x.txt', 'x\n'); w('keep.txt', 'keep\n');
  fs.chmodSync(path.join(e.proj, 'deldir'), 0o755); fs.chmodSync(path.join(e.proj, 'deep'), 0o751); fs.chmodSync(path.join(e.proj, 'deep/inner'), 0o750);
  const dirModes = () => Object.fromEntries(list(e.proj).filter(n => n.endsWith('/')).map(n => [n, (fs.lstatSync(path.join(e.proj, n)).mode & 0o7777).toString(8)]));
  const before = dirModes();
  const fwd: Entry[] = [{path: 'deep/inner/x.txt', before: file('x\n'), after: null}, {path: 'deldir/only.txt', before: file('only\n'), after: null}];
  const inv: Entry[] = fwd.map(x => ({path: x.path, before: x.after, after: x.before}));
  const directories = new Map<string, number>();
  const apply = applyCodingCandidate as unknown as (root: string, c: unknown, check: boolean, fence?: () => void, directories?: Map<string, number>) => Promise<void>;
  await apply(e.proj, candidate(fwd), false, undefined, directories);
  assert.deepEqual(list(e.proj), ['keep.txt'], 'Apply removed the emptied folders');
  await apply(e.proj, candidate(inv), false, undefined, directories);
  assert.deepEqual(dirModes(), before, 'folder modes restored exactly');
});
