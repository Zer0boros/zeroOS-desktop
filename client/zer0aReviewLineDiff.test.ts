import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeLineDiff, diffCandidateReview, parseCandidateReview, looksBinary,
  DIFF_CONTEXT_LINES, DIFF_MAX_CHARS, DIFF_MAX_LINES, DIFF_MAX_EDIT_DISTANCE, DIFF_REWRITE_THRESHOLD, DIFF_REWRITE_MIN_LINES,
  type LineDiff,
} from '../src/zer0/review/lineDiff';

/** zer0a-review A4: in-house Myers line diff over the server's whole-file review text. */
const lines = (n: number, f = (i: number) => `line ${i + 1}`) => Array.from({length: n}, (_, i) => f(i)).join('\n') + '\n';
const signs = (d: LineDiff) => d.hunks.flatMap(h => h.lines.map(l => (l.kind === 'added' ? '+' : l.kind === 'removed' ? '-' : ' ') + l.text));
/** Applying the diff to the old text must give the new text: every hunk is a valid script. */
function replay(oldText: string, d: LineDiff) {
  const old = oldText ? oldText.replace(/\n$/, '').split('\n') : [];
  const out: string[] = []; let x = 0;
  for (const h of d.hunks) {
    const start = h.oldLines ? h.oldStart - 1 : h.oldStart;
    while (x < start) out.push(old[x++]);
    for (const l of h.lines) { if (l.kind === 'context') { assert.equal(old[x], l.text); out.push(old[x++]); } else if (l.kind === 'removed') { assert.equal(old[x], l.text); x++; } else out.push(l.text); }
  }
  while (x < old.length) out.push(old[x++]);
  return out;
}

test('caps and thresholds are exported, plausible constants', () => {
  assert.equal(DIFF_CONTEXT_LINES, 3);
  assert.ok(DIFF_MAX_CHARS >= 65536 && DIFF_MAX_LINES >= 1000 && DIFF_MAX_EDIT_DISTANCE >= 500);
  assert.equal(DIFF_REWRITE_THRESHOLD, 0.5); assert.ok(DIFF_REWRITE_MIN_LINES > 0);
});

test('identical text: no hunks, zero counts, identical flag', () => {
  const t = lines(20), d = computeLineDiff(t, t);
  assert.equal(d.status, 'M'); assert.equal(d.identical, true); assert.equal(d.added, 0); assert.equal(d.removed, 0);
  assert.deepEqual(d.hunks, []); assert.equal(d.skippedAfter, 20); assert.equal(d.rewritten, false); assert.equal(d.countsExact, true);
});

test('empty sides: added file, deleted file, empty new file', () => {
  const a = computeLineDiff(null, 'a\nb\n');
  assert.equal(a.status, 'A'); assert.equal(a.added, 2); assert.equal(a.removed, 0); assert.deepEqual(signs(a), ['+a', '+b']);
  assert.deepEqual([a.hunks[0].oldStart, a.hunks[0].oldLines, a.hunks[0].newStart, a.hunks[0].newLines], [0, 0, 1, 2]);
  const del = computeLineDiff('a\nb\nc\n', null);
  assert.equal(del.status, 'D'); assert.equal(del.removed, 3); assert.equal(del.added, 0); assert.deepEqual(signs(del), ['-a', '-b', '-c']);
  const empty = computeLineDiff(null, '');
  assert.equal(empty.status, 'A'); assert.equal(empty.added, 0); assert.deepEqual(empty.hunks, []);
  const both = computeLineDiff('', '');
  assert.equal(both.status, 'M'); assert.equal(both.identical, true);
  const fromEmpty = computeLineDiff('', 'x\n');
  assert.equal(fromEmpty.status, 'M'); assert.equal(fromEmpty.added, 1); assert.deepEqual(signs(fromEmpty), ['+x']);
});

test('add-only and delete-only inside a file keep 3 lines of context and correct headers', () => {
  const old = lines(20), next = old.replace('line 10\n', 'line 10\nnew A\nnew B\n');
  const d = computeLineDiff(old, next);
  assert.equal(d.added, 2); assert.equal(d.removed, 0); assert.equal(d.hunks.length, 1);
  assert.deepEqual(signs(d), [' line 8', ' line 9', ' line 10', '+new A', '+new B', ' line 11', ' line 12', ' line 13']);
  assert.deepEqual([d.hunks[0].oldStart, d.hunks[0].oldLines, d.hunks[0].newStart, d.hunks[0].newLines], [8, 6, 8, 8]);
  assert.equal(d.hunks[0].skippedBefore, 7); assert.equal(d.skippedAfter, 7);
  assert.deepEqual(replay(old, d), next.replace(/\n$/, '').split('\n'));
  const removed = computeLineDiff(old, old.replace('line 5\nline 6\n', ''));
  assert.equal(removed.removed, 2); assert.equal(removed.added, 0);
  assert.deepEqual(signs(removed), [' line 2', ' line 3', ' line 4', '-line 5', '-line 6', ' line 7', ' line 8', ' line 9']);
  assert.equal(removed.hunks[0].lines[3].oldNumber, 5); assert.equal(removed.hunks[0].lines[3].newNumber, null);
});

