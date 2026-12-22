// Runs only in a disposable child process against an exact git-archive old reader.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mock } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const [oldCode, root, mode, projectId, taskId] = process.argv.slice(2);
const url = (name: string) => pathToFileURL(path.join(oldCode, 'server', `${name}.ts`)).href;
let providerCalls = 0;
let candidateEffects = 0;
mock.module(url('supervisor'), { namedExports: { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {}, status: () => ({ lifecycle: 'ready' }) } });
mock.module(url('ramPolice'), { namedExports: { sample: async () => ({ pressureLevel: 'normal' }) } });
mock.module(url('continuity'), { namedExports: { recordModelSeen: async () => {} } });
mock.module(url('modelProvider'), { namedExports: { localMlxProvider: { chat: async () => {
  providerCalls++; assert.equal(mode, 'seed', 'old provider must remain inert after rollback');
  return { text: 'diff --git a/src/old.txt b/src/old.txt\nnew file mode 100644\n--- /dev/null\n+++ b/src/old.txt\n@@ -0,0 +1 @@\n+historical candidate\n', model: 'synthetic', runtime: 'synthetic' };
} } } });
const actualGit = await import(url('codingGit')) as typeof import('./codingGit.js');
mock.module(url('codingGit'), { namedExports: { ...actualGit, runCodingGit: async (...args: Parameters<typeof actualGit.runCodingGit>) => {
  if ((args[1][0] === 'worktree' && args[1][1] === 'add') || (args[1][0] === 'apply' && !args[1].includes('--check'))) candidateEffects++;
  return actualGit.runCodingGit(...args);
} } });
const coding = await import(url('codingAgent')) as typeof import('./codingAgent.js');
const sessions = await import(url('agentSessions')) as typeof import('./agentSessions.js');
const permissions = await import(url('permissions')) as typeof import('./permissions.js');
const config = await import(url('config')) as typeof import('./config.js');
assert.equal((await config.readConfig()).dataRoot, root);
const exec = promisify(execFile);
const git = async (repo: string, ...args: string[]) => (await exec('/usr/bin/git', ['-C', repo, '-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', ...args])).stdout.trim();
const refusals: Record<string, string> = {};
if (mode === 'refuse') {
  for (const [name, action] of Object.entries({ validate: () => sessions.validateAgentSessions(root), recover: () => sessions.recoverAgentSessions(root), open: () => sessions.openAgentSessions(root) })) {
    await assert.rejects(action(), error => { refusals[name] = String(error); return /Runtime|version|schema|Invalid/i.test(String(error)); });
  }
} else if (mode === 'seed') {
  assert.equal(await sessions.validateAgentSessions(root), null);
  const created = await coding.createTask({ projectId, prompt: 'Synthetic historical candidate before Runtime activation' });
  const deadline = Date.now() + 15_000;
  while ((await coding.listStatus()).activeTaskId) { assert.ok(Date.now() < deadline); await new Promise(r => setTimeout(r, 10)); }
  const task = (await coding.listStatus()).tasks.find(t => t.id === created.id)!;
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  await coding.reviewTask(task.id, 'approve', '', task.binding!.digest);
  assert.equal(providerCalls, 1);
  console.log(JSON.stringify({ task: (await coding.listStatus()).tasks.find(t => t.id === task.id), providerCalls }));
} else {
  assert.equal(await sessions.validateAgentSessions(root), null);
  assert.deepEqual(await sessions.recoverAgentSessions(root), []);
  assert.equal(await (await sessions.openAgentSessions(root)).snapshot(), null);
  const status = await coding.listStatus();
  assert.equal(status.activeTaskId, null); assert.equal(status.tasks.length, 1); assert.equal(status.tasks[0].id, taskId);
  assert.equal(status.tasks[0].status, 'approved');
  assert.equal((await coding.validateCodingStore()).ok, true);
  await coding.prepareForShutdown(); await coding.flushCodingWrites();
  if (mode === 'gates') {
    const task = status.tasks[0], repo = status.projects[0].realPath;
    const storeFile = path.join(root, 'coding/store.json'), peFile = path.join(root, 'permissions/store.json');
    const original = await fs.readFile(storeFile, 'utf8'), originalPe = await fs.readFile(peFile, 'utf8');
    const target = async () => JSON.stringify({ head: await git(repo, 'rev-parse', 'HEAD'), status: await git(repo, 'status', '--porcelain'), tree: await git(repo, 'ls-files', '--stage') });
    const deny = async (name: string, action: () => Promise<unknown>) => {
      const before = await target();
      await assert.rejects(action(), error => { refusals[name] = String(error); return /approval|scope|revoked|identity|candidate|binding|base|changed|approved|review/i.test(String(error)); });
      assert.equal(await target(), before); assert.equal(await fs.stat(path.join(repo, 'src/old.txt')).then(() => true, () => false), false);
      // A refusal may truthfully invalidate approval. Each gate starts from the exact restored approved candidate.
      await fs.writeFile(storeFile, original);
    };
    const alter = async (edit: (s: any) => void) => { const s = JSON.parse(original); edit(s); await fs.writeFile(storeFile, JSON.stringify(s)); };
    await deny('stale displayed digest', () => coding.mergeTask(task.id, '0'.repeat(64)));
    await alter(s => { s.tasks[0].status = 'review_ready'; delete s.tasks[0].review; });
    await deny('human approval required', () => coding.mergeTask(task.id, task.binding!.digest));
    await fs.writeFile(storeFile, original);
    const route = await import(url('routes/coding')) as typeof import('./routes/coding.js');
    let code = 0;
    await route.handle({ req: { method: 'POST' }, res: {}, url: new URL('http://localhost/coding/tasks/merge'), readJson: async () => ({ id: task.id, candidateDigest: task.binding!.digest, confirm: false }), sendJson: (_res: unknown, status: number) => { code = status; } } as unknown as Parameters<typeof route.handle>[0]);
    assert.equal(code, 400); refusals['human confirmation required'] = 'HTTP 400';
    await permissions.revokeProject(task.projectId);
    await deny('current PE revoked', () => coding.mergeTask(task.id, task.binding!.digest));
    await fs.writeFile(peFile, originalPe);
    await permissions.grantProject({ projectId: task.projectId, path: repo, allowedRoots: ['src/base.txt'] });
    await deny('current PE narrowed', () => coding.mergeTask(task.id, task.binding!.digest));
    await fs.writeFile(peFile, originalPe);
    const replacement = await fs.mkdtemp(path.join(path.dirname(repo), 'replacement-repo-'));
    await fs.mkdir(path.join(replacement, 'src')); await fs.writeFile(path.join(replacement, 'src/base.txt'), 'replacement\n');
    await git(replacement, 'init', '-b', 'main'); await git(replacement, 'add', '.'); await git(replacement, 'commit', '-m', 'synthetic replacement repository');
    await alter(s => { s.projects[0].realPath = replacement; s.projects[0].path = replacement; });
    await deny('repository identity changed', () => coding.mergeTask(task.id, task.binding!.digest));
    await alter(s => { s.tasks[0].binding.digest = '0'.repeat(64); });
    await deny('binding digest changed', () => coding.mergeTask(task.id, task.binding!.digest));
    await fs.writeFile(storeFile, original);
    const oldFile = path.join(task.worktreePath!, 'src/old.txt'), oldBytes = await fs.readFile(oldFile);
    await fs.writeFile(oldFile, 'stale modified candidate\n');
    await deny('candidate bytes changed', () => coding.mergeTask(task.id, task.binding!.digest));
    await fs.writeFile(oldFile, oldBytes);
    await git(repo, 'commit', '--allow-empty', '-m', 'synthetic external forward base');
    await deny('base changed', () => coding.mergeTask(task.id, task.binding!.digest));
    await fs.writeFile(storeFile, original); await fs.writeFile(peFile, originalPe);
  }
}
if (mode !== 'seed') {
  assert.equal(providerCalls, 0);
  assert.equal(candidateEffects, 0);
  console.log(JSON.stringify({ mode, providerCalls, candidateEffects, refusals }));
}
