// VENDORED verbatim from /workspace/zer0a-review (branch zer0a-review) src/zer0/review/lineDiff.ts @ 913d438. Do not edit; deleted at the swap (see ../../reviewAdapter.ts).
/**
 * A4 visible diff v1: an in-house Myers O(ND) line diff (no dependency).
 *
 * The server review text is a whole-file replace (one hunk per file, every old
 * line removed and every new line added; server/codingCandidate.ts render()).
 * The UI computes the real line changes from the complete before/after text.
 * Presentation only: pure, deterministic, never an approval or authority. The
 * server review text stays bound to the Apply digest and is never rewritten.
 */

/** Unchanged lines shown around each change. */
export const DIFF_CONTEXT_LINES = 3;
/** Per-side cap in UTF-16 code units; past it the file is `truncated` ('chars'). */
export const DIFF_MAX_CHARS = 262_144;
/** Per-side line cap; past it the file is `truncated` ('lines'). */
export const DIFF_MAX_LINES = 10_000;
/** Myers edit-distance cap (bounds time and memory); past it the file is `rewritten` or `truncated` ('edits'). */
export const DIFF_MAX_EDIT_DISTANCE = 2_000;
/** A modified file is `rewritten` when changed lines exceed this share of all old plus new lines. */
export const DIFF_REWRITE_THRESHOLD = 0.5;
/** Files with fewer old plus new lines than this are never called `rewritten`. */
export const DIFF_REWRITE_MIN_LINES = 10;

export type DiffStatus = 'A' | 'M' | 'D';
export type DiffLineKind = 'context' | 'added' | 'removed';
export type DiffTruncation = 'chars' | 'lines' | 'edits';
export type LineEnding = 'none' | 'lf' | 'crlf' | 'mixed';
export type DiffLine = {
  readonly kind: DiffLineKind;
  /** Line text without its line terminator (a trailing CR is shown via `lineEndings`). */
  readonly text: string;
  readonly oldNumber: number | null;
  readonly newNumber: number | null;
  /** The last line of its side with no terminating newline. */
  readonly noNewline: boolean;
};
export type DiffHunk = {
  readonly oldStart: number; readonly oldLines: number;
  readonly newStart: number; readonly newLines: number;
  /** Unchanged lines hidden between the previous hunk (or file start) and this hunk. */
  readonly skippedBefore: number;
  readonly lines: readonly DiffLine[];
};
export type LineDiff = {
  readonly status: DiffStatus;
  /** Exact only when `countsExact`; otherwise the whole-file line counts (server view). */
  readonly added: number;
  readonly removed: number;
  readonly countsExact: boolean;
  readonly oldLineCount: number;
  readonly newLineCount: number;
  readonly hunks: readonly DiffHunk[];
  /** Unchanged lines after the last hunk. */
  readonly skippedAfter: number;
  /** Before and after text are identical (e.g. a mode-only change). */
  readonly identical: boolean;
  readonly rewritten: boolean;
  readonly truncated: boolean;
  readonly truncatedReason: DiffTruncation | null;
  readonly binary: boolean;
  readonly lineEndings: { readonly old: LineEnding; readonly new: LineEnding };
};

const BINARY = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
/** NUL or other control bytes (the server refuses such files today; this is defensive). */
export function looksBinary(text: string): boolean { return BINARY.test(text); }

type Row = { raw: string; noNewline: boolean };
function split(text: string): Row[] {
  if (!text) return [];
  const terminated = text.endsWith('\n');
  const rows = text.split('\n');
  if (terminated) rows.pop();
  return rows.map((raw, i) => ({ raw, noNewline: !terminated && i === rows.length - 1 }));
}
function lineCount(text: string) { return text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0; }
function endings(text: string): LineEnding {
  let lf = 0, crlf = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) { if (i > 0 && text[i - 1] === '\r') crlf++; else lf++; }
  return crlf && lf ? 'mixed' : crlf ? 'crlf' : lf ? 'lf' : 'none';
}
const shown = (raw: string) => raw.endsWith('\r') ? raw.slice(0, -1) : raw;

const EQ = 0, DEL = 1, INS = 2;
type Op = 0 | 1 | 2;

