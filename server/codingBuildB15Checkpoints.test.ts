/**
 * B15 ARE: step checkpoints after confirmed CREATE/WRITE/EDIT file effects.
 * Hermetic fake provider + fake commitStepCheckpoint hook; no mlx / network.
 * One optional real write-tree/commit-tree helper case lives at the bottom.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  newBuildProgressWithPlan, parseBuildProgress, runBuildLoop, type BuildProgress,
} from './codingBuild.js';
import type { AIRuntimeMessage, ModelProvider } from './modelProvider.js';
import { commitBuildStepCheckpoint } from './codingAgent.js';

const exec = promisify(execFile);
const allowed = (p: string) => p === 'app' || p.startsWith('app/');

type Step = Record<string, unknown>;
type CommitArgs = {
  step: number;
  action: 'CREATE' | 'WRITE' | 'EDIT';
  path: string;
  parent?: string;
  signal: AbortSignal;
};

async function scenario(actions: Step[], extra: {
  progress?: BuildProgress;
  commitStepCheckpoint?: (args: CommitArgs) => Promise<{ commit: string }>;
  setup?: (root: string) => Promise<void>;
} = {}) {
  const worktree = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'coding-b15-')));
  await fs.mkdir(path.join(worktree, 'app'));
  await fs.writeFile(path.join(worktree, 'app/a.js'), 'const alpha = 1;\n');
  await extra.setup?.(worktree);
  const snapshots: BuildProgress[] = [];
  const calls: AIRuntimeMessage[][] = [];
  const queue = [...actions];
  const provider = {
    id: 'local-mlx',
    status: () => ({ model: 'fixture', runtime: 'fixture', contextWindowTokens: 131072 }),
    countCallerTokens: async (messages: AIRuntimeMessage[]) => ({
      promptTokens: Buffer.byteLength(JSON.stringify(messages)),
      contextWindowTokens: 131072,
    }),
    generateCaller: async (...[messages, selection, signal, hooks]: Parameters<NonNullable<ModelProvider['generateCaller']>>) => {
      calls.push(structuredClone(messages));
      hooks.inspectWire('{}');
      await hooks.beforeDispatch();
      signal?.throwIfAborted();
      const next = queue.shift();
      assert.ok(next, 'Unexpected extra generation');
      return {
        text: JSON.stringify({ kind: 'zeroos.build-action', version: 2, ...next }),
        provider: selection.provider, model: selection.model, runtime: selection.runtime,
        mode: 'coding', callerResponseFormat: 'json-object',
      };
    },
  } as unknown as ModelProvider;
  let error: unknown;
  try {
    await runBuildLoop({
      progress: extra.progress ?? newBuildProgressWithPlan(), worktree, roots: ['app'],
      prompt: 'Checkpoint confirmed file effects.', allowed,
      checkpoint: async () => {}, signal: new AbortController().signal,
      persist: async value => { snapshots.push(structuredClone(value)); },
      provider, unconfirmed: () => {}, modelSeen: async () => {},
      ...(extra.commitStepCheckpoint ? { commitStepCheckpoint: extra.commitStepCheckpoint } : {}),
    });
  } catch (e) { error = e; }
  const allTool: unknown[] = [];
  for (const msgs of calls) {
    for (let i = 2; i < msgs.length; i++) {
      const cur = msgs[i]!, prev = msgs[i - 1];
      if (cur.role === 'user' && prev?.role === 'assistant') {
        try { allTool.push(JSON.parse(cur.content)); } catch { /* ignore */ }
      }
    }
  }
  return {
    worktree, snapshots, calls, error, last: snapshots.at(-1)!, toolResults: allTool,
    cleanup: () => fs.rm(worktree, { recursive: true, force: true }),
  };
}

const FINAL = { action: 'FINAL' as const, summary: 'done' };

