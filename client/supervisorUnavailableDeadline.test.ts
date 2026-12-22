import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import {
  SUPERVISOR_MAX_RETRIES_PER_RUN, SUPERVISOR_RETRY_DELAY_MS, SUPERVISOR_UNAVAILABLE_AFTER_MS, createSupervisorDeadline,
} from '../src/lib/zeroos/supervisorConnection';

// W35 / X review M-1 + L-1: the deadline is tested by behaviour with a fake monotonic clock.
const down = new Error('fetch failed');
function fakeClock(start = 5_000) {
  const clock = { t: start, now: () => clock.t };
  return clock;
}

test('an unreachable Supervisor is retried every 250 ms and shown once 20 s have passed since the first failure', () => {
  const clock = fakeClock();
  const deadline = createSupervisorDeadline(clock.now);
  assert.deepEqual(deadline.fail(down, 0), { kind: 'retry', delayMs: SUPERVISOR_RETRY_DELAY_MS });
  assert.equal(SUPERVISOR_RETRY_DELAY_MS, 250);
  clock.t += SUPERVISOR_UNAVAILABLE_AFTER_MS - 1;
  assert.deepEqual(deadline.fail(down, 1), { kind: 'retry', delayMs: 250 }, 'still inside the deadline at 19.999 s');
  clock.t += 1;
  assert.deepEqual(deadline.fail(down, 2), { kind: 'show', message: 'fetch failed' }, 'shown at exactly 20 s');
  assert.deepEqual(deadline.fail('not an Error', 3), { kind: 'show', message: 'Supervisor unavailable' });
  // One last slow attempt (3 s session timeout + 250 ms delay) still lands inside the launcher's 30 s.
  assert.ok(SUPERVISOR_UNAVAILABLE_AFTER_MS + 3_000 + 250 < 30_000);
});

test('the deadline survives a sync-effect restart: a new run (retries back to 0) does not restart the clock', () => {
  const clock = fakeClock();
  const deadline = createSupervisorDeadline(clock.now);
  deadline.fail(down, 0);
  clock.t += 12_000;
  assert.equal(deadline.fail(down, 0).kind, 'retry', 'restarted run, 12 s in');
  clock.t += 8_000;
  assert.equal(deadline.fail(down, 0).kind, 'show', 'restarted run still shows at 20 s after the FIRST failure');
});

test('the per-run retry cap still ends a run early', () => {
  const deadline = createSupervisorDeadline(fakeClock().now);
  assert.equal(deadline.fail(down, SUPERVISOR_MAX_RETRIES_PER_RUN - 1).kind, 'retry');
  assert.equal(deadline.fail(down, SUPERVISOR_MAX_RETRIES_PER_RUN).kind, 'show');
  assert.equal(SUPERVISOR_MAX_RETRIES_PER_RUN, 120);
});

test('reaching the service (or an auth refusal) starts the next outage with a full 20 s', () => {
  const clock = fakeClock();
  const deadline = createSupervisorDeadline(clock.now);
  deadline.fail(down, 0);
  clock.t += 19_000;
  deadline.reached();
  clock.t += 5_000;
  assert.equal(deadline.fail(down, 0).kind, 'retry', 'a fresh outage starts its own clock');
  clock.t += SUPERVISOR_UNAVAILABLE_AFTER_MS - 1;
  assert.equal(deadline.fail(down, 1).kind, 'retry');
  clock.t += 1;
  assert.equal(deadline.fail(down, 2).kind, 'show');
});

test('the default clock is monotonic performance.now, so wall-clock jumps do not move the deadline', () => {
  const realPerf = performance.now, realDate = Date.now;
  let mono = 1_000, wall = 1_700_000_000_000;
  performance.now = () => mono;
  Date.now = () => wall;
  try {
    const deadline = createSupervisorDeadline();
    deadline.fail(down, 0);
    wall += 60_000; // NTP / sleep jump forward
    assert.equal(deadline.fail(down, 1).kind, 'retry', 'wall-clock jump forward must not show the error early');
    wall -= 3_600_000; mono += SUPERVISOR_UNAVAILABLE_AFTER_MS;
    assert.equal(deadline.fail(down, 2).kind, 'show', 'wall-clock jump back must not delay it');
  } finally {
    performance.now = realPerf; Date.now = realDate;
  }
});

