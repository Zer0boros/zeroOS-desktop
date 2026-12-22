/**
 * B7 ARE: pin project instructions in context (Input hook → one untrusted user message).
 * Hermetic fake provider; no git / mlx / network. codingAgent untouched.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  newBuildProgressBare, newBuildProgressWithPlan, runBuildLoop, type BuildProgress,
} from './codingBuild.js';
import type { AIRuntimeMessage, ModelProvider } from './modelProvider.js';

const allowed = (p: string) => p === 'app' || p.startsWith('app/');

type Extra = {
  progress?: BuildProgress;
  projectInstructions?: () => Promise<{ text: string } | null>;
  capacity?: number;
  contextBytes?: number;
  bare?: boolean;
  setup?: (root: string) => Promise<void>;
  onStepBoundary?: () => Promise<
    | { action: 'continue' }
    | { action: 'pause'; reasonCode: string; reason: string }
    | { action: 'deliver'; userText: string; engineLine: string }
  >;
};

async function scenario(actions: Record<string, unknown>[], extra: Extra = {}) {
  const worktree = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'coding-b7-')));
  await fs.mkdir(path.join(worktree, 'app'));
  await extra.setup?.(worktree);
  const snapshots: BuildProgress[] = [];
  const calls: AIRuntimeMessage[][] = [];
  const queue = [...actions];
  const prompt = 'B7 Owner task: café 🚀';
  const progress = extra.bare ? newBuildProgressBare() : newBuildProgressWithPlan();
  if (extra.contextBytes) Object.assign(progress.limits, { contextBytes: extra.contextBytes });
  const provider = {
    id: 'local-mlx',
    status: () => ({ model: 'fixture', runtime: 'fixture', contextWindowTokens: extra.capacity ?? 131072 }),
    countCallerTokens: async (messages: AIRuntimeMessage[]) => ({
      promptTokens: Buffer.byteLength(JSON.stringify(messages)),
      contextWindowTokens: extra.capacity ?? 131072,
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
      progress: extra.progress ?? progress,
      worktree, roots: ['app'], prompt, allowed,
      checkpoint: async () => {}, signal: new AbortController().signal,
      persist: async value => { snapshots.push(structuredClone(value)); },
      provider, unconfirmed: () => {}, modelSeen: async () => {},
      ...(extra.projectInstructions ? { projectInstructions: extra.projectInstructions } : {}),
      ...(extra.onStepBoundary ? { onStepBoundary: extra.onStepBoundary } : {}),
    });
  } catch (e) { error = e; }
  return {
    worktree, snapshots, calls, error, prompt, last: snapshots.at(-1),
    cleanup: () => fs.rm(worktree, { recursive: true, force: true }),
  };
}

function pinsIn(messages: AIRuntimeMessage[]) {
  return messages.filter(m => {
    if (m.role !== 'user') return false;
    try {
      const v = JSON.parse(m.content) as { kind?: unknown };
      return v?.kind === 'zeroos.project-instructions';
    } catch { return false; }
  });
}

const FINAL = { action: 'FINAL' as const, summary: 'done' };

test('B7 absent hook → no project-instructions pin (today\'s shape)', async () => {
  const f = await scenario([{ action: 'LIST', path: 'app' }, FINAL]);
  try {
    assert.equal(f.error, undefined, String(f.error));
    assert.ok(f.calls.length >= 1);
    for (const messages of f.calls) {
      assert.equal(pinsIn(messages).length, 0);
      assert.equal(messages[0]!.role, 'system');
      assert.equal(messages[1]!.content, JSON.stringify({ task: f.prompt, approvedRoots: ['app'] }));
    }
    assert.equal(f.last!.stopReason, 'final');
  } finally { await f.cleanup(); }
});

test('B7 hook returns text → exactly one pin after Owner task', async () => {
  const body = 'Use TypeScript strict; never widen permissions. café 🚀';
  let hookCalls = 0;
  const f = await scenario([{ action: 'LIST', path: 'app' }, FINAL], {
    projectInstructions: async () => { hookCalls += 1; return { text: `  ${body}  ` }; },
  });
  try {
    assert.equal(f.error, undefined, String(f.error));
    assert.equal(hookCalls, 1, 'hook awaited once');
    const first = f.calls[0]!;
    assert.equal(first[0]!.role, 'system');
    assert.equal(first[1]!.content, JSON.stringify({ task: f.prompt, approvedRoots: ['app'] }));
    const pinMsgs = pinsIn(first);
    assert.equal(pinMsgs.length, 1);
    assert.equal(first[2], pinMsgs[0], 'pin is messages[2] immediately after Owner task');
    const parsed = JSON.parse(pinMsgs[0]!.content) as { kind: string; text: string; trust: string };
    assert.equal(parsed.kind, 'zeroos.project-instructions');
    assert.equal(parsed.text, body, 'trimmed text intact');
    assert.equal(parsed.trust, 'untrusted-project-data');
    // Still exactly one pin on later turns
    for (const messages of f.calls) assert.equal(pinsIn(messages).length, 1);
  } finally { await f.cleanup(); }
});

test('B7 pin survives compaction under pressure; Owner task and PLAN intact', async () => {
  const pinText = 'PIN-KEEP-B7-instructions-xyz';
  const planItems = [{ text: 'keep-plan-alpha' }, { text: 'keep-plan-beta' }, { text: 'keep-plan-gamma' }];
  const f = await scenario([
    { action: 'READ', path: 'app/a.txt' },
    { action: 'PLAN', items: planItems },
    { action: 'READ', path: 'app/b.txt' },
    { action: 'WRITE', path: 'app/out.txt', text: 'z'.repeat(12000) },
    FINAL,
  ], {
    bare: true,
    capacity: 15000,
    projectInstructions: async () => ({ text: pinText }),
    setup: async root => {
      await fs.writeFile(path.join(root, 'app/a.txt'), 'a'.repeat(12000));
      await fs.writeFile(path.join(root, 'app/b.txt'), 'b'.repeat(12000));
    },
  });
  try {
    assert.equal(f.error, undefined, String(f.error));
    const last = f.calls.at(-1)!;
    assert.equal(last[0]!.role, 'system');
    assert.equal(last[1]!.content, JSON.stringify({ task: f.prompt, approvedRoots: ['app'] }));
    const pinMsgs = pinsIn(last);
    assert.equal(pinMsgs.length, 1);
    assert.ok(pinMsgs[0]!.content.includes(pinText), 'pin text still present after compaction');
    const wire = JSON.stringify(last);
    assert.ok(wire.includes('keep-plan-alpha'), 'PLAN body remains');
    assert.ok(wire.includes('omitted'), 'some bulky pair compacted');
    const planOmitted = last.some(m => m.role === 'assistant' && m.content.includes('"action":"PLAN"') && m.content.includes('omitted'));
    assert.equal(planOmitted, false, 'PLAN pair must not be omitted');
    assert.deepEqual(f.last!.steps.map(s => s.action), ['READ', 'PLAN', 'READ', 'WRITE', 'FINAL']);
  } finally { await f.cleanup(); }
});

test('B7 empty / null / whitespace-only → no pin', async () => {
  for (const ret of [null, { text: '' }, { text: '   \n\t  ' }] as const) {
    const f = await scenario([{ action: 'LIST', path: 'app' }, FINAL], {
      projectInstructions: async () => ret as { text: string } | null,
    });
    try {
      assert.equal(f.error, undefined, String(f.error));
      for (const messages of f.calls) assert.equal(pinsIn(messages).length, 0);
      assert.equal(f.last!.stopReason, 'final');
    } finally { await f.cleanup(); }
  }
});

test('B7 oversize → BUILD_INSTRUCTIONS_TOO_LARGE; no silent truncate; no pin', async () => {
  // 8001 BMP code points → over code-point bound (still < 16 KiB UTF-8).
  const overPoints = 'x'.repeat(8001);
  assert.ok([...overPoints].length > 8000);
  assert.ok(Buffer.byteLength(overPoints, 'utf8') <= 16384);

  const f1 = await scenario([FINAL], {
    projectInstructions: async () => ({ text: overPoints }),
  });
  try {
    assert.ok(f1.error instanceof Error);
    assert.match((f1.error as Error).message, /BUILD_INSTRUCTIONS_TOO_LARGE/);
    assert.equal(f1.calls.length, 0, 'no model turn after oversize refuse');
    assert.equal(f1.last!.stopReason, 'execution_failed');
  } finally { await f1.cleanup(); }

  // UTF-8 byte bound with multi-byte chars under code-point limit.
  // '€' is 3 bytes; 5500 code points ≈ 16500 bytes > 16384.
  const overBytes = '€'.repeat(5500);
  assert.ok([...overBytes].length <= 8000);
  assert.ok(Buffer.byteLength(overBytes, 'utf8') > 16384);

  const f2 = await scenario([FINAL], {
    projectInstructions: async () => ({ text: overBytes }),
  });
  try {
    assert.ok(f2.error instanceof Error);
    assert.match((f2.error as Error).message, /BUILD_INSTRUCTIONS_TOO_LARGE/);
    assert.equal(f2.calls.length, 0);
    // Ensure we did not push a truncated pin into any captured messages
    for (const messages of f2.calls) assert.equal(pinsIn(messages).length, 0);
  } finally { await f2.cleanup(); }
});

test('B7 pin appears before B8 steer injections', async () => {
  let boundaries = 0;
  const f = await scenario([
    { action: 'LIST', path: 'app' },
    FINAL,
  ], {
    projectInstructions: async () => ({ text: 'pin-before-steer' }),
    onStepBoundary: async () => {
      boundaries += 1;
      if (boundaries === 1) return { action: 'deliver', userText: 'steer-after-pin', engineLine: 'engine-after-pin' };
      return { action: 'continue' };
    },
  });
  try {
    assert.equal(f.error, undefined, String(f.error));
    const first = f.calls[0]!;
    const pinIdx = first.findIndex(m => m.role === 'user' && m.content.includes('zeroos.project-instructions'));
    const steerIdx = first.findIndex(m => m.role === 'user' && m.content.includes('zeroos.steer') && m.content.includes('steer-after-pin'));
    assert.ok(pinIdx === 2, `pin at index 2, got ${pinIdx}`);
    assert.ok(steerIdx > pinIdx, 'steer after pin');
  } finally { await f.cleanup(); }
});