test('B15 CREATE/WRITE/EDIT each invoke commit hook once; SHA stamped on step', async () => {
  const commits = [
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1',
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2',
    'ccccccccccccccccccccccccccccccccccccccc3',
  ];
  const seen: CommitArgs[] = [];
  let i = 0;
  const f = await scenario([
    { action: 'CREATE', path: 'app/b.js', text: 'console.log(1);\n' },
    { action: 'WRITE', path: 'app/b.js', text: 'console.log(2);\n' },
    { action: 'EDIT', path: 'app/b.js', search: 'log(2)', replace: 'log(3)' },
    FINAL,
  ], {
    commitStepCheckpoint: async (args) => {
      seen.push({ ...args });
      return { commit: commits[i++]! };
    },
  });
  try {
    assert.equal(f.error, undefined, String(f.error));
    assert.equal(seen.length, 3);
    assert.deepEqual(seen.map(s => s.action), ['CREATE', 'WRITE', 'EDIT']);
    assert.deepEqual(seen.map(s => s.path), ['app/b.js', 'app/b.js', 'app/b.js']);
    // Parent chain: first has no parent; later steps parent on prior stamp.
    assert.equal(seen[0]!.parent, undefined);
    assert.equal(seen[1]!.parent, commits[0]);
    assert.equal(seen[2]!.parent, commits[1]);
    const steps = f.last.steps.filter(s => s.action === 'CREATE' || s.action === 'WRITE' || s.action === 'EDIT');
    assert.equal(steps.length, 3);
    assert.equal(steps[0]!.checkpointCommit, commits[0]);
    assert.equal(steps[1]!.checkpointCommit, commits[1]);
    assert.equal(steps[2]!.checkpointCommit, commits[2]);
    assert.equal(steps[0]!.outcome, 'confirmed');
    // Round-trip through parseBuildProgress (step index of first CREATE may not be 0 if plan-less — with plan it is).
    const stamped = parseBuildProgress(f.last).steps.find(s => s.action === 'CREATE');
    assert.equal(stamped?.checkpointCommit, commits[0]);
  } finally { await f.cleanup(); }
});

test('B15 refused effect does not commit; absent hook no-ops', async () => {
  let calls = 0;
  const f = await scenario([
    { action: 'CREATE', path: 'app/a.js', text: 'nope;\n' }, // exists → refused
    { action: 'WRITE', path: 'app/a.js', text: 'const alpha = 2;\n' },
    FINAL,
  ], {
    commitStepCheckpoint: async () => { calls += 1; return { commit: 'dddddddddddddddddddddddddddddddddddddddd' }; },
  });
  try {
    assert.equal(f.error, undefined, String(f.error));
    const create = f.last.steps.find(s => s.action === 'CREATE')!;
    const write = f.last.steps.find(s => s.action === 'WRITE')!;
    assert.equal(create.outcome, 'refused');
    assert.equal(Object.hasOwn(create, 'checkpointCommit'), false);
    assert.equal(write.outcome, 'confirmed');
    assert.equal(write.checkpointCommit, 'dddddddddddddddddddddddddddddddddddddddd');
    assert.equal(calls, 1);
  } finally { await f.cleanup(); }

  const f2 = await scenario([
    { action: 'WRITE', path: 'app/a.js', text: 'const alpha = 9;\n' },
    FINAL,
  ]);
  try {
    assert.equal(f2.error, undefined, String(f2.error));
    const write = f2.last.steps.find(s => s.action === 'WRITE')!;
    assert.equal(write.outcome, 'confirmed');
    assert.equal(Object.hasOwn(write, 'checkpointCommit'), false);
  } finally { await f2.cleanup(); }
});

