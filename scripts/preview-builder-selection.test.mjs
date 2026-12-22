import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';

// Refuse before Python imports if disposable routine-safe isolation is absent.
assert.match(os.homedir(), /^\/private\/tmp\/zeroos-validate-safe-[^/]+\/home$/);
const root = path.dirname(os.homedir());
for (const name of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME']) {
  assert.ok(process.env[name]?.startsWith(root + '/'));
}
assert.equal(fs.realpathSync(process.env.TMPDIR), path.join(root, 'tmp'));
test('selected helper assembly; synthetic compiler and no credentials or OS signing', () => {
  const result = spawnSync('/usr/bin/python3', ['-B', 'scripts/preview-builder-selection.test.py'], {
    cwd: path.resolve(import.meta.dirname, '..'), encoding: 'utf8', timeout: 60000,
    env: {...process.env, PYTHONDONTWRITEBYTECODE: '1'},
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Ran \d+ tests/);
  assert.match(result.stderr, /\nOK\n/);
});
