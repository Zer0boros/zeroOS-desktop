/**
 * B11 ARE wire: invalid / BUILD_SCOPE keep-going via evaluateActionTolerance inside runBuildLoop.
 * No remaining-tries meter. Existing RUN 3-strike stays in codingBuildRefusalLoop.test.ts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  newBuildProgressWithPlan, runBuildLoop, type BuildProgress,
} from './codingBuild.js';
import { BUILD_ACTION_TOLERANCE } from './codingBuildLimits.js';
import type { AIRuntimeMessage, ModelProvider } from './modelProvider.js';

const allowed = (p: string) => p === 'app' || p.startsWith('app/');

async function scenario(actions: Record<string, unknown>[]) {
  const worktree = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'coding-b11-')));
  await fs.mkdir(path.join(worktree, 'app'));
  await fs.writeFile(path.join(worktree, 'app/index.html'), '<!doctype html><button>ok</button>');
  const snapshots: BuildProgress[] = [];
  const calls: AIRuntimeMessage[][] = [];
  const provider = {
    id: 'local-mlx',
    status: () => ({ model: 'fixture', runtime: 'fixture', contextWindowTokens: 131072 }),
    countCallerTokens: async () => ({ promptTokens: 20, contextWindowTokens: 131072 }),
    generateCaller: async (...[messages, selection, signal, hooks]: Parameters<NonNullable<ModelProvider['generateCaller']>>) => {
      calls.push(structuredClone(messages));
      hooks.inspectWire('{}');
      await hooks.beforeDispatch();
      signal?.throwIfAborted();
      const action = actions[calls.length - 1];
      assert.ok(action, 'Unexpected extra generation');
      return {
        text: JSON.stringify({ kind: 'zeroos.build-action', version: 2, ...action }),
        provider: selection.provider, model: selection.model, runtime: selection.runtime,
        mode: 'coding', callerResponseFormat: 'json-object',
      };
    },
  } as unknown as ModelProvider;
  const pending = runBuildLoop({
    progress: newBuildProgressWithPlan(), worktree, roots: ['app'], freshScaffold: true,
    prompt: 'Build a self-contained interactive HTML page.', allowed,
    checkpoint: async () => {}, signal: new AbortController().signal,
    persist: async value => { snapshots.push(structuredClone(value)); },
    provider, unconfirmed: () => {}, modelSeen: async () => {},
  });
  return { worktree, snapshots, calls, pending, cleanup: () => fs.rm(worktree, { recursive: true, force: true }) };
}

const listApp = { action: 'LIST', path: 'app' };
const finalOk = { action: 'FINAL', summary: 'HTML ready; browser behavior and automated tests were not run.' };
const garbage = { action: 'NOT_A_REAL_ACTION', path: 'app/x' };
const garbage2 = { action: 'ALSO_BAD', path: 'app/y' };
const garbage3 = { action: 'STILL_BAD', path: 'app/z' };
/** Relative-valid path outside approved roots → BUILD_SCOPE (not BuildPathInvalid). */
const scopePath = { action: 'READ', path: 'secrets/passwd' };
const scopePath2 = { action: 'READ', path: 'other/place.txt' };

