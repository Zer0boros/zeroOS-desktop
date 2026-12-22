/**
 * B14 ARE: SEARCH + DRAFT_STATUS + DRAFT_DIFF in the Build action union / journal.
 * Hermetic fake provider + fake Input hooks; no real coding store / mlx / network.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BUILD_RESPONSE_SCHEMA, BUILD_SEARCH_QUERY_MAX, buildTurnResponseSchema,
  decodeBuildAction, decodeBuildTurn, newBuildProgressBare, runBuildLoop,
  type BuildProgress,
} from './codingBuild.js';
import type { AIRuntimeMessage, ModelProvider } from './modelProvider.js';

const allowed = (p: string) => p === 'app' || p.startsWith('app/');

type Step = Record<string, unknown>;

async function scenario(actions: Step[], extra: {
  progress?: BuildProgress;
  searchProject?: (args: { query: string; directory?: string; signal: AbortSignal }) => Promise<unknown>;
  readDraftStatus?: (args: { signal: AbortSignal }) => Promise<unknown>;
  readDraftDiff?: (args: { signal: AbortSignal }) => Promise<unknown>;
  captureSchemas?: unknown[];
} = {}) {
  const worktree = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'coding-b14-')));
  await fs.mkdir(path.join(worktree, 'app'));
  await fs.writeFile(path.join(worktree, 'app/a.js'), 'const alpha = 1;\n');
  const snapshots: BuildProgress[] = [];
  const calls: AIRuntimeMessage[][] = [];
  const toolResults: unknown[] = [];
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
      if (extra.captureSchemas) extra.captureSchemas.push(hooks.responseSchema);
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
      progress: extra.progress ?? newBuildProgressBare(), worktree, roots: ['app'],
      prompt: 'Search and inspect the draft.', allowed,
      checkpoint: async () => {}, signal: new AbortController().signal,
      persist: async value => { snapshots.push(structuredClone(value)); },
      provider, unconfirmed: () => {}, modelSeen: async () => {},
      ...(extra.searchProject ? { searchProject: extra.searchProject } : {}),
      ...(extra.readDraftStatus ? { readDraftStatus: extra.readDraftStatus } : {}),
      ...(extra.readDraftDiff ? { readDraftDiff: extra.readDraftDiff } : {}),
    });
  } catch (e) { error = e; }
  // Collect last user tool-result bodies after assistant turns (skip system/task).
  for (let i = 2; i < (calls.at(-1)?.length ?? 0); i++) {
    const m = calls.at(-1)![i]!;
    if (m.role === 'user' && !m.content.includes('"task"')) {
      try { toolResults.push(JSON.parse(m.content)); } catch { /* steer etc */ }
    }
  }
  // Prefer scanning all calls' trailing user messages for tool results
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

const PLAN = {
  action: 'PLAN' as const,
  items: [
    { text: 'Search sources' },
    { text: 'Apply the change' },
    { text: 'Confirm with FINAL' },
  ],
};
const FINAL = { action: 'FINAL' as const, summary: 'done' };

test('B14 SEARCH query max mirrors BE (200)', () => {
  assert.equal(BUILD_SEARCH_QUERY_MAX, 200);
});

test('B14 decode: SEARCH / DRAFT_* single actions; empty directory omitted', () => {
  const search = decodeBuildAction(JSON.stringify({
    kind: 'zeroos.build-action', version: 1, action: 'SEARCH', query: 'alpha',
  }));
  assert.equal(search.action, 'SEARCH');
  if (search.action === 'SEARCH') {
    assert.equal(search.query, 'alpha');
    assert.equal(Object.hasOwn(search, 'directory'), false);
  }

  const withDir = decodeBuildAction(JSON.stringify({
    kind: 'zeroos.build-action', version: 2, action: 'SEARCH', query: 'alpha', directory: 'app',
  }));
  assert.equal(withDir.action, 'SEARCH');
  if (withDir.action === 'SEARCH') assert.equal(withDir.directory, 'app');

  const emptyDir = decodeBuildAction(JSON.stringify({
    kind: 'zeroos.build-action', version: 1, action: 'SEARCH', query: 'alpha', directory: '',
  }));
  assert.equal(emptyDir.action, 'SEARCH');
  if (emptyDir.action === 'SEARCH') assert.equal(Object.hasOwn(emptyDir, 'directory'), false);

  assert.equal(decodeBuildAction(JSON.stringify({
    kind: 'zeroos.build-action', version: 1, action: 'DRAFT_STATUS',
  })).action, 'DRAFT_STATUS');
  assert.equal(decodeBuildAction(JSON.stringify({
    kind: 'zeroos.build-action', version: 1, action: 'DRAFT_DIFF',
  })).action, 'DRAFT_DIFF');

  assert.throws(() => decodeBuildAction(JSON.stringify({
    kind: 'zeroos.build-action', version: 1, action: 'SEARCH', query: '',
  })), /BUILD_TEXT_INVALID|BUILD_SEARCH_QUERY/);
  assert.throws(() => decodeBuildAction(JSON.stringify({
    kind: 'zeroos.build-action', version: 1, action: 'SEARCH', query: 'x'.repeat(BUILD_SEARCH_QUERY_MAX + 1),
  })), /BUILD_SEARCH_QUERY|BUILD_TEXT_INVALID/);
});