test('separate changes split into hunks; close changes merge', () => {
  const old = lines(40);
  const far = computeLineDiff(old, old.replace('line 5\n', 'five\n').replace('line 30\n', 'thirty\n'));
  assert.equal(far.hunks.length, 2); assert.equal(far.added, 2); assert.equal(far.removed, 2);
  assert.equal(far.hunks[1].skippedBefore, 30 - 3 - 8 - 1);
  const near = computeLineDiff(old, old.replace('line 5\n', 'five\n').replace('line 12\n', 'twelve\n'));
  assert.equal(near.hunks.length, 1);
});

test('the Myers script is minimal and replays to the new text', () => {
  const old = 'a\nb\nc\na\nb\nb\na\n', next = 'c\nb\na\nb\na\nc\n';
  const d = computeLineDiff(old, next);
  assert.equal(d.added + d.removed, 5); // the classic Myers example: D = 5
  assert.deepEqual(replay(old, d), next.replace(/\n$/, '').split('\n'));
  // Randomised-but-seeded check against the replay oracle.
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let round = 0; round < 60; round++) {
    const o = Array.from({length: Math.floor(rnd() * 30)}, () => 'xyzw'[Math.floor(rnd() * 4)]);
    const n = o.filter(() => rnd() > 0.3).flatMap(v => rnd() > 0.8 ? [v, 'q'] : [v]);
    const ot = o.length ? o.join('\n') + '\n' : '', nt = n.length ? n.join('\n') + '\n' : '';
    const r = computeLineDiff(ot, nt);
    assert.deepEqual(replay(ot, r), n, `round ${round}`);
    assert.equal(r.added - r.removed, n.length - o.length);
  }
});

test('trailing newline: a missing final newline is a real change and is marked', () => {
  const d = computeLineDiff('a\nb', 'a\nb\n');
  assert.equal(d.removed, 1); assert.equal(d.added, 1);
  const removed = d.hunks[0].lines.find(l => l.kind === 'removed')!;
  assert.equal(removed.noNewline, true); assert.equal(removed.text, 'b');
  assert.equal(computeLineDiff('a\nb', 'a\nb').identical, true);
});

test('CRLF: shown without the CR, compared exactly, line endings reported', () => {
  const d = computeLineDiff('a\r\nb\r\n', 'a\r\nB\r\n');
  assert.deepEqual(signs(d), [' a', '-b', '+B']); assert.deepEqual(d.lineEndings, {old: 'crlf', new: 'crlf'});
  const eol = computeLineDiff('a\r\nb\n', 'a\nb\n');
  assert.equal(eol.removed, 1); assert.equal(eol.added, 1); assert.deepEqual(eol.lineEndings, {old: 'mixed', new: 'lf'});
  assert.deepEqual(computeLineDiff(null, 'x').lineEndings, {old: 'none', new: 'none'});
});

test('binary content is flagged and never diffed', () => {
  assert.equal(looksBinary('ab\u0000c'), true); assert.equal(looksBinary('tab\tok\r\n'), false);
  const d = computeLineDiff('text\n', 'PNG\u0000\u0001data');
  assert.equal(d.binary, true); assert.deepEqual(d.hunks, []); assert.equal(d.countsExact, false); assert.equal(d.truncated, false);
});

test('large files are truncated past the exported caps, without hanging', () => {
  const big = 'x'.repeat(DIFF_MAX_CHARS + 1);
  const c = computeLineDiff('small\n', big);
  assert.equal(c.truncated, true); assert.equal(c.truncatedReason, 'chars'); assert.deepEqual(c.hunks, []); assert.equal(c.countsExact, false);
  const many = '\n'.repeat(DIFF_MAX_LINES + 1);
  const l = computeLineDiff(null, many);
  assert.equal(l.truncated, true); assert.equal(l.truncatedReason, 'lines'); assert.equal(l.added, DIFF_MAX_LINES + 1); assert.equal(l.countsExact, true);
  // Many scattered edits in a long file: bounded by the edit cap, reported, not hung.
  const n = 9000, old = lines(n), next = lines(n, i => i % 3 === 0 ? `changed ${i}` : `line ${i + 1}`);
  const started = Date.now(), e = computeLineDiff(old, next);
  assert.ok(Date.now() - started < 20000);
  assert.ok(e.truncated || e.rewritten || e.countsExact);
  assert.equal(e.truncatedReason, 'edits'); assert.equal(e.countsExact, false);
});

test('rewritten when more than the threshold share of lines changed; small files never', () => {
  const old = lines(20), next = lines(20, i => i < 4 ? `line ${i + 1}` : `other ${i}`);
  const d = computeLineDiff(old, next);
  assert.equal(d.rewritten, true); assert.equal(d.countsExact, true); assert.equal(d.removed, 16); assert.equal(d.added, 16);
  assert.equal(computeLineDiff(lines(20), lines(20).replace('line 3\n', 'x\n')).rewritten, false);
  assert.equal(computeLineDiff('a\n', 'b\n').rewritten, false);
  // Past the edit cap but certainly more than half changed: rewritten with whole-file counts.
  const n = 3000, r = computeLineDiff(lines(n), lines(n, i => `other ${i}`));
  assert.equal(r.rewritten, true); assert.equal(r.truncated, false); assert.equal(r.countsExact, false); assert.equal(r.removed, n); assert.equal(r.added, n);
});

