import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const repo = path.resolve(import.meta.dirname, '..');

test('helper v4 role and pairing policy with a disposable memory store', { skip: process.platform !== 'darwin' }, (context) => {
  const home = os.homedir();
  assert.match(home, /^\/private\/tmp\/zeroos-validate-safe-[^/]+\/home$/);
  const root = path.dirname(home);
  const scratch = fs.realpathSync(process.env.TMPDIR);
  assert.equal(scratch, path.join(root, 'tmp'));
  for (const kind of ['CONFIG', 'DATA', 'CACHE', 'STATE']) {
    assert.equal(fs.realpathSync(process.env[`XDG_${kind}_HOME`]), path.join(root, `xdg-${kind.toLowerCase()}`));
  }

  const cache = path.join(scratch, 'key-helper-v4-swift-cache');
  const binary = path.join(scratch, 'KeyHelperV4MemoryTests');
  const helper = 'native/zer0-key-helper';
  const env = { ...process.env, CLANG_MODULE_CACHE_PATH: cache };
  const build = spawnSync('/usr/bin/xcrun', [
    'swiftc', '-D', 'ZEROOS_KEY_HELPER_V4', '-swift-version', '5', '-target', 'arm64-apple-macos13.0', '-parse-as-library',
    '-module-cache-path', cache, '-Xcc', `-fmodules-cache-path=${cache}`,
    `${helper}/KeyHelperPolicy.swift`, `${helper}/v4/KeyHelperV4Policy.swift`,
    `${helper}/tests/KeyHelperV4MemoryTests.swift`, '-o', binary,
  ], { cwd: repo, env, encoding: 'utf8', timeout: 90_000 });
  assert.equal(build.status, 0, String(build.error ?? '') + build.stdout + build.stderr);

  const run = spawnSync(binary, [], { cwd: repo, env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(run.status, 0, String(run.error ?? '') + run.stdout + run.stderr);
  const summary = /^KeyHelperV4MemoryTests: (\d+) checks passed\n$/.exec(run.stdout);
  assert.ok(Number(summary?.[1] ?? 0) >= 229, run.stdout);
  context.diagnostic(summary[0].trim());
});
