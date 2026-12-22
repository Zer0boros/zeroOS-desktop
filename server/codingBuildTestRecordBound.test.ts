import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BUILD_MODEL_TESTS_CHARS, modelTestResults, parseBuildProgress, type BuildRun } from './codingBuild.js';
import { BUILD_TEST_RESULT_LIMITS, boundBuildTestResults, parseBuildTestReport, readBuildTestResults, recordBuildRunWithTests,
  type BuildTestResults } from './codingBuildRun.js';

// CR REVIEW-B4-WIRING-C308CD10 MED-1 / LOW-1: the persisted tests record and the model view are bounded by serialized size.
const limits = { steps: 32, wallMs: 120000, tokens: 131072, turnTokens: 2048, contextBytes: 131072, responseBytes: 65536,
  fileBytes: 65536, entries: 200, historyBytes: 524288, runs: 40, runTailBytes: 2048 };
const argv = ['--test', 'app/a.test.js'];
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
const run = (tests?: unknown): BuildRun => ({ id: 'br_00000000-0000-4000-8000-000000000002', argv, state: 'settled', at: 1,
  producer: { pid: 1, sec: 1, usec: 1, pgid: 1, incarnation: 'i' }, bundle: '/b',
  result: { status: 'failed', settlement: 'confirmed_foreground', exitCode: 1, exitSignal: null, durationMs: 1, stdout: 'tail', stderr: '',
    receiptSha: 'a'.repeat(64), ...(tests ? { tests } : {}) }, settledAt: 2 } as BuildRun);
/** The real store validator: parseBuildProgress on a progress that holds this run. */
const store = (r: BuildRun) => parseBuildProgress({ version: 1, mode: 'build', limits, chargedTokens: 0,
  steps: [{ n: 1, action: 'RUN', outcome: 'confirmed', summary: 'RUN failed (exit 1).' }], runs: [r] });
// Worst case: every field full of control characters, ANSI colour codes, quotes and backslashes (6x and 2x under JSON).
const nasty = (n: number) => ('\u0001\u001b[31m"\\' + '\u0000\u007f').repeat(n);
const worstReport = () => [
  ...Array.from({ length: 30 }, (_, i) => ({ k: 'test', r: 'fail', name: nasty(60) + i, file: '/job/' + nasty(50), line: 7,
    error: { failureType: nasty(20), message: nasty(200), code: nasty(20), expected: nasty(100), actual: nasty(100), operator: nasty(20) } })),
  { k: 'end', success: false, counts: { tests: 30, passed: 0, failed: 30, skipped: 0, todo: 0, cancelled: 0 } },
].map(l => JSON.stringify(l)).join('\n') + '\n';

