/** 217 #65 (ARE, Coordinator and SA design, 17 Dec 2026): the Apply helper, a child process that stands in for a
 * directory handle. One test or more per SA invariant (root check, one-level steps with '.' and '..' checks and the
 * checked step up, single names, the child's spawn, environment, arguments and timeout), a no-stranding test and a
 * cross-device test. Synthetic temp folders only. Every test also passes 'Apply refused' or 'nothing outside changed'
 * checks so that it is red where the helper is missing. */
import assert from 'node:assert/strict';
import {mock, test} from 'node:test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import childProcess from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {applyCodingCandidate, selectCodingCandidateFiles} from './codingCandidate.js';

type Helper = typeof import('./codingApplyHelper.js');
const H: Helper | null = await import('./codingApplyHelper.js').catch(() => null);
const need = () => { assert.ok(H, 'the Apply helper (codingApplyHelper.ts and .mjs) does not exist at this commit'); return H!; };

type Image = {mode: '100644' | '100755'; text: string} | null;
type Entry = {path: string; before: Image; after: Image};
const file = (text: string): Image => ({mode: '100644', text});
function candidate(entries: Entry[]) {
  const dummy = {path: '~~dummy.txt', before: null, after: file('dummy')};
  return selectCodingCandidateFiles({fingerprint: 'a'.repeat(64), entries: [...entries, dummy], review: ''} as never, entries.map(e => e.path));
}
function list(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, rel: string) => { for (const n of fs.readdirSync(d).sort()) { const f = path.join(d, n), r = rel ? rel + '/' + n : n, s = fs.lstatSync(f); out.push(r + (s.isDirectory() ? '/' : s.isSymbolicLink() ? '@' : '=' + fs.readFileSync(f, 'utf8'))); if (s.isDirectory()) walk(f, r); } };
  walk(dir, ''); return out;
}
function setup() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c65h-')));
  for (const d of ['proj', 'outside']) fs.mkdirSync(path.join(base, d), {recursive: true});
  return {base, proj: path.join(base, 'proj'), outside: path.join(base, 'outside')};
}
const put = (p: string, text: string) => { fs.mkdirSync(path.dirname(p), {recursive: true}); fs.writeFileSync(p, text); };
const id = (p: string) => { const s = fs.lstatSync(p); return {dev: s.dev, ino: s.ino}; };
async function attempt(work: Promise<unknown>) { try { await work; return null; } catch (error) { return error as Error; } }
const leftovers = (dir: string) => list(dir).filter(n => n.split('/').some(part => part.startsWith('.zeroos-apply')));
/** Sets the helper's test observation point for one Apply. */
async function observed<T>(at: (event: {op: string; when: string; name: string; dir: string[]}) => void | Promise<void>, work: () => Promise<T>) {
  const h = need(); h.applyHelperHooks.at = at;
  try { return await work(); } finally { h.applyHelperHooks.at = undefined; }
}

// Invariant 1 — root check.
test('#65 helper I1: a root whose (dev, ino) differs from the pinned root is refused with zero changes', async () => {
  const h = need(); const e = setup(); put(path.join(e.proj, 'f.txt'), 'F\n'); const before = list(e.base);
  const wrong = id(e.outside);
  const helper = await h.ApplyHelper.open(e.proj, wrong);
  try {
    await assert.rejects(helper.run([{op: 'unlink', name: 'f.txt', id: {...id(path.join(e.proj, 'f.txt')), text: 'F\n', mode: fs.lstatSync(path.join(e.proj, 'f.txt')).mode}}]), /folder changed/);
    await assert.rejects(helper.run([{op: 'mkdir', name: 'new'}]), /./);
  } finally { await helper.close(); }
  assert.deepEqual(list(e.base), before, 'nothing changed anywhere');
});
test('#65 helper I1: a root replaced at the same path after it was pinned is refused with zero changes', async () => {
  const e = setup(); put(path.join(e.proj, 'f.txt'), 'F\n');
  let swapped = false;
  const fence = () => { if (!swapped) { swapped = true; fs.renameSync(e.proj, path.join(e.base, 'proj-pinned')); fs.mkdirSync(e.proj); put(path.join(e.proj, 'f.txt'), 'F\n'); } };
  // The fence runs before the first write; the helper's next request anchors at the replaced root and must refuse.
  const err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'f.txt', before: file('F\n'), after: null}, {path: 'g.txt', before: null, after: file('G')}]), false, fence));
  assert.ok(swapped); assert.ok(err, 'Apply must refuse');
  assert.equal(fs.readFileSync(path.join(e.proj, 'f.txt'), 'utf8'), 'F\n', 'the replacement root was changed');
  assert.equal(fs.existsSync(path.join(e.proj, 'g.txt')), false, 'the replacement root received a file');
});

