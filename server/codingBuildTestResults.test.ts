import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { BUILD_RUN_LIMITS, BUILD_TEST_REPORTER_SHA256, BUILD_TEST_RESULT_LIMITS, BUILD_TEST_REPORT_FILE, BuildRunRefusal, buildRunVerifiedExecArgv, buildTestCommandKey,
  parseBuildTestReport, parseRunArgv, readBuildTestResults, stageBuildTestReporter, verifyStagedBuildTestReporter } from './codingBuildRun.js';

const roots: string[] = [];
after(async () => { for (const root of roots) await fs.rm(root, { recursive: true, force: true }); });
const reporterFile = path.join(import.meta.dirname, 'codingBuildTestReporter.mjs');
const NODE_ENV = { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' };

/** A job-shaped layout: candidate (cwd, the snapshot), runtime (pinned reporter), output (results file). */
async function job(files: Record<string, string>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'b4-job-'));
  roots.push(root);
  const dirs = { candidate: path.join(root, 'candidate'), runtime: path.join(root, 'runtime'), output: path.join(root, 'output') };
  for (const dir of Object.values(dirs)) await fs.mkdir(dir);
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dirs.candidate, name)), { recursive: true });
    await fs.writeFile(path.join(dirs.candidate, name), text);
  }
  const staged = await stageBuildTestReporter(dirs.runtime, dirs.output);
  return { ...dirs, staged };
}
async function runTests(files: Record<string, string>, argv = ['--test', ...Object.keys(files)]) {
  const j = await job(files);
  const exec = await buildRunVerifiedExecArgv(parseRunArgv(argv, () => true), j.staged);
  const r = spawnSync(process.execPath, exec, { cwd: j.candidate, env: NODE_ENV, encoding: 'utf8', timeout: 60000 });
  const runStatus = r.status === 0 ? 'passed' as const : 'failed' as const;
  return { j, exec, stdout: r.stdout, exit: r.status, results: await readBuildTestResults(j.staged.destination, argv, runStatus, j.staged) };
}
const T = (body: string) => `const { test, describe } = require('node:test');\nconst assert = require('node:assert');\n${body}\n`;

test('the pinned reporter hash matches the shipped reporter file', async () => {
  assert.equal(createHash('sha256').update(await fs.readFile(reporterFile)).digest('hex'), BUILD_TEST_REPORTER_SHA256);
});

test('all passing: counts from the end line, status passed, spec stays on stdout', async () => {
  const { results, stdout, exec, j } = await runTests({ 'app/a.test.js': T("test('one', () => {});\ntest('two', () => assert.equal(1, 1));") });
  assert.equal(results.status, 'passed');
  assert.equal(results.reason, 'complete');
  assert.equal(results.countsFrom, 'summary');
  assert.deepEqual(results.counts, { tests: 2, passed: 2, failed: 0, skipped: 0, todo: 0, cancelled: 0 });
  assert.equal(results.firstFailure, null);
  assert.equal(results.malformedLines, 0);
  assert.match(stdout, /✔ one/);
  assert.doesNotMatch(stdout, /"k":"end"/, 'JSON lines never go to the human stdout tail');
  // The results file lives in the job output dir, outside the candidate snapshot.
  assert.equal(path.dirname(j.staged.destination), j.output);
  assert.equal(await fs.stat(path.join(j.candidate, BUILD_TEST_REPORT_FILE)).catch(() => null), null);
  assert.deepEqual(exec.slice(4), ['--test', 'app/a.test.js']);
});

test('a test module with a missing Node export leaves a complete failed report', async () => {
  const { exit, results, stdout } = await runTests({
    'app/broken.test.js': "import { VM } from 'node:vm';\nimport { test } from 'node:test';\ntest('never starts', () => new VM());\n",
  });
  assert.notEqual(exit, 0);
  assert.equal(results.status, 'failed');
  assert.equal(results.reason, 'complete');
  assert.equal(results.counts.passed, 0);
  assert.equal(results.counts.failed, 1);
  assert.equal(results.firstFailure?.file, 'app/broken.test.js');
  assert.match(stdout, /does not provide an export named 'VM'/);
});

