import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import type { BuildRun } from './codingBuild.js';
import type { CheckJob } from './codingCheckRunner.js';

// B4 wiring, reporter TOCTOU (CR LOW, option a): the staged reporter's directory is locked read-only, the pin is
// re-checked after locking and at every later check, and cleanup still removes a locked bundle.
const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-run-lock-')));
process.env.HOME = home;
const unlockAll = async (dir: string) => {
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) if (entry.isDirectory()) { await fs.chmod(path.join(dir, entry.name), 0o700).catch(() => {}); await unlockAll(path.join(dir, entry.name)); }
};
after(async () => { await unlockAll(home); await fs.rm(home, { recursive: true, force: true }); });
const run = await import('./codingBuildRun.js');
const { codingCheckProfile } = await import('./codingCheckRunner.js');
const isReporterRefusal = (error: unknown) => error instanceof run.BuildRunRefusal && error.message === 'BUILD_RUN_REPORTER';
const argv = ['--test', 'a.test.js'];

async function job() {
  const root = await fs.mkdtemp(path.join(home, 'job-'));
  const dirs = { runtime: path.join(root, 'runtime'), output: path.join(root, 'output') };
  for (const dir of Object.values(dirs)) await fs.mkdir(dir, { mode: 0o700 });
  await fs.writeFile(path.join(dirs.runtime, 'node'), 'not really node', { mode: 0o755 });
  return { root, ...dirs, staged: await run.stageBuildTestReporter(dirs.runtime, dirs.output) };
}
const mode = async (file: string) => (await fs.lstat(file)).mode & 0o7777;

test('lock: runtime becomes 0500, entries lose write bits, the pin is re-checked after locking', async () => {
  const j = await job();
  // Start from the same synthetic executable permissions even with a restrictive umask.
  await fs.chmod(path.join(j.runtime, 'node'), 0o755);
  const locked = await run.lockBuildRunRuntime(j.staged);
  assert.equal(await mode(j.runtime), 0o500);
  assert.equal(await mode(j.staged.reporter), 0o400);
  assert.equal(await mode(path.join(j.runtime, 'node')), 0o555);
  const st = await fs.lstat(j.runtime);
  assert.deepEqual(locked.runtime, { dev: st.dev, ino: st.ino });
  assert.deepEqual({ ...locked, runtime: undefined }, { ...j.staged, runtime: undefined });
  // The verified exec argv is built only from a locked, re-checked staging.
  assert.equal((await run.buildRunVerifiedExecArgv(argv, locked)).length, 6);
  await run.verifyStagedBuildTestReporter(locked);
});

test('lock: once locked, the reporter cannot be unlinked, renamed over or joined by a new file (non-root)', { skip: process.getuid?.() === 0 }, async () => {
  const j = await job();
  await run.lockBuildRunRuntime(j.staged);
  const other = path.join(j.output, 'evil.mjs');
  await fs.writeFile(other, 'export default async function* () {}');
  await assert.rejects(fs.unlink(j.staged.reporter), { code: 'EACCES' });
  await assert.rejects(fs.rename(other, j.staged.reporter), { code: 'EACCES' });
  await assert.rejects(fs.writeFile(path.join(j.runtime, 'new.mjs'), 'x'), { code: 'EACCES' });
  await assert.rejects(fs.writeFile(j.staged.reporter, 'x'), { code: 'EACCES' });
});

test('lock: a swap before locking is caught by the re-check after locking', async () => {
  const swaps: Record<string, (file: string) => Promise<void>> = {
    'same bytes, other inode': async file => { const bytes = await fs.readFile(file); const tmp = file + '.tmp'; await fs.writeFile(tmp, bytes, { mode: 0o400 }); await fs.rename(tmp, file); },
    'tampered bytes': async file => { await fs.chmod(file, 0o600); await fs.appendFile(file, '\n// x'); await fs.chmod(file, 0o400); },
  };
  for (const [label, swap] of Object.entries(swaps)) {
    const j = await job();
    await swap(j.staged.reporter);
    await assert.rejects(run.lockBuildRunRuntime(j.staged), isReporterRefusal, label);
  }
  // A non-file entry in the runtime directory is refused (nothing unexpected is locked in).
  const j = await job();
  await fs.mkdir(path.join(j.runtime, 'dir'));
  await assert.rejects(run.lockBuildRunRuntime(j.staged), isReporterRefusal);
  await assert.rejects(run.lockBuildRunRuntime({ ...j.staged, reporter: 'runtime/zeroos-test-reporter.mjs' }), isReporterRefusal);
});

