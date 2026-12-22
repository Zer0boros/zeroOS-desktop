import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test, { mock } from 'node:test';

const lane = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'b14-search-draft-')));
mock.method(os, 'homedir', () => lane);
const stub = (name: string, namedExports: Record<string, unknown>) =>
  mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
const config = await import('./config.js');
const data = path.join(lane, 'data');
await fs.mkdir(data, { recursive: true });
stub('config', { ...config, readConfig: async () => ({ dataRoot: data }) });
stub('supervisor', {
  canAcceptAIRequests: () => true,
  beginAIRequest: () => true,
  endAIRequest: () => {},
  status: () => ({ lifecycle: 'ready' }),
});

const coding = await import('./codingAgent.js');
const permissions = await import('./permissions.js');
const {
  searchCapability, draftStatusCapability, draftDiffCapability,
  modelSearchDefinition, modelDraftStatusDefinition, modelDraftDiffDefinition,
} = await import('./agentBroker.js');
const {
  parseSearchGrant, parseDraftStatusGrant, parseDraftDiffGrant,
} = await import('./agentSessionContracts.js');
const exec = promisify(execFile);

async function git(repo: string, args: string[]) {
  await exec('/usr/bin/git', ['-C', repo, '-c', 'user.name=synthetic', '-c', 'user.email=synthetic@invalid', ...args]);
}

async function projectFixture(extraFiles: Record<string, string> = {}) {
  const repo = await fs.mkdtemp(path.join(lane, 'repo-'));
  await fs.mkdir(path.join(repo, 'src'));
  await fs.mkdir(path.join(repo, 'other'));
  await fs.writeFile(path.join(repo, 'src/a.ts'), "export const alpha = 'search-hit-token';\nexport const keep = 1;\n");
  await fs.writeFile(path.join(repo, 'src/b.ts'), 'export const beta = 2;\n');
  await fs.writeFile(path.join(repo, 'other/secret.ts'), "export const secret = 'search-hit-token';\n");
  for (const [rel, body] of Object.entries(extraFiles)) {
    await fs.mkdir(path.dirname(path.join(repo, rel)), { recursive: true });
    await fs.writeFile(path.join(repo, rel), body);
  }
  await git(repo, ['init', '-b', 'main']);
  await git(repo, ['add', '--', '.']);
  await git(repo, ['commit', '-m', 'fixture']);
  const project = await coding.registerProject({ path: repo, allowedRoots: ['src'] });
  await permissions.grantProject({ projectId: project.id, path: repo, allowedRoots: ['src'] });
  return { repo, project };
}

test('searchCapability is closed read-only offline and model definition strips execute', () => {
  assert.equal(searchCapability.network, 'none');
  assert.equal(searchCapability.effect, 'read-only');
  assert.equal(searchCapability.capability, 'coding.project.search');
  assert.equal(searchCapability.operation, 'search');
  assert.throws(() => Object.assign(searchCapability as object, { effect: 'write' }));
  assert.equal(JSON.stringify(modelSearchDefinition()).includes('execute'), false);
  assert.equal(draftStatusCapability.network, 'none');
  assert.equal(draftDiffCapability.effect, 'read-only');
  assert.equal(JSON.stringify(modelDraftStatusDefinition()).includes('execute'), false);
  assert.equal(JSON.stringify(modelDraftDiffDefinition()).includes('execute'), false);
});

test('SEARCH hits inside approved roots and refuses outside / empty / abort', async () => {
  const { project } = await projectFixture();
  const hit = await coding.searchProjectText({ projectId: project.id, query: 'search-hit-token' });
  assert.equal(hit.projectId, project.id);
  assert.ok(hit.hits.some((h) => h.path === 'src/a.ts' && h.line === 1 && h.snippet.includes('search-hit-token')));
  assert.equal(hit.hits.some((h) => h.path.startsWith('other/')), false);

  await assert.rejects(coding.searchProjectText({ projectId: project.id, query: '' }), /empty or invalid/);
  await assert.rejects(coding.searchProjectText({ projectId: project.id, query: 'x', directory: 'other' }), /outside/);
  await assert.rejects(coding.searchProjectText({ projectId: project.id, query: 'x', directory: 'src/../other' }), /allowed relative|outside|blocked/);

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(coding.searchProjectText({ projectId: project.id, query: 'search-hit-token', signal: ac.signal }), /abort/i);
});