test('failure with expected/actual: first failure in full, relative file, bounded fields', async () => {
  const { results } = await runTests({ 'app/b.test.js': T("test('ok', () => {});\ntest('adds', () => assert.strictEqual(1 + 1, 3));\ntest('deep', () => assert.deepStrictEqual({ a: 1 }, { a: 2 }));") });
  assert.equal(results.status, 'failed');
  assert.deepEqual(results.counts, { tests: 3, passed: 1, failed: 2, skipped: 0, todo: 0, cancelled: 0 });
  const f = results.firstFailure!;
  assert.equal(f.name, 'adds');
  assert.equal(f.file, 'app/b.test.js');
  assert.equal(f.line, 4);
  assert.equal(f.expected, '3');
  assert.equal(f.actual, '2');
  assert.equal(f.operator, 'strictEqual');
  assert.equal(f.code, 'ERR_ASSERTION');
  assert.match(f.message, /strictly equal/);
  assert.deepEqual(results.moreFailures, ['deep']);
  assert.ok(!JSON.stringify(results).includes(os.tmpdir()), 'no host paths in the structured result');
});

test('skipped suites, skips and todos are counted and do not fail the run', async () => {
  const { results } = await runTests({ 'c.test.js': T(`test('ok', () => {});
test.skip('later', () => {});
test.todo('someday');
describe.skip('whole suite', () => { test('inner a', () => {}); test('inner b', () => {}); });
describe('kept', () => { test('nested', () => {}); });`) });
  assert.equal(results.status, 'passed');
  assert.equal(results.counts.skipped, 1);
  assert.equal(results.counts.todo, 1);
  assert.equal(results.counts.failed, 0);
  assert.equal(results.counts.passed, 2);
});

