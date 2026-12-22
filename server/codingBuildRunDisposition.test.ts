import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import type { BuildRun } from './codingBuild.js';
const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-run3-cleanup-')));
process.env.HOME = home;
// Each native test awaits its owned child's exit in finally before this cleanup.
after(async () => { await fs.rm(home, { recursive: true, force: true }); });
const run = await import('./codingBuildRun.js');
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function bundle() {
  const id = 'br_' + randomUUID(), taskId = 'task_' + randomUUID();
  const parent = path.join(home, '.zeroos', 'coding-build-runs'), root = path.join(parent, id);
  await fs.mkdir(path.join(root, 'control'), { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(root, 'job'), { mode: 0o700 });
  const body = { jobId: id, profileId: run.BUILD_RUN_PROFILE, jobRoot: path.join(root, 'job'), control: path.join(root, 'control'), draftDigest: 'a'.repeat(64) };
  const job = { ...body, jobSha256: hash(body) };
  const sourceSha = hash(['zeroos-build-run', 1, id, taskId, body.draftDigest, job.jobSha256]);
  await fs.writeFile(path.join(root, 'control/djob-config.json'), JSON.stringify({ jobId: id, sourceSha, job, run: { jobId: id, sourceSha, snapshotSha: body.draftDigest } }), { mode: 0o600 });
  const record: BuildRun = { id, argv: ['app/a.js'], state: 'released', at: Date.now(), producer: { pid: 12345, sec: 1, usec: 1, pgid: 12345, incarnation: 'ai_' + randomUUID() }, bundle: root, releasedAt: Date.now() };
  return { record, root, taskId };
}
test('cleanup requires resolved custody and exact task-bound config; safe removal preserves outcome', async () => {
  const f = await bundle();
  assert.deepEqual(await run.cleanupReleasedBuildRun({ ...f.record, state: 'unknown' }, f.taskId), { ...f.record, state: 'unknown' });
  assert.equal((await run.cleanupReleasedBuildRun(f.record, 'task_wrong')).cleanup?.status, 'refused');
  await fs.access(f.root);
  const result = await run.cleanupReleasedBuildRun(f.record, f.taskId);
  assert.equal(result.cleanup?.status, 'removed');
  assert.equal(result.state, 'released');
  assert.deepEqual(await run.cleanupReleasedBuildRun(result, f.taskId), result);
  await assert.rejects(fs.access(f.root));
});
test('cleanup refuses substituted links and incomplete bundles without touching outside content', async () => {
  const f = await bundle(), outside = path.join(home, 'outside');
  await fs.writeFile(outside, 'keep');
  await fs.symlink(outside, path.join(f.root, 'job/link'));
  assert.equal((await run.cleanupReleasedBuildRun(f.record, f.taskId)).cleanup?.status, 'refused');
  assert.equal(await fs.readFile(outside, 'utf8'), 'keep');
  const incomplete = await bundle();
  await fs.unlink(path.join(incomplete.root, 'control/djob-config.json'));
  assert.equal((await run.cleanupReleasedBuildRun(incomplete.record, incomplete.taskId)).cleanup?.status, 'refused');
});
test('explicit stop refuses missing bootstrap identity', async () => {
  const f = await bundle();
  await assert.rejects(run.stopOwnedBuildRun({ ...f.record, state: 'unknown' }), /identity|BOOTSTRAP/);
});

test('native Owner stop uses saved start identity and releases without upgrading passed history', { skip: process.platform !== 'darwin' }, async () => {
  const { execFile, spawn } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const exec = promisify(execFile);
  const helper = path.join(home, 'coding-check-helper');
  await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2', path.join(import.meta.dirname, 'native/coding-check-helper.c'), '-o', helper]);
  const profile = { path: helper, sha256: createHash('sha256').update(await fs.readFile(helper)).digest('hex') };
  const observation = await import('./codingWorkspaceRecoveryObservation.js');
  const producer = await observation.initializeWorkspaceRecoveryObserver(profile);
  const child = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' });
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
  try {
    const sample = await observation.observeWorkspaceIdentities(profile, child.pid!, [child.pid!]);
    const identity = sample.identities.find(p => p.pid === child.pid)!;
    assert.ok(identity);
    const f = await bundle();
    const record: BuildRun = { ...f.record, state: 'unknown', producer,
      bootstrap: { pid: identity.pid, sec: identity.sec, usec: identity.usec }, group: identity.group,
      result: { status: 'passed', settlement: 'confirmed_foreground', exitCode: 0, exitSignal: null, durationMs: 1, stdout: '', stderr: '' } };
    const mismatched = await run.stopOwnedBuildRun({ ...record, bootstrap: { ...record.bootstrap!, sec: identity.sec + 1 } });
    assert.equal(mismatched.state, 'unknown');
    assert.equal(child.exitCode, null);
    const stopped = await run.stopOwnedBuildRun(record);
    await exited;
    assert.equal(stopped.state, 'released');
    assert.deepEqual(stopped.result, record.result);
    assert.notEqual(stopped.state, 'settled');
  } finally {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await exited; }
  }
});

test('cleanup failure is observable without claiming removal or successful settlement', async t => {
  const f = await bundle();
  t.mock.method(fs, 'unlink', async () => { throw new Error('synthetic deletion failure'); });
  const result = await run.cleanupReleasedBuildRun(f.record, f.taskId);
  assert.equal(result.cleanup?.status, 'failed');
  assert.equal(result.state, 'released');
  await fs.access(f.root);
});