test('SEARCH respects hit and file caps with truncated flag', async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 60; i++) files[`src/cap-${i}.ts`] = `export const v = 'cap-token-${i}';\n`;
  const { project } = await projectFixture(files);
  const many = await coding.searchProjectText({ projectId: project.id, query: 'cap-token-' });
  assert.ok(many.hits.length <= coding.SEARCH_LIMITS.maxHits);
  assert.equal(many.truncated || many.hits.length === coding.SEARCH_LIMITS.maxHits, true);
});

async function seedDraftTask(project: { id: string; realPath: string }, repo: string, mutate: (worktree: string) => Promise<void>) {
  const baseCommit = (await exec('/usr/bin/git', ['-C', repo, 'rev-parse', 'HEAD'])).stdout.toString().trim();
  const taskId = `task_${randomUUID()}`;
  const worktreePath = path.join(lane, '.zeroos', 'coding-worktrees', taskId);
  await fs.mkdir(path.dirname(worktreePath), { recursive: true, mode: 0o700 });
  await git(repo, ['worktree', 'add', '--detach', worktreePath, baseCommit]);
  await mutate(worktreePath);

  const storePath = path.join(data, 'coding', 'store.json');
  const store = coding.parseCodingStore(JSON.parse(await fs.readFile(storePath, 'utf8')));
  const task = {
    id: taskId,
    projectId: project.id,
    prompt: 'draft fixture',
    targetPaths: [] as string[],
    status: 'failed' as const,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    baseCommit,
    worktreePath,
    evidence: [] as { label: string; ok: boolean; detail: string }[],
  };
  const next = { ...store, tasks: [...store.tasks, task], savedAt: Date.now() };
  await fs.writeFile(storePath, `${JSON.stringify(coding.encodeCodingStore(next), null, 2)}\n`);
  return { taskId, worktreePath, baseCommit };
}

test('draft status + diff happy path; missing worktree and wrong project refuse', async () => {
  const { repo, project } = await projectFixture();
  const { taskId, worktreePath } = await seedDraftTask(project, repo, async (wt) => {
    await fs.writeFile(path.join(wt, 'src/a.ts'), "export const alpha = 'draft-changed';\nexport const keep = 1;\n");
    await fs.writeFile(path.join(wt, 'src/new.ts'), 'export const neu = true;\n');
  });

  const status = await coding.readDraftStatus({ projectId: project.id, taskId });
  assert.equal(status.projectId, project.id);
  assert.equal(status.taskId, taskId);
  assert.ok(status.entries.some((e) => e.path === 'src/a.ts'));
  assert.ok(status.entries.some((e) => e.path === 'src/new.ts' && e.kind === 'untracked'));
  assert.equal(status.entries.some((e) => e.path.startsWith('other/')), false);

  const diff = await coding.readDraftDiff({ projectId: project.id, taskId });
  assert.ok(diff.diff.includes('diff --git'));
  assert.ok(diff.diff.includes('draft-changed') || diff.diff.includes('src/a.ts'));
  assert.ok(diff.diff.includes('src/new.ts') || diff.diff.includes('neu'));

  await assert.rejects(
    coding.readDraftStatus({ projectId: project.id, taskId: `task_${randomUUID()}` }),
    /unavailable|invalid/,
  );
  const other = await projectFixture();
  await assert.rejects(coding.readDraftStatus({ projectId: other.project.id, taskId }), /belong|unavailable/);

  await fs.rm(worktreePath, { recursive: true, force: true });
  await assert.rejects(coding.readDraftStatus({ projectId: project.id, taskId }), /missing|identity|unavailable/);
  await assert.rejects(coding.readDraftDiff({ projectId: project.id, taskId }), /missing|identity|unavailable/);
});

