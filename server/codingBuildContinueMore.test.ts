/** B11 (BE): Continue with N more steps tightens the successor's durable step cap. */
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { coding, config, fs, path, git, responses, calls, home, sessions } from './codingBuild.fixture.js';
const { BUILD_LIMITS } = await import('./codingBuild.js');

after(async () => { await coding.prepareForShutdown(); await fs.rm(home, { recursive: true, force: true }); });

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

test('Continue with moreSteps tightens the successor cap and can finish within it', async () => {
  const f = await disposedCrash();
  calls.length = 0;
  responses.length = 0;
  responses.push({ action: 'CREATE', path: 'src/more.txt', text: 'more\n' }, { action: 'FINAL', summary: 'continued in two steps' });
  const next = await coding.continueCodingBuildTask(f.id, { prompt: 'Continue with a short cap', moreSteps: 2 }, false);
  assert.equal(next.status, 'review_ready', JSON.stringify(next.error));
  assert.equal(next.build!.limits.steps, 2);
  assert.equal(next.build!.limits.wallMs, BUILD_LIMITS.wallMs);
  assert.ok(next.build!.steps.length <= 2);
  assert.equal(next.continuedFrom!.taskId, f.id);
  assert.equal(await fs.readFile(path.join(next.worktreePath!, 'src/more.txt'), 'utf8'), 'more\n');
  assert.equal(await git(f.repo, 'status', '--porcelain'), '');
});

test('Continue with moreSteps=1 stops the successor on the step budget after that one step', async () => {
  const f = await disposedCrash();
  calls.length = 0;
  responses.length = 0;
  responses.push({ action: 'CREATE', path: 'src/only.txt', text: 'only\n' }, { action: 'FINAL', summary: 'should not run' });
  const next = await coding.continueCodingBuildTask(f.id, { moreSteps: 1 }, false);
  assert.equal(next.status, 'failed', JSON.stringify(next.error));
  assert.equal(next.build!.stopReason, 'step_budget');
  assert.equal(next.build!.limits.steps, 1);
  assert.equal(next.build!.steps.length, 1);
  assert.equal(next.continuedFrom!.taskId, f.id);
  // The child's own step_budget stop is eligible for another Continue-with-N without stamping interruption.
  assert.equal(next.interruption, undefined);
  responses.length = 0; calls.length = 0;
  responses.push({ action: 'CREATE', path: 'src/again.txt', text: 'again\n' }, { action: 'FINAL', summary: 'from budget stop' });
  const third = await coding.continueCodingBuildTask(next.id, { moreSteps: 2 }, false);
  assert.equal(third.status, 'review_ready', JSON.stringify(third.error));
  assert.equal(third.build!.limits.steps, 2);
  assert.equal(third.continuedFrom!.taskId, next.id);
  assert.equal(await fs.readFile(path.join(third.worktreePath!, 'src/again.txt'), 'utf8'), 'again\n');
});

test('Continue rejects an out-of-range moreSteps without creating a successor', async () => {
  const f = await disposedCrash();
  const before = (await coding.listStatus()).tasks.length;
  await assert.rejects(coding.continueCodingBuildTask(f.id, { moreSteps: 0 }, false), /1–200/);
  await assert.rejects(coding.continueCodingBuildTask(f.id, { moreSteps: 201 }, false), /1–200/);
  assert.equal((await coding.listStatus()).tasks.length, before);
});