test('B14 SEARCH refused inside B9 actions batch', () => {
  assert.throws(() => decodeBuildTurn(JSON.stringify({
    kind: 'zeroos.build-action', version: 1,
    actions: [{ action: 'SEARCH', query: 'alpha' }],
  })), /BUILD_BATCH/);
  assert.throws(() => decodeBuildTurn(JSON.stringify({
    kind: 'zeroos.build-action', version: 1,
    actions: [{ action: 'LIST', path: 'app' }, { action: 'DRAFT_STATUS' }],
  })), /BUILD_BATCH/);
});

test('B14 schema: SEARCH/DRAFT_* present; pre-PLAN allows them; not in CHANGE path', () => {
  const actions = BUILD_RESPONSE_SCHEMA.anyOf
    .filter(b => !Object.hasOwn(b.properties, 'actions'))
    .map(b => (b.properties.action as { const: string }).const);
  assert.ok(actions.includes('SEARCH'));
  assert.ok(actions.includes('DRAFT_STATUS'));
  assert.ok(actions.includes('DRAFT_DIFF'));

  const pre = buildTurnResponseSchema(undefined);
  const preKinds = [...new Set(pre.anyOf
    .filter(b => !Object.hasOwn(b.properties, 'actions'))
    .map(b => (b.properties.action as { const: string }).const))].sort();
  assert.deepEqual(preKinds, ['DRAFT_DIFF', 'DRAFT_STATUS', 'LIST', 'PLAN', 'READ', 'SEARCH']);
  assert.equal(pre.anyOf.some(b => (b.properties.action as { const?: string } | undefined)?.const === 'WRITE'), false);
});

test('B14 SEARCH confirmed → one journal step; hook called; result in tool-result', async () => {
  const seen: { query: string; directory?: string }[] = [];
  const hits = { hits: [{ path: 'app/a.js', line: 1, snippet: 'const alpha = 1;' }], truncated: false };
  const f = await scenario([
    { action: 'SEARCH', query: 'alpha' },
    { action: 'READ', path: 'app/a.js' },
    PLAN,
    FINAL,
  ], {
    searchProject: async ({ query, directory }) => {
      seen.push({ query, ...(directory !== undefined ? { directory } : {}) });
      return hits;
    },
  });
  try {
    assert.equal(f.error, undefined, String(f.error));
    assert.equal(f.last.steps[0]!.action, 'SEARCH');
    assert.equal(f.last.steps[0]!.outcome, 'confirmed');
    assert.equal(f.last.steps[0]!.summary, 'SEARCH confirmed.');
    assert.deepEqual(seen, [{ query: 'alpha' }]);
    const searchResult = f.toolResults.find(r => {
      const o = r as { action?: string; outcome?: string; result?: { hits?: unknown } };
      return o && o.action === 'SEARCH' && o.outcome === 'confirmed';
    }) as { result: unknown } | undefined;
    assert.ok(searchResult);
    assert.deepEqual(searchResult.result, hits);
  } finally { await f.cleanup(); }
});

test('B14 SEARCH without hook → BUILD_SEARCH_UNAVAILABLE; no effect', async () => {
  const f = await scenario([
    { action: 'SEARCH', query: 'alpha' },
    { action: 'READ', path: 'app/a.js' },
    PLAN,
    FINAL,
  ]);
  try {
    assert.equal(f.error, undefined, String(f.error));
    assert.equal(f.last.steps[0]!.action, 'SEARCH');
    assert.equal(f.last.steps[0]!.outcome, 'refused');
    assert.match(f.last.steps[0]!.summary, /BUILD_SEARCH_UNAVAILABLE/);
    assert.equal(f.last.steps[1]!.action, 'READ');
    assert.equal(f.last.steps[1]!.outcome, 'confirmed');
  } finally { await f.cleanup(); }
});

test('B14 SEARCH allowed pre-PLAN (no plan required)', async () => {
  const schemas: unknown[] = [];
  const f = await scenario([
    { action: 'SEARCH', query: 'alpha' },
    { action: 'READ', path: 'app/a.js' },
    PLAN,
    FINAL,
  ], {
    captureSchemas: schemas,
    searchProject: async () => ({ hits: [], truncated: false }),
  });
  try {
    assert.equal(f.error, undefined, String(f.error));
    assert.equal(f.last.steps[0]!.outcome, 'confirmed');
    const pre = buildTurnResponseSchema(undefined);
    assert.deepEqual(schemas[0], pre);
  } finally { await f.cleanup(); }
});

