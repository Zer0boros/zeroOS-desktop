import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { coding, controls, fixture, git, sessions, fs, path, home } from './codingRuntime.fixture.js';
const exec = promisify(execFile);
const oldCommit = 'b0c3f1f976569384746990093bd0bf80269d059d';
async function manifest(directory: string): Promise<unknown[]> {
  const entries: unknown[] = [];
  async function walk(dir: string, rel = '') {
    for (const name of (await fs.readdir(dir)).sort()) {
      const full = path.join(dir, name), relative = path.join(rel, name), stat = await fs.lstat(full);
      if (stat.isDirectory()) { entries.push([relative, 'directory', stat.mode]); await walk(full, relative); }
      else entries.push([relative, stat.mode, stat.isSymbolicLink() ? await fs.readlink(full) : createHash('sha256').update(await fs.readFile(full)).digest('hex')]);
    }
  }
  await walk(directory); return entries;
}
test('Slice4 exact old-reader refusal and matched rollback retain forward external artifacts inert with stale human gates', async () => {
  const f = await fixture(), code = path.join(home, 'old-code'), snapshot = path.join(home, 'preactivation'), forward = path.join(home, 'forward-preserved'), refusal = path.join(home, 'refusal-copy');
  const repository = fileURLToPath(new URL('..', import.meta.url));
  await fs.mkdir(code);
  const archive = path.join(home, 'old-code.tar');
  await exec('/usr/bin/git', ['-C', repository, 'archive', '--format=tar', `--output=${archive}`, oldCommit]);
  await exec('/usr/bin/tar', ['-xf', archive, '-C', code]);
  await fs.symlink(await fs.realpath(path.join(repository, 'node_modules')), path.join(code, 'node_modules'));
  const configFile = path.join(home, '.zeroos/config.json');
  const old = async (mode: string, root = f.root, taskId = '') => {
    const configBytes = await fs.readFile(configFile);
    await fs.writeFile(configFile, JSON.stringify({ dataRoot: root, layoutVersion: 1 }));
    try {
      const result = await exec(process.execPath, ['--experimental-test-module-mocks', '--import', 'tsx', fileURLToPath(new URL('./codingRuntimeSlice4Rollback.worker.ts', import.meta.url)), code, root, mode, f.project.id, taskId], { cwd: repository, env: { ...process.env, HOME: home }, maxBuffer: 4_000_000 });
      return JSON.parse(result.stdout.trim().split('\n').at(-1)!);
    } finally { await fs.writeFile(configFile, configBytes); }
  };
  const historical = await old('seed');
  await fs.cp(f.root, snapshot, { recursive: true });
  const savedConfig = await fs.readFile(configFile), snapshotManifest = await manifest(snapshot);
  assert.equal(await sessions.validateAgentSessions(f.root), null);
  const route = await import('./routes/coding.js');
  let status = 0;
  await route.handle({ req: { method: 'POST' }, res: {}, url: new URL('http://localhost/coding/tasks/create'), readJson: async () => ({ projectId: f.project.id, prompt: 'Synthetic forward candidate for matched rollback' }), sendJson: (_res: unknown, code: number) => { status = code; } } as unknown as Parameters<typeof route.handle>[0]);
  assert.equal(status, 202);
  const deadline = Date.now() + 15_000;
  while ((await coding.listStatus()).activeTaskId) { assert.ok(Date.now() < deadline); await new Promise(r => setTimeout(r, 10)); }
  const task = (await coding.listStatus()).tasks.find(t => t.id !== historical.task.id)!;
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error)); assert.equal(controls.providerCalls, 1); assert.equal(controls.worktreeAdds, 1);
  const runtime = await sessions.validateAgentSessions(f.root);
  assert.equal(runtime!.schemaVersion, 2); assert.equal(runtime!.sessions.length, 1); assert.equal(runtime!.sessions[0].lifecycle, 'completed');
  assert.equal(runtime!.sessions[0].calls.length, 1); assert.equal(runtime!.sessions[0].calls[0].outcome, 'completed');
  assert.equal(await git(f.repo, 'status', '--porcelain'), '');
  await fs.cp(f.root, refusal, { recursive: true });
  const copiedBefore = await manifest(refusal), externalBefore = await manifest(task.worktreePath!), repoBefore = await manifest(f.repo);
  const refused = await old('refuse', refusal);
  assert.deepEqual(await manifest(refusal), copiedBefore); assert.deepEqual(await manifest(task.worktreePath!), externalBefore); assert.deepEqual(await manifest(f.repo), repoBefore);
  // Preserve the entire forward canonical generation. Restore only synthetic data/config.
  await fs.rename(f.root, forward); await fs.cp(snapshot, f.root, { recursive: true }); await fs.writeFile(configFile, savedConfig);
  assert.deepEqual(await manifest(f.root), snapshotManifest); assert.deepEqual(await fs.readFile(configFile), savedConfig);
  const inert = await old('inert', f.root, historical.task.id);
  assert.deepEqual(await manifest(f.root), snapshotManifest); assert.deepEqual(await manifest(task.worktreePath!), externalBefore); assert.deepEqual(await manifest(f.repo), repoBefore);
  assert.equal(await fs.stat(path.join(f.root, 'agent-sessions')).then(() => true, () => false), false);
  assert.ok((await git(f.repo, 'worktree', 'list', '--porcelain')).includes(task.worktreePath!));
  assert.ok((await git(f.repo, 'branch', '--list', 'zeroos/*')).includes(task.branch!));
  assert.ok(await fs.stat(path.join(forward, 'coding/tasks', task.id, 'candidate.patch')));
  assert.ok(await fs.stat(path.join(forward, 'agent-sessions/store.json')));
  const gates = await old('gates', f.root, historical.task.id);
  assert.equal(Object.keys(gates.refusals).length, 9);
  assert.equal(await fs.stat(path.join(f.root, 'agent-sessions')).then(() => true, () => false), false);
  assert.deepEqual(await manifest(task.worktreePath!), externalBefore);
  assert.deepEqual(await manifest(forward), copiedBefore);
  assert.ok((await git(f.repo, 'worktree', 'list', '--porcelain')).includes(task.worktreePath!));
  assert.ok((await git(f.repo, 'branch', '--list', 'zeroos/*')).includes(task.branch!));
  const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
  const oldSourceHashes: Record<string, string> = {};
  for (const file of ['agentSessions', 'agentSessionContracts', 'codingAgent', 'codingCandidate', 'codingGit', 'permissions', 'config', 'routes/coding']) oldSourceHashes[`server/${file}.ts`] = sha(await fs.readFile(path.join(code, 'server', `${file}.ts`)));
  const evidence = { oldCommit, oldCodeArchiveSha256: sha(await fs.readFile(archive)), oldSourceHashes, home, root: f.root, forward, refusal, historicalTask: historical.task.id, forwardTask: task.id, forwardWorktree: task.worktreePath, branch: task.branch,
    manifestHashes: { preactivation: sha(JSON.stringify(snapshotManifest)), forward: sha(JSON.stringify(copiedBefore)), forwardWorktree: sha(JSON.stringify(externalBefore)), externalRepositoryBeforeGates: sha(JSON.stringify(repoBefore)), config: sha(savedConfig) },
    refused, inert, gates, providerCalls: controls.providerCalls, worktreeAdds: controls.worktreeAdds };
  console.log('SLICE4_ROLLBACK_EVIDENCE ' + JSON.stringify(evidence));
});