test('crash mid-run (runner killed, no end line) is did-not-complete, never passed', async () => {
  const files = { 'd.test.js': T("test('first', () => {});\ntest('second', () => {});\ntest('hangs', () => new Promise(() => setInterval(() => {}, 1000)));") };
  const j = await job(files);
  const argv = ['--test', 'd.test.js'];
  const child = spawn(process.execPath, await buildRunVerifiedExecArgv(argv, j.staged), { cwd: j.candidate, env: NODE_ENV, stdio: 'ignore', detached: true });
  const closed = once(child, 'close');
  const started = Date.now();
  while (Date.now() - started < 30000) {
    const text = await fs.readFile(j.staged.destination, 'utf8').catch(() => '');
    if ((text.match(/"r":"pass"/g) ?? []).length >= 2) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  process.kill(-child.pid!, 'SIGKILL');
  await closed;
  for (const runStatus of [undefined, 'passed', 'failed', 'timed_out'] as const) {
    const results = await readBuildTestResults(j.staged.destination, argv, runStatus);
    assert.equal(results.status, 'did-not-complete', String(runStatus));
    assert.equal(results.countsFrom, 'lines');
    assert.equal(results.counts.passed, 2);
  }
  assert.equal((await readBuildTestResults(j.staged.destination, argv, 'timed_out')).reason, 'run_not_settled');
  assert.equal((await readBuildTestResults(j.staged.destination, argv)).reason, 'no_end_line');
});

test('a settled end line does not pass a run that was not settled, and a failed exit never passes', () => {
  const end = '{"k":"end","counts":{"tests":1,"passed":1,"failed":0,"skipped":0,"todo":0,"cancelled":0},"success":true}\n';
  assert.equal(parseBuildTestReport(end, { argv: ['--test', 'a.test.js'], runStatus: 'passed' }).status, 'passed');
  const fromSummary = parseBuildTestReport(end, { argv: ['--test', 'a.test.js'], runStatus: 'passed' });
  assert.deepEqual([fromSummary.countsFrom, fromSummary.counts.tests, fromSummary.counts.passed], ['summary', 1, 1], 'the end line is authoritative over line tallies');
  assert.equal(parseBuildTestReport(end, { argv: ['--test', 'a.test.js'], runStatus: 'failed' }).status, 'failed');
  for (const s of ['cancelled', 'timed_out', 'limit_exceeded', 'unknown', 'unavailable', 'not_started'] as const)
    assert.equal(parseBuildTestReport(end, { argv: ['--test', 'a.test.js'], runStatus: s }).status, 'did-not-complete');
  assert.equal(parseBuildTestReport('', { argv: ['--test', 'a.test.js'], runStatus: 'passed' }).status, 'did-not-complete');
});

test('output far beyond the 2 KiB tail is still counted exactly; failing names capped at 20 more', async () => {
  const body = [`for (let i = 0; i < 300; i++) test('passing case number ' + i + ' ' + 'x'.repeat(60), () => { console.log('noise '.repeat(20)); });`,
    `for (let i = 0; i < 30; i++) test('failing case ' + i, () => assert.equal(i, -1));`].join('\n');
  const { results, stdout } = await runTests({ 'e.test.js': T(body) });
  assert.ok(Buffer.byteLength(stdout) > 20 * BUILD_RUN_LIMITS.tailBytes, 'stdout is well past the tail cut');
  assert.equal(results.status, 'failed');
  assert.deepEqual(results.counts, { tests: 330, passed: 300, failed: 30, skipped: 0, todo: 0, cancelled: 0 });
  assert.equal(results.firstFailure?.name, 'failing case 0');
  assert.equal(results.moreFailures.length, 20);
  assert.equal(results.moreFailures[0], 'failing case 1');
  assert.equal(results.omittedFailures, 9);
});

test('malformed lines are tolerated and counted; oversized fields are bounded', () => {
  const big = 'y'.repeat(5000);
  const text = [
    'not json', '[1,2]', '{"k":"what"}', '{"k":"test","r":"weird","name":"n"}',
    JSON.stringify({ k: 'test', r: 'fail', name: big, file: '/abs/host/path/x.test.js', line: 3, error: { message: big, expected: big, actual: 'a\u0000b' } }),
    JSON.stringify({ k: 'test', r: 'fail', name: 'second', file: '../escape.test.js' }),
    '{"k":"end","counts":{"tests":"2"},"success":false}',
    '{"k":"test","r":"pass","name":"truncated li',
  ].join('\n');
  const r = parseBuildTestReport(text, { argv: ['--test', 'x.test.js'] });
  assert.equal(r.malformedLines, 6);
  assert.equal(r.status, 'did-not-complete');
  assert.equal(r.counts.failed, 2);
  const f = r.firstFailure!;
  assert.ok(Buffer.byteLength(f.name) <= BUILD_TEST_RESULT_LIMITS.name + 3);
  assert.ok(Buffer.byteLength(f.message) <= BUILD_TEST_RESULT_LIMITS.message + 3);
  assert.ok(Buffer.byteLength(f.expected!) <= BUILD_TEST_RESULT_LIMITS.value + 3);
  assert.equal(f.actual, 'a\\0b');
  assert.equal(f.file, 'x.test.js', 'absolute host paths reduce to a basename');
  assert.deepEqual(r.moreFailures, ['second']);
  assert.ok(Buffer.byteLength(JSON.stringify(r)) <= BUILD_TEST_RESULT_LIMITS.resultBytes);
});

test('worst-case structured result stays within resultBytes (history budget)', () => {
  // Every field is far over its clip limit, while each line stays under lineBytes (longer lines are now malformed, never parsed).
  const huge = '\u{1F600}'.repeat(480), file = 'd/'.repeat(400) + 'x.test.js';
  const line = (name: string) => JSON.stringify({ k: 'test', r: 'fail', name, file, line: 1, error: { failureType: huge, message: huge, code: huge, expected: huge, actual: huge, operator: huge } });
  const text = Array.from({ length: 50 }, (_, i) => line(i + huge)).join('\n');
  assert.ok(Buffer.byteLength(line('49' + huge)) <= BUILD_TEST_RESULT_LIMITS.lineBytes);
  const r = parseBuildTestReport(text, { argv: Array.from({ length: 17 }, () => 'a'.repeat(500) + '.js'), runStatus: 'failed' });
  assert.equal(r.moreFailures.length, 20);
  assert.equal(r.omittedFailures, 29);
  assert.ok(Buffer.byteLength(JSON.stringify(r)) <= BUILD_TEST_RESULT_LIMITS.resultBytes, String(Buffer.byteLength(JSON.stringify(r))));
});

test('report file: missing, symlinked and oversized reports are did-not-complete', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'b4-read-'));
  roots.push(root);
  const argv = ['--test', 'a.test.js'];
  assert.equal((await readBuildTestResults(path.join(root, 'none.jsonl'), argv, 'passed')).reason, 'no_report');
  const real = path.join(root, 'real.jsonl');
  await fs.writeFile(real, '{"k":"end","counts":{"tests":0,"passed":0,"failed":0,"skipped":0,"todo":0,"cancelled":0},"success":true}\n');
  await fs.symlink(real, path.join(root, 'link.jsonl'));
  const linked = await readBuildTestResults(path.join(root, 'link.jsonl'), argv, 'passed');
  assert.deepEqual([linked.status, linked.reason], ['did-not-complete', 'report_unsafe']);
  const huge = path.join(root, 'huge.jsonl');
  await fs.writeFile(huge, '');
  await fs.truncate(huge, 8 * 1024 * 1024 + 1);
  const large = await readBuildTestResults(huge, argv, 'passed');
  assert.deepEqual([large.status, large.reason], ['did-not-complete', 'report_too_large']);
});