/** Myers O(ND) shortest edit script; null when the distance exceeds maxD. Ties resolve deterministically. */
function myers(a: Int32Array, b: Int32Array, maxD: number): Op[] | null {
  const n = a.length, m = b.length;
  if (n === 0 && m === 0) return [];
  const lim = Math.min(n + m, maxD), off = lim + 1;
  const v = new Int32Array(2 * lim + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= lim; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { trace.push(v.slice(off - d, off + d + 1)); return backtrack(trace, n, m); }
    }
    trace.push(v.slice(off - d, off + d + 1));
  }
  return null;
}
function backtrack(trace: Int32Array[], n: number, m: number): Op[] {
  const ops: Op[] = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d > 0; d--) {
    const prev = trace[d - 1], at = (k: number) => prev[k + d - 1], k = x - y;
    const prevK = (k === -d || (k !== d && at(k - 1) < at(k + 1))) ? k + 1 : k - 1;
    const prevX = at(prevK), prevY = prevX - prevK;
    while (x > prevX && y > prevY) { ops.push(EQ); x--; y--; }
    if (x === prevX) { ops.push(INS); y--; } else { ops.push(DEL); x--; }
    x = prevX; y = prevY;
  }
  while (x > 0 && y > 0) { ops.push(EQ); x--; y--; }
  return ops.reverse();
}

const indent = (s: string) => { const t = s.replace(/^[ \t]*/, ''); return t ? s.length - t.length : Number.MAX_SAFE_INTEGER; };
const blank = (s: string) => !s.trim();
/**
 * Slides each pure insertion or pure deletion run (no opposite change next to it)
 * to the position whose last line is blank, else whose first line is shallowest;
 * ties pick the lowest position. Only equal lines are exchanged, so the script stays valid.
 */
function slide(ops: Op[], a: Int32Array, b: Int32Array, aText: string[], bText: string[]): Op[] {
  const out = ops.slice();
  // aPre/bPre: old/new lines consumed before index i.
  let aPre = 0, bPre = 0, i = 0;
  while (i < out.length) {
    if (out[i] === EQ) { aPre++; bPre++; i++; continue; }
    const t = out[i];
    let j = i; while (j < out.length && out[j] === t) j++;
    const len = j - i;
    const pure = (i === 0 || out[i - 1] === EQ) && (j === out.length || out[j] === EQ);
    if (pure) {
      const ids = t === DEL ? a : b, text = t === DEL ? aText : bText;
      const first = () => t === DEL ? aPre : bPre;
      // Up: the EQ line above equals the run's last line, and the line above that is not a change.
      while (i > 0 && out[i - 1] === EQ && ids[first() - 1] === ids[first() + len - 1] && (i - 1 === 0 || out[i - 2] === EQ)) {
        out[i - 1] = t; out[j - 1] = EQ; i--; j--; aPre--; bPre--;
      }
      const score = (s: number): [number, number] => [blank(text[s + len - 1]) ? 1 : 0, -indent(text[s])];
      let best = 0, bestScore = score(first()), step = 0;
      // Down: the EQ line below equals the run's first line, and the line below that is not a change.
      while (j < out.length && out[j] === EQ && ids[first()] === ids[first() + len] && (j + 1 === out.length || out[j + 1] === EQ)) {
        out[i] = EQ; out[j] = t; i++; j++; aPre++; bPre++; step++;
        const sc = score(first());
        if (sc[0] > bestScore[0] || (sc[0] === bestScore[0] && sc[1] >= bestScore[1])) { best = step; bestScore = sc; }
      }
      while (step > best) { i--; j--; out[j] = EQ; out[i] = t; aPre--; bPre--; step--; }
    }
    if (t === DEL) aPre += len; else bPre += len;
    i = j;
  }
  return out;
}

type Entry = { op: Op; row: Row; oldNumber: number | null; newNumber: number | null };
function hunksOf(entries: Entry[], context: number): { hunks: DiffHunk[]; skippedAfter: number } {
  const hunks: DiffHunk[] = [];
  const changed: number[] = [];
  entries.forEach((e, i) => { if (e.op !== EQ) changed.push(i); });
  if (!changed.length) return { hunks, skippedAfter: entries.length };
  let previousEnd = 0, c = 0;
  while (c < changed.length) {
    const from = Math.max(previousEnd, changed[c] - context);
    let last = changed[c];
    while (c + 1 < changed.length && changed[c + 1] - last <= 2 * context + 1) last = changed[++c];
    c++;
    const to = Math.min(entries.length, last + context + 1);
    const slice = entries.slice(from, to);
    const oldBefore = entries.slice(0, from).filter(e => e.op !== INS).length, newBefore = entries.slice(0, from).filter(e => e.op !== DEL).length;
    const oldLines = slice.filter(e => e.op !== INS).length, newLines = slice.filter(e => e.op !== DEL).length;
    hunks.push(Object.freeze({
      oldStart: oldLines ? oldBefore + 1 : oldBefore, oldLines,
      newStart: newLines ? newBefore + 1 : newBefore, newLines,
      skippedBefore: from - previousEnd,
      lines: Object.freeze(slice.map(lineOf)),
    }));
    previousEnd = to;
  }
  return { hunks, skippedAfter: entries.length - previousEnd };
}
const lineOf = (e: Entry): DiffLine => Object.freeze({ kind: e.op === EQ ? 'context' : e.op === DEL ? 'removed' : 'added', text: shown(e.row.raw), oldNumber: e.oldNumber, newNumber: e.newNumber, noNewline: e.row.noNewline });
function entriesOf(ops: Op[], oldRows: Row[], newRows: Row[]): Entry[] {
  const out: Entry[] = [];
  let x = 0, y = 0;
  for (const op of ops) {
    if (op === EQ) { out.push({ op, row: newRows[y], oldNumber: x + 1, newNumber: y + 1 }); x++; y++; }
    else if (op === DEL) { out.push({ op, row: oldRows[x], oldNumber: x + 1, newNumber: null }); x++; }
    else { out.push({ op, row: newRows[y], oldNumber: null, newNumber: y + 1 }); y++; }
  }
  return out;
}

