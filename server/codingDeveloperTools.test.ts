import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {PassThrough} from 'node:stream';
import {test, mock, type TestContext} from 'node:test';
import {promisify} from 'node:util';

type Call = {file: string; args: readonly string[]; env?: NodeJS.ProcessEnv; timeout?: number};
const calls: Call[] = [];
let selectorError: Buffer;
let selectorStatus = 2;
let developer: string | null = null;
let probeTimeout = false;
const selector = '/usr/bin/xcode-select';
const missing = /Coding needs Apple.s developer tools/;
const missingStderr = readFileSync(new URL('../native/zer0/tests/fixtures/xcode-select-missing.stderr', import.meta.url));
const fakeExec = Object.assign(() => { throw Error('Unexpected non-promisified exec'); }, {
  [promisify.custom](file: string, args: string[], options: {env?: NodeJS.ProcessEnv; timeout?: number}) {
    calls.push({file, args, ...options});
    const child = new EventEmitter();
    return Object.assign(new Promise<{stdout: Buffer | string; stderr: Buffer}>((resolve, reject) => {
      queueMicrotask(() => {
        if (file === selector && probeTimeout) {
          reject(Object.assign(Error("probe timed out"), {code: 2, killed: true, stdout: Buffer.alloc(0),
            stderr: missingStderr}));
        } else if (file === selector && developer === null) {
          reject(Object.assign(Error('no selected developer tools'), {code: selectorStatus, stdout: Buffer.alloc(0),
            stderr: selectorError}));
        } else {
          const output = file === selector ? developer + '\n' : args.includes('--no-includes') ? '' : 'fixture-output\n';
          resolve({stdout: args.includes('--no-includes') ? output : Buffer.from(output), stderr: Buffer.alloc(0)});
        }
        child.emit('close');
      });
    }), {child});
  },
});
function fakeSpawn(file: string, args: string[], options: {env?: NodeJS.ProcessEnv}) {
  calls.push({file, args, ...options});
  const child = Object.assign(new EventEmitter(), {pid: undefined, stdin: null,
    stdout: new PassThrough(), stderr: new PassThrough(), kill() {}});
  queueMicrotask(() => {
    child.stdout.end('fixture-output\n');
    child.stderr.end();
    child.emit('close', 0);
  });
  return child;
}
mock.module('node:child_process', {namedExports: {execFile: fakeExec, spawn: fakeSpawn}});
const {runCodingGit: codingGit, codingGitTopLevel, codingGit: managedCaptureGit, withLegacyManagedBackupGit} = await import('./codingGit.js');
const {materialize} = await import('./codingBenchmark/workspace.js');
const {assertPickedRepositoryConfig} = await import('./codingPickedRepository.js');

async function fixture(t: TestContext) {
  calls.length = 0;
  developer = null;
  probeTimeout = false;
  selectorError = missingStderr;
  selectorStatus = 2;
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'coding-tools-fixture-')));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  return root;
}

test('N115 Coding folder discovery refuses missing tools without launching Git', async t => {
  const root = await fixture(t);
  await assert.rejects(codingGitTopLevel(root), missing);
  assert.deepEqual(calls.map(call => call.file), [selector]);
  assert.deepEqual(calls[0].args, ['-p']);
  assert.equal(calls[0].timeout, 5000);
});

test('N115 fixed Coding Git uses the selected tool rather than the shim and ignores DEVELOPER_DIR', async t => {
  const root = await fixture(t);
  developer = path.join(root, 'Developer');
  const git = path.join(developer, 'usr/bin/git');
  await fs.mkdir(path.dirname(git), {recursive: true});
  await fs.writeFile(git, '#!/bin/sh\nexit 99\n', {mode: 0o700});
  const prior = process.env.DEVELOPER_DIR;
  process.env.DEVELOPER_DIR = path.join(root, 'Untrusted');
  t.after(() => {
    if (prior === undefined) delete process.env.DEVELOPER_DIR;
    else process.env.DEVELOPER_DIR = prior;
  });
  await codingGit(root, ['rev-parse', 'HEAD']);
  assert.deepEqual(calls.map(call => call.file), [selector, git]);
  assert.ok(calls.every(call => !Object.hasOwn(call.env ?? {}, 'DEVELOPER_DIR')));
});

