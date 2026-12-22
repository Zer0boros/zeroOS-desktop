import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BUILD_RESPONSE_SCHEMA, decodeBuildAction, newBuildProgress, newBuildProgressWithPlan, parseBuildProgress, runBuildLoop, type BuildProgress } from './codingBuild.js';
import type { AIRuntimeMessage, ModelProvider } from './modelProvider.js';

const wire = (action: Record<string, unknown>, version = 2) => JSON.stringify({ kind: 'zeroos.build-action', version, ...action });
const actions = [
  { action: 'LIST', path: 'app' }, { action: 'READ', path: 'app/a.txt' },
  { action: 'WRITE', path: 'app/a.txt', text: 'hello' }, { action: 'CREATE', path: 'app/b.txt', text: '' },
  { action: 'EDIT', path: 'app/a.txt', search: 'hello', replace: 'world' },
  { action: 'RUN', argv: ['--test', 'app/a.test.js'] }, { action: 'FINAL', summary: 'Candidate ready.' },
];

test('v1 stays closed and v2 accepts the same actions with optional bounded public notes', () => {
  for (const action of actions) {
    assert.deepEqual(decodeBuildAction(wire(action, 1)), { kind: 'zeroos.build-action', version: 1, ...action });
    assert.deepEqual(decodeBuildAction(wire(action)), { kind: 'zeroos.build-action', version: 2, ...action });
    assert.equal(decodeBuildAction(wire({ ...action, note: 'Public action note.' })).note, 'Public action note.');
    assert.throws(() => decodeBuildAction(wire({ ...action, note: 'v1 has no note' }, 1)));
  }
  for (const note of ['', 'é'.repeat(200), 'Line one\nLine two\tplain text']) {
    assert.equal(decodeBuildAction(wire({ action: 'FINAL', summary: 'done', note })).note, note);
  }
});

test('v2 refuses extra authority fields, malformed text, duplicate keys and oversized notes', () => {
  for (const note of ['x'.repeat(201), '🚀'.repeat(201), 'bad\0text', 'bad\u001btext', 'bad\u0085text', '\ud800', null, 7]) {
    assert.throws(() => decodeBuildAction(wire({ action: 'FINAL', summary: 'done', note })));
  }
  for (const extra of [{ token: 'authority' }, { modelNote: 'wrong field' }, { permissions: [] }]) {
    assert.throws(() => decodeBuildAction(wire({ action: 'FINAL', summary: 'done', ...extra })));
  }
  assert.throws(() => decodeBuildAction('{"kind":"zeroos.build-action","version":2,"action":"FINAL","summary":"done","note":"a","no\\u0074e":"b"}'), /DUPLICATE_KEY/);
  assert.throws(() => decodeBuildAction(wire({ action: 'FINAL', summary: 'x'.repeat(501) })), /BUILD_SUMMARY/);
});

test('full action schema retains closed v1 branches and optional v2 notes within the worker schema limit', () => {
  const schema = BUILD_RESPONSE_SCHEMA as { anyOf: { additionalProperties: boolean; properties: Record<string, { const?: unknown; maxLength?: number }>; required: string[] }[] };
  assert.ok(Buffer.byteLength(JSON.stringify(schema)) <= 16384);
  // 22 single-action branches (incl. B14 SEARCH/DRAFT_*) + 2 B9 LIST/READ batch envelopes
  assert.equal(schema.anyOf.length, 24);
  for (const action of actions) {
    for (const version of [1, 2]) {
      const branch = schema.anyOf.find(s => s.properties.action?.const === action.action && s.properties.version.const === version)!;
      assert.ok(branch); assert.equal(branch.additionalProperties, false);
      assert.deepEqual(branch.required, ['kind', 'version', ...Object.keys(action)]);
      if (version === 1) assert.equal(branch.properties.note, undefined);
      else { assert.equal(branch.properties.note.maxLength, 200); assert.equal(branch.required.includes('note'), false); }
    }
  }
});

async function scenario(replies: string[], options: { responseBytes?: number; failAfterFinal?: boolean } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'build-notes-')));
  await fs.mkdir(path.join(root, 'app'));
  const saved: BuildProgress[] = [], finalSummaries: string[] = [], requests: AIRuntimeMessage[][] = [];
  const progress = newBuildProgressWithPlan();
  if (options.responseBytes) Object.assign(progress.limits, { responseBytes: options.responseBytes });
  const provider = {
    id: 'local-mlx', status: () => ({ loaded: true, state: 'ready', model: 'fixture', runtime: 'fixture' }),
    countCallerTokens: async () => ({ promptTokens: 20, contextWindowTokens: 131072 }),
    generateCaller: async (messages: AIRuntimeMessage[], _selection: unknown, _signal: AbortSignal, hooks: { inspectWire: (wire: string) => void; beforeDispatch: () => Promise<void> }) => {
      requests.push(structuredClone(messages)); hooks.inspectWire(JSON.stringify({ messages })); await hooks.beforeDispatch();
      return { text: replies.shift(), provider: 'local-mlx', model: 'fixture', runtime: 'fixture', mode: 'coding', callerResponseFormat: 'json-object' };
    },
  } as unknown as ModelProvider;
  const pending = runBuildLoop({ progress, worktree: root, roots: ['app'], prompt: 'Synthetic public commentary',
    allowed: rel => rel === 'app' || rel.startsWith('app/'), signal: new AbortController().signal,
    checkpoint: async () => { if (options.failAfterFinal && finalSummaries.length) throw new Error('synthetic final publication interruption'); },
    persist: async p => { saved.push(p); }, provider, unconfirmed: () => {}, modelSeen: async () => {},
    finalSummary: summary => { finalSummaries.push(summary); },
  });
  return { root, saved, finalSummaries, requests, pending };
}