test('hunk edges slide to a blank line or the shallower indent', () => {
  const old = 'function a() {\n  return 1;\n}\n\nfunction c() {\n  return 3;\n}\n';
  const next = 'function a() {\n  return 1;\n}\n\nfunction b() {\n  return 2;\n}\n\nfunction c() {\n  return 3;\n}\n';
  const d = computeLineDiff(old, next);
  assert.deepEqual(d.hunks[0].lines.filter(l => l.kind === 'added').map(l => l.text), ['function b() {', '  return 2;', '}', '']);
  assert.deepEqual(replay(old, d), next.replace(/\n$/, '').split('\n'));
});

test('deterministic: same input, same output, and results are frozen', () => {
  const old = lines(60, i => `v${i % 7}`), next = lines(55, i => `v${(i * 3) % 7}`);
  assert.deepEqual(computeLineDiff(old, next), computeLineDiff(old, next));
  const d = computeLineDiff(old, next);
  assert.ok(Object.isFrozen(d) && Object.isFrozen(d.hunks) && (d.hunks.length === 0 || Object.isFrozen(d.hunks[0].lines)));
});

/** The exact server format (server/codingCandidate.ts render()). */
function serverReview(entries: {path: string; before: string | null; after: string | null; oldMode?: string; newMode?: string}[]) {
  const rows = (v: string, p: string) => { if (!v) return ''; const t = v.endsWith('\n'), r = v.split('\n'); if (t) r.pop(); return r.map(x => `${p}${x}\n`).join('') + (t ? '' : '\\ No newline at end of file\n'); };
  const count = (v: string) => v ? v.split('\n').length - (v.endsWith('\n') ? 1 : 0) : 0;
  let out = '';
  for (const e of entries) {
    out += `diff --git a/${e.path} b/${e.path}\n`;
    if (!e.before) out += `new file mode ${e.newMode ?? '100644'}\n`; else if (e.after === null) out += `deleted file mode ${e.oldMode ?? '100644'}\n`; else if (e.oldMode && e.newMode && e.oldMode !== e.newMode) out += `old mode ${e.oldMode}\nnew mode ${e.newMode}\n`;
    const o = count(e.before ?? ''), n = count(e.after ?? '');
    out += `--- ${e.before !== null ? `a/${e.path}` : '/dev/null'}\n+++ ${e.after !== null ? `b/${e.path}` : '/dev/null'}\n@@ -${o ? 1 : 0},${o} +${n ? 1 : 0},${n} @@\n`;
    out += rows(e.before ?? '', '-') + rows(e.after ?? '', '+');
  }
  return out;
}

test('parses the server whole-file review and recovers exact texts', () => {
  const entries = [
    {path: 'app/index.html', before: null, after: '<h1>Hi</h1>\n'},
    {path: 'app/app.js', before: 'let a = 1;\n-- not a header\n+++ nor this\n', after: 'let a = 2;\n-- not a header\n+++ nor this\n@@ -1,1 +1,1 @@\ndiff --git a/x b/x'},
    {path: 'app/old file.js', before: 'gone\n', after: null},
    {path: 'run.sh', before: 'echo\n', after: 'echo\n', oldMode: '100644', newMode: '100755'},
  ];
  const parsed = parseCandidateReview(serverReview(entries));
  assert.equal(parsed.complete, true); assert.equal(parsed.malformed, false);
  assert.deepEqual(parsed.files.map(f => [f.path, f.before, f.after]), entries.map(e => [e.path, e.before, e.after]));
  assert.deepEqual([parsed.files[3].oldMode, parsed.files[3].newMode], ['100644', '100755']);
  const diffs = diffCandidateReview(serverReview(entries));
  assert.deepEqual(diffs.files.map(f => [f.diff.status, f.diff.added, f.diff.removed]), [['A', 1, 0], ['M', 3, 1], ['D', 0, 1], ['M', 0, 0]]);
  assert.equal(diffs.files[3].diff.identical, true);
});

test('a page that ends inside a file is incomplete, not malformed; garbage is malformed', () => {
  const full = serverReview([{path: 'a.txt', before: 'x\n', after: 'y\n'}, {path: 'b.txt', before: null, after: lines(10)}]);
  const cut = parseCandidateReview(full.slice(0, full.length - 20));
  assert.equal(cut.complete, false); assert.equal(cut.malformed, false); assert.deepEqual(cut.files.map(f => f.path), ['a.txt']);
  const bad = parseCandidateReview('hello\n');
  assert.equal(bad.malformed, true); assert.equal(bad.complete, false);
  assert.deepEqual(parseCandidateReview(''), {files: [], complete: true, malformed: false});
});