test('N115 Model Tester fixture creation refuses missing tools before invoking Git', async t => {
  const root = await fixture(t);
  await assert.rejects(materialize({id: 'N1', family: 'new-app', title: 'Synthetic', prompt: 'Synthetic',
    start: {}, hidden: {}, reference: {}}, root), missing);
  assert.deepEqual(calls.map(call => call.file), [selector]);
  assert.deepEqual(await fs.readdir(root), []);
});

test('N115 timeout and unusable developer tool selections never launch Git', async t => {
  const root = await fixture(t);
  const held = /couldn.t verify Apple.s developer tools/;
  probeTimeout = true;
  await assert.rejects(codingGit(root, ['rev-parse', 'HEAD']), held);
  probeTimeout = false;
  developer = 'relative/Developer';
  await assert.rejects(codingGit(root, ['rev-parse', 'HEAD']), held);
  developer = path.join(root, 'Developer');
  const git = path.join(developer, 'usr/bin/git');
  await fs.mkdir(path.dirname(git), {recursive: true});
  await fs.writeFile(git, '', {mode: 0o600});
  await assert.rejects(codingGit(root, ['rev-parse', 'HEAD']), held);
  await fs.unlink(git);
  const elsewhere = path.join(root, 'other');
  await fs.writeFile(elsewhere, '', {mode: 0o700});
  await fs.symlink(elsewhere, git);
  await assert.rejects(codingGit(root, ['rev-parse', 'HEAD']), held);
  assert.deepEqual(calls.map(call => call.file), Array(4).fill(selector));
});

test('N115 the existing managed capture command and environment stay on the frozen path', async t => {
  const root = await fixture(t);
  const prior = process.env.DEVELOPER_DIR;
  process.env.DEVELOPER_DIR = root;
  t.after(() => {
    if (prior === undefined) delete process.env.DEVELOPER_DIR;
    else process.env.DEVELOPER_DIR = prior;
  });
  await managedCaptureGit(root, ['bundle', 'verify', 'synthetic.bundle']);
  assert.deepEqual(calls.map(call => call.file), ['/usr/bin/git']);
  assert.equal(calls[0].env?.DEVELOPER_DIR, root);
});

test('N133 picked repository parses config with verified Git and refuses nonleading missing text', async t => {
  const root = await fixture(t);
  developer = path.join(root, 'Developer');
  const git = path.join(developer, 'usr/bin/git');
  await fs.mkdir(path.dirname(git), {recursive: true});
  await fs.writeFile(git, '#!/bin/sh\nexit 99\n', {mode: 0o700});
  const metadata = path.join(root, '.git');
  await fs.mkdir(path.join(metadata, 'objects'), {recursive: true});
  await fs.writeFile(path.join(metadata, 'config'), '[core]\n repositoryformatversion=0\n');
  await assertPickedRepositoryConfig(metadata, () => {});
  assert.deepEqual(calls.map(call => call.file), [selector, git]);
  assert.ok(calls[1].args.includes('--no-includes'));
  calls.length = 0;
  developer = null;
  selectorError = Buffer.concat([Buffer.from('other diagnostic\n'), missingStderr]);
  await assert.rejects(codingGitTopLevel(root), /couldn.t verify/);
  assert.deepEqual(calls.map(call => call.file), [selector]);
});


test('N136 the real missing text with a different exit status does not establish absence', async t => {
  const root = await fixture(t);
  selectorStatus = 1;
  await assert.rejects(codingGitTopLevel(root), /couldn.t verify/);
  assert.deepEqual(calls.map(call => call.file), [selector]);
});

test('N136 a delayed descendant cannot retain the ended Backup scope', async t => {
  const root = await fixture(t);
  let open!: () => void;
  let later!: Promise<unknown>;
  await withLegacyManagedBackupGit(async () => {
    const gate = new Promise<void>(resolve => { open = resolve; });
    later = gate.then(() => codingGit(root, ['rev-parse', 'HEAD']));
    await codingGit(root, ['rev-parse', 'HEAD']);
  });
  assert.deepEqual(calls.map(call => call.file), ['/usr/bin/git']);
  open();
  await assert.rejects(later, missing);
  assert.deepEqual(calls.map(call => call.file), ['/usr/bin/git', selector]);
});