test('MED-1: a worst-case report (control chars, ANSI, quotes, backslashes, 30 failures) persists within resultBytes and the store accepts it', async () => {
  const r = parseBuildTestReport(worstReport(), { argv, runStatus: 'failed' });
  assert.ok(bytes(r) <= BUILD_TEST_RESULT_LIMITS.resultBytes, bytes(r) + ' bytes');
  assert.equal(r.status, 'failed'); assert.equal(r.reason, 'complete'); assert.equal(r.counts.failed, 30);
  assert.ok(r.firstFailure, 'the first failure is kept (shrunk), not dropped');
  assert.equal(r.moreFailures.length + r.omittedFailures, 29, 'dropped names are counted, never lost silently');
  assert.doesNotThrow(() => store(run(r)));
  // Same through the streamed file read.
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'build-record-bound-')));
  try {
    const file = path.join(dir, 'zeroos-test-results.jsonl'); await fs.writeFile(file, worstReport());
    const streamed = await readBuildTestResults(file, argv, 'failed');
    assert.deepEqual(streamed, r);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('MED-1: boundBuildTestResults never throws; unshrinkable input becomes did-not-complete/report_unsafe without names', () => {
  const base = parseBuildTestReport(worstReport(), { argv, runStatus: 'failed' });
  const huge: BuildTestResults = { ...base, firstFailure: { ...base.firstFailure!, name: nasty(5000), message: nasty(5000), expected: nasty(5000), actual: nasty(5000) },
    moreFailures: Array.from({ length: 20 }, () => nasty(500)) };
  const bounded = boundBuildTestResults(huge);
  assert.ok(bytes(bounded) <= BUILD_TEST_RESULT_LIMITS.resultBytes);
  assert.doesNotThrow(() => store(run(bounded)));
  // A limit below the fixed fields: the record degrades, never throws and never claims a result.
  const tiny = boundBuildTestResults(huge, 200);
  assert.deepEqual([tiny.status, tiny.reason, tiny.firstFailure, tiny.moreFailures], ['did-not-complete', 'report_unsafe', null, []]);
  assert.deepEqual(tiny.counts, huge.counts);
  // An already small record is unchanged.
  const small = parseBuildTestReport(JSON.stringify({ k: 'test', r: 'fail', name: 'n', error: { message: 'm' } }), { argv, runStatus: 'failed' });
  assert.deepEqual(boundBuildTestResults(small), small);
});

test('MED-1 failure injection: a tests record the store refuses still settles the run with the receipt; other errors propagate', async () => {
  const saved: BuildRun[] = [];
  const record = async (r: BuildRun) => { store(r); saved.push(r); };
  const good = parseBuildTestReport(worstReport(), { argv, runStatus: 'failed' });
  // Bypass the bound: 21 names is over the validator's limit, so the first save throws BUILD_RUN_TESTS.
  const rejected = { ...good, moreFailures: Array.from({ length: 21 }, (_, i) => 'n' + i) };
  assert.throws(() => store(run(rejected)), /BUILD_RUN_TESTS/);
  await recordBuildRunWithTests(record, run(rejected));
  assert.equal(saved.length, 1);
  const kept = saved[0];
  assert.equal(kept.state, 'settled');
  assert.equal(kept.result!.receiptSha, 'a'.repeat(64)); assert.equal(kept.result!.exitCode, 1); assert.equal(kept.result!.stdout, 'tail');
  assert.deepEqual([kept.result!.tests!.status, kept.result!.tests!.reason, kept.result!.tests!.firstFailure], ['did-not-complete', 'report_unsafe', null]);
  assert.deepEqual(kept.result!.tests!.counts, good.counts);
  // A valid record is stored as is; a run without tests is untouched; a non-tests store error is not swallowed.
  await recordBuildRunWithTests(record, run(good)); assert.deepEqual(saved[1].result!.tests, good);
  await recordBuildRunWithTests(record, run()); assert.equal(Object.hasOwn(saved[2].result!, 'tests'), false);
  await assert.rejects(recordBuildRunWithTests(async () => { throw new Error('disk full'); }, run(good)), /disk full/);
});

test('LOW-1: the model view stays <= 500 chars with control-character, ANSI and quote-heavy names and messages', () => {
  const cases: [string, string][] = [[nasty(120), nasty(500)], ['\u0001'.repeat(120), '\u001b'.repeat(640)], ['"'.repeat(200), '\\'.repeat(640)],
    ['\u001b[31mred name\u001b[0m', '\u001b[32mexpected\u001b[0m "a" \u0007 got "b"']];
  for (const [name, message] of cases) {
    const tests = parseBuildTestReport(JSON.stringify({ k: 'test', r: 'fail', name, error: { message } }), { argv, runStatus: 'failed' });
    const view = modelTestResults(tests);
    const text = JSON.stringify(view);
    assert.ok([...text].length <= BUILD_MODEL_TESTS_CHARS, [...text].length + ' chars');
    assert.ok(!/\\u00|\\u001b|\\u0007/.test(text), 'no control characters reach the model: ' + text.slice(0, 80));
  }
  const ansi = modelTestResults(parseBuildTestReport(JSON.stringify({ k: 'test', r: 'fail', name: '\u001b[31mred name\u001b[0m', error: { message: 'a\u0007b' } }), { argv, runStatus: 'failed' }));
  assert.deepEqual(ansi.firstFailure, { name: 'red name', message: 'a b' });
});
