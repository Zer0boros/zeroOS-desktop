// int-b69190 (BA M-S1, M-S2 on ec55186): Model Tester benchmark git and scoring sandbox containment.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { containmentProbe, jailPrefix, macProfile, networkIsolation } from './codingBenchmark/sandbox.js';
import { HARNESS_GIT_ARGS, HARNESS_GIT_ENV, materialize } from './codingBenchmark/workspace.js';
import type { Fixture } from './codingBenchmark/types.js';

test('M-S1: benchmark Git comes from the verified developer directory and ignores inherited PATH and Git config', async () => {
  assert.deepEqual(Object.keys(HARNESS_GIT_ENV).sort(), ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_TERMINAL_PROMPT', 'LANG', 'LC_ALL', 'PATH']);
  assert.equal(HARNESS_GIT_ENV.PATH, '/usr/bin:/bin');
  assert.deepEqual(HARNESS_GIT_ARGS, ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null']);
  for (const file of ['workspace.ts', 'engineAgent.ts']) {
    const source = await fs.readFile(new URL('./codingBenchmark/' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /(runProcess|execFileAsync|execFile|spawn)\(\s*['"](?:\/usr\/bin\/)?git['"]/, file);
  }
  const poison = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'int-b69190-git-poison-')));
  const marker = path.join(poison, 'used');
  await fs.writeFile(path.join(poison, 'git'), `#!/bin/sh\necho used > "${marker}"\nexit 1\n`, { mode: 0o755 });
  const saved = { PATH: process.env.PATH, GIT_DIR: process.env.GIT_DIR };
  process.env.PATH = poison + path.delimiter + (saved.PATH ?? '');
  process.env.GIT_DIR = path.join(poison, 'not-a-repo');
  const fixture = { id: 'MS1', family: 'repair', title: 'git env', prompt: 'git env', start: { 'a.txt': 'a' }, hidden: {}, reference: {} } as unknown as Fixture;
  try {
    const layout = await materialize(fixture, poison);
    try {
      assert.match(layout.fixtureCommit, /^[a-f0-9]{40}$/);
      await assert.rejects(fs.stat(marker), { code: 'ENOENT' }, 'the PATH git was never run');
      await assert.rejects(fs.stat(path.join(poison, 'not-a-repo')), { code: 'ENOENT' }, 'inherited GIT_DIR was ignored');
    } finally { await layout.cleanup(); }
  } finally {
    process.env.PATH = saved.PATH;
    if (saved.GIT_DIR === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = saved.GIT_DIR;
    await fs.rm(poison, { recursive: true, force: true });
  }
});

test('M-S2: the macOS scoring profile is deny-default: box-only reads/writes, no network, no Unix sockets, no home', () => {
  const box = { root: '/r', work: '/r/work', runner: '/r/runner', home: '/r/home', tmp: '/r/tmp' };
  const profile = macProfile(box, '/opt/node/bin/node');
  const lines = profile.split('\n');
  assert.equal(lines[0], '(version 1)');
  assert.equal(lines[1], '(deny default)');
  assert.doesNotMatch(profile, /\(allow default\)/);
  assert.doesNotMatch(profile, /\(allow network/);
  for (const rule of ['(deny network*)', '(deny network-outbound (remote unix-socket))', '(deny network-bind (local unix-socket))', '(deny file-write*)'])
    assert.ok(lines.includes(rule), rule);
  assert.ok(lines.includes('(allow process-exec (literal "/opt/node/bin/node"))'));
  const writes = lines.filter(line => line.startsWith('(allow file-write'));
  assert.deepEqual(writes, ['(allow file-write* (subpath "/r/work") (subpath "/r/home") (subpath "/r/tmp") (literal "/dev/null"))']);
  const reads = lines.filter(line => line.startsWith('(allow file-read*'));
  assert.equal(reads.length, 1);
  assert.match(reads[0], /\(subpath "\/r"\) \(subpath "\/opt\/node"\)/);
  for (const forbidden of [os.homedir(), '/Users"', '(subpath "/private/var")', '(subpath "/tmp")', '(subpath "/private/tmp")'])
    assert.ok(!reads[0].includes(forbidden) && !writes[0].includes(forbidden), forbidden);
  assert.doesNotMatch(profile, /\(allow mach-lookup\)|\(allow file-read\* \(subpath "\/"\)\)|\(allow iokit/);
});

test('M-S2: the containment probe refuses an unsandboxed run and a network-only sandbox (file escapes are caught)', async () => {
  assert.equal(await containmentProbe(() => []), false, 'no sandbox: canary read, outside write and loopback connect succeed');
  if (process.platform === 'linux' && spawnSync('unshare', ['--user', '--net', '--', 'true']).status === 0)
    assert.equal(await containmentProbe(() => ['unshare', '--user', '--net', '--']), false, 'network cut but files reachable');
});

test('M-S2: the containment probe passes inside a complete jail when this host has one', async (t) => {
  if (process.platform !== 'linux' || (await networkIsolation()).kind !== 'unshare-jail') { t.skip('complete Linux jail unavailable here (Node outside /usr); macOS run is on the build smoke checklist'); return; }
  assert.equal(await containmentProbe(jailPrefix), true);
});
