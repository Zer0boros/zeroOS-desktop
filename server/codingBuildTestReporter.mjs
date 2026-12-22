// zeroOS Build RUN test reporter (pinned by BUILD_TEST_REPORTER_SHA256 in codingBuildRun.ts).
// One JSON object per line: a 'test' line per leaf test, then one 'end' line from the final summary.
// A missing 'end' line means the run did not complete. Plain Node built-ins only.
import { Buffer } from 'node:buffer';
import path from 'node:path';
import process from 'node:process';
import { inspect } from 'node:util';
const cut = (v, n) => { const s = typeof v === 'string' ? v : inspect(v, { depth: 3, breakLength: Infinity, maxArrayLength: 20, maxStringLength: n });
  return Buffer.byteLength(s) <= n ? s : Buffer.from(s).subarray(0, n).toString('utf8').replace(/\uFFFD$/, '') + '…'; };
const rel = file => { if (typeof file !== 'string') return null; const r = path.relative(process.cwd(), file); return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : path.basename(file); };
export default async function* buildTestReporter(source) {
  // Node emits per-file summaries for registered tests. A successful empty module
  // or a script with only top-level assertions contributes only to the global count.
  let registeredPassed = 0;
  for await (const { type, data } of source) {
    if (type === 'test:summary') {
      if (data.file === undefined) yield JSON.stringify({ k: 'end', counts: data.counts, success: data.success, registeredPassed }) + '\n';
      else registeredPassed += data.counts.passed;
      continue;
    }
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const error = data.details?.error, cause = error?.cause, kind = error?.failureType;
    const suite = data.details?.type === 'suite'; // a skipped suite or a suite-level failure (hook, load) is kept
    if (suite && !(type === 'test:fail' ? kind !== 'subtestsFailed' : data.skip !== undefined)) continue;
    const r = type === 'test:pass' ? (data.skip !== undefined ? 'skip' : data.todo !== undefined ? 'todo' : 'pass') : kind === 'cancelledByParent' ? 'cancelled' : 'fail';
    const line = { k: 'test', r, name: cut(String(data.name), 256), file: rel(data.file), line: data.line ?? null, nesting: data.nesting, ...(suite ? { suite: true } : {}) };
    if (r === 'fail') {
      const message = cause?.message ?? (typeof cause === 'string' ? cause : error?.message);
      line.error = { failureType: kind ?? null, message: cut(String(message ?? ''), 1024), code: cause?.code ?? error?.code ?? null };
      if (cause !== null && typeof cause === 'object' && 'expected' in cause) {
        Object.assign(line.error, { expected: cut(cause.expected, 512), actual: cut(cause.actual, 512), operator: cause.operator ?? null });
      }
    }
    yield JSON.stringify(line) + '\n';
  }
}