test('draft grant parsers are closed and refuse malformed envelopes', () => {
  const taskId = `task_${randomUUID()}`;
  const projectId = `proj_${randomUUID()}`;
  const worktreePath = path.join(lane, '.zeroos', 'coding-worktrees', taskId);
  const base = {
    version: 1 as const,
    projectId,
    taskId,
    baseCommit: 'a'.repeat(40),
    worktreePath,
    roots: ['src'],
    approvalScope: 'b'.repeat(64),
    grantedAt: 1,
    policyRef: 'coding.task.create' as const,
  };
  assert.equal(parseDraftStatusGrant({ ...base, capability: 'coding.draft.status', operation: 'status' }).operation, 'status');
  assert.equal(parseDraftDiffGrant({ ...base, capability: 'coding.draft.diff', operation: 'diff' }).capability, 'coding.draft.diff');
  assert.throws(() => parseDraftStatusGrant({ ...base, capability: 'coding.draft.status', operation: 'status', extra: true }));
  assert.throws(() => parseSearchGrant({
    capability: 'coding.project.search', version: 1, operation: 'search', projectId, roots: ['src'],
    approvalScope: 'b'.repeat(64), grantedAt: 1, policyRef: 'coding.task.create', network: 'fetch',
  }));
  assert.doesNotThrow(() => parseSearchGrant({
    capability: 'coding.project.search', version: 1, operation: 'search', projectId, roots: ['src'],
    approvalScope: 'b'.repeat(64), grantedAt: 1, policyRef: 'coding.task.create',
  }));
});


test('HIGH-1 SEARCH skips secret-like and dotfile paths under approved roots', async () => {
  const { project } = await projectFixture({
    'src/secrets.ts': "export const leak = 'policy-fence-token';\n",
    'src/.hidden.ts': "export const leak = 'policy-fence-token';\n",
    'src/ok.ts': "export const ok = 'policy-fence-token';\n",
  });
  // Also keep the default src/a.ts token distinct; query the shared fence token.
  const hit = await coding.searchProjectText({ projectId: project.id, query: 'policy-fence-token' });
  assert.ok(hit.hits.some((h) => h.path === 'src/ok.ts'));
  assert.equal(hit.hits.some((h) => h.path === 'src/secrets.ts'), false);
  assert.equal(hit.hits.some((h) => h.path === 'src/.hidden.ts'), false);
  assert.deepEqual([...new Set(hit.hits.map((h) => h.path))].sort(), ['src/ok.ts']);
});

test('HIGH-1 draft status omits secret-like changes; draft diff refuses them', async () => {
  const { repo, project } = await projectFixture({
    'src/secrets.ts': "export const leak = 'base';\n",
    'src/.hidden.ts': "export const leak = 'base';\n",
  });

  const statusSeed = await seedDraftTask(project, repo, async (wt) => {
    await fs.writeFile(path.join(wt, 'src/a.ts'), "export const alpha = 'status-ok';\nexport const keep = 1;\n");
    await fs.writeFile(path.join(wt, 'src/secrets.ts'), "export const leak = 'status-secret';\n");
  });
  const status = await coding.readDraftStatus({ projectId: project.id, taskId: statusSeed.taskId });
  assert.ok(status.entries.some((e) => e.path === 'src/a.ts'));
  assert.equal(status.entries.some((e) => e.path === 'src/secrets.ts'), false);
  assert.equal(status.entries.some((e) => e.path === 'src/.hidden.ts'), false);

  const diffSecret = await seedDraftTask(project, repo, async (wt) => {
    await fs.writeFile(path.join(wt, 'src/secrets.ts'), "export const leak = 'diff-secret';\n");
  });
  await assert.rejects(
    coding.readDraftDiff({ projectId: project.id, taskId: diffSecret.taskId }),
    /outside approved roots or content policy|content policy/,
  );

  const diffHidden = await seedDraftTask(project, repo, async (wt) => {
    await fs.writeFile(path.join(wt, 'src/.hidden.ts'), "export const leak = 'diff-hidden';\n");
  });
  await assert.rejects(
    coding.readDraftDiff({ projectId: project.id, taskId: diffHidden.taskId }),
    /outside approved roots or content policy|content policy/,
  );

  // Non-secret happy path still returns a review.
  const diffOk = await seedDraftTask(project, repo, async (wt) => {
    await fs.writeFile(path.join(wt, 'src/a.ts'), "export const alpha = 'diff-ok';\nexport const keep = 1;\n");
  });
  const ok = await coding.readDraftDiff({ projectId: project.id, taskId: diffOk.taskId });
  assert.ok(ok.diff.includes('diff-ok'));
  assert.equal(ok.diff.includes('diff-secret'), false);
});
