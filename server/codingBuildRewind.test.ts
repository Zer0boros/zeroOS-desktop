/** B15 BE: rewind fixture — checkpoint commit-tree seed via continuedFrom; parent kept; no RUN snapshot. */
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { coding, config, fixture, fs, path, git, responses, calls, home } from './codingBuild.fixture.js';
import { stepRewindView } from './codingBuildCheckpoints.js';

const exec = promisify(execFile);

/** B11/B15: crash worker → disposeInterrupted (failed + interruption + retained worktree). */
async function disposedCrash() {
  const child = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', 'tsx', path.join(import.meta.dirname, 'codingBuildCrash.worker.ts')], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ZEROOS_BUILD_FIXTURE_HOME: home },
  });
  const closed = once(child, 'close');
  let text = '';
  let errors = '';
  child.stderr.on('data', b => { errors += String(b); });
  try {
    const info = await new Promise<{ root: string; repo: string; id: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('crash fixture timeout ' + errors)), 20000);
      child.stdout.on('data', b => {
        text += String(b);
        const line = text.split('\n').find(s => s.startsWith('{'));
        if (line) { clearTimeout(timer); resolve(JSON.parse(line)); }
      });
      child.once('error', error => { clearTimeout(timer); reject(error); });
    });
    child.kill('SIGKILL');
    await closed;
    await config.writeConfig({ dataRoot: info.root, layoutVersion: 1 });
    const disposed = await coding.disposeInterruptedBuildTask(info.id, true);
    return { ...info, disposed };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
}

after(async () => { await coding.prepareForShutdown(); await fs.rm(home, { recursive: true, force: true }); });