test('lock: unlocking or replacing the directory later fails the exec-time and post-run checks', async () => {
  const j = await job();
  const locked = await run.lockBuildRunRuntime(j.staged);
  await fs.chmod(j.runtime, 0o700);
  await assert.rejects(run.buildRunVerifiedExecArgv(argv, locked), isReporterRefusal, 'unlocked');
  const results = await run.readBuildTestResults(locked.destination, argv, 'passed', locked);
  assert.deepEqual([results.status, results.reason], ['did-not-complete', 'reporter_changed']);
  // A same-content directory swapped in by rename is a different inode.
  const k = await job();
  const lockedK = await run.lockBuildRunRuntime(k.staged);
  await fs.chmod(k.runtime, 0o700);
  await fs.rename(k.runtime, k.runtime + '.old');
  await fs.mkdir(k.runtime, { mode: 0o700 });
  await fs.copyFile(path.join(k.runtime + '.old', path.basename(k.staged.reporter)), k.staged.reporter);
  await fs.chmod(k.staged.reporter, 0o400); await fs.chmod(k.runtime, 0o500);
  await assert.rejects(run.verifyStagedBuildTestReporter(lockedK), isReporterRefusal, 'directory swapped');
});

test('lock: buildRunExecArgv is no longer exported; only the verified form is', async () => {
  assert.equal(Object.hasOwn(run, 'buildRunExecArgv'), false);
  assert.equal(typeof run.buildRunVerifiedExecArgv, 'function');
});

test('lock: the Seatbelt profile grants writes only to job/scratch and job/output, never job/runtime', () => {
  const root = '/private/var/j/job';
  const job = { version: 1, jobId: 'br_x', profileId: run.BUILD_RUN_PROFILE, draftDigest: 'a'.repeat(64), jobRoot: root,
    candidate: root + '/candidate', dependencies: root + '/node_modules', runtime: root + '/runtime', scratch: root + '/scratch', output: root + '/output',
    control: '/private/var/j/control', executable: root + '/runtime/node', helper: '/x/helper', argv: [] } as unknown as CheckJob;
  const writes = codingCheckProfile(job).split('\n').filter(line => /file-write/.test(line));
  assert.equal(writes.length, 1);
  assert.ok(writes[0].includes(root + '/scratch') && writes[0].includes(root + '/output'));
  assert.ok(!writes[0].includes(root + '/runtime'), writes[0]);
});

test('cleanup removes a bundle whose job/runtime was locked 0500', async () => {
  const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const id = 'br_' + randomUUID(), taskId = 'task_' + randomUUID();
  const parent = path.join(home, '.zeroos', 'coding-build-runs'), root = path.join(parent, id);
  await fs.mkdir(path.join(root, 'control'), { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(root, 'job'), { mode: 0o700 });
  const runtime = path.join(root, 'job', 'runtime'), output = path.join(root, 'job', 'output');
  await fs.mkdir(runtime, { mode: 0o700 }); await fs.mkdir(output, { mode: 0o700 });
  await fs.writeFile(path.join(runtime, 'node'), 'n', { mode: 0o755 });
  await run.lockBuildRunRuntime(await run.stageBuildTestReporter(runtime, output));
  const body = { jobId: id, profileId: run.BUILD_RUN_PROFILE, jobRoot: path.join(root, 'job'), control: path.join(root, 'control'), draftDigest: 'a'.repeat(64) };
  const sealed = { ...body, jobSha256: hash(body) };
  const sourceSha = hash(['zeroos-build-run', 1, id, taskId, body.draftDigest, sealed.jobSha256]);
  await fs.writeFile(path.join(root, 'control/djob-config.json'), JSON.stringify({ jobId: id, sourceSha, job: sealed, run: { jobId: id, sourceSha, snapshotSha: body.draftDigest } }), { mode: 0o600 });
  const record: BuildRun = { id, argv, state: 'released', at: Date.now(), producer: { pid: 12345, sec: 1, usec: 1, pgid: 12345, incarnation: 'ai_' + randomUUID() }, bundle: root, releasedAt: Date.now() };
  const result = await run.cleanupReleasedBuildRun(record, taskId);
  assert.equal(result.cleanup?.status, 'removed');
  await assert.rejects(fs.access(root));
});
