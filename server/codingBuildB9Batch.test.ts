/**
 * B9 (L10) batched LIST/READ: several reads per model turn, one journal outcome each,
 * mutating actions still single-per-turn. Hermetic; no mlx/network.
 * Includes CR R2/R3 coverage for HIGH-1 journal cap, HIGH-2 batch compaction (incl. second compact after omit), MED-1 mid-batch feedback.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BUILD_BATCH_READ_MAX, BUILD_LIMITS, BUILD_RESPONSE_SCHEMA, buildTurnResponseSchema,
  decodeBuildAction, decodeBuildTurn, newBuildProgressBare,
  runBuildLoop, type BuildProgress,
} from './codingBuild.js';
import type { AIRuntimeMessage, ModelProvider } from './modelProvider.js';

const allowed = (p: string) => p === 'app' || p.startsWith('app/');

type Step = Record<string, unknown>;

async function scenario(actions: Step[], extra: {
  progress?: BuildProgress;
  captureSchemas?: unknown[];
  budget?: { steps: number; wallMs: number };
  capacity?: number;
  setup?: (worktree: string) => Promise<void>;
  tokenSnaps?: AIRuntimeMessage[][];
  readWorktree?: Parameters<typeof runBuildLoop>[0]['readWorktree'];
} = {}) {
  const worktree = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'coding-b9-')));
  await fs.mkdir(path.join(worktree, 'app'));
  await fs.writeFile(path.join(worktree, 'app/a.js'), 'const a = 1;\n');
  await fs.writeFile(path.join(worktree, 'app/b.js'), 'const b = 2;\n');
  await extra.setup?.(worktree);
  const snapshots: BuildProgress[] = [];
  const calls: AIRuntimeMessage[][] = [];
  const reports: { stopReason: string; reason: string; steps: number }[] = [];
  const queue = [...actions];
  const provider = {
    id: 'local-mlx',
    status: () => ({ model: 'fixture', runtime: 'fixture', contextWindowTokens: extra.capacity ?? 131072 }),
    countCallerTokens: async (messages: AIRuntimeMessage[]) => {
      extra.tokenSnaps?.push(structuredClone(messages));
      return {
        promptTokens: Buffer.byteLength(JSON.stringify(messages)),
        contextWindowTokens: extra.capacity ?? 131072,
      };
    },
    generateCaller: async (...[messages, selection, signal, hooks]: Parameters<NonNullable<ModelProvider['generateCaller']>>) => {
      if (extra.capacity !== undefined) {
        assert.ok(
          Buffer.byteLength(JSON.stringify(messages)) + selection.maxTokens <= extra.capacity,
          'actual provider context fits',
        );
      }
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
      prompt: 'Inspect the app sources.', allowed,
      checkpoint: async () => {}, signal: new AbortController().signal,
      persist: async value => { snapshots.push(structuredClone(value)); },
      provider, unconfirmed: () => {}, modelSeen: async () => {},
      readWorktree: extra.readWorktree,
    }, {
      ...(extra.budget ? { budget: extra.budget } : {}),
      onReport: report => { reports.push({ stopReason: report.stopReason, reason: report.reason, steps: report.steps }); },
    });
  } catch (e) { error = e; }
  return {
    worktree, snapshots, calls, error, last: snapshots.at(-1)!, reports,
    cleanup: () => fs.rm(worktree, { recursive: true, force: true }),
  };
}

const PLAN = {
  action: 'PLAN' as const,
  items: [
    { text: 'List and read sources' },
    { text: 'Apply the change' },
    { text: 'Confirm with FINAL' },
  ],
};
const FINAL = { action: 'FINAL' as const, summary: 'done' };

test('C4 wraps single reads and each batched read through the same broker seam', async () => {
  const reads: string[] = [];
  const result = await scenario([
    { action: 'LIST', path: 'app' },
    { actions: [{ action: 'READ', path: 'app/a.js', startLine: 1, endLine: 1 }, { action: 'LIST', path: 'app' }] },
    PLAN,
    FINAL,
  ], { readWorktree: async (action, signal, execute) => {
    assert.equal(signal.aborted, false);
    reads.push(action);
    return execute();
  } });
  try {
    assert.equal(result.error, undefined);
    assert.deepEqual(reads, ['LIST', 'READ', 'LIST']);
    assert.match(String(result.calls[2]?.at(-1)?.content), /const a = 1;/);
    assert.deepEqual(result.last.steps.slice(0, 3).map(step => step.outcome), ['confirmed', 'confirmed', 'confirmed']);
  } finally { await result.cleanup(); }
});

test('B9 cap constant is 16 and schema maxItems matches', () => {
  assert.equal(BUILD_BATCH_READ_MAX, 16);
  const batches = BUILD_RESPONSE_SCHEMA.anyOf.filter(b => Object.hasOwn(b.properties, 'actions'));
  assert.equal(batches.length, 2);
  for (const b of batches) assert.equal(b.properties.actions.maxItems, BUILD_BATCH_READ_MAX);
});

test('B9 decode: multi LIST/READ batch; single LIST/READ v1/v2 still work', () => {
  const batch = {
    kind: 'zeroos.build-action', version: 2, note: 'Looking around',
    actions: [
      { action: 'LIST', path: 'app' },
      { action: 'READ', path: 'app/a.js' },
      { action: 'READ', path: 'app/b.js', startLine: 1, endLine: 1 },
    ],
  };
  const decoded = decodeBuildTurn(JSON.stringify(batch));
  assert.ok('actions' in decoded);
  assert.equal(decoded.actions.length, 3);
  assert.equal(decoded.note, 'Looking around');
  assert.equal(decoded.actions[0]!.action, 'LIST');
  assert.equal(decoded.actions[2]!.action, 'READ');
  if (decoded.actions[2]!.action === 'READ') {
    assert.equal(decoded.actions[2]!.startLine, 1);
    assert.equal(decoded.actions[2]!.endLine, 1);
  }

  const singleV1 = decodeBuildTurn(JSON.stringify({
    kind: 'zeroos.build-action', version: 1, action: 'LIST', path: 'app',
  }));
  assert.equal(!('actions' in singleV1) && singleV1.action === 'LIST', true);
  assert.deepEqual(decodeBuildAction(JSON.stringify({
    kind: 'zeroos.build-action', version: 1, action: 'LIST', path: 'app',
  })), singleV1);

  const singleV2 = decodeBuildTurn(JSON.stringify({
    kind: 'zeroos.build-action', version: 2, note: 'Hi', action: 'READ', path: 'app/a.js',
  }));
  assert.equal(!('actions' in singleV2) && singleV2.action === 'READ', true);
  if (!('actions' in singleV2)) assert.equal(singleV2.note, 'Hi');
});

test('B9 decode refuses empty/over-cap batch, mutator-in-batch, and action+actions mix', () => {
  assert.throws(() => decodeBuildTurn(JSON.stringify({
    kind: 'zeroos.build-action', version: 1, actions: [],
  })), /BUILD_BATCH|CALLER_INVALID/);
  assert.throws(() => decodeBuildTurn(JSON.stringify({
    kind: 'zeroos.build-action', version: 1,
    actions: Array.from({ length: BUILD_BATCH_READ_MAX + 1 }, () => ({ action: 'LIST', path: 'app' })),
  })), /BUILD_BATCH|CALLER_INVALID/);
  assert.throws(() => decodeBuildTurn(JSON.stringify({
    kind: 'zeroos.build-action', version: 1,
    actions: [{ action: 'WRITE', path: 'app/x.js', text: 'x' }],
  })), /BUILD_BATCH|CALLER_INVALID|BUILD_ACTION/);
  assert.throws(() => decodeBuildTurn(JSON.stringify({
    kind: 'zeroos.build-action', version: 1, action: 'LIST', path: 'app',
    actions: [{ action: 'LIST', path: 'app' }],
  })), /BUILD_BATCH|CALLER_INVALID|KEYS/);
});

test('B9 grammar gate: pre-plan offers LIST/READ/PLAN + batches; revision cap keeps batches', () => {
  const none = buildTurnResponseSchema(undefined);
  const kinds = none.anyOf.map(b => Object.hasOwn(b.properties, 'actions')
    ? `batch:${b.properties.version.const}`
    : String(b.properties.action.const));
  assert.ok(kinds.includes('LIST') && kinds.includes('READ') && kinds.includes('PLAN'));
  assert.ok(kinds.includes('batch:1') && kinds.includes('batch:2'));
  assert.equal(kinds.includes('WRITE'), false);

  const capped = buildTurnResponseSchema({
    items: PLAN.items, revisions: 2,
  });
  const cappedKinds = capped.anyOf.map(b => Object.hasOwn(b.properties, 'actions')
    ? `batch:${b.properties.version.const}`
    : String(b.properties.action.const));
  assert.equal(cappedKinds.includes('PLAN'), false);
  assert.ok(cappedKinds.includes('batch:1') && cappedKinds.includes('batch:2'));
  assert.ok(cappedKinds.includes('WRITE'));
});

test('B9 loop: multi LIST/READ one turn → N journal steps with individual outcomes', async () => {
  const f = await scenario([
    {
      note: 'Scanning',
      actions: [
        { action: 'LIST', path: 'app' },
        { action: 'READ', path: 'app/a.js' },
        { action: 'READ', path: 'app/b.js' },
      ],
    },
    PLAN,
    FINAL,
  ]);
  try {
    assert.equal(f.error, undefined, String(f.error));
    const steps = f.last.steps;
    assert.equal(steps[0]!.action, 'LIST');
    assert.equal(steps[0]!.outcome, 'confirmed');
    assert.equal(steps[0]!.modelNote, 'Scanning');
    assert.equal(steps[1]!.action, 'READ');
    assert.equal(steps[1]!.path, 'app/a.js');
    assert.equal(steps[1]!.outcome, 'confirmed');
    assert.equal(steps[1]!.modelNote, undefined);
    assert.equal(steps[2]!.action, 'READ');
    assert.equal(steps[2]!.path, 'app/b.js');
    assert.equal(steps[2]!.outcome, 'confirmed');
    // One model turn produced three journal steps; next turn is PLAN.
    assert.equal(steps[3]!.action, 'PLAN');
    // Combined batch tool-result on the user side after the first generateCaller.
    const batchFeedback = f.calls[1]?.at(-1)?.content;
    assert.ok(typeof batchFeedback === 'string');
    const parsed = JSON.parse(batchFeedback!);
    assert.equal(parsed.batch, true);
    assert.equal(parsed.outcomes.length, 3);
    assert.deepEqual(parsed.outcomes.map((o: { action: string; outcome: string }) => [o.action, o.outcome]),
      [['LIST', 'confirmed'], ['READ', 'confirmed'], ['READ', 'confirmed']]);
  } finally { await f.cleanup(); }
});

test('B9 loop: mutating stays single-per-turn (CREATE alone after plan)', async () => {
  const f = await scenario([
    { action: 'READ', path: 'app/a.js' },
    PLAN,
    { action: 'CREATE', path: 'app/c.js', text: 'const c = 3;\n' },
    FINAL,
  ], { progress: newBuildProgressBare() });
  try {
    assert.equal(f.error, undefined, String(f.error));
    const creates = f.last.steps.filter(s => s.action === 'CREATE');
    assert.equal(creates.length, 1);
    assert.equal(creates[0]!.outcome, 'confirmed');
    // CREATE is a generateCaller reply; ensure schema never offered mix.
    const open = buildTurnResponseSchema(f.last.plan);
    assert.ok(open.anyOf.some(b => Object.hasOwn(b.properties, 'actions')));
    assert.ok(open.anyOf.some(b => (b.properties as { action?: { const: string } }).action?.const === 'CREATE'));
  } finally { await f.cleanup(); }
});

test('B9 loop: single LIST still journals one step (compat)', async () => {
  const f = await scenario([
    { action: 'LIST', path: 'app' },
    { action: 'READ', path: 'app/a.js' },
    PLAN,
    FINAL,
  ]);
  try {
    assert.equal(f.error, undefined, String(f.error));
    assert.equal(f.last.steps[0]!.action, 'LIST');
    assert.equal(f.last.steps[0]!.outcome, 'confirmed');
    assert.equal(f.last.steps[1]!.action, 'READ');
  } finally { await f.cleanup(); }
});

test('B9 loop: post-plan batch + single FINAL; schema digest stable helper', async () => {
  const schemas: unknown[] = [];
  const f = await scenario([
    {
      actions: [
        { action: 'LIST', path: 'app' },
        { action: 'READ', path: 'app/a.js' },
      ],
    },
    PLAN,
    {
      actions: [
        { action: 'READ', path: 'app/a.js', startLine: 1, endLine: 1 },
        { action: 'READ', path: 'app/b.js' },
      ],
    },
    FINAL,
  ], { progress: newBuildProgressBare(), captureSchemas: schemas });
  try {
    assert.equal(f.error, undefined, String(f.error));
    const readSteps = f.last.steps.filter(s => s.action === 'READ' || s.action === 'LIST');
    assert.equal(readSteps.length, 4);
    assert.ok(readSteps.every(s => s.outcome === 'confirmed'));
    assert.equal(f.last.steps.at(-1)!.action, 'FINAL');
    // Pre-plan schema includes batch branches.
    const preHash = createHash('sha256').update(JSON.stringify(schemas[0])).digest('hex');
    const expectPre = createHash('sha256').update(JSON.stringify(buildTurnResponseSchema(undefined))).digest('hex');
    assert.equal(preHash, expectPre);
  } finally { await f.cleanup(); }
});

test('B9 HIGH-1: journal cap — full batch then FINAL → BUILD_STEP_BUDGET, never exceeds', async () => {
  const f = await scenario([
    {
      actions: [
        { action: 'LIST', path: 'app' },
        { action: 'READ', path: 'app/a.js' },
        { action: 'READ', path: 'app/b.js' },
        { action: 'LIST', path: 'app' },
      ],
    },
    FINAL,
  ], { budget: { steps: 4, wallMs: BUILD_LIMITS.wallMs } });
  try {
    assert.ok(f.error instanceof Error && /BUILD_STEP_BUDGET/.test(f.error.message), String(f.error));
    assert.equal(f.last.steps.length, 4);
    assert.ok(f.last.steps.length <= 4);
    assert.ok(f.last.steps.every(s => s.outcome === 'confirmed'));
    assert.equal(f.last.steps.some(s => s.action === 'FINAL'), false);
    assert.equal(f.last.stopReason, 'step_budget');
    assert.equal(f.reports.at(-1)?.stopReason, 'budget-steps');
    assert.equal(f.reports.at(-1)?.reason, 'step_budget');
    // One generate for the batch; no second generate that would journal FINAL.
    assert.equal(f.calls.length, 1);
  } finally { await f.cleanup(); }
});

test('B9 HIGH-1: after 2-item batch, further singles never exceed journal cap', async () => {
  const f = await scenario([
    {
      actions: [
        { action: 'READ', path: 'app/a.js' },
        { action: 'READ', path: 'app/b.js' },
      ],
    },
    { action: 'LIST', path: 'app' },
    { action: 'LIST', path: 'app' },
    { action: 'LIST', path: 'app' },
  ], { budget: { steps: 4, wallMs: BUILD_LIMITS.wallMs } });
  try {
    assert.ok(f.error instanceof Error && /BUILD_STEP_BUDGET/.test(f.error.message), String(f.error));
    assert.equal(f.last.steps.length, 4);
    assert.ok(f.last.steps.length <= 4);
    assert.equal(f.last.stopReason, 'step_budget');
    // batch (2) + 2 singles = 4; third single must not journal.
    assert.equal(f.last.steps.filter(s => s.action === 'LIST').length, 2);
    assert.equal(f.last.steps.filter(s => s.action === 'READ').length, 2);
  } finally { await f.cleanup(); }
});

test('B9 MED-1: mid-batch BUILD_STEP_BUDGET emits batch feedback for confirmed items', async () => {
  const batchPayloads: { batch?: boolean; outcomes?: unknown[] }[] = [];
  const orig = JSON.stringify;
  const spy = ((value: unknown, ...rest: unknown[]) => {
    if (value && typeof value === 'object' && (value as { batch?: unknown }).batch === true
        && Array.isArray((value as { outcomes?: unknown }).outcomes)) {
      batchPayloads.push(structuredClone(value) as { batch?: boolean; outcomes?: unknown[] });
    }
    return (orig as (...a: unknown[]) => string)(value, ...rest);
  }) as typeof JSON.stringify;
  JSON.stringify = spy;
  try {
    const f = await scenario([
      {
        actions: [
          { action: 'LIST', path: 'app' },
          { action: 'READ', path: 'app/a.js' },
          { action: 'READ', path: 'app/b.js' },
          { action: 'LIST', path: 'app' },
        ],
      },
    ], { budget: { steps: 3, wallMs: BUILD_LIMITS.wallMs } });
    try {
      assert.ok(f.error instanceof Error && /BUILD_STEP_BUDGET/.test(f.error.message), String(f.error));
      assert.equal(f.last.steps.length, 3);
      assert.ok(f.last.steps.every(s => s.outcome === 'confirmed'));
      assert.equal(f.last.stopReason, 'step_budget');
      assert.equal(f.calls.length, 1);
      assert.ok(batchPayloads.length >= 1, 'mid-batch must emit {batch:true,outcomes}');
      const last = batchPayloads.at(-1)!;
      assert.equal(last.batch, true);
      assert.equal(last.outcomes!.length, 3);
    } finally { await f.cleanup(); }
  } finally {
    JSON.stringify = orig;
  }
});

test('B9 HIGH-2: compaction after 2-READ batch keeps PLAN body; WRITE not mislabeled', async () => {
  const writeText = 'W'.repeat(4000);
  const f = await scenario([
    {
      actions: [
        { action: 'READ', path: 'app/a.js' },
        { action: 'READ', path: 'app/b.js' },
      ],
    },
    {
      action: 'PLAN',
      items: [
        { text: 'keep-plan-alpha' },
        { text: 'keep-plan-beta' },
        { text: 'keep-plan-gamma' },
      ],
    },
    { action: 'WRITE', path: 'app/out.js', text: writeText },
    FINAL,
  ], {
    capacity: 17000,
    setup: async root => {
      await fs.writeFile(path.join(root, 'app/a.js'), 'A'.repeat(5000) + '\n');
      await fs.writeFile(path.join(root, 'app/b.js'), 'B'.repeat(5000) + '\n');
    },
  });
  try {
    assert.equal(f.error, undefined, String(f.error));
    const last = f.calls.at(-1)!;
    const wire = JSON.stringify(last);
    assert.ok(wire.includes('keep-plan-alpha'), 'PLAN body remains visible after batch compaction');
    assert.ok(wire.includes('keep-plan-beta'));
    // Batch omission names the whole group, not only steps[first] as a lone READ.
    const batchOmit = last.some(m => m.role === 'assistant' && m.content.includes('"batch":true')
      && m.content.includes('omitted'));
    const planOmitted = last.some(m => m.role === 'assistant' && m.content.includes('"action":"PLAN"')
      && m.content.includes('omitted'));
    assert.equal(planOmitted, false, 'PLAN pair must not be rewritten as READ omission');
    assert.ok(batchOmit || wire.includes('omitted'), 'batch (or other bulky) pair was compacted');
    // WRITE body kept (not selected as if READ, not pinned as if PLAN).
    assert.ok(wire.includes(writeText) || last.some(m => typeof m.content === 'string' && m.content.includes(writeText)),
      'WRITE body should remain (not falsely pinned/omitted as PLAN)');
    assert.deepEqual(f.last.steps.map(s => s.action), ['READ', 'READ', 'PLAN', 'WRITE', 'FINAL']);
    assert.ok(f.last.plan?.items.some(i => i.text === 'keep-plan-alpha'));
    assert.equal(f.last.stopReason, 'final');
  } finally { await f.cleanup(); }
});

test('B9 HIGH-2 R3: second compact after omitted batch keeps PLAN; WRITE omitted as WRITE', async () => {
  // Force a second compaction after the batch pair is already omitted (R1/R2 driver):
  // capacity 17000, WRITE ~8000 + marker, source files ~6000. First compact omits the
  // 2-READ batch; later walk must still count that pair as N=2 via {batch:true,steps}.
  const writeText = 'WRITE_MARKER_xyz' + 'W'.repeat(8000);
  const tokenSnaps: AIRuntimeMessage[][] = [];
  const f = await scenario([
    {
      actions: [
        { action: 'READ', path: 'app/a.js' },
        { action: 'READ', path: 'app/b.js' },
      ],
    },
    {
      action: 'PLAN',
      items: [
        { text: 'keep-plan-alpha' },
        { text: 'keep-plan-beta' },
        { text: 'keep-plan-gamma' },
      ],
    },
    { action: 'WRITE', path: 'app/out.js', text: writeText },
    FINAL,
  ], {
    capacity: 17000,
    tokenSnaps,
    setup: async root => {
      await fs.writeFile(path.join(root, 'app/a.js'), 'A'.repeat(6000));
      await fs.writeFile(path.join(root, 'app/b.js'), 'B'.repeat(6000));
    },
  });
  try {
    assert.equal(f.error, undefined, String(f.error));
    assert.equal(f.last.stopReason, 'final');
    assert.deepEqual(f.last.steps.map(s => s.action), ['READ', 'READ', 'PLAN', 'WRITE', 'FINAL']);
    assert.ok(f.last.plan?.items.some(i => i.text === 'keep-plan-alpha'));

    // After batch omit, a later compact must still see PLAN and may omit WRITE as WRITE.
    const lastSnap = tokenSnaps.at(-1) ?? [];
    const planVisible = lastSnap.some(m => typeof m.content === 'string' && m.content.includes('keep-plan-alpha'));
    assert.ok(planVisible, 'keep-plan-alpha remains visible through second compact');

    const batchOmit = lastSnap.some(m => m.role === 'assistant' && m.content.includes('"batch":true')
      && m.content.includes('omitted') && m.content.includes('"step":1') && m.content.includes('"step":2'));
    assert.ok(batchOmit, 'batch omission naming steps 1–2 stays on the wire');

    const writeOmittedAsWrite = lastSnap.some(m => m.role === 'assistant' && m.content.includes('omitted')
      && m.content.includes('"action":"WRITE"') && m.content.includes('"step":4'));
    const writeStillBody = lastSnap.some(m => typeof m.content === 'string' && m.content.includes('WRITE_MARKER_xyz'));
    assert.ok(writeOmittedAsWrite || writeStillBody,
      'WRITE either still present or omitted as WRITE (not pinned as PLAN / rewritten as READ)');

    // Never rewrite PLAN as a READ omission, and never label WRITE as PLAN.
    const planRewrittenAsRead = lastSnap.some(m => m.role === 'assistant' && m.content.includes('omitted')
      && m.content.includes('"action":"READ"') && m.content.includes('"step":2')
      && !m.content.includes('"batch":true'));
    assert.equal(planRewrittenAsRead, false, 'PLAN must not be rewritten as lone READ step 2');
    const writePinnedAsPlan = lastSnap.some(m => m.role === 'assistant' && m.content.includes('omitted')
      && m.content.includes('"action":"PLAN"'));
    assert.equal(writePinnedAsPlan, false, 'WRITE must not be selected/pinned as PLAN');

    // No false BUILD_CONTEXT_LIMIT from pair drift (run completed final above).
    assert.ok(!String(f.error ?? '').includes('BUILD_CONTEXT_LIMIT'));
  } finally { await f.cleanup(); }
});

test('B9 L-2: batch with any out-of-folder path → one B11 INVALID / BUILD_SCOPE turn', async () => {
  const f = await scenario([
    {
      actions: [
        { action: 'READ', path: 'app/a.js' },
        { action: 'READ', path: 'outside/secret.js' },
      ],
    },
    { action: 'READ', path: 'app/a.js' },
    PLAN,
    FINAL,
  ]);
  try {
    assert.equal(f.error, undefined, String(f.error));
    const invalid = f.last.steps.filter(s => s.action === 'INVALID');
    assert.equal(invalid.length, 1);
    assert.equal(invalid[0]!.outcome, 'refused');
    assert.equal(invalid[0]!.refusalKind, 'out_of_folder');
    // Whole turn → one INVALID; no path recorded for batch scope (NOTES residual 4).
    assert.equal(invalid[0]!.path, undefined);
    // Recovery continues after B11 feedback.
    assert.ok(f.last.steps.some(s => s.action === 'READ' && s.outcome === 'confirmed'));
    assert.equal(f.last.steps.at(-1)!.action, 'FINAL');
  } finally { await f.cleanup(); }
});
