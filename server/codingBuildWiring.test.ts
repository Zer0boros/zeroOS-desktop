import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BUILD_MODEL_TESTS_CHARS, modelTestResults, newBuildProgress, newBuildProgressWithPlan, parseBuildProgress, runBuildLoop, type BuildProgress, type BuildRun, type BuildRunner } from './codingBuild.js';
import { BUILD_TEST_REPORT_CHUNK, BUILD_TEST_RESULT_LIMITS, BuildRunRefusal, parseBuildTestReport, readBuildTestResults, type BuildTestResults } from './codingBuildRun.js';
import type { AIRuntimeMessage, ModelProvider } from './modelProvider.js';

// B4 wiring (lane/b4-wiring): persisted `--test` RUN results and the model-facing view.
const limits = { steps: 32, wallMs: 120000, tokens: 131072, turnTokens: 2048, contextBytes: 131072, responseBytes: 65536,
  fileBytes: 65536, entries: 200, historyBytes: 524288, runs: 40, runTailBytes: 2048 };
const argv = ['--test', 'app/a.test.js'];
const report = [
  { k: 'test', name: 'adds', r: 'pass' },
  { k: 'test', name: 'subtracts', r: 'fail', file: 'app/a.test.js', line: 7, error: { failureType: 'testCodeFailure', message: 'Expected 1 to equal 2', code: 'ERR_ASSERTION', expected: '2', actual: '1', operator: 'strictEqual' } },
  { k: 'end', success: false, counts: { tests: 2, passed: 1, failed: 1, skipped: 0, todo: 0, cancelled: 0 } },
].map(line => JSON.stringify(line)).join('\n') + '\n';
const sampleTests = () => parseBuildTestReport(report, { argv, runStatus: 'failed' });
const progressWith = (result: Record<string, unknown>) => ({ version: 1, mode: 'build', limits, steps: [{ n: 1, action: 'RUN', outcome: 'confirmed', summary: 'RUN failed (exit 1).' }], chargedTokens: 0,
  runs: [{ id: 'br_00000000-0000-4000-8000-000000000000', argv, state: 'settled', at: 1, producer: { pid: 1, sec: 1, usec: 1, pgid: 1, incarnation: 'i' }, bundle: '/b',
    result: { status: 'failed', settlement: 'confirmed_foreground', exitCode: 1, exitSignal: null, durationMs: 1, stdout: '', stderr: '', receiptSha: 'a'.repeat(64), ...result }, settledAt: 2 }] });

test('B4 wiring: a saved --test RUN with structured tests loads; older records without tests still load', () => {
  const tests = sampleTests();
  assert.equal(tests.status, 'failed');
  const withTests = progressWith({ tests });
  assert.deepEqual(parseBuildProgress(withTests), withTests);
  const old = progressWith({});
  assert.deepEqual(parseBuildProgress(old), old);
  // reporter_changed (B4 follow-up reason) is a valid persisted reason, never a pass.
  const changed = { ...tests, status: 'did-not-complete', reason: 'reporter_changed' };
  assert.deepEqual(parseBuildProgress(progressWith({ tests: changed })).runs![0].result!.tests, changed);
});

test('B4 wiring: the tests validator is closed and bounded', () => {
  const tests = sampleTests();
  const bad: [string, unknown][] = [
    ['extra key', { ...tests, extra: 1 }],
    ['missing key', (({ malformedLines: _, ...rest }) => rest)(tests)],
    ['passed with incomplete reason', { ...tests, status: 'passed', reason: 'no_end_line' }],
    ['unknown status', { ...tests, status: 'green' }],
    ['unknown reason', { ...tests, reason: 'whatever' }],
    ['bad command key', { ...tests, commandKey: 'cmd_x' }],
    ['bad reporter sha', { ...tests, reporterSha256: 'z'.repeat(64) }],
    ['negative count', { ...tests, counts: { ...tests.counts, failed: -1 } }],
    ['extra count', { ...tests, counts: { ...tests.counts, more: 0 } }],
    ['too many names', { ...tests, moreFailures: Array.from({ length: 21 }, (_, i) => 'n' + i) }],
    ['non-string name', { ...tests, moreFailures: [1] }],
    ['bad firstFailure', { ...tests, firstFailure: { name: 1, message: 'x' } }],
    ['over 4 KiB', { ...tests, moreFailures: Array.from({ length: 20 }, () => 'x'.repeat(300)) }],
    ['not an object', 'passed'],
  ];
  for (const [label, value] of bad) assert.throws(() => parseBuildProgress(progressWith({ tests: value })), label);
});

