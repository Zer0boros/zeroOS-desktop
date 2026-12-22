import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BUILD_RESPONSE_SCHEMA, buildTurnResponseSchema, decodeBuildAction, newBuildProgressWithPlan,
  parseBuildProgress, runBuildLoop, type BuildCallerHooks, type BuildProgress, type NotePreviewSink,
} from './codingBuild.js';
import type { AIRuntimeMessage, ModelProvider } from './modelProvider.js';

/** Fake provider that emits note previews (accumulated text) then settled v2 replies from a queue. */
function fakeNoteProvider(script: {
  /** Previews emitted on the first generateCaller only (note text / null withdraw). */
  previews: (string | null)[];
  actions: Record<string, unknown>[];
  forbidPreviewSubstrings?: string[];
}) {
  const seenSchemas: unknown[] = [];
  const previewsSeen: (string | null)[] = [];
  let turn = 0;
  const queue = [...script.actions];
  const provider = {
    id: 'local-mlx',
    status: () => ({ loaded: true, state: 'ready', model: 'fixture', runtime: 'fixture' }),
    countCallerTokens: async () => ({ promptTokens: 20, contextWindowTokens: 131072 }),
    generateCaller: async (
      _messages: AIRuntimeMessage[],
      _selection: unknown,
      _signal: AbortSignal,
      hooks: BuildCallerHooks,
    ) => {
      seenSchemas.push(hooks.responseSchema);
      hooks.inspectWire(JSON.stringify({ messages: _messages, schema: hooks.responseSchema }));
      await hooks.beforeDispatch();
      if (turn === 0) {
        for (const p of script.previews) {
          if (hooks.onNotePreview) {
            if (typeof p === 'string' && script.forbidPreviewSubstrings) {
              for (const bad of script.forbidPreviewSubstrings) {
                assert.equal(p.includes(bad), false, `preview must not contain ${bad}`);
              }
            }
            hooks.onNotePreview(p);
            previewsSeen.push(p);
          }
        }
      }
      turn += 1;
      const action = queue.shift();
      assert.ok(action, 'test script exhausted actions');
      const body = { kind: 'zeroos.build-action', version: 2, ...action };
      return {
        text: JSON.stringify(body),
        provider: 'local-mlx', model: 'fixture', runtime: 'fixture',
        mode: 'coding', callerResponseFormat: 'json-object',
      };
    },
  } as unknown as ModelProvider;
  return { provider, seenSchemas, previewsSeen };
}

async function loop(opts: {
  actions: Record<string, unknown>[];
  previews: (string | null)[];
  onNotePreview?: NotePreviewSink;
  forbidPreviewSubstrings?: string[];
}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'build-b3-')));
  await fs.mkdir(path.join(root, 'app'));
  const saved: BuildProgress[] = [];
  const forwarded: (string | null)[] = [];
  const sink: NotePreviewSink | undefined = opts.onNotePreview ?? ((t) => { forwarded.push(t); });
  const fake = fakeNoteProvider({
    previews: opts.previews,
    actions: opts.actions,
    forbidPreviewSubstrings: opts.forbidPreviewSubstrings,
  });
  let error: unknown;
  try {
    await runBuildLoop({
      progress: newBuildProgressWithPlan(), worktree: root, roots: ['app'], prompt: 'B3 note stream',
      allowed: rel => rel === 'app' || rel.startsWith('app/'),
      checkpoint: async () => {}, signal: new AbortController().signal,
      persist: async p => { saved.push(p); },
      provider: fake.provider, unconfirmed: () => {}, modelSeen: async () => {},
      onNotePreview: sink,
    });
  } catch (e) { error = e; }
  return {
    root, saved, forwarded, error, last: saved.at(-1), fake,
    cleanup: () => fs.rm(root, { recursive: true, force: true }),
  };
}

test('B3 schema note-first: Object.keys puts note before action/actions on every v2 branch', () => {
  for (const branch of BUILD_RESPONSE_SCHEMA.anyOf) {
    if (branch.properties.version.const !== 2) continue;
    const keys = Object.keys(branch.properties);
    const after = Object.hasOwn(branch.properties, 'actions') ? 'actions' : 'action';
    assert.ok(keys.indexOf('note') < keys.indexOf(after), keys.join(','));
  }
  const gated = buildTurnResponseSchema(undefined);
  for (const branch of gated.anyOf) {
    if (branch.properties.version.const !== 2) continue;
    const keys = Object.keys(branch.properties);
    const after = Object.hasOwn(branch.properties, 'actions') ? 'actions' : 'action';
    assert.ok(keys.indexOf('note') < keys.indexOf(after), keys.join(','));
  }
});