test('loop publishes model notes separately from confirmed and refused backend summaries and persists FINAL text', async () => {
  const f = await scenario([
    wire({ action: 'CREATE', path: 'app/a.txt', text: 'candidate', note: 'Creating the candidate.' }),
    wire({ action: 'READ', path: 'app/missing.txt', note: 'I expect this file to exist.' }),
    wire({ action: 'FINAL', summary: 'Candidate text is ready for review.', note: 'Review is available.' }),
  ]);
  try {
    await f.pending;
    const final = f.saved.at(-1)!;
    assert.equal(await fs.readFile(path.join(f.root, 'app/a.txt'), 'utf8'), 'candidate');
    assert.deepEqual(final.steps.map(s => [s.outcome, s.summary, s.modelNote]), [
      ['confirmed', 'CREATE confirmed.', 'Creating the candidate.'],
      ['refused', 'BUILD_PATH_MISSING', 'I expect this file to exist.'],
      ['confirmed', 'FINAL confirmed.', 'Review is available.'],
    ]);
    assert.equal(final.finalSummary, 'Candidate text is ready for review.');
    assert.deepEqual(f.finalSummaries, ['Candidate text is ready for review.']);
    assert.equal(final.stopReason, 'final');
    const initial = f.saved.find(p => p.steps.length === 1)!;
    assert.equal(initial.steps[0].outcome, 'unknown');
    assert.equal(initial.steps[0].modelNote, 'Creating the candidate.');
    assert.ok(f.requests[1].some(m => m.role === 'assistant' && m.content.includes('Creating the candidate.')));
    assert.deepEqual(parseBuildProgress(final), final);
  } finally { await fs.rm(f.root, { recursive: true, force: true }); }
});

test('confirmed FINAL latches bounded model text before a publication interruption without claiming completion', async () => {
  const f = await scenario([wire({ action: 'FINAL', summary: 'Model-authored final text.' })], { failAfterFinal: true });
  try {
    await assert.rejects(f.pending, /synthetic final publication interruption/);
    assert.deepEqual(f.finalSummaries, ['Model-authored final text.']);
    assert.equal(f.saved.at(-1)!.finalSummary, 'Model-authored final text.');
    assert.equal(f.saved.at(-1)!.stopReason, 'execution_failed');
  } finally { await fs.rm(f.root, { recursive: true, force: true }); }
});

test('notes count in response and durable history limits, while old records retain their exact shape', async () => {
  const base = wire({ action: 'FINAL', summary: 'done' });
  const f = await scenario([wire({ action: 'FINAL', summary: 'done', note: 'x'.repeat(200) })], { responseBytes: Buffer.byteLength(base) + 5 });
  try {
    await assert.rejects(f.pending, /BUILD_RESPONSE_BYTES/);
    assert.equal(f.saved.at(-1)!.steps[0].action, 'INVALID');
    assert.deepEqual(f.finalSummaries, []);
    assert.equal(f.saved.at(-1)!.finalSummary, undefined);
  } finally { await fs.rm(f.root, { recursive: true, force: true }); }
  const old = { version: 1, mode: 'build', limits: { steps: 32, wallMs: 120000, tokens: 131072, turnTokens: 2048,
    contextBytes: 131072, responseBytes: 65536, fileBytes: 65536, entries: 200, historyBytes: 262144 },
    steps: [{ n: 1, action: 'FINAL', outcome: 'confirmed', summary: 'FINAL confirmed.' }], chargedTokens: 0 };
  assert.deepEqual(parseBuildProgress(old), old);
  const withNotes = newBuildProgress();
  withNotes.steps = [{ n: 1, action: 'FINAL', outcome: 'confirmed', summary: 'FINAL confirmed.', modelNote: 'x'.repeat(200) }];
  withNotes.finalSummary = 'x'.repeat(500);
  const withoutNotes = structuredClone(withNotes); delete withoutNotes.steps[0].modelNote; delete withoutNotes.finalSummary;
  Object.assign(withNotes.limits, { historyBytes: Buffer.byteLength(JSON.stringify(withoutNotes)) + 10 });
  assert.throws(() => parseBuildProgress(withNotes), /BUILD_HISTORY_BYTES/);
  for (const mutate of [
    (p: BuildProgress) => { p.finalSummary = 'x'.repeat(501); },
    (p: BuildProgress) => { p.steps[0].modelNote = 'x'.repeat(201); },
    (p: BuildProgress) => { p.steps[0].modelNote = 'bad\0text'; },
  ]) {
    const p = newBuildProgress(); p.steps = [{ n: 1, action: 'FINAL', outcome: 'confirmed', summary: 'FINAL confirmed.' }]; mutate(p);
    assert.throws(() => parseBuildProgress(p));
  }
});