test('B15 RUN / SEARCH / LIST / READ / PLAN / FINAL do not commit', async () => {
  let calls = 0;
  const f = await scenario([
    { action: 'LIST', path: 'app' },
    { action: 'READ', path: 'app/a.js' },
    { action: 'WRITE', path: 'app/a.js', text: 'const alpha = 3;\n' },
    FINAL,
  ], {
    commitStepCheckpoint: async () => {
      calls += 1;
      return { commit: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' };
    },
  });
  try {
    assert.equal(f.error, undefined, String(f.error));
    assert.equal(calls, 1); // only WRITE
    for (const s of f.last.steps) {
      if (s.action === 'WRITE') assert.equal(s.checkpointCommit, 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee');
      else assert.equal(Object.hasOwn(s, 'checkpointCommit'), false);
    }
  } finally { await f.cleanup(); }
});

test('B15 hook throw (non-abort) → confirmed without checkpointCommit', async () => {
  const f = await scenario([
    { action: 'WRITE', path: 'app/a.js', text: 'const alpha = 4;\n' },
    FINAL,
  ], {
    commitStepCheckpoint: async () => { throw new Error('git unavailable'); },
  });
  try {
    assert.equal(f.error, undefined, String(f.error));
    const write = f.last.steps.find(s => s.action === 'WRITE')!;
    assert.equal(write.outcome, 'confirmed');
    assert.equal(Object.hasOwn(write, 'checkpointCommit'), false);
    const tool = f.toolResults.find(r => (r as { action?: string }).action === 'WRITE') as
      { result?: { checkpoint?: { code?: string } } } | undefined;
    assert.equal(tool?.result?.checkpoint?.code, 'BUILD_CHECKPOINT_UNAVAILABLE');
  } finally { await f.cleanup(); }
});

test('B15 parseBuildProgress accepts 40-hex checkpointCommit; rejects other shapes', () => {
  const base = newBuildProgressWithPlan();
  const ok = structuredClone(base);
  ok.steps = [{
    n: 1, action: 'WRITE', path: 'app/a.js', outcome: 'confirmed', summary: 'WRITE confirmed.',
    checkpointCommit: 'ffffffffffffffffffffffffffffffffffffffff',
  }];
  assert.equal(parseBuildProgress(ok).steps[0]!.checkpointCommit, 'ffffffffffffffffffffffffffffffffffffffff');

  const bad = structuredClone(ok);
  bad.steps[0]!.checkpointCommit = 'not-a-sha';
  assert.throws(() => parseBuildProgress(bad), /BUILD_CHECKPOINT_COMMIT/);

  const short = structuredClone(ok);
  short.steps[0]!.checkpointCommit = 'abcd';
  assert.throws(() => parseBuildProgress(short), /BUILD_CHECKPOINT_COMMIT/);
});

test('B15 real helper: write-tree/commit-tree side commit; HEAD stays at base', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'coding-b15-git-')));
  try {
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
    };
    const git = async (...args: string[]) => {
      const { stdout } = await exec('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, env });
      return stdout.toString().trim();
    };
    await git('init', '--template=', '-b', 'main');
    await fs.mkdir(path.join(root, 'app'));
    await fs.writeFile(path.join(root, 'app/README.md'), '# App\n');
    await git('-c', 'user.name=ZER0', '-c', 'user.email=zer0@localhost', 'add', 'app/README.md');
    await git('-c', 'user.name=ZER0', '-c', 'user.email=zer0@localhost', 'commit', '-m', 'base');
    const base = await git('rev-parse', 'HEAD');
    assert.match(base, /^[a-f0-9]{40}$/);
    // Dirty worktree like a Build CREATE/WRITE.
    await fs.writeFile(path.join(root, 'app/a.js'), 'const alpha = 1;\n');
    const first = await commitBuildStepCheckpoint({
      worktree: root,
      baseCommit: base,
      taskId: 'task_00000000-0000-0000-0000-000000000015',
      allowed,
      checkpoint: async () => {},
    });
    assert.match(first.commit, /^[a-f0-9]{40}$/);
    assert.equal(await git('rev-parse', 'HEAD'), base);
    assert.equal(first.parent, base);
    // Second effect parents on first checkpoint.
    await fs.writeFile(path.join(root, 'app/a.js'), 'const alpha = 2;\n');
    const second = await commitBuildStepCheckpoint({
      worktree: root,
      baseCommit: base,
      parent: first.commit,
      taskId: 'task_00000000-0000-0000-0000-000000000015',
      allowed,
      checkpoint: async () => {},
    });
    assert.equal(await git('rev-parse', 'HEAD'), base);
    assert.equal(second.parent, first.commit);
    assert.notEqual(second.commit, first.commit);
    const ref = await git('rev-parse', 'refs/zeroos/build-checkpoints/task_00000000-0000-0000-0000-000000000015');
    assert.equal(ref, second.commit);
    // Parent chain
    const p1 = await git('rev-parse', `${second.commit}^`);
    assert.equal(p1, first.commit);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('B15 an identical WRITE after a confirmed write creates no extra checkpoint',async()=>{
  const seen:number[]=[];
  const write={action:'WRITE' as const,path:'app/index.html',text:'<h1>September</h1>\n'};
  const f=await scenario([write,write,write,FINAL],{commitStepCheckpoint:async ({step})=>{
    seen.push(step);return {commit:'d'.repeat(40)};
  }});
  try {
    assert.ifError(f.error);
    assert.deepEqual(seen,[1]);
    assert.ok(f.last.steps.every(s=>s.outcome==='confirmed'));
    assert.ok(f.last.steps.slice(1).every(s=>s.checkpointCommit===undefined));
  } finally { await f.cleanup(); }
});