async function plantCheckpoints(worktree: string, baseCommit: string, files: { afterStep: number; rel: string }[]) {
  const commits: { afterStep: number; commit: string }[] = [];
  const index = path.join(home, `b15-idx-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  const run = async (...args: string[]) => {
    const r = await exec('/usr/bin/git', ['-C', worktree, '-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', ...args], { env });
    return String(r.stdout).trim();
  };
  try {
    let parent = baseCommit;
    const cacheinfo: { mode: string; oid: string; rel: string }[] = [];
    for (const file of files) {
      const full = path.join(worktree, file.rel);
      const blob = await run('hash-object', '-w', full);
      cacheinfo.push({ mode: '100644', oid: blob, rel: file.rel });
      await fs.rm(index, { force: true });
      await run('read-tree', baseCommit);
      for (const entry of cacheinfo) {
        await run('update-index', '--add', '--cacheinfo', `${entry.mode},${entry.oid},${entry.rel}`);
      }
      const tree = await run('write-tree');
      const commit = await run('commit-tree', tree, '-p', parent, '-m', `b15-ckpt-${file.afterStep}`);
      assert.match(commit, /^[a-f0-9]{40}$/);
      commits.push({ afterStep: file.afterStep, commit });
      parent = commit;
    }
    assert.equal(await git(worktree, 'rev-parse', 'HEAD'), baseCommit);
  } finally {
    await fs.rm(index, { force: true });
  }
  return commits;
}

test('rewind before step 2 seeds child from checkpoint tree; parent intact; continuedFrom set', async () => {
  const f = await fixture();
  responses.push(
    { action: 'CREATE', path: 'src/a.txt', text: 'alpha\n' },
    { action: 'CREATE', path: 'src/b.txt', text: 'beta\n' },
    { action: 'FINAL', summary: 'two files' },
  );
  const parent = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Make two files then stop' });
  assert.equal(parent.status, 'review_ready', JSON.stringify(parent.error));
  assert.ok(parent.worktreePath && parent.baseCommit);
  assert.equal(await fs.readFile(path.join(parent.worktreePath!, 'src/a.txt'), 'utf8'), 'alpha\n');
  assert.equal(await fs.readFile(path.join(parent.worktreePath!, 'src/b.txt'), 'utf8'), 'beta\n');

  const effectSteps = parent.build!.steps.filter(s => s.outcome === 'confirmed' && ['CREATE', 'WRITE', 'EDIT'].includes(s.action));
  assert.ok(effectSteps.length >= 2, JSON.stringify(parent.build!.steps));
  const planted = await plantCheckpoints(parent.worktreePath!, parent.baseCommit!, effectSteps.slice(0, 2).map(s => ({
    afterStep: s.n,
    rel: s.path!,
  })));

  const storePath = path.join(f.root, 'coding', 'store.json');
  const raw = JSON.parse(await fs.readFile(storePath, 'utf8'));
  const stored = raw.tasks.find((t: { id: string }) => t.id === parent.id);
  stored.stepCheckpoints = planted;
  await fs.writeFile(storePath, JSON.stringify(raw));

  const offer = stepRewindView({
    status: parent.status,
    worktreePath: parent.worktreePath,
    baseCommit: parent.baseCommit,
    build: parent.build!,
    stepCheckpoints: planted,
  }, { hasSuccessor: false });
  assert.ok(offer?.offered);
  assert.ok(offer!.steps.some(s => s.n === effectSteps[1].n));

  const beforeStep = effectSteps[1].n; // go back before the second effect
  calls.length = 0;
  responses.length = 0;
  responses.push(
    { action: 'CREATE', path: 'src/c.txt', text: 'gamma\n' },
    { action: 'FINAL', summary: 'another way' },
  );
  const child = await coding.rewindCodingBuildTask(parent.id, { beforeStep, prompt: 'Try another way from before b' }, false);
  assert.equal(child.continuedFrom!.taskId, parent.id);
  assert.equal(child.rewindFrom!.beforeStep, beforeStep);
  assert.ok(child.worktreePath && child.worktreePath !== parent.worktreePath);
  assert.equal(await fs.readFile(path.join(child.worktreePath!, 'src/a.txt'), 'utf8'), 'alpha\n');
  await assert.rejects(fs.stat(path.join(child.worktreePath!, 'src/b.txt')), /ENOENT/);
  assert.equal(await fs.readFile(path.join(child.worktreePath!, 'src/c.txt'), 'utf8'), 'gamma\n');
  assert.equal(child.status, 'review_ready', JSON.stringify(child.error));
  assert.equal(child.build!.steps.length > 0, true);
  // Fresh journal (not a replay of parent steps)
  assert.ok(!child.build!.steps.some(s => s.path === 'src/b.txt'));

  const after = (await coding.listStatus()).tasks.find(t => t.id === parent.id)!;
  assert.equal(after.status, 'review_ready');
  assert.equal(after.worktreePath, parent.worktreePath);
  assert.equal(await fs.readFile(path.join(after.worktreePath!, 'src/b.txt'), 'utf8'), 'beta\n');
  assert.equal(await git(parent.worktreePath!, 'rev-parse', 'HEAD'), parent.baseCommit);

  const again = await coding.rewindCodingBuildTask(parent.id, { beforeStep, prompt: 'Try another way from before b' }, false);
  assert.equal(again.id, child.id);

  await assert.rejects(
    coding.rewindCodingBuildTask(parent.id, { beforeStep: 99, prompt: 'nope' }, false),
    /past the end|requires a checkpoint|Rewind duplicate/,
  );
});

test('rewind beforeStep=1 seeds empty vs base; ARE stamp enables beforeStep=2; FINAL mid refuses', async () => {
  // Restack: ARE Input.commitStepCheckpoint stamps CREATE, so beforeStep=2 resolves.
  // beforeStep past the last file-effect (FINAL has no checkpoint) still refuses.
  const f = await fixture();
  responses.push(
    { action: 'CREATE', path: 'src/only.txt', text: 'x\n' },
    { action: 'FINAL', summary: 'one' },
  );
  const task = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'One file' });
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  const create = task.build!.steps.find(s => s.action === 'CREATE' && s.path === 'src/only.txt');
  assert.ok(create && /^[a-f0-9]{40}$/.test(create.checkpointCommit ?? ''), JSON.stringify(create));
  // beforeStep=3 needs a checkpoint after FINAL (step 2) — none → refuse.
  await assert.rejects(coding.rewindCodingBuildTask(task.id, { beforeStep: 3 }, false), /requires a checkpoint/);

  calls.length = 0; responses.length = 0;
  responses.push({ action: 'FINAL', summary: 'from base' });
  const child = await coding.rewindCodingBuildTask(task.id, { beforeStep: 1, prompt: 'Restart from base' }, false);
  assert.equal(child.continuedFrom!.taskId, task.id);
  assert.equal(child.rewindFrom!.beforeStep, 1);
  await assert.rejects(fs.stat(path.join(child.worktreePath!, 'src/only.txt')), /ENOENT/);
});


test('CR H-1: rewind on disposed-interrupted parent seeds checkpoint tree, not Continue retained candidate', async () => {
  const f = await disposedCrash();
  assert.equal(f.disposed.status, 'failed');
  assert.ok(f.disposed.interruption, 'parent must carry interruption so the old branch order would prefer Continue');
  assert.ok(f.disposed.worktreePath && f.disposed.baseCommit);
  const parent = (await coding.listStatus()).tasks.find(t => t.id === f.id)!;
  assert.ok(parent.interruption);
  assert.equal(await fs.readFile(path.join(parent.worktreePath!, 'src/crash.txt'), 'utf8'), 'confirmed before crash\n');

  const createStep = parent.build!.steps.find(s => s.outcome === 'confirmed' && s.action === 'CREATE' && s.path === 'src/crash.txt');
  assert.ok(createStep, JSON.stringify(parent.build!.steps));

  // Dirt not in any checkpoint — Continue retained capture would include it; rewind must not.
  await fs.writeFile(path.join(parent.worktreePath!, 'src/extra-after-crash.txt'), 'live-only\n');

  const planted = await plantCheckpoints(parent.worktreePath!, parent.baseCommit!, [
    { afterStep: createStep.n, rel: 'src/crash.txt' },
  ]);
  const storePath = path.join(f.root, 'coding', 'store.json');
  const raw = JSON.parse(await fs.readFile(storePath, 'utf8'));
  const stored = raw.tasks.find((t: { id: string }) => t.id === parent.id);
  stored.stepCheckpoints = planted;
  await fs.writeFile(storePath, JSON.stringify(raw));

  // beforeStep = createStep.n + 1 → restore checkpoint after CREATE (crash.txt only).
  const beforeStep = createStep.n + 1;
  calls.length = 0;
  responses.length = 0;
  responses.push(
    { action: 'CREATE', path: 'src/from-rewind.txt', text: 'rewound\n' },
    { action: 'FINAL', summary: 'from interrupted rewind' },
  );
  const child = await coding.rewindCodingBuildTask(parent.id, { beforeStep, prompt: 'Rewind interrupted parent' }, false);
  assert.equal(child.continuedFrom!.taskId, parent.id);
  assert.equal(child.rewindFrom!.beforeStep, beforeStep);
  assert.ok(child.worktreePath && child.worktreePath !== parent.worktreePath);
  // Checkpoint seed: crash.txt present; live-only extra absent (proves Continue capture was not used).
  assert.equal(await fs.readFile(path.join(child.worktreePath!, 'src/crash.txt'), 'utf8'), 'confirmed before crash\n');
  await assert.rejects(fs.stat(path.join(child.worktreePath!, 'src/extra-after-crash.txt')), /ENOENT/);
  assert.equal(await fs.readFile(path.join(child.worktreePath!, 'src/from-rewind.txt'), 'utf8'), 'rewound\n');
  assert.equal(child.status, 'review_ready', JSON.stringify(child.error));

  const after = (await coding.listStatus()).tasks.find(t => t.id === parent.id)!;
  assert.equal(after.status, 'failed');
  assert.ok(after.interruption);
  assert.equal(after.worktreePath, parent.worktreePath);
  assert.equal(await fs.readFile(path.join(after.worktreePath!, 'src/extra-after-crash.txt'), 'utf8'), 'live-only\n');
  assert.equal(await git(parent.worktreePath!, 'rev-parse', 'HEAD'), parent.baseCommit);
});

test('M-1: rewind refuses when retained worktree HEAD drifts from baseCommit', async () => {
  const f = await fixture();
  responses.push(
    { action: 'CREATE', path: 'src/d.txt', text: 'd\n' },
    { action: 'FINAL', summary: 'done' },
  );
  const task = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Drift gate' });
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  // Move HEAD without touching the lane repo — fixture worktree only (--allow-empty).
  await git(task.worktreePath!, 'commit', '--allow-empty', '-m', 'b15-head-drift');
  assert.notEqual(await git(task.worktreePath!, 'rev-parse', 'HEAD'), task.baseCommit);
  await assert.rejects(
    coding.rewindCodingBuildTask(task.id, { beforeStep: 1, prompt: 'should refuse' }, false),
    /worktree identity changed|Rewind retained worktree/,
  );
});