/**
 * Line diff of one file. `null` means the side does not exist: (null, text) is
 * an added file ('A'), (text, null) a deleted file ('D'), otherwise 'M'.
 * Pure and deterministic: the same input always yields the same result.
 */
export function computeLineDiff(oldText: string | null, newText: string | null): LineDiff {
  const status: DiffStatus = oldText === null && newText !== null ? 'A' : newText === null && oldText !== null ? 'D' : 'M';
  const before = oldText ?? '', after = newText ?? '';
  const oldLineCount = lineCount(before), newLineCount = lineCount(after);
  const lineEndings = Object.freeze({ old: endings(before), new: endings(after) });
  const whole = (patch: Partial<LineDiff>): LineDiff => Object.freeze({
    status, added: newLineCount, removed: oldLineCount, countsExact: status !== 'M', oldLineCount, newLineCount,
    hunks: Object.freeze([]) as readonly DiffHunk[], skippedAfter: 0, identical: false, rewritten: false, truncated: false,
    truncatedReason: null, binary: false, lineEndings, ...patch,
  });
  if (looksBinary(before) || looksBinary(after)) return whole({ binary: true, countsExact: false, added: 0, removed: 0, oldLineCount: 0, newLineCount: 0 });
  if (before.length > DIFF_MAX_CHARS || after.length > DIFF_MAX_CHARS) return whole({ truncated: true, truncatedReason: 'chars' });
  if (oldLineCount > DIFF_MAX_LINES || newLineCount > DIFF_MAX_LINES) return whole({ truncated: true, truncatedReason: 'lines' });
  const oldRows = split(before), newRows = split(after);
  let ops: Op[];
  if (status !== 'M') ops = status === 'A' ? newRows.map(() => INS) : oldRows.map(() => DEL);
  else {
    // Intern lines (a missing final newline makes a distinct line, as in git).
    const ids = new Map<string, number>();
    const intern = (r: Row) => { const key = r.noNewline ? `${r.raw}\u0000` : r.raw; let id = ids.get(key); if (id === undefined) { id = ids.size; ids.set(key, id); } return id; };
    const a = Int32Array.from(oldRows, intern), b = Int32Array.from(newRows, intern);
    let prefix = 0; while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
    let suffix = 0; while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
    const middle = myers(a.subarray(prefix, a.length - suffix), b.subarray(prefix, b.length - suffix), DIFF_MAX_EDIT_DISTANCE);
    const total = oldLineCount + newLineCount;
    if (!middle) {
      // Distance > cap. D is at least n + m - 2 * (shared line multiset), and at least cap + 1;
      // when either bound exceeds the rewrite share, the file is certainly rewritten.
      const counts = new Map<number, number>();
      for (const id of a) counts.set(id, (counts.get(id) ?? 0) + 1);
      let shared = 0;
      for (const id of b) { const c = counts.get(id) ?? 0; if (c > 0) { shared++; counts.set(id, c - 1); } }
      const atLeast = Math.max(DIFF_MAX_EDIT_DISTANCE + 1, a.length + b.length - 2 * shared);
      return total >= DIFF_REWRITE_MIN_LINES && atLeast > DIFF_REWRITE_THRESHOLD * total
        ? whole({ rewritten: true, countsExact: false })
        : whole({ truncated: true, truncatedReason: 'edits', countsExact: false });
    }
    const full: Op[] = [...new Array<Op>(prefix).fill(EQ), ...middle, ...new Array<Op>(suffix).fill(EQ)];
    ops = slide(full, a, b, oldRows.map(r => r.raw), newRows.map(r => r.raw));
  }
  const entries = entriesOf(ops, oldRows, newRows);
  const added = ops.filter(o => o === INS).length, removed = ops.filter(o => o === DEL).length;
  const { hunks, skippedAfter } = hunksOf(entries, status === 'M' ? DIFF_CONTEXT_LINES : 0);
  const total = oldLineCount + newLineCount;
  return whole({
    added, removed, countsExact: true, hunks: Object.freeze(hunks), skippedAfter,
    identical: status === 'M' && added === 0 && removed === 0,
    rewritten: status === 'M' && total >= DIFF_REWRITE_MIN_LINES && added + removed > DIFF_REWRITE_THRESHOLD * total,
  });
}