test('a reporter whose bytes differ from the pin is refused before any run', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'b4-pin-'));
  roots.push(root);
  for (const dir of ['runtime', 'output', 'runtime2']) await fs.mkdir(path.join(root, dir));
  const tampered = path.join(root, 'reporter.mjs');
  await fs.writeFile(tampered, (await fs.readFile(reporterFile, 'utf8')) + '\n// changed\n');
  await assert.rejects(stageBuildTestReporter(path.join(root, 'runtime'), path.join(root, 'output'), tampered),
    (error: unknown) => error instanceof BuildRunRefusal && error.message === 'BUILD_RUN_REPORTER');
  assert.deepEqual(await fs.readdir(path.join(root, 'runtime')), [], 'nothing staged on refusal');
  const ok = await stageBuildTestReporter(path.join(root, 'runtime2'), path.join(root, 'output'));
  assert.equal(createHash('sha256').update(await fs.readFile(ok.reporter)).digest('hex'), BUILD_TEST_REPORTER_SHA256);
  assert.equal((await fs.stat(ok.reporter)).mode & 0o777, 0o400);
});

test('the model RUN argv stays closed: reporter flags are refused, only the engine adds them', async () => {
  const allowed = () => true;
  for (const argv of [
    ['--test-reporter=spec', 'a.test.js'], ['--test-reporter-destination=/tmp/x', 'a.test.js'],
    ['--test', '--test-reporter=./steal.mjs', 'a.test.js'], ['--test', 'a.test.js', '--test-reporter-destination=out.jsonl'],
    ['--test', 'a.test.js', '--test-reporter', 'r.mjs'], ['--test-reporter=r.mjs'], ['--import=r.mjs', 'a.js'],
  ]) assert.throws(() => parseRunArgv(argv, allowed), (e: unknown) => e instanceof BuildRunRefusal, JSON.stringify(argv));
  const { staged } = await job({});
  const exec = await buildRunVerifiedExecArgv(parseRunArgv(['--test', 'a.test.js'], allowed), staged);
  assert.deepEqual(exec, ['--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=' + pathToFileURL(staged.reporter).href,
    '--test-reporter-destination=' + staged.destination, '--test', 'a.test.js']);
  assert.throws(() => parseRunArgv(exec, allowed), BuildRunRefusal, 'an engine argv could never come from the model');
  // Script mode gets no reporter; flag-like words after the script are the script's own arguments.
  assert.deepEqual(await buildRunVerifiedExecArgv(parseRunArgv(['app.js', '--test-reporter=x'], allowed), staged), ['app.js', '--test-reporter=x']);
});

test('command key is stable per argv and distinct across commands', () => {
  const a = buildTestCommandKey(['--test', 'a.test.js']);
  assert.match(a, /^cmd_[a-f0-9]{32}$/);
  assert.equal(a, buildTestCommandKey(['--test', 'a.test.js']));
  assert.notEqual(a, buildTestCommandKey(['--test', 'b.test.js']));
  assert.notEqual(a, buildTestCommandKey(['--test', 'a.test.js', 'b.test.js']));
});

