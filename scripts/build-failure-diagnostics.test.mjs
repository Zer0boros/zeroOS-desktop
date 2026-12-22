import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';

// Guard before importing tested consumers, spawning fixtures or registering cleanup.
const base = path.dirname(os.homedir());
assert.match(os.homedir(), /^\/private\/tmp\/zeroos-validate-safe-[^/]+\/home$/);
assert.equal(fs.realpathSync(process.env.TMPDIR), path.join(base, 'tmp'));
for (const key of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'HF_HOME']) {
  assert.ok(process.env[key]?.startsWith(base + '/'), key);
}
assert.equal(process.env.GIT_CONFIG_GLOBAL, '/dev/null');
assert.equal(process.env.GIT_CONFIG_NOSYSTEM, '1');
assert.equal(process.env.ZEROOS_BUILD_FIXTURE_HOME, undefined);
const execute = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');
async function run(command, args, expectedTests) {
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' };
  // These are standalone test runners, not imports in the parent's runner.
  delete env.NODE_TEST_CONTEXT;
  const result = await execute(command, args, {
    cwd: root, env,
    timeout: 120000, maxBuffer: 2 * 1024 * 1024,
  });
  if (expectedTests !== undefined) {
    for (const [key, count] of [['tests', expectedTests], ['pass', expectedTests], ['fail', 0], ['skipped', 0]]) {
      assert.match(result.stdout, new RegExp(`^# ${key} ${count}\\r?$`, 'm'), `child ${key} count`);
    }
  }
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  return result;
}
for (const [name, file, pattern, count] of [
  ['path classes and unchanged refusal behavior', 'server/codingBuild.test.ts', 'path refusal diagnostics|path diagnostic classification', 17],
  ['numeric progress filtering and unchanged deadlines', 'server/mlxRuntime.test.ts', 'progress diagnostics', 2],
]) {
  test(`Build diagnostics: ${name}`, { timeout: 125000 }, async () => {
    await run(process.execPath, ['--experimental-test-module-mocks', '--import', 'tsx', '--test',
      '--test-concurrency=1', '--test-timeout=120000', '--test-reporter=tap', '--test-name-pattern=' + pattern, file], count);
  });
}
test('Build diagnostics: structured caller isolation, counts and reply preservation', { timeout: 125000 }, async () => {
  const { stderr } = await run('/usr/bin/python3', ['-E', '-s', '-B', 'server/mlxCallerStructured_test.py', '-v']);
  // This Python's unittest exits 0 after collecting nothing; require the exact suite with no skips.
  assert.match(stderr, /^Ran 15 tests in [0-9.]+s\r?$/m, 'child Python test count');
  assert.match(stderr, /^OK\r?$/m, 'child Python result');
});