/** A scripted model plus an optional trusted runner; returns the messages the model saw. */
async function loop(actions: Record<string, unknown>[], extra: Pick<Parameters<typeof runBuildLoop>[0], 'runBoundCheck'|'editWorktree'|'projectInstructions'>
    & { contextWindow?: number; run?: BuildRunner; setup?: (root: string) => Promise<void>; checkEdit?: unknown; checkFinal?: unknown } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'build-wiring-')));
  await fs.mkdir(path.join(root, 'app')); await extra.setup?.(root);
  const saved: BuildProgress[] = []; const calls: AIRuntimeMessage[][] = [];
  const provider = { id: 'local-mlx', status: () => ({ loaded: true, state: 'ready', model: 'fixture', runtime: 'fixture' }),
    countCallerTokens: async (messages: AIRuntimeMessage[]) => {
      const bytes = Buffer.byteLength(JSON.stringify(messages));
      return { promptTokens: extra.contextWindow ? Math.ceil(bytes / 3) : bytes, contextWindowTokens: extra.contextWindow ?? 131072 };
    },
    generateCaller: async (messages: AIRuntimeMessage[], _s: unknown, _signal: AbortSignal, hooks: { inspectWire: (w: string) => void; beforeDispatch: () => Promise<void> }) => {
      calls.push(structuredClone(messages)); hooks.inspectWire(JSON.stringify({ messages })); await hooks.beforeDispatch();
      return { text: JSON.stringify({ kind: 'zeroos.build-action', version: 1, ...actions.shift() }), provider: 'local-mlx', model: 'fixture', runtime: 'fixture', mode: 'coding', callerResponseFormat: 'json-object' };
    } } as unknown as ModelProvider;
  let error: unknown;
  try {
    await runBuildLoop({ progress: newBuildProgressWithPlan(), worktree: root, roots: ['app'], prompt: 'task', allowed: rel => rel === 'app' || rel.startsWith('app/'),
      checkpoint: async () => {}, signal: new AbortController().signal, persist: async p => { saved.push(p); }, provider, unconfirmed: () => {}, modelSeen: async () => {},
      projectInstructions: extra.projectInstructions, editWorktree: extra.editWorktree, runBoundCheck: extra.runBoundCheck,
      ...(extra.run ? { run: extra.run } : {}), ...(extra.checkEdit ? { checkEdit: extra.checkEdit } : {}), ...(extra.checkFinal ? { checkFinal: extra.checkFinal } : {}) } as Parameters<typeof runBuildLoop>[0]);
  } catch (e) { error = e; }
  // The tool result for step k is the user message after the k-th assistant reply.
  const results = (calls.at(-1) ?? []).slice(2).filter(m => m.role === 'user').map(m => JSON.parse(m.content as string));
  return { root, saved, calls, results, error, cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}
const settledRun = (tests?: BuildTestResults, stdout = 'spec tail'): BuildRunner => async (argv, _signal, record) => {
  const run: BuildRun = { id: 'br_00000000-0000-4000-8000-000000000001', argv: argv as string[], state: 'settled', at: 1, producer: { pid: 1, sec: 1, usec: 1, pgid: 1, incarnation: 'i' }, bundle: '/b',
    result: { status: tests?.status === 'passed' ? 'passed' : 'failed', settlement: 'confirmed_foreground', exitCode: tests?.status === 'passed' ? 0 : 1, exitSignal: null, durationMs: 1,
      stdout, stderr: '', ...(tests ? { tests } : {}) }, settledAt: 2 };
  await record(run); return run;
};

