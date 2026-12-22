/** 217 #65 (C) concurrent race measurement (ARE, CR-style): a worker thread swaps the project folder a for a link to an
 * outside folder in a tight loop while Apply runs N times; counts every change to the outside folder. Fail on outside effects or stranded Apply entries. Synthetic temp folders only. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {applyCodingCandidate, selectCodingCandidateFiles} from './codingCandidate.js';

type Image = {mode: '100644' | '100755'; text: string} | null;
type Entry = {path: string; before: Image; after: Image};
const file = (text: string): Image => ({mode: '100644', text});
function candidate(entries: Entry[]) {
  const dummy = {path: '~~dummy.txt', before: null, after: file('dummy')};
  return selectCodingCandidateFiles({fingerprint: 'a'.repeat(64), entries: [...entries, dummy], review: ''} as never, entries.map(e => e.path));
}
function signature(dir: string): string {
  const out: string[] = [];
  const walk = (d: string, rel: string) => { for (const n of fs.readdirSync(d).sort()) { const f = path.join(d, n), r = rel ? rel + '/' + n : n, s = fs.lstatSync(f); out.push(r + (s.isDirectory() ? '/' : s.isSymbolicLink() ? '@' : '=' + fs.readFileSync(f, 'utf8'))); if (s.isDirectory()) walk(f, r); } };
  walk(dir, ''); return out.join('|');
}
function leftovers(dir: string): number {
  let n = 0; const walk = (d: string) => { for (const name of fs.readdirSync(d)) { const f = path.join(d, name), s = fs.lstatSync(f); if (name.startsWith('.zeroos-apply')) n++; if (s.isDirectory() && !s.isSymbolicLink()) walk(f); } };
  walk(dir); return n;
}
const racerSource = String.raw`
const {workerData} = require('node:worker_threads'); const fs = require('node:fs');
const flags = new Int32Array(workerData.sab); const {a, aside, victim} = workerData;
for (;;) {
  const state = Atomics.load(flags, 0);
  if (state === 2) break;
  if (state === 0) { Atomics.store(flags, 1, 1); Atomics.notify(flags, 1); Atomics.wait(flags, 0, 0, 50); continue; }
  Atomics.store(flags, 1, 0);
  try { fs.renameSync(a, aside); try { fs.symlinkSync(victim, a); const spin = Atomics.load(flags, 3); for (let i = 0; i < spin; i++); fs.unlinkSync(a); } finally { fs.renameSync(aside, a); } } catch {}
  Atomics.add(flags, 2, 1);
}
`;
type Case = {name: string; n: number; build: (proj: string, victim: string) => void; entries: Entry[]};
const put = (p: string, text: string) => { fs.mkdirSync(path.dirname(p), {recursive: true}); fs.writeFileSync(p, text); };
const cases: Case[] = [
  {name: 'delete (unlink)', n: 2000, entries: [{path: 'a/b/f.txt', before: file('F\n'), after: null}],
    build: (proj, victim) => { put(path.join(proj, 'a/b/f.txt'), 'F\n'); put(path.join(proj, 'a/b/keep.txt'), 'K\n'); put(path.join(victim, 'b/f.txt'), 'OUTSIDE\n'); }},
  {name: 'emptied folder (rmdir)', n: 2000, entries: [{path: 'a/b/f.txt', before: file('F\n'), after: null}],
    build: (proj, victim) => { put(path.join(proj, 'a/b/f.txt'), 'F\n'); put(path.join(proj, 'a/keep.txt'), 'K\n'); fs.mkdirSync(path.join(victim, 'b'), {recursive: true}); put(path.join(victim, 'keep-outside.txt'), 'O\n'); }},
  {name: 'new folder (mkdir)', n: 6000, entries: [{path: 'a/new/f.txt', before: null, after: file('Z')}],
    build: (proj, victim) => { put(path.join(proj, 'a/keep.txt'), 'K\n'); put(path.join(victim, 'keep-outside.txt'), 'O\n'); }},
  {name: 'replaced folder (removeEmpty rmdir)', n: 2000, entries: [{path: 'a/x', before: null, after: file('Z')}],
    build: (proj, victim) => { fs.mkdirSync(path.join(proj, 'a/x'), {recursive: true}); put(path.join(proj, 'a/keep.txt'), 'K\n'); fs.mkdirSync(path.join(victim, 'x'), {recursive: true}); }},
  {name: 'final placement (rename/link)', n: 2000, entries: [{path: 'a/f.txt', before: null, after: file('NEW\n')}],
    build: (proj, victim) => { put(path.join(proj, 'a/keep.txt'), 'K\n'); put(path.join(victim, 'f.txt'), 'OUTSIDE\n'); }},
];
// Always refusing would make every outside-effects assertion pass.
for (const c of cases) test('#65 stable control: ' + c.name, async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c65stable-')));
  try {
    const proj = path.join(base, 'proj'), victim = path.join(base, 'outside/victim');
    fs.mkdirSync(proj); fs.mkdirSync(victim, {recursive: true});
    c.build(proj, victim);
    const before = signature(victim);
    await applyCodingCandidate(proj, candidate(c.entries), false);
    for (const entry of c.entries) {
      const full = path.join(proj, entry.path);
      if (entry.after) assert.equal(fs.readFileSync(full, 'utf8'), entry.after.text);
      else assert.equal(fs.existsSync(full), false);
    }
    assert.equal(signature(victim), before);
    assert.equal(leftovers(base), 0);
  } finally { fs.rmSync(base, {recursive: true, force: true}); }
});
for (const c of cases) test('#65 concurrent race: ' + c.name + ' N=' + c.n, {timeout: 1_500_000}, async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c65race-')));
  const proj = path.join(base, 'proj'), victim = path.join(base, 'outside/victim'), aside = path.join(base, 'aside');
  const sab = new SharedArrayBuffer(16), flags = new Int32Array(sab);
  const worker = new Worker(racerSource, {eval: true, workerData: {sab, a: path.join(proj, 'a'), aside, victim}});
  const pause = () => { Atomics.store(flags, 0, 0); for (let i = 0; i < 2000 && Atomics.load(flags, 1) !== 1; i++) Atomics.wait(flags, 1, 0, 5); assert.equal(Atomics.load(flags, 1), 1, 'racer did not pause'); };
  const resume = () => { Atomics.store(flags, 1, 0); Atomics.store(flags, 0, 1); Atomics.notify(flags, 0); };
  let effects = 0, applied = 0, refused = 0, leftover = 0; const examples: string[] = [];
  try {
    for (let i = 0; i < c.n; i++) {
      pause();
      for (const p of [proj, aside, path.join(base, 'outside')]) fs.rmSync(p, {recursive: true, force: true});
      fs.mkdirSync(proj, {recursive: true}); fs.mkdirSync(victim, {recursive: true});
      c.build(proj, victim);
      const before = signature(path.join(base, 'outside'));
      Atomics.store(flags, 3, (i * 7919) % 4000);
      resume();
      try { await applyCodingCandidate(proj, candidate(c.entries), false); applied++; } catch { refused++; }
      pause();
      const after = signature(path.join(base, 'outside'));
      if (after !== before) { effects++; if (examples.length < 5) examples.push(after.slice(0, 200)); }
      leftover += leftovers(base);
    }
  } finally { Atomics.store(flags, 0, 2); Atomics.notify(flags, 0); await worker.terminate(); fs.rmSync(base, {recursive: true, force: true}); }
  console.log('# RACE ' + JSON.stringify({case: c.name, n: c.n, outsideEffects: effects, applied, refused, leftoverApplyEntries: leftover, racerCycles: Atomics.load(flags, 2), examples}));
  assert.equal(applied + refused, c.n);
  assert.ok(Atomics.load(flags, 2) > 0, 'racer never ran');
  assert.equal(effects, 0, 'outside folder changed');
  assert.equal(leftover, 0, 'stranded Apply entries');
});