test('a dot segment is refused, then a fresh relative READ succeeds without a write', async () => {
  const rejected = './app/index.html';
  const f = await scenario([{action:'WRITE',path:rejected,text:'must not run'}, {action:'READ',path:'app/index.html'}, finalOk]);
  try {
    await f.pending;
    const result = JSON.parse(String(f.calls[1].at(-1)!.content)).result;
    assert.equal(result.code,'BUILD_PROTOCOL_INVALID');
    assert.match(result.detail,/relative path.*\.\//);
    assert.ok(!JSON.stringify(result).includes(rejected));
    const last = f.snapshots.at(-1)!;
    assert.equal(last.stopReason,'final');
    assert.deepEqual(last.steps.map(s=>[s.action,s.outcome]),[['INVALID','refused'],['READ','confirmed'],['FINAL','confirmed']]);
    assert.equal(await fs.readFile(path.join(f.worktree,'app/index.html'),'utf8'), '<!doctype html><button>ok</button>');
  } finally { await f.cleanup(); }
});

test('a repeated dot segment ends the loop without an action, suggestion, or third attempt', async () => {
  const rejected = {action:'READ',path:'./README.md'};
  const f = await scenario([rejected, rejected, finalOk]);
  try {
    await assert.rejects(f.pending, /BUILD_NEEDS_YOU: Same refused action repeated/);
    const last = f.snapshots.at(-1)!;
    assert.equal(f.calls.length,2);
    assert.equal(last.stopReason,'cancelled');
    assert.deepEqual(last.steps.map(s=>[s.action,s.outcome]),[['INVALID','refused'],['INVALID','refused']]);
    assert.ok(last.steps.every(s=>s.summary.includes('BUILD_PATH_INVALID: dot-segment, 11 bytes')));
    assert.ok(last.steps[0].signature && last.steps[0].signature===last.steps[1].signature);
    assert.ok(!JSON.stringify(last).includes(rejected.path));
    assert.equal(JSON.parse(String(f.calls[1].at(-1)!.content)).result.suggestedPath,undefined);
    assert.deepEqual(await fs.readdir(f.worktree),['app']);
  } finally { await f.cleanup(); }
});

test('a refused new file receives an authorized relative destination on its next turn', async () => {
  const create = { action: 'CREATE', path:'hello.txt', text:'Hello!' };
  const f = await scenario([
    {action:'READ',path:'app/index.html'},
    {action:'PLAN',items:[{text:'Read the folder'},{text:'Create the greeting'},{text:'Finish'}]},
    create, {...create,path:'app/hello.txt'}, finalOk,
  ]);
  try {
    await f.pending;
    const result = JSON.parse(String(f.calls[3].at(-1)!.content)).result;
    assert.equal(result.code, 'BUILD_SCOPE');
    assert.deepEqual(result.approvedRoots, ['app']);
    assert.equal(result.suggestedPath, 'app/hello.txt');
    assert.equal(await fs.readFile(path.join(f.worktree,'app/hello.txt'),'utf8'), 'Hello!');
    await assert.rejects(fs.stat(path.join(f.worktree, 'hello.txt')), {code: 'ENOENT'});
  } finally { await f.cleanup(); }
});

test('B11 lockstep: loop imports BE BUILD_ACTION_TOLERANCE caps', () => {
  assert.equal(BUILD_ACTION_TOLERANCE.invalidInRowFeedback, 2);
  assert.equal(BUILD_ACTION_TOLERANCE.invalidInRowNeedsYou, 3);
  assert.equal(BUILD_ACTION_TOLERANCE.invalidPerTask, 6);
  assert.equal(BUILD_ACTION_TOLERANCE.outOfFolderStop, 2);
});

test('1–2 consecutive INVALID journal refused and continue; no Needs-you / no protocol stop', async () => {
  const f = await scenario([garbage, garbage2, finalOk]);
  try {
    await f.pending;
    const last = f.snapshots.at(-1)!;
    assert.equal(last.stopReason, 'final');
    const invalids = last.steps.filter(s => s.action === 'INVALID');
    assert.equal(invalids.length, 2);
    assert.ok(invalids.every(s => s.outcome === 'refused' && /refused, no effect/.test(s.summary)));
    assert.ok(invalids.every(s => s.refusalKind === 'invalid' && typeof s.signature === 'string'));
    const feedback = f.calls.map(c => c.at(-1)?.content ?? '').join('\n');
    assert.equal(/remaining|tries left|try meter/i.test(feedback), false);
  } finally { await f.cleanup(); }
});

test('3rd consecutive INVALID → BUILD_NEEDS_YOU', async () => {
  const f = await scenario([garbage, garbage2, garbage3, finalOk]);
  try {
    await assert.rejects(f.pending, /BUILD_NEEDS_YOU: Three invalid actions in a row/);
    const last = f.snapshots.at(-1)!;
    assert.equal(last.steps.filter(s => s.action === 'INVALID').length, 3);
    assert.equal(last.stopReason, 'cancelled');
  } finally { await f.cleanup(); }
});

test('same refused invalid payload repeated → BUILD_NEEDS_YOU even when streak is 1', async () => {
  const twin = { action: 'TOTALLY_INVALID', path: 'app/same' };
  const f = await scenario([twin, listApp, twin, finalOk]);
  try {
    await assert.rejects(f.pending, /BUILD_NEEDS_YOU: Same refused action repeated/);
    const last = f.snapshots.at(-1)!;
    assert.equal(last.steps.filter(s => s.action === 'INVALID').length, 2);
    assert.equal(last.stopReason, 'cancelled');
  } finally { await f.cleanup(); }
});

test('7th invalid per task hard-stops (at most 6); no try-meter copy', async () => {
  const bad = (i: number) => ({ action: `BAD_${i}`, path: `app/x${i}` });
  const script: Record<string, unknown>[] = [];
  for (let i = 0; i < 7; i++) {
    if (i > 0 && i % 2 === 0) script.push(listApp);
    script.push(bad(i));
  }
  script.push(finalOk);
  const f = await scenario(script);
  try {
    await assert.rejects(f.pending, /BUILD_INVALID_PER_TASK/);
    const last = f.snapshots.at(-1)!;
    assert.equal(last.stopReason, 'protocol_invalid');
    assert.equal(last.steps.filter(s => s.action === 'INVALID').length, 7);
    const joined = last.steps.map(s => s.summary).join('\n');
    assert.equal(/remaining|tries left/i.test(joined), false);
  } finally { await f.cleanup(); }
});

test('2 out-of-folder (BUILD_SCOPE) → hard stop, not Needs-you', async () => {
  const f = await scenario([scopePath, scopePath2, finalOk]);
  try {
    await assert.rejects(f.pending, /BUILD_OUT_OF_FOLDER/);
    const last = f.snapshots.at(-1)!;
    assert.equal(last.stopReason, 'protocol_invalid');
    const scopes = last.steps.filter(s => s.action === 'INVALID');
    assert.equal(scopes.length, 2);
    assert.ok(scopes.every(s => s.refusalKind === 'out_of_folder' && /BUILD_SCOPE/.test(s.summary)));
  } finally { await f.cleanup(); }
});

test('first out-of-folder is refused feedback then a valid turn can still finish', async () => {
  const f = await scenario([scopePath, listApp, finalOk]);
  try {
    await f.pending;
    const last = f.snapshots.at(-1)!;
    assert.equal(last.stopReason, 'final');
    assert.equal(last.steps.filter(s => s.refusalKind === 'out_of_folder').length, 1);
  } finally { await f.cleanup(); }
});

test('repeated absolute and dot targets stop before dispatch with only their category in progress', async () => {
  const sibling = await fs.mkdtemp(path.join(os.tmpdir(), 'coding-boundary-'));
  try {
    const sentinel = path.join(sibling, 'keep.txt');
    await fs.writeFile(sentinel, 'unchanged');
    for (const [target, category] of [[sentinel,'absolute'], ['.','dot-target'], ['../keep.txt','dotdot-segment']] as const) {
      const write = {action:'WRITE',path:target,text:'must not run'};
      const f = await scenario([write, write, finalOk]);
      try {
        await assert.rejects(f.pending, /BUILD_NEEDS_YOU: Same refused action repeated/);
        const last = f.snapshots.at(-1)!;
        assert.equal(f.calls.length,2);
        assert.equal(last.stopReason,'cancelled');
        assert.equal(last.steps.length,2);
        for (const step of last.steps) {
          assert.equal(step.action,'INVALID');
          assert.equal(step.outcome,'refused');
          assert.equal(step.path,undefined);
          assert.equal(step.summary,'Invalid model action (BUILD_PATH_INVALID: '+category+', '+Buffer.byteLength(target)+' bytes); no effect dispatched.');
        }
        assert.ok(!JSON.stringify(last).includes('keep.txt'));
        assert.deepEqual(await fs.readdir(f.worktree),['app']);
        assert.deepEqual(await fs.readdir(path.join(f.worktree,'app')),['index.html']);
        assert.equal(await fs.readFile(sentinel,'utf8'),'unchanged');
      } finally { await f.cleanup(); }
    }
  } finally { await fs.rm(sibling,{recursive:true,force:true}); }
});