test('B4 wiring: the model sees only counts plus the first failure name and message, at most 500 chars', async () => {
  const tests = sampleTests();
  const view = modelTestResults(tests);
  assert.deepEqual(view, { status: 'failed', counts: { tests: 2, passed: 1, failed: 1, skipped: 0, todo: 0, cancelled: 0 }, firstFailure: { name: 'subtracts', message: 'Expected 1 to equal 2' } });
  // Huge name and message (and many more failures): still bounded, never other names, expected/actual or the report.
  const big = parseBuildTestReport(Array.from({ length: 40 }, (_, i) => JSON.stringify({ k: 'test', name: 'n'.repeat(190) + i, r: 'fail', error: { message: '"\\\n'.repeat(400), expected: 'E', actual: 'A' } })).join('\n'), { argv, runStatus: 'failed' });
  const bigView = modelTestResults(big);
  assert.ok([...JSON.stringify(bigView)].length <= BUILD_MODEL_TESTS_CHARS, JSON.stringify(bigView).length + ' chars');
  assert.equal(bigView.status, 'did-not-complete'); assert.equal(bigView.reason, 'no_end_line');
  assert.ok(!/moreFailures|expected|actual|omitted|commandKey|reporterSha256|malformed/.test(JSON.stringify(bigView)));
  // Host paths in a message are cut to project-relative text.
  const pathy = { ...tests, firstFailure: { ...tests.firstFailure!, message: 'at /Users/someone/job/candidate/app/a.test.js:7' } };
  assert.equal(modelTestResults(pathy, '/Users/someone/job/candidate').firstFailure?.message, 'at app/a.test.js:7');
  // A passing run: counts only.
  const ok = parseBuildTestReport(JSON.stringify({ k: 'end', success: true, counts: { tests: 3, passed: 3, failed: 0, skipped: 0, todo: 0, cancelled: 0 } }), { argv, runStatus: 'passed' });
  assert.deepEqual(modelTestResults(ok), { status: 'passed', counts: { tests: 3, passed: 3, failed: 0, skipped: 0, todo: 0, cancelled: 0 } });
});

test('C4 draft and check boundaries wrap existing effects and keep settled RUN custody', async()=>{
  const calls:string[]=[];
  const f=await loop([{action:'CREATE',path:'app/code.js',text:'export const value = 1;\n'},
    {action:'RUN',argv:['app/code.js']},{action:'FINAL',summary:'done'}],{
    editWorktree:async (action,_signal,execute)=>{calls.push(action);return execute();},
    runBoundCheck:async (_signal,execute)=>{calls.push('RUN');return execute();}, run:settledRun(),
  });
  try{
    assert.equal(f.error,undefined);
    assert.deepEqual(calls,['CREATE','RUN']);
    assert.equal(await fs.readFile(path.join(f.root,'app/code.js'),'utf8'),'export const value = 1;\n');
    assert.equal(f.saved.at(-1)?.runs?.[0]?.state,'settled');
  }finally{await f.cleanup();}
});

test('B4 wiring: the RUN tool result carries the bounded tests view; script RUNs and old runs are unchanged', async () => {
  const f = await loop([{ action: 'RUN', argv: ['--test', 'app/a.test.js'] }, { action: 'FINAL', summary: 'done' }], { run: settledRun(sampleTests()) });
  try {
    assert.equal(f.error, undefined);
    const r = f.results[0].result;
    assert.deepEqual(r.tests, modelTestResults(sampleTests(), f.root));
    assert.ok([...JSON.stringify(r.tests)].length <= BUILD_MODEL_TESTS_CHARS);
    assert.equal(r.stdout, 'spec tail');
    // The full structured result is still persisted for the UI.
    assert.deepEqual(f.saved.at(-1)!.runs![0].result!.tests, sampleTests());
  } finally { await f.cleanup(); }
  const g = await loop([{ action: 'RUN', argv: ['app/x.js'] }, { action: 'FINAL', summary: 'done' }], { run: settledRun() });
  try { assert.equal(g.error, undefined); assert.equal(Object.hasOwn(g.results[0].result, 'tests'), false); } finally { await g.cleanup(); }
});