test('B3 loop forwards accumulated note previews then settled reply; withdraw with null', async () => {
  const f = await loop({
    previews: ['Writ', 'Writing the', 'Writing the entrypoint.', null],
    actions: [{ action: 'FINAL', summary: 'done', note: 'Writing the entrypoint.' }],
  });
  try {
    assert.equal(f.error, undefined);
    assert.deepEqual(f.forwarded, ['Writ', 'Writing the', 'Writing the entrypoint.', null]);
    assert.deepEqual(f.fake.previewsSeen, f.forwarded);
    assert.equal(f.last!.stopReason, 'final');
    assert.equal(f.last!.steps[0].modelNote, 'Writing the entrypoint.');
    assert.equal(f.last!.steps[0].outcome, 'confirmed');
    const decoded = decodeBuildAction(JSON.stringify({
      kind: 'zeroos.build-action', version: 2, action: 'FINAL', summary: 'done', note: 'Writing the entrypoint.',
    }));
    assert.equal(decoded.note, 'Writing the entrypoint.');
    assert.deepEqual(parseBuildProgress(f.last!), f.last);
  } finally { await f.cleanup(); }
});

test('B3 absent onNotePreview: no preview path; settled note still journals', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'build-b3-none-')));
  await fs.mkdir(path.join(root, 'app'));
  const saved: BuildProgress[] = [];
  let hookCalls = 0;
  const provider = {
    id: 'local-mlx',
    status: () => ({ loaded: true, state: 'ready', model: 'fixture', runtime: 'fixture' }),
    countCallerTokens: async () => ({ promptTokens: 20, contextWindowTokens: 131072 }),
    generateCaller: async (_m: AIRuntimeMessage[], _s: unknown, _sig: AbortSignal, hooks: BuildCallerHooks) => {
      assert.equal(hooks.onNotePreview, undefined);
      hookCalls++;
      hooks.inspectWire('{}'); await hooks.beforeDispatch();
      return {
        text: JSON.stringify({ kind: 'zeroos.build-action', version: 2, action: 'FINAL', summary: 'done', note: 'Quiet.' }),
        provider: 'local-mlx', model: 'fixture', runtime: 'fixture', mode: 'coding', callerResponseFormat: 'json-object',
      };
    },
  } as unknown as ModelProvider;
  try {
    await runBuildLoop({
      progress: newBuildProgressWithPlan(), worktree: root, roots: ['app'], prompt: 'no preview',
      allowed: rel => rel === 'app' || rel.startsWith('app/'),
      checkpoint: async () => {}, signal: new AbortController().signal,
      persist: async p => { saved.push(p); },
      provider, unconfirmed: () => {}, modelSeen: async () => {},
    });
    assert.equal(hookCalls, 1);
    assert.equal(saved.at(-1)!.steps[0].modelNote, 'Quiet.');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('B3 preview path carries note text only — never file body / EDIT replace / raw action JSON', async () => {
  const fileBody = 'secret-file-body-xyz';
  const f = await loop({
    previews: ['Patching the handler.'],
    actions: [
      { action: 'WRITE', path: 'app/a.js', text: fileBody, note: 'Patching the handler.' },
      { action: 'FINAL', summary: 'done' },
    ],
    forbidPreviewSubstrings: [fileBody, 'search', 'replace', '"action"', 'zeroos.build-action'],
  });
  try {
    assert.equal(f.error, undefined);
    assert.deepEqual(f.forwarded, ['Patching the handler.']);
    assert.ok(!f.forwarded.some(p => typeof p === 'string' && p.includes(fileBody)));
    assert.equal(f.last!.steps[0].modelNote, 'Patching the handler.');
    assert.equal(await fs.readFile(path.join(f.root, 'app/a.js'), 'utf8'), fileBody);
    assert.equal(f.last!.stopReason, 'final');
  } finally { await f.cleanup(); }
});

test('B3 turn schema offered to provider still has note before action', async () => {
  const f = await loop({
    previews: ['Hi'],
    actions: [
      { action: 'LIST', path: 'app', note: 'Hi' },
      { action: 'FINAL', summary: 'done' },
    ],
  });
  try {
    assert.equal(f.error, undefined);
    const schema = f.fake.seenSchemas[0] as typeof BUILD_RESPONSE_SCHEMA;
    assert.ok(schema?.anyOf?.length);
    for (const branch of schema.anyOf) {
      if ((branch.properties.version as { const: number }).const !== 2) continue;
      const keys = Object.keys(branch.properties);
      const after = Object.hasOwn(branch.properties, 'actions') ? 'actions' : 'action';
      assert.ok(keys.indexOf('note') < keys.indexOf(after), `note before ${after}: ${keys.join(',')}`);
    }
  } finally { await f.cleanup(); }
});
