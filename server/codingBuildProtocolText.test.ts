/** Port of 7d4d2df: think/fence wrappers around a build action decode; genuinely invalid replies stay refused (B11). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { decodeBuildTurn, newBuildProgress, prepareBuildCallerText, runBuildLoop, type BuildProgress } from './codingBuild.js';
import type { ModelProvider } from './modelProvider.js';

const LIST = '{"kind":"zeroos.build-action","version":1,"action":"LIST","path":"."}';
const BATCH = '{"kind":"zeroos.build-action","version":1,"actions":[{"action":"LIST","path":"."},{"action":"READ","path":"a.txt"}]}';

test('think blocks, a prompt-side </think>, ```json fences and a preamble are removed before decoding', () => {
  for (const wrapped of [
    `<think>I should list the root.</think>\n${LIST}`,
    `I should list the root first.\n</think>\n\n${LIST}`,
    '```json\n' + LIST + '\n```',
    `<think>plan</think>\n\`\`\`json\n${LIST}\n\`\`\`\n`,
    `<THINK>x</THINK>Here is the action:\n${LIST}`,
  ]) {
    const turn = decodeBuildTurn(wrapped);
    assert.ok(!('actions' in turn) && turn.action === 'LIST' && turn.path === '.', wrapped);
  }
  const batch = decodeBuildTurn('<think>read both</think>```json\n' + BATCH + '\n```');
  assert.ok('actions' in batch && batch.actions.length === 2);
});

test('clean replies are passed through unchanged, including "<think>" inside a JSON string', () => {
  const clean = '{"kind":"zeroos.build-action","version":1,"action":"FINAL","summary":"Mentions <think> and ```json literally."}';
  assert.equal(prepareBuildCallerText(clean), clean);
  assert.equal(prepareBuildCallerText(`  ${LIST}`), `  ${LIST}`);
  const final = decodeBuildTurn(clean);
  assert.ok(!('actions' in final) && final.action === 'FINAL' && final.summary.includes('<think>'));
});

test('genuinely invalid replies are still refused', () => {
  for (const bad of [
    'not a build action',
    `<think>unfinished ${LIST}`,
    `${LIST}${LIST}`, // clean start: unchanged, strict decoder refuses the second object
    `<think>x</think>${LIST} and more text`,
    '```json\n{"kind":"zeroos.build-action","version":1,"action":"LIST"\n```',
    '<think>x</think>\n{"kind":"zeroos.build-action","version":1,"action":"DELETE","path":"a"}',
  ]) assert.throws(() => decodeBuildTurn(bad), Error, bad);
});

test('in the Build loop a wrapped reply runs and an invalid one is still journaled refused and the Build keeps going (B11)', async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sse-b1p2-protocol-')));
  const replies = [`<think>list first</think>\n\`\`\`json\n${LIST}\n\`\`\``, 'still not json',
    '{"kind":"zeroos.build-action","version":1,"action":"FINAL","summary":"done"}'];
  const status = { loaded: true, state: 'ready', model: 'm', runtime: 'mlx-lm', contextWindowTokens: 131072 };
  const provider = { id: 'local-mlx', status: () => status,
    countCallerTokens: async () => ({ promptTokens: 20, contextWindowTokens: 131072 }),
    generateCaller: async (messages: unknown, selection: Record<string, unknown>, _signal: AbortSignal, hooks: { inspectWire: (w: string) => void; beforeDispatch: () => Promise<void> }) => {
      hooks.inspectWire(JSON.stringify({ op: 'chat', messages }));
      await hooks.beforeDispatch();
      return { text: replies.shift()!, provider: 'local-mlx', model: selection.model, runtime: selection.runtime, mode: 'coding', callerResponseFormat: 'json-object' };
    } } as unknown as ModelProvider;
  let progress: BuildProgress = newBuildProgress();
  try {
    await runBuildLoop({ progress, worktree: dir, roots: [], scope: { version: 1, kind: 'repository-tree' }, prompt: 'p', allowed: () => true,
      checkpoint: async () => {}, signal: new AbortController().signal, persist: async (p) => { progress = p; }, provider,
      unconfirmed: () => {}, modelSeen: async () => {} });
    assert.deepEqual(progress.steps.map((s) => [s.action, s.outcome]), [['LIST', 'confirmed'], ['INVALID', 'refused'], ['FINAL', 'confirmed']]);
    assert.equal(progress.steps[1].refusalKind, 'invalid');
    assert.equal(progress.stopReason, 'final');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('N1: text after the closing fence (a second fence, prose) is refused; one fence with whitespace around it is accepted', () => {
  const fenced = (body: string) => '```json\n' + body + '\n```';
  for (const bad of [
    fenced(LIST) + '\n' + fenced('{"kind":"zeroos.build-action","version":1,"action":"FINAL","summary":"b"}'),
    `<think>x</think>${fenced(LIST)}\nThat lists the root.`,
  ]) {
    assert.equal(prepareBuildCallerText(bad), bad, bad);
    assert.throws(() => decodeBuildTurn(bad), Error, bad);
  }
  for (const ok of [fenced(LIST), `\n  ${fenced(LIST)}  \n\n`, `<think>x</think>\n\n${fenced(LIST)}\n`]) {
    const turn = decodeBuildTurn(ok);
    assert.ok(!('actions' in turn) && turn.action === 'LIST' && turn.path === '.', ok);
  }
});