test('failed Node tests receive an import repair hint only for recognized runtime errors', async () => {
  const missing = (module: string, name: string) =>
    `SyntaxError: The requested module '${module}' does not provide an export named '${name}'`;
  const vmImport = "import { runInNewContext } from 'node:vm';";
  for (const [output, expected] of [
    [missing('node:vm', 'VM'), vmImport],
    [missing('node:path', 'joinPath'), 'Use an exported Node API'],
    ['  ReferenceError: require is not defined', 'use a top-level import'],
    [missing('./local.js', 'VM'), undefined],
    [missing('node:not-a-module', 'Thing'), undefined],
    ['assertion failed', undefined],
  ] as const) {
    const f = await loop([{ action: 'RUN', argv }, { action: 'FINAL', summary: 'done' }], {
      run: settledRun(sampleTests(), output),
    });
    try {
      assert.equal(f.error, undefined);
      const actual = f.results[0].result;
      assert.equal(actual.stdout, output);
      assert.equal(actual.status, 'failed');
      if (expected) assert.ok(actual.next?.includes(expected), `${output} => ${actual.next}`);
      else assert.equal(actual.next, undefined);
    } finally { await f.cleanup(); }
  }
});

const failureMatrix = Array.from({ length: 72 }, (_, n) =>
  `| case-${n} | create(${n}, 0, ${n+1}) | adjust(+1) | snapshot() -> [${n},1,${n+1}] |`).join('\n');
const projectNotes = '# Required transition cases\n| case | initial | action | expected |\n' + failureMatrix;
const noisyOutput = Array.from({ length: 45 }, (_, n) =>
  `  at TestContext.<anonymous> (app/state.test.js:${n + 1}:18)\n    + actual - expected: [${n},1,7]`).join('\n').slice(-2048);

test('B4 wiring: compaction preserves the latest failed test for the next repair turn when it fits', async () => {
  const tests = sampleTests();
  const actions = () => [{ action: 'RUN', argv }, { action: 'FINAL', summary: 'done' }];
  let omissionOnlyWindow = 0;
  for (const expected of ['full', 'bounded', 'omitted'] as const) {
    const tail = expected === 'full' ? '' : noisyOutput;
    const capacity = expected === 'omitted' ? omissionOnlyWindow : 8192;
    const f = await loop(actions(), { run: settledRun(tests, tail), contextWindow: capacity,
      projectInstructions: async () => ({ text: projectNotes }) });
    try {
      assert.equal(f.error, undefined);
      assert.equal(f.calls.length, 2);
      if (expected === 'full') {
        // Allow the pinned messages, the reply reservation and only a generic omission.
        const initialTokens = Math.ceil(Buffer.byteLength(JSON.stringify(f.calls[0])) / 3);
        omissionOnlyWindow = initialTokens + f.saved[0]!.limits.turnTokens + 130;
      }
      const next = f.calls[1]!;
      assert.equal(JSON.parse(next[1]!.content).task, 'task');
      assert.equal(JSON.parse(next[2]!.content).text, projectNotes);
      const feedback = JSON.parse(next.at(-1)!.content);
      if (expected === 'omitted') {
        assert.equal(feedback.summary, 'RUN failed (exit 1).');
        assert.match(feedback.content, /body omitted/);
      } else {
        assert.deepEqual(feedback.result.tests, modelTestResults(tests, f.root));
        assert.equal(feedback.result.exitCode, 1);
        assert.equal(feedback.result.stdout, expected === 'full' ? tail : undefined);
      }
      if (expected === 'bounded') assert.doesNotMatch(next.at(-1)!.content, /TestContext|spec tail/);
      const stored = f.saved.at(-1)!.runs![0]!.result!;
      assert.equal(stored.stdout, tail);
      assert.deepEqual(stored.tests, tests);
    } finally { await f.cleanup(); }
  }
});