test('AppShell holds one deadline per page and only feeds it from the sync outcomes', async () => {
  // Wiring only (no DOM in this suite): the behaviour itself is covered above.
  const source = await fs.readFile(new URL('../src/components/zeroos/AppShell.tsx', import.meta.url), 'utf8');
  const effectStart = source.indexOf('let connectionRetries = 0;');
  const ref = source.indexOf('const supervisorDeadlineRef = useRef(createSupervisorDeadline());');
  assert.ok(effectStart > 0 && ref > 0 && ref < effectStart, 'deadline lives in a component ref, not in the restartable effect');
  assert.equal((source.match(/createSupervisorDeadline\(/g) ?? []).length, 1);
  const syncStart = source.indexOf('const sync = async () => {', effectStart);
  assert.doesNotMatch(source.slice(effectStart, syncStart), /supervisorDeadlineRef/, 'an effect (re)start must not touch the deadline');
  const catchStart = source.indexOf('} catch (error) {', syncStart);
  const tryBlock = source.slice(syncStart, catchStart);
  const catchEnd = source.indexOf('    void sync();', catchStart);
  const catchBlock = source.slice(catchStart, catchEnd);
  assert.equal((tryBlock.match(/supervisorDeadlineRef\.current\.reached\(\);/g) ?? []).length, 3, 'not-allowed, runtime-answered and success paths reset');
  assert.doesNotMatch(tryBlock, /supervisorDeadlineRef\.current\.fail\(/);
  const authStart = catchBlock.indexOf('[401, 403]');
  const failAt = catchBlock.indexOf('supervisorDeadlineRef.current.fail(error, connectionRetries)');
  assert.ok(authStart > 0 && failAt > authStart, 'the auth refusal is handled before counting a failure');
  assert.equal((catchBlock.match(/supervisorDeadlineRef\.current\.reached\(\);/g) ?? []).length, 1, 'only the 401/403 refusal resets in the catch');
  assert.ok(catchBlock.indexOf('supervisorDeadlineRef.current.reached();') > authStart && catchBlock.indexOf('supervisorDeadlineRef.current.reached();') < failAt);
  assert.match(catchBlock, /\}, next\.delayMs\);/);
  assert.match(catchBlock, /reportSupervisor\(\{ kind: 'connection-failed', failure: next \}\);/);
  assert.doesNotMatch(source, /Date\.now\(\)[^\n]*[Ff]ailing|failingSince/, 'no wall-clock deadline left in AppShell');
});

test('the 20 s threshold is one named constant, below the launcher startup timeout it cites', async () => {
  const helper = await fs.readFile(new URL('../src/lib/zeroos/supervisorConnection.ts', import.meta.url), 'utf8');
  const cite = helper.match(/scripts\/launcher\.py, STARTUP_TIMEOUT = (\d+)/);
  assert.ok(cite, 'the constant cites the launcher timeout by name');
  assert.match(helper, /re-check it on real hardware/);
  const launcherLine = (await fs.readFile(new URL('../scripts/launcher.py', import.meta.url), 'utf8')).split('\n').filter(line => /^STARTUP_TIMEOUT\s*=/.test(line));
  assert.deepEqual(launcherLine, [`STARTUP_TIMEOUT = ${cite[1]}`], 'the cited launcher timeout is current');
  assert.ok(SUPERVISOR_UNAVAILABLE_AFTER_MS < Number(cite[1]) * 1_000);
  assert.equal((helper.match(/= 20_000/g) ?? []).length, 1);
  const shell = await fs.readFile(new URL('../src/components/zeroos/AppShell.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(shell, /20_?000/, 'AppShell uses the constant, never its own number');
});