/** One file reconstructed from the server's whole-file review text. */
export type CandidateFileText = {
  readonly path: string;
  readonly before: string | null;
  readonly after: string | null;
  readonly oldMode: string | null;
  readonly newMode: string | null;
};
export type CandidateReviewParse = {
  readonly files: readonly CandidateFileText[];
  /** False when the text ends inside a file (more pages to load) or is malformed. */
  readonly complete: boolean;
  readonly malformed: boolean;
};
const HUNK = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/;
const NO_EOL = '\\ No newline at end of file';
/**
 * Reads the server review format (server/codingCandidate.ts render()): per file
 * `diff --git`, optional mode lines, `---`/`+++`, one `@@ -1,N +1,M @@`, then N
 * `-` lines and M `+` lines, each side optionally followed by the no-newline marker.
 * Exact line counts from the header are consumed, so file content can never be
 * mistaken for a header. Never throws.
 */
export function parseCandidateReview(text: string): CandidateReviewParse {
  const rows = text.split('\n');
  if (rows.at(-1) === '') rows.pop();
  const files: CandidateFileText[] = [];
  let i = 0;
  const done = (complete: boolean, malformed = false): CandidateReviewParse => Object.freeze({ files: Object.freeze(files), complete: complete && !malformed, malformed });
  while (i < rows.length) {
    if (!rows[i].startsWith('diff --git ')) return done(false, true);
    i++;
    let oldMode: string | null = null, newMode: string | null = null, created = false, deleted = false;
    while (i < rows.length && !rows[i].startsWith('--- ')) {
      const r = rows[i];
      if (r.startsWith('new file mode ')) { created = true; newMode = r.slice(14); }
      else if (r.startsWith('deleted file mode ')) { deleted = true; oldMode = r.slice(18); }
      else if (r.startsWith('old mode ')) oldMode = r.slice(9);
      else if (r.startsWith('new mode ')) newMode = r.slice(9);
      else return done(false, true);
      i++;
    }
    if (i + 2 >= rows.length) return done(false);
    const minus = rows[i], plus = rows[i + 1], header = HUNK.exec(rows[i + 2]);
    if (!plus.startsWith('+++ ') || !header) return done(false, true);
    const oldPath = minus.slice(4), newPath = plus.slice(4);
    if ((oldPath === '/dev/null') !== created || (newPath === '/dev/null') !== deleted) return done(false, true);
    const path = newPath !== '/dev/null' ? newPath.replace(/^b\//, '') : oldPath.replace(/^a\//, '');
    i += 3;
    const take = (count: number, sign: string): string | null | undefined => {
      const out: string[] = [];
      for (let n = 0; n < count; n++) {
        if (i >= rows.length) return undefined;
        if (!rows[i].startsWith(sign)) return null;
        out.push(rows[i].slice(1)); i++;
      }
      let eol = count > 0;
      if (count > 0 && i < rows.length && rows[i] === NO_EOL) { eol = false; i++; }
      return out.join('\n') + (eol ? '\n' : '');
    };
    const before = take(Number(header[2]), '-');
    if (before === undefined) return done(false);
    if (before === null) return done(false, true);
    const after = take(Number(header[4]), '+');
    if (after === undefined) return done(false);
    if (after === null) return done(false, true);
    files.push(Object.freeze({ path, before: created ? null : before, after: deleted ? null : after, oldMode, newMode }));
  }
  return done(true);
}

export type CandidateFileDiff = { readonly path: string; readonly diff: LineDiff; readonly oldMode: string | null; readonly newMode: string | null };
/** Parses the review text and diffs every complete file, in server order. */
export function diffCandidateReview(text: string): { readonly files: readonly CandidateFileDiff[]; readonly complete: boolean; readonly malformed: boolean } {
  const parsed = parseCandidateReview(text);
  return Object.freeze({
    files: Object.freeze(parsed.files.map(f => Object.freeze({ path: f.path, diff: computeLineDiff(f.before, f.after), oldMode: f.oldMode, newMode: f.newMode }))),
    complete: parsed.complete, malformed: parsed.malformed,
  });
}