const tmpFile = async (bytes: string | Buffer) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'build-wiring-report-')));
  const file = path.join(dir, 'zeroos-test-results.jsonl'); await fs.writeFile(file, bytes);
  return { file, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
};

test('B4 wiring LOW: the report is streamed in chunks and matches the whole-buffer parse across chunk boundaries', async () => {
  const pass = (name: string) => JSON.stringify({ k: 'test', r: 'pass', name }) + '\n';
  const fail = (name: string) => JSON.stringify({ k: 'test', r: 'fail', name, error: { message: 'm' } }) + '\n';
  const endLine = (n: number) => JSON.stringify({ k: 'end', success: false, counts: { tests: n, passed: 0, failed: n, skipped: 0, todo: 0, cancelled: 0 } });
  // Lines straddle every chunk boundary; one over-long line spans several chunks; multi-byte names cross a boundary.
  const parts: string[] = [];
  let size = 0;
  for (let i = 0; size < 3 * BUILD_TEST_REPORT_CHUNK + 5000; i++) { const l = i % 7 === 0 ? fail('é😀'.repeat(i % 50) + i) : pass('p'.repeat(i % 300) + i); parts.push(l); size += Buffer.byteLength(l); }
  parts.splice(5, 0, JSON.stringify({ k: 'test', r: 'fail', name: 'hidden', pad: 'x'.repeat(3 * BUILD_TEST_REPORT_CHUNK) }) + '\n');
  for (const tail of [endLine(9) + '\n', endLine(9), 'not json', '']) {
    const text = parts.join('') + tail;
    const f = await tmpFile(text);
    try {
      const streamed = await readBuildTestResults(f.file, argv, 'failed');
      assert.deepEqual(streamed, parseBuildTestReport(Buffer.from(text), { argv, runStatus: 'failed' }), JSON.stringify(tail));
      assert.ok(streamed.malformedLines >= 1, 'over-long line is malformed');
      assert.ok(!streamed.moreFailures.includes('hidden') && streamed.firstFailure?.name !== 'hidden', 'over-long line is never parsed');
    } finally { await f.cleanup(); }
  }
});

test('B4 wiring LOW: the line cap stops the streamed read; reportBytes is the file size', async () => {
  const end = JSON.stringify({ k: 'end', success: true, counts: { tests: 0, passed: 0, failed: 0, skipped: 0, todo: 0, cancelled: 0 } });
  const text = '\n'.repeat(BUILD_TEST_RESULT_LIMITS.lines) + end + '\n' + '\n'.repeat(4 * BUILD_TEST_REPORT_CHUNK);
  const f = await tmpFile(text);
  try {
    const r = await readBuildTestResults(f.file, argv, 'passed');
    assert.deepEqual([r.status, r.reason, r.reportBytes], ['did-not-complete', 'report_too_large', Buffer.byteLength(text)]);
  } finally { await f.cleanup(); }
});

test('B4 wiring LOW: cancelled names never enter moreFailures or the model view', async () => {
  const lines = [{ k: 'test', r: 'fail', name: 'first', error: { message: 'boom' } },
    ...Array.from({ length: 30 }, (_, i) => ({ k: 'test', r: 'cancelled', name: 'cancelled' + i })),
    { k: 'test', r: 'fail', name: 'second', error: { message: 'x' } }].map(l => JSON.stringify(l)).join('\n');
  const f = await tmpFile(lines);
  try {
    const r = await readBuildTestResults(f.file, argv, 'failed');
    assert.deepEqual(r.moreFailures, ['second']);
    assert.equal(r.counts.cancelled, 30);
    assert.ok(!JSON.stringify(modelTestResults(r)).includes('cancelled0'));
  } finally { await f.cleanup(); }
});

test('B4 wiring LOW: non-absolute report paths are a BuildRunRefusal, not a plain Error', async () => {
  await assert.rejects(readBuildTestResults('output/zeroos-test-results.jsonl', argv, 'passed'), (e: unknown) => e instanceof BuildRunRefusal && (e as Error).message === 'BUILD_RUN_REPORTER');
});