// ---- B4 follow-up: exec-time pin, bounded line scan, closed refusals, cancelled names ----
const isReporterRefusal = (error: unknown) => error instanceof BuildRunRefusal && error.message === 'BUILD_RUN_REPORTER';

test('the reporter pin is re-checked at exec time: any swap after staging refuses RUN', async () => {
  const argv = ['--test', 'a.test.js'];
  const swaps: Record<string, (file: string) => Promise<void>> = {
    'tampered bytes': async file => { await fs.unlink(file); await fs.writeFile(file, (await fs.readFile(reporterFile, 'utf8')) + '//x\n', { mode: 0o400 }); },
    // A different file with the pinned bytes, renamed over the staged one (distinct inode guaranteed: created first).
    'same bytes, other inode renamed in': async file => { const other = file + '.other'; await fs.writeFile(other, await fs.readFile(reporterFile), { mode: 0o400 }); await fs.rename(other, file); },
    'symlink to the pinned source': async file => { await fs.unlink(file); await fs.symlink(reporterFile, file); },
    'made writable': async file => { await fs.chmod(file, 0o600); },
    'hard-linked': async file => { await fs.link(file, file + '.second'); },
    'removed': async file => { await fs.unlink(file); },
  };
  for (const [label, swap] of Object.entries(swaps)) {
    const j = await job({});
    assert.deepEqual((await buildRunVerifiedExecArgv(argv, j.staged)).slice(-2), argv, label + ': untouched passes');
    await swap(j.staged.reporter);
    await assert.rejects(buildRunVerifiedExecArgv(argv, j.staged), isReporterRefusal, label);
    await assert.rejects(verifyStagedBuildTestReporter(j.staged), isReporterRefusal, label);
    // Script mode never loads the reporter, so it is not gated on it.
    assert.deepEqual(await buildRunVerifiedExecArgv(['app.js'], j.staged), ['app.js']);
  }
});

test('a reporter changed during the run makes its report reporter_changed, never passed', async () => {
  const end = '{"k":"end","counts":{"tests":1,"passed":1,"failed":0,"skipped":0,"todo":0,"cancelled":0},"success":true}\n';
  const argv = ['--test', 'a.test.js'];
  const j = await job({});
  await fs.writeFile(j.staged.destination, end);
  assert.equal((await readBuildTestResults(j.staged.destination, argv, 'passed', j.staged)).status, 'passed');
  const other = j.staged.reporter + '.other';
  await fs.writeFile(other, (await fs.readFile(reporterFile, 'utf8')) + '//swapped\n', { mode: 0o400 });
  await fs.rename(other, j.staged.reporter);
  const r = await readBuildTestResults(j.staged.destination, argv, 'passed', j.staged);
  assert.deepEqual([r.status, r.reason, r.counts.passed], ['did-not-complete', 'reporter_changed', 0]);
});

test('hand-built or relative staged paths are BuildRunRefusal, not a plain Error', async () => {
  const j = await job({});
  for (const staged of [{ ...j.staged, reporter: 'runtime/zeroos-test-reporter.mjs' }, { ...j.staged, destination: 'out.jsonl' },
    { ...j.staged, reporter: path.join(path.dirname(j.staged.reporter), 'other.mjs') }, { ...j.staged, destination: path.join(j.output, 'other.jsonl') },
    { ...j.staged, ino: Number.NaN }]) await assert.rejects(verifyStagedBuildTestReporter(staged), isReporterRefusal, JSON.stringify(staged));
  await assert.rejects(buildRunVerifiedExecArgv(['--test', 'a.test.js'], { reporter: 'r.mjs', destination: '/o/x', dev: 1, ino: 1 }), isReporterRefusal);
  await assert.rejects(buildRunVerifiedExecArgv(['--test', 'a.test.js'], { reporter: '/r.mjs', destination: 'x', dev: 1, ino: 1 }), isReporterRefusal);
  await assert.rejects(stageBuildTestReporter('runtime', j.output), isReporterRefusal);
  await assert.rejects(stageBuildTestReporter(j.runtime, 'output'), isReporterRefusal);
});

