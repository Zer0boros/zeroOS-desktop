import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const repo = path.resolve(import.meta.dirname, '..');
const read = file => fs.readFileSync(path.join(repo, file), 'utf8');

test('only the existing native Open Project command presents the developer tools action', () => {
  const app = read('native/zer0/ZER0App.swift');
  const window = read('native/zer0/WindowHost.swift');
  assert.match(app, /private let codingDeveloperTools\s*=\s*CodingDeveloperTools\(\)/);
  assert.match(app, /codingDeveloperTools:\s*codingDeveloperTools\)/);
  assert.match(window, /command\s*==\s*\.openProject, let codingDeveloperTools/);
  assert.equal(window.match(/\.onNativeCodingEntry\(\)/g)?.length, 1);
  assert.match(window, /installDeveloperToolsButton\.action\s*=\s*#selector\(installDeveloperToolsClicked\)/);
  assert.equal(window.match(/\.requestFromNativeButton\(\)/g)?.length, 1);
  const click = window.slice(window.indexOf('@objc private func installDeveloperToolsClicked'), window.indexOf('    func show()'));
  assert.match(click, /!servicesPanel\.isHidden, window\.isKeyWindow/);
  const close = window.slice(window.indexOf('@objc private func closeServices'), window.indexOf('@objc private func servicesClicked'));
  assert.match(close, /developerToolsEntry != nil \{ codingDeveloperTools\?\.dismissNativeOffer\(\) \}/);
  assert.match(click, /case \.requested, \.ready, \.ignored: self\.closeServices\(\)/);
  assert.doesNotMatch(window, /add(?:ScriptMessageHandler)?\(.*[Dd]eveloperTools/);
  assert.match(read('native/zer0/build-release.py'), /'CodingDeveloperTools\.swift'/);
  assert.match(read('native/zer0/build-dev.py'), /'CodingDeveloperTools\.swift'/);
});

test('native developer tools action with injected selector and launcher', {skip: process.platform !== 'darwin'}, () => {
  const home = os.homedir();
  assert.match(home, /^\/private\/tmp\/zeroos-validate-safe-[^/]+\/home$/);
  const scratch = fs.realpathSync(process.env.TMPDIR);
  assert.equal(scratch, path.join(path.dirname(home), 'tmp'));
  const cache = path.join(scratch, 'coding-developer-tools-swift-cache');
  const binary = path.join(scratch, 'CodingDeveloperToolsTests');
  const env = {...process.env, CLANG_MODULE_CACHE_PATH: cache};
  const build = spawnSync('/usr/bin/xcrun', [
    'swiftc', '-swift-version', '5', '-target', 'arm64-apple-macos13.0', '-parse-as-library',
    '-module-cache-path', cache, '-Xcc', `-fmodules-cache-path=${cache}`,
    'native/zer0/CodingDeveloperTools.swift', 'native/zer0/tests/CodingDeveloperToolsTests.swift', '-o', binary,
  ], {cwd: repo, env, encoding: 'utf8', timeout: 90_000});
  assert.equal(build.status, 0, String(build.error ?? '') + build.stdout + build.stderr);
  const run = spawnSync(binary, [path.join(repo, 'native/zer0/tests/fixtures/xcode-select-missing.stderr')], {cwd: repo, env, encoding: 'utf8', timeout: 20_000});
  assert.equal(run.status, 0, String(run.error ?? '') + run.stdout + run.stderr);
  assert.equal(run.stdout, 'Native Coding developer tools policy PASS (38 assertions)\n');
});
