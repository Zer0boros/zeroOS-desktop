/** 217 #65 SA LOW-2 (ARE, Coordinator ruling): an exec-bit flip changes only the exec bits, and Cancel/revert restores each file's exact mode. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {applyCodingCandidate, selectCodingCandidateFiles} from './codingCandidate.js';

type Image = {mode: '100644' | '100755'; text: string} | null;
type Entry = {path: string; before: Image; after: Image};
const f644 = (text: string): Image => ({mode: '100644', text});
const f755 = (text: string): Image => ({mode: '100755', text});
function candidate(entries: Entry[]) {
  const dummy = {path: '~~dummy.txt', before: null, after: f644('dummy')};
  return selectCodingCandidateFiles({fingerprint: 'a'.repeat(64), entries: [...entries, dummy], review: ''} as never, entries.map(e => e.path));
}
const apply = applyCodingCandidate as unknown as (root: string, c: unknown, check: boolean, fence?: () => void, directories?: Map<string, number>, files?: Map<string, number>) => Promise<void>;
function setup(files: [string, string, number][]) {
  const proj = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c65m-'))), 'proj');
  fs.mkdirSync(proj);
  for (const [name, text, mode] of files) { fs.writeFileSync(path.join(proj, name), text); fs.chmodSync(path.join(proj, name), mode); }
  return proj;
}
const modeOf = (proj: string, name: string) => (fs.lstatSync(path.join(proj, name)).mode & 0o7777).toString(8);

test('#65 LOW-2: turning the exec bit on changes only the exec bits (0600 becomes 0700, not 0755)', async () => {
  const proj = setup([['run.sh', 'echo\n', 0o600], ['tool.sh', 'echo\n', 0o640]]);
  await apply(proj, candidate([{path: 'run.sh', before: f644('echo\n'), after: f755('echo\n')}, {path: 'tool.sh', before: f644('echo\n'), after: f755('echo hi\n')}]), false);
  assert.equal(modeOf(proj, 'run.sh'), '700');
  assert.equal(modeOf(proj, 'tool.sh'), '750');
});

test('#65 LOW-2: turning the exec bit off changes only the exec bits (0750 becomes 0640, not 0644)', async () => {
  const proj = setup([['run.sh', 'echo\n', 0o750], ['own.sh', 'echo\n', 0o700]]);
  await apply(proj, candidate([{path: 'own.sh', before: f755('echo\n'), after: f644('x\n')}, {path: 'run.sh', before: f755('echo\n'), after: f644('echo\n')}]), false);
  assert.equal(modeOf(proj, 'run.sh'), '640');
  assert.equal(modeOf(proj, 'own.sh'), '600');
});

test('#65 LOW-2: forward Apply then inverse with the same record restores every file mode exactly', async () => {
  const proj = setup([['a.sh', 'a\n', 0o600], ['b.sh', 'b\n', 0o744], ['c.txt', 'c\n', 0o600], ['d.txt', 'd\n', 0o640], ['e.sh', 'e\n', 0o711]]);
  const names = ['a.sh', 'b.sh', 'c.txt', 'd.txt', 'e.sh'];
  const before = Object.fromEntries(names.map(n => [n, modeOf(proj, n)]));
  const fwd: Entry[] = [
    {path: 'a.sh', before: f644('a\n'), after: f755('a\n')},
    {path: 'b.sh', before: f755('b\n'), after: f644('b\n')},
    {path: 'c.txt', before: f644('c\n'), after: null},
    {path: 'd.txt', before: f644('d\n'), after: f644('d2\n')},
    {path: 'e.sh', before: f755('e\n'), after: f755('e2\n')},
  ];
  const inv: Entry[] = fwd.map(x => ({path: x.path, before: x.after, after: x.before}));
  const directories = new Map<string, number>(), files = new Map<string, number>();
  await apply(proj, candidate(fwd), false, undefined, directories, files);
  await apply(proj, candidate(inv), false, undefined, directories, files);
  assert.deepEqual(Object.fromEntries(names.map(n => [n, modeOf(proj, n)])), before, 'every file mode restored exactly');
  for (const n of names) assert.equal(fs.readFileSync(path.join(proj, n), 'utf8'), (fwd.find(x => x.path === n)!.before as {text: string}).text);
});