test('cancelled tests are counted but never crowd real failure names out of moreFailures', () => {
  const t = (r: string, name: string) => JSON.stringify({ k: 'test', r, name, file: 'a.test.js', line: 1, ...(r === 'fail' ? { error: { message: 'm' } } : {}) });
  const text = [t('fail', 'first'), ...Array.from({ length: 25 }, (_, i) => t('cancelled', 'cancelled ' + i)), t('fail', 'second'), t('fail', 'third')].join('\n');
  const r = parseBuildTestReport(text, { argv: ['--test', 'a.test.js'] });
  assert.equal(r.firstFailure?.name, 'first');
  assert.deepEqual(r.moreFailures, ['second', 'third']);
  assert.equal(r.omittedFailures, 0);
  assert.equal(r.counts.cancelled, 25);
  const onlyCancelled = parseBuildTestReport(t('cancelled', 'c'), { argv: ['--test', 'a.test.js'] });
  assert.deepEqual([onlyCancelled.firstFailure, onlyCancelled.moreFailures], [null, []]);
});

test('report scan is line-bounded: over-long lines are malformed unparsed, too many lines is report_too_large', () => {
  const argv = ['--test', 'a.test.js'];
  const end = '{"k":"end","counts":{"tests":1,"passed":1,"failed":0,"skipped":0,"todo":0,"cancelled":0},"success":true}';
  // A valid end line padded past lineBytes is never JSON-parsed, so it cannot settle the run.
  const padded = end.slice(0, -1) + ' '.repeat(BUILD_TEST_RESULT_LIMITS.lineBytes) + '}';
  const long = parseBuildTestReport(padded + '\n', { argv, runStatus: 'passed' });
  assert.deepEqual([long.status, long.reason, long.malformedLines], ['did-not-complete', 'no_end_line', 1]);
  // More lines than the cap (blank ones count) fails closed even with a good end line after them.
  const flood = parseBuildTestReport('\n'.repeat(BUILD_TEST_RESULT_LIMITS.lines) + end + '\n', { argv, runStatus: 'passed' });
  assert.deepEqual([flood.status, flood.reason], ['did-not-complete', 'report_too_large']);
  // Exactly at the cap still parses; Buffer and string inputs agree; CRLF and a trailing line without newline are fine.
  const atCap = parseBuildTestReport('\n'.repeat(BUILD_TEST_RESULT_LIMITS.lines - 1) + end, { argv, runStatus: 'passed' });
  assert.deepEqual([atCap.status, atCap.reason], ['passed', 'complete']);
  const crlf = end + '\r\n';
  assert.deepEqual(parseBuildTestReport(Buffer.from(crlf), { argv, runStatus: 'passed' }), parseBuildTestReport(crlf, { argv, runStatus: 'passed' }));
  // A multi-byte character split across nothing: lines are decoded whole, so UTF-8 names survive.
  const named = parseBuildTestReport(JSON.stringify({ k: 'test', r: 'fail', name: 'é\u{1F600}', error: {} }), { argv });
  assert.equal(named.firstFailure?.name, 'é\u{1F600}');
});

test('a near-limit 8 MiB report of genuine lines is read and counted exactly', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'b4-big-'));
  roots.push(root);
  const line = JSON.stringify({ k: 'test', r: 'pass', name: 'p'.repeat(40), file: 'a.test.js', line: 1, nesting: 0 }) + '\n';
  const n = Math.floor((BUILD_TEST_RESULT_LIMITS.reportBytes - 200) / Buffer.byteLength(line));
  assert.ok(n < BUILD_TEST_RESULT_LIMITS.lines, 'fixture stays under the line cap');
  const end = JSON.stringify({ k: 'end', counts: { tests: n, passed: n, failed: 0, skipped: 0, todo: 0, cancelled: 0 }, success: true }) + '\n';
  const file = path.join(root, BUILD_TEST_REPORT_FILE);
  await fs.writeFile(file, line.repeat(n) + end);
  assert.ok((await fs.stat(file)).size <= BUILD_TEST_RESULT_LIMITS.reportBytes);
  const r = await readBuildTestResults(file, ['--test', 'a.test.js'], 'passed');
  assert.deepEqual([r.status, r.countsFrom, r.counts.passed, r.malformedLines], ['passed', 'summary', n, 0]);
});