// Invariant 2 — one level at a time, '.' and '..' checks after chdir, checked step up.
test('#65 helper I2: a folder moved outside and linked back between lstat and chdir is refused by the ".." check; nothing is written there', async () => {
  const e = setup(); put(path.join(e.proj, 'a/keep.txt'), 'K\n'); const moved = path.join(e.outside, 'a-moved');
  let swapped = false; const later: string[] = [];
  const err = await observed(ev => {
    if (swapped) later.push(ev.op + ':' + ev.when);
    if (!swapped && ev.op === 'enter' && ev.name === 'a') { swapped = true; fs.renameSync(path.join(e.proj, 'a'), moved); fs.symlinkSync(moved, path.join(e.proj, 'a')); }
  }, () => attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/f.txt', before: null, after: file('Z')}]), false)));
  assert.ok(swapped, 'swap between lstat and chdir'); assert.ok(err, 'Apply must refuse');
  assert.deepEqual(later, [], 'the helper went on to write after entering a folder reached through a link');
  assert.deepEqual(list(moved), ['keep.txt=K\n'], 'the moved folder received a file');
});
test('#65 helper I2: a symlink swapped in right after mkdir is refused; nothing is created outside', async () => {
  const e = setup(); put(path.join(e.proj, 'a/keep.txt'), 'K\n'); const victim = path.join(e.outside, 'victim'); fs.mkdirSync(victim);
  let swapped = false; const later: string[] = [];
  const err = await observed(ev => {
    if (swapped) later.push(ev.op + ':' + ev.when);
    if (!swapped && ev.op === 'mkdir' && ev.when === 'after') { swapped = true; const made = path.join(e.proj, 'a', ev.name); fs.renameSync(made, path.join(e.proj, 'a/made-aside')); fs.symlinkSync(victim, made); }
  }, () => attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/new/f.txt', before: null, after: file('Z')}]), false)));
  assert.ok(swapped, 'swap right after mkdir'); assert.ok(err, 'Apply must refuse');
  assert.deepEqual(later.filter(x => x !== 'enter:before'), [], 'the helper went on to write after a symlink replaced its new folder');
  assert.deepEqual(list(victim), [], 'something was created outside');
});
test('#65 helper I2: a new folder moved outside and linked back right after mkdir is refused by the ".." check', async () => {
  const e = setup(); put(path.join(e.proj, 'a/keep.txt'), 'K\n'); const moved = path.join(e.outside, 'new-moved');
  let swapped = false; const later: string[] = [];
  const err = await observed(ev => {
    if (swapped) later.push(ev.op + ':' + ev.when);
    if (!swapped && ev.op === 'enter' && ev.name === 'new') { swapped = true; const made = path.join(e.proj, 'a/new'); fs.renameSync(made, moved); fs.symlinkSync(moved, made); }
  }, () => attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/new/f.txt', before: null, after: file('Z')}]), false)));
  assert.ok(swapped); assert.ok(err, 'Apply must refuse');
  assert.deepEqual(later, [], 'the helper went on to write in a folder reached through a link');
  assert.deepEqual(list(moved), [], 'the moved folder received a file');
});
test('#65 helper I2: after a delete, a held folder moved away is caught by the checked step up; the moved folder is never removed', async () => {
  const e = setup(); put(path.join(e.proj, 'a/b/f.txt'), 'F\n'); put(path.join(e.proj, 'a/keep.txt'), 'K\n');
  const away = path.join(e.outside, 'away'); fs.mkdirSync(away);
  let swapped = false;
  const err = await observed(ev => {
    if (!swapped && ev.op === 'unlink' && ev.when === 'after') { swapped = true; fs.renameSync(path.join(e.proj, 'a/b'), path.join(away, 'b')); }
  }, () => attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/b/f.txt', before: file('F\n'), after: null}]), false)));
  assert.ok(swapped, 'held folder moved right after the delete');
  assert.ok(fs.existsSync(path.join(away, 'b')), 'a folder outside the chosen folder was removed');
  assert.ok(err, 'Apply must refuse');
  assert.equal(fs.readFileSync(path.join(e.proj, 'a/keep.txt'), 'utf8'), 'K\n');
});

// Invariant 3 — single names.
test('#65 helper I3: names that are empty, ".", "..", contain "/" or NUL are refused by the helper for every operation; nothing changes', async () => {
  const h = need(); const e = setup(); put(path.join(e.proj, 'f.txt'), 'F\n'); fs.mkdirSync(path.join(e.proj, 'd'));
  put(path.join(e.outside, 'victim.txt'), 'V\n'); fs.mkdirSync(path.join(e.outside, 'vd'));
  const before = list(e.base), f = id(path.join(e.proj, 'f.txt')), d = id(path.join(e.proj, 'd'));
  const helper = await h.ApplyHelper.open(e.proj, id(e.proj));
  const bad = ['', '.', '..', '../outside', 'd/f.txt', 'f\0.txt', '../outside/victim.txt'];
  const refusals: string[] = [];
  try {
    for (const name of bad) {
      const plans: unknown[][] = [
        [{op: 'enter', name}], [{op: 'unlink', name, id: {...f, text: 'F\n', mode: fs.lstatSync(path.join(e.proj, 'f.txt')).mode}}], [{op: 'rmdir', name, id: d}], [{op: 'mkdir', name}],
        [{op: 'place', temp: '.zeroos-apply-t', name, mode: 0o644, text: 'X', old: null}],
        [{op: 'place', temp: name, name: 'new.txt', mode: 0o644, text: 'X', old: null}],
      ];
      for (const plan of plans) { const err = await attempt(helper.run(plan as never)); if (err && /single folder entry|invalid/.test(err.message)) refusals.push(JSON.stringify(name)); else refusals.push('ALLOWED ' + JSON.stringify(plan)); }
    }
    const t = await attempt(helper.run([{op: 'place', temp: 'not-private', name: 'new.txt', mode: 0o644, text: 'X', old: null}]));
    assert.ok(t, 'a temporary name outside the private prefix was allowed');
  } finally { await helper.close(); }
  assert.deepEqual(refusals.filter(x => x.startsWith('ALLOWED')), []);
  assert.deepEqual(list(e.base), before, 'nothing changed anywhere');
});

// Invariant 4 — the child: spawn, environment, arguments, timeout.
test('#65 helper I4: the child is process.execPath with only the fixed script, no shell, an empty environment and three pipes; the plan never appears in arguments', async () => {
  const h = need(); const e = setup(); put(path.join(e.proj, 'a/old.txt'), 'O\n');
  const spawned: {command: string; args: string[]; options: childProcess.SpawnOptions}[] = [];
  const original = childProcess.spawn;
  const m = mock.method(childProcess, 'spawn', (command: string, args: string[], options: childProcess.SpawnOptions) => { spawned.push({command, args: [...args], options}); return (original as (...a: unknown[]) => unknown)(command, args, options); });
  const saved = process.env.NODE_OPTIONS; process.env.NODE_OPTIONS = '--require=/nonexistent/zeroos-65-inherited-preload.cjs';
  let err: Error | null;
  try { err = await attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/n/new.txt', before: null, after: file('SECRET-PLAN-TEXT')}, {path: 'a/old.txt', before: file('O\n'), after: null}]), false)); }
  finally { m.mock.restore(); if (saved === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = saved; }
  assert.equal(err, null, 'Apply failed (the child inherited NODE_OPTIONS or could not start): ' + err?.message);
  assert.ok(spawned.length >= 1, 'no child process was used');
  for (const s of spawned) {
    assert.equal(s.command, process.execPath);
    assert.deepEqual(s.args, [h.APPLY_HELPER_SCRIPT], 'only the fixed script, no flags, no -e, no plan');
    assert.equal(path.dirname(h.APPLY_HELPER_SCRIPT), path.dirname(new URL(import.meta.url).pathname)); assert.ok(fs.existsSync(h.APPLY_HELPER_SCRIPT));
    assert.equal(s.options.shell, false);
    assert.deepEqual(s.options.env, {}, 'empty environment');
    assert.deepEqual(s.options.stdio, ['pipe', 'pipe', 'pipe']);
    assert.equal(JSON.stringify(s.args).includes('SECRET-PLAN-TEXT'), false);
  }
  assert.equal(fs.readFileSync(path.join(e.proj, 'a/n/new.txt'), 'utf8'), 'SECRET-PLAN-TEXT');
});
test('#65 helper I4: a request that exceeds the timeout kills the child with SIGKILL, fails closed and changes nothing more', async () => {
  const h = need(); const e = setup(); put(path.join(e.proj, 'a/f.txt'), 'F\n');
  const pids: number[] = []; const original = childProcess.spawn;
  const m = mock.method(childProcess, 'spawn', (command: string, args: string[], options: childProcess.SpawnOptions) => { const c = (original as (...a: unknown[]) => childProcess.ChildProcess)(command, args, options); pids.push(c.pid!); return c; });
  const saved = h.APPLY_HELPER_LIMITS.requestMs; h.APPLY_HELPER_LIMITS.requestMs = 400;
  const started = Date.now(); let err: Error | null;
  try { err = await observed(async ev => { if (ev.op === 'unlink' && ev.when === 'before') await new Promise(r => setTimeout(r, 3000)); }, () => attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/f.txt', before: file('F\n'), after: null}]), false))); }
  finally { m.mock.restore(); h.APPLY_HELPER_LIMITS.requestMs = saved; }
  assert.ok(err && /timed out/.test(err.message), 'Apply must fail with a timeout: ' + err?.message);
  assert.ok(Date.now() - started < 2500, 'the timeout did not stop the request promptly');
  assert.equal(fs.readFileSync(path.join(e.proj, 'a/f.txt'), 'utf8'), 'F\n', 'the file was deleted after the timeout');
  await new Promise(r => setTimeout(r, 200));
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), /ESRCH/, 'a helper child was left running');
  await new Promise(r => setTimeout(r, 3000));
  assert.equal(fs.readFileSync(path.join(e.proj, 'a/f.txt'), 'utf8'), 'F\n', 'the file was deleted after the timeout');
});
test('#65 helper I4: the child refuses to run with inherited Node settings', async () => {
  const h = need();
  const r = childProcess.spawnSync(process.execPath, [h.APPLY_HELPER_SCRIPT], {env: {NODE_OPTIONS: '--no-warnings'}, input: '', timeout: 5000});
  assert.equal(r.status, 70);
  const ok = childProcess.spawnSync(process.execPath, [h.APPLY_HELPER_SCRIPT], {env: {}, input: '', timeout: 5000});
  assert.notEqual(ok.status, 70);
});

// Condition 2 (SA): nothing moved or stranded.
test('#65 helper: an outside folder swapped in at the removal and swapped back right after is never moved, stranded or removed', async () => {
  const e = setup(); fs.mkdirSync(path.join(e.proj, 'a/x'), {recursive: true}); put(path.join(e.proj, 'a/keep.txt'), 'K\n');
  const victim = path.join(e.outside, 'victim'); fs.mkdirSync(path.join(victim, 'x'), {recursive: true}); 
  const victimX = id(path.join(victim, 'x')); const aside = path.join(e.base, 'a-aside');
  const swapIn = () => { fs.renameSync(path.join(e.proj, 'a'), aside); fs.symlinkSync(victim, path.join(e.proj, 'a')); };
  const swapBack = () => { fs.unlinkSync(path.join(e.proj, 'a')); fs.renameSync(aside, path.join(e.proj, 'a')); };
  let fired = 0;
  // Option C moved entries with rename in this process; the helper removes them in the child. Either call is hooked.
  const rename = fsp.rename;
  const m = mock.method(fsp, 'rename', async (from: fs.PathLike, to: fs.PathLike) => {
    const hit = !fired && String(from) === path.join(e.proj, 'a/x'); if (hit) { fired++; swapIn(); }
    try { return await rename.call(fsp, from, to); } finally { if (hit) swapBack(); }
  });
  let err: Error | null;
  try {
    const work = () => attempt(applyCodingCandidate(e.proj, candidate([{path: 'a/x', before: null, after: file('Z')}]), false));
    err = H ? await observed(ev => { if (!fired && ev.op === 'rmdir' && ev.name === 'x' && ev.when === 'before') { fired++; swapIn(); } else if (fired === 1 && ev.op === 'rmdir' && ev.when === 'after') { fired++; swapBack(); } }, work) : await work();
  } finally { m.mock.restore(); }
  assert.ok(fired, 'swap at the removal');
  assert.ok(fs.existsSync(path.join(victim, 'x')), 'the outside folder was moved or removed');
  assert.deepEqual(id(path.join(victim, 'x')), victimX, 'the outside folder is not the same one');
  assert.deepEqual(leftovers(e.proj), [], 'an entry was stranded inside the chosen folder: ' + leftovers(e.proj).join(','));
  void err;
});

// Coordinator: cross-device behaviour must match the code before C.
const xdev = process.env.ZEROOS_65_XDEV;
test('#65 helper: a project folder with another mounted filesystem inside it applies as before C', {skip: xdev ? false : 'no second filesystem was provided (ZEROOS_65_XDEV unset)'}, async () => {
  const mount = fs.realpathSync(xdev!);
  // The project root is the folder that holds the mount point; the mounted filesystem is one of its folders.
  const root = path.dirname(mount), m = path.basename(mount);
  assert.notEqual(fs.statSync(mount).dev, fs.statSync(root).dev, 'the test folder is not on another filesystem');
  const work = fs.mkdtempSync(path.join(mount, 'w-')), rel = m + '/' + path.basename(work);
  put(path.join(work, 'old.txt'), 'O\n'); put(path.join(work, 'mod.txt'), 'M\n');
  const entries: Entry[] = [{path: rel + '/mod.txt', before: file('M\n'), after: file('M2\n')}, {path: rel + '/n/new.txt', before: null, after: file('N\n')}, {path: rel + '/old.txt', before: file('O\n'), after: null}];
  const err = await attempt(applyCodingCandidate(root, candidate(entries), false));
  assert.equal(err, null, 'Apply failed across the mount point: ' + err?.message);
  assert.deepEqual(list(work).filter(n => !n.startsWith('.')), ['mod.txt=M2\n', 'n/', 'n/new.txt=N\n']);
  const inner = await attempt(applyCodingCandidate(work, candidate([{path: 'n/new.txt', before: file('N\n'), after: null}, {path: 'p/q.txt', before: null, after: file('Q\n')}]), false));
  assert.equal(inner, null, 'Apply failed on a project that lives on the other filesystem: ' + inner?.message);
  assert.deepEqual(list(work).filter(n => !n.startsWith('.')), ['mod.txt=M2\n', 'p/', 'p/q.txt=Q\n']);
  fs.rmSync(work, {recursive: true, force: true});
});

for (const change of ['bytes', 'mode']) for (const replace of [false, true]) {
  test(`#65 staged file refuses changed ${change} before ${replace ? 'replacement' : 'addition'}`, async () => {
    const e = setup(), target = path.join(e.proj, 'result.txt');
    if (replace) put(target, 'original');
    const before = list(e.base), original = replace ? fs.lstatSync(target) : null;
    const plan = candidate([{path: 'result.txt', before: replace ? file('original') : null, after: file('approved')}]);
    let changed = false;
    const err = await observed(event => {
      if (event.op !== 'place' || event.when !== 'before') return;
      const temp = fs.readdirSync(e.proj).find(name => name.startsWith('.zeroos-apply-'));
      assert.ok(temp);
      const staged = path.join(e.proj, temp), prior = fs.lstatSync(staged);
      if (change === 'bytes') fs.writeFileSync(staged, 'tampered');
      else fs.chmodSync(staged, (prior.mode & 0o777) ^ 0o100);
      assert.equal(fs.lstatSync(staged).ino, prior.ino);
      changed = true;
    }, () => attempt(applyCodingCandidate(e.proj, plan, false)));
    assert.ok(changed);
    assert.ok(err, 'Apply accepted a changed staged file');
    assert.deepEqual(list(e.base), before);
    if (original) {
      assert.equal(fs.lstatSync(target).ino, original.ino);
      assert.equal(fs.lstatSync(target).mode, original.mode);
    }
  });
}
