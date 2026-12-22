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
test('phone production package step: guards and stub-signer packaging; no keychain, certificate, codesign or Swift build', () => {
  const result = spawnSync('/usr/bin/python3', ['-B', 'scripts/phone-release-package.test.py', '-v'], {
    cwd: path.resolve(import.meta.dirname, '..'), encoding: 'utf8', timeout: 60000,
    env: {...process.env, PYTHONDONTWRITEBYTECODE: '1'},
  });
  assert.equal(result.status, 0, String(result.error ?? '') + result.stdout + result.stderr);
  const summary = /\n-{70}\nRan (\d+) tests? in \d+(?:\.\d+)?s\n\nOK\n$/.exec(result.stderr);
  const ran = Number(summary?.[1] ?? 0);
  assert.ok(ran >= 11, `expected >= 11 python tests, ran ${ran}: ${result.stderr.slice(-300)}`);
  assert.match(result.stderr, /^test_stub_signer_packages_and_prints_manifest_sha \(__main__\.HappyPath[.)].* \.\.\. ok$/m);
});