test('B14 SEARCH directory forwarded when present', async () => {
  const seen: unknown[] = [];
  const f = await scenario([
    { action: 'SEARCH', query: 'alpha', directory: 'app' },
    { action: 'READ', path: 'app/a.js' },
    PLAN,
    FINAL,
  ], {
    searchProject: async (args) => { seen.push(args); return { hits: [], truncated: false }; },
  });
  try {
    assert.equal(f.error, undefined, String(f.error));
    assert.equal(f.last.steps[0]!.outcome, 'confirmed');
    assert.equal((seen[0] as { directory?: string }).directory, 'app');
    assert.equal((seen[0] as { query: string }).query, 'alpha');
  } finally { await f.cleanup(); }
});

test('B14 DRAFT_STATUS / DRAFT_DIFF confirmed via hooks; unavailable without', async () => {
  const status = { entries: [{ path: 'app/a.js', code: ' M', kind: 'modified' }], truncated: false };
  const diff = { diff: 'diff --git a/app/a.js\n', truncated: false };
  const f = await scenario([
    { action: 'DRAFT_STATUS' },
    { action: 'DRAFT_DIFF' },
    { action: 'READ', path: 'app/a.js' },
    PLAN,
    FINAL,
  ], {
    readDraftStatus: async () => status,
    readDraftDiff: async () => diff,
  });
  try {
    assert.equal(f.error, undefined, String(f.error));
    assert.equal(f.last.steps[0]!.action, 'DRAFT_STATUS');
    assert.equal(f.last.steps[0]!.outcome, 'confirmed');
    assert.equal(f.last.steps[1]!.action, 'DRAFT_DIFF');
    assert.equal(f.last.steps[1]!.outcome, 'confirmed');
    const statusMsg = f.toolResults.find(r => (r as { action?: string }).action === 'DRAFT_STATUS') as
      { outcome: string; result: unknown } | undefined;
    const diffMsg = f.toolResults.find(r => (r as { action?: string }).action === 'DRAFT_DIFF') as
      { outcome: string; result: unknown } | undefined;
    assert.equal(statusMsg?.outcome, 'confirmed');
    assert.deepEqual(statusMsg?.result, status);
    assert.equal(diffMsg?.outcome, 'confirmed');
    assert.deepEqual(diffMsg?.result, diff);
  } finally { await f.cleanup(); }

  const missing = await scenario([
    { action: 'DRAFT_STATUS' },
    { action: 'DRAFT_DIFF' },
    { action: 'READ', path: 'app/a.js' },
    PLAN,
    FINAL,
  ]);
  try {
    assert.equal(missing.error, undefined, String(missing.error));
    assert.match(missing.last.steps[0]!.summary, /BUILD_DRAFT_STATUS_UNAVAILABLE/);
    assert.match(missing.last.steps[1]!.summary, /BUILD_DRAFT_DIFF_UNAVAILABLE/);
    assert.equal(missing.last.steps[0]!.outcome, 'refused');
    assert.equal(missing.last.steps[1]!.outcome, 'refused');
    assert.equal(missing.last.steps[2]!.outcome, 'confirmed');
  } finally { await missing.cleanup(); }
});

test('B14 hook throw → refused closed code; loop continues', async () => {
  const f = await scenario([
    { action: 'SEARCH', query: 'alpha' },
    { action: 'DRAFT_STATUS' },
    { action: 'READ', path: 'app/a.js' },
    PLAN,
    FINAL,
  ], {
    searchProject: async () => { throw new Error('Search directory is outside the approved Coding roots.'); },
    readDraftStatus: async () => { throw new Error('Draft task is unavailable.'); },
  });
  try {
    assert.equal(f.error, undefined, String(f.error));
    assert.equal(f.last.steps[0]!.outcome, 'refused');
    assert.match(f.last.steps[0]!.summary, /BUILD_SEARCH_REFUSED/);
    assert.equal(f.last.steps[1]!.outcome, 'refused');
    assert.match(f.last.steps[1]!.summary, /BUILD_DRAFT_STATUS_REFUSED/);
    assert.equal(f.last.steps[2]!.action, 'READ');
    assert.equal(f.last.steps[2]!.outcome, 'confirmed');
    assert.equal(f.last.steps.at(-1)!.action, 'FINAL');
    assert.equal(f.last.steps.at(-1)!.outcome, 'confirmed');
  } finally { await f.cleanup(); }
});
