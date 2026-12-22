import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { CodingCandidate } from './codingCandidate.js';
const exec = promisify(execFile);
const actualGit = await import('./codingGit.js');
let armed = false, revoked = false, cutoff = '', occurrence = 0, targetOccurrence = 1;
const admissions: string[] = [], late: string[] = [];
async function observe<T>(label: string, action: () => Promise<T>): Promise<T> {
  if (!armed) return action();
  admissions.push(label); if (revoked) late.push(label);
  const result = await action();
  if (label === cutoff && ++occurrence === targetOccurrence) revoked = true;
  return result;
}
mock.module(new URL('./codingGit.ts', import.meta.url).href, { namedExports: { ...actualGit,
  runCodingGit: (...args: Parameters<typeof actualGit.runCodingGit>) => observe(`git:${args[1][0]}`, () => actualGit.runCodingGit(...args)),
} });
const candidate = await import('./codingCandidate.js');
const checkpoint = async () => { if (revoked) throw new Error('authority lost'); };
const checked = candidate as unknown as {
 captureCodingCandidate(root: string, base: string, check?: () => Promise<void>): ReturnType<typeof candidate.captureCodingCandidate>;
 confirmCodingCandidate(root: string, base: string, value: CodingCandidate, check?: () => Promise<void>): Promise<void>;
 codingRepositoryIdentity(root: string, check?: () => Promise<void>): ReturnType<typeof candidate.codingRepositoryIdentity>;
};
async function repository() {
 const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'candidate-fence-')));
 const git = async (...args: string[]) => (await exec('/usr/bin/git', ['-C', root, '-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', ...args])).stdout.trim();
 await git('init', '-b', 'main'); await fs.mkdir(path.join(root, 'src')); await fs.writeFile(path.join(root, 'src/a.txt'), 'base\n');
 await git('add', '.'); await git('commit', '-m', 'fixture'); return { root, base: await git('rev-parse', 'HEAD'), git };
}
for (const scenario of [
 { name: 'capture root realpath → Git', kind: 'capture', cut: 'fs:realpath' },
 { name: 'capture identity Git → next Git', kind: 'capture', cut: 'git:rev-parse' },
 { name: 'capture walk lstat → realpath', kind: 'capture', cut: 'fs:lstat' },
 { name: 'capture directory open → next inventory read', kind: 'capture', cut: 'fs:opendir' },
 { name: 'capture directory read → next inventory/source admission', kind: 'capture', cut: 'dir:read' },
 { name: 'capture opened file → stat/read', kind: 'capture', cut: 'fs:open' },
 { name: 'capture file read → subsequent read/stat', kind: 'capture', cut: 'handle:read' },
 { name: 'confirmation recapture stops before next source read', kind: 'confirm', cut: 'fs:lstat' },
 { name: 'repository identity realpath → Git', kind: 'identity', cut: 'fs:realpath' },
 { name: 'repository identity Git → next filesystem read', kind: 'identity', cut: 'git:rev-parse' },
 { name: 'materialization root realpath → rawTree', kind: 'materialize', cut: 'fs:realpath' },
 { name: 'materialization inventory → object format', kind: 'materialize', cut: 'fs:readdir' },
 { name: 'materialization mkdir → parent realpath', kind: 'materialize', cut: 'fs:mkdir' },
 { name: 'materialization final index reset → assert clean', kind: 'materialize', cut: 'git:read-tree' },
 { name: 'materialization deletion → next inventory', kind: 'replace', cut: 'fs:rm' },
] as const) test(scenario.name, async t => {
 const f = await repository();
 const captured = await candidate.captureCodingCandidate(f.root, f.base);
 let drained = 0;
 if (scenario.kind === 'materialize') await fs.rm(path.join(f.root, 'src'), { recursive: true });
 for (const method of ['realpath','lstat','stat','readdir','mkdir','rm','writeFile','chmod','open','opendir'] as const) {
  const original = fs[method].bind(fs) as (...args: unknown[]) => Promise<unknown>;
  t.mock.method(fs, method, async (...args: unknown[]) => {
   const result = await observe(`fs:${method}`, () => original(...args));
   if ((method === 'open' || method === 'opendir') && result) {
    const resource = result as { close(): Promise<void> };
    const close = resource.close.bind(resource);
    t.mock.method(resource, 'close', async () => { await close(); if (revoked) drained++; });
   }
   if (method === 'opendir' && result) {
    const directory = result as Awaited<ReturnType<typeof fs.opendir>>;
    const iterate = directory[Symbol.asyncIterator].bind(directory);
    // R2 uses the async iterator's internal read; R3 explicitly admits read().
    t.mock.method(directory, Symbol.asyncIterator, async function* () {
     const iterator = iterate();
     try { for (;;) {
      const next = await observe('dir:read', () => iterator.next());
      if (next.done) return;
      yield next.value;
     } } finally { await iterator.return?.(); }
    });
    const read = directory.read.bind(directory);
    t.mock.method(directory, 'read', () => observe('dir:read', () => read()));
   }
   if (method === 'open' && result) {
    const handle = result as Awaited<ReturnType<typeof fs.open>>;
    for (const op of ['stat','read'] as const) {
     const action = handle[op].bind(handle) as (...values: unknown[]) => Promise<unknown>;
     t.mock.method(handle, op, (...values: unknown[]) => observe(`handle:${op}`, () => action(...values)));
    }
   }
   return result;
  });
 }
 admissions.length = 0; late.length = 0; cutoff = scenario.cut; occurrence = 0; targetOccurrence = 1; revoked = false; armed = true;
 let error: unknown;
 try {
  if (scenario.kind === 'capture') await checked.captureCodingCandidate(f.root, f.base, checkpoint);
  else if (scenario.kind === 'confirm') await checked.confirmCodingCandidate(f.root, f.base, captured, checkpoint);
  else if (scenario.kind === 'identity') await checked.codingRepositoryIdentity(f.root, checkpoint);
  else if (scenario.kind === 'replace') { // Different valid tree identity exercises replacement deletion.
   await candidate.materializeCodingBase(f.root, '0'.repeat(40), f.base, checkpoint);
  } else await candidate.materializeCodingBase(f.root, f.base, f.base, checkpoint);
 } catch (caught) { error = caught; } finally { armed = false; }
 assert.ok(revoked, `boundary not exercised: ${admissions.join(',')}`);
 assert.deepEqual(late, [], 'no new read/effect may be admitted after authority loss');
 assert.match(String(error), /authority lost/);
 if (['fs:open', 'handle:read', 'fs:opendir', 'dir:read'].includes(scenario.cut)) assert.ok(drained > 0, 'already-admitted resource closes after fence');
});
