/**
 * B13 (L16) diff v2: word-level highlights and the split layout, computed from the
 * A4 line diff. Plan v3 B13: highlights only on lines that pair up (equal runs, or
 * runs of up to 8 paired by similarity); tokens come from one regex; lines over 500
 * characters or with under 40% shared tokens are skipped; only changed runs are
 * wrapped, never one span per token. Pure, deterministic, bounded.
 */
import type {DiffLine} from './lineDiff';

/** Lines longer than this get no word highlights. */
export const WORD_DIFF_MAX_LINE_CHARS = 500;
/** A pair needs at least this share of shared (non-space) tokens to be highlighted. */
export const WORD_DIFF_MIN_SHARED = 0.4;
/** Removed and added runs of different lengths pair by similarity only up to this length. */
export const WORD_DIFF_MAX_PAIR_RUN = 8;
/** Token-matrix cap per pair after trimming the shared prefix and suffix. */
export const WORD_DIFF_MAX_CELLS = 10_000;
/** At most this many line pairs are compared per file. */
export const WORD_DIFF_MAX_PAIRS_PER_FILE = 1_000;

/** The one token regex: a word, a run of spaces, or one other character. */
export const WORD_TOKEN = /\w+|\s+|[^\w\s]/g;

export type TextRange = { readonly start: number; readonly end: number };
export type WordChanges = { readonly old: readonly TextRange[]; readonly new: readonly TextRange[]; readonly shared: number };

type Tok = { text: string; start: number; end: number; space: boolean };
function tokens(text: string): Tok[] {
  const out: Tok[] = [];
  for (const m of text.matchAll(WORD_TOKEN)) out.push({ text: m[0], start: m.index!, end: m.index! + m[0].length, space: !m[0].trim() });
  return out;
}

/** Marks the tokens kept by the longest common subsequence; null when over the cell cap. */
function keep(a: Tok[], b: Tok[]): { a: boolean[]; b: boolean[] } | null {
  const ka = new Array<boolean>(a.length).fill(false), kb = new Array<boolean>(b.length).fill(false);
  let p = 0; while (p < a.length && p < b.length && a[p].text === b[p].text) { ka[p] = kb[p] = true; p++; }
  let s = 0; while (s < a.length - p && s < b.length - p && a[a.length - 1 - s].text === b[b.length - 1 - s].text) { ka[a.length - 1 - s] = kb[b.length - 1 - s] = true; s++; }
  const n = a.length - p - s, m = b.length - p - s;
  if (n > 0 && m > 0) {
    if (n * m > WORD_DIFF_MAX_CELLS) return null;
    const w = m + 1, t = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      t[i * w + j] = a[p + i].text === b[p + j].text ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[p + i].text === b[p + j].text) { ka[p + i] = kb[p + j] = true; i++; j++; }
      else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++; else j++;
    }
  }
  return { a: ka, b: kb };
}

function runs(toks: Tok[], kept: boolean[]): TextRange[] {
  const out: TextRange[] = [];
  toks.forEach((t, i) => {
    if (kept[i]) return;
    const last = out.at(-1);
    if (last && last.end === t.start) out[out.length - 1] = { start: last.start, end: t.end };
    else out.push({ start: t.start, end: t.end });
  });
  return out;
}

/**
 * Changed character runs on each side of one removed/added pair, or null when the
 * pair should not be highlighted (too long, too different, or over the work cap).
 */
export function wordChanges(oldText: string, newText: string): WordChanges | null {
  if (oldText.length > WORD_DIFF_MAX_LINE_CHARS || newText.length > WORD_DIFF_MAX_LINE_CHARS) return null;
  const a = tokens(oldText), b = tokens(newText);
  const k = keep(a, b);
  if (!k) return null;
  const solid = (toks: Tok[]) => toks.filter(t => !t.space).length;
  const sharedSolid = a.filter((t, i) => k.a[i] && !t.space).length;
  const total = Math.max(solid(a), solid(b));
  const shared = total ? sharedSolid / total : 0;
  if (shared < WORD_DIFF_MIN_SHARED) return null;
  return { old: runs(a, k.a), new: runs(b, k.b), shared };
}

/** Pairs a removed run with the added run that follows it. Index pairs into the two runs, in order. */
export function pairRuns(removed: readonly string[], added: readonly string[]): Array<[number, number]> {
  if (!removed.length || !added.length) return [];
  if (removed.length === added.length) return removed.map((_, i) => [i, i]);
  if (removed.length > WORD_DIFF_MAX_PAIR_RUN || added.length > WORD_DIFF_MAX_PAIR_RUN) return [];
  const out: Array<[number, number]> = [];
  let next = 0;
  removed.forEach((r, i) => {
    let best = -1, bestScore = WORD_DIFF_MIN_SHARED;
    for (let j = next; j < added.length; j++) {
      const score = wordChanges(r, added[j])?.shared ?? 0;
      if (score > bestScore || (best === -1 && score >= bestScore)) { best = j; bestScore = score; }
    }
    if (best !== -1) { out.push([i, best]); next = best + 1; }
  });
  return out;
}

/** Index of each line within a hunk that starts a change block (for J/K). */
export function changeStarts(lines: readonly DiffLine[]): number[] {
  return lines.flatMap((l, i) => l.kind !== 'context' && (i === 0 || lines[i - 1].kind === 'context') ? [i] : []);
}

/** Word highlights for one hunk: line index → changed ranges. `budget.pairs` is shared across the file. */
export function hunkWordChanges(lines: readonly DiffLine[], budget: { pairs: number } = { pairs: WORD_DIFF_MAX_PAIRS_PER_FILE }): Map<number, readonly TextRange[]> {
  const out = new Map<number, readonly TextRange[]>();
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind === 'context') { i++; continue; }
    const removed: number[] = [], added: number[] = [];
    while (i < lines.length && lines[i].kind !== 'context') { (lines[i].kind === 'removed' ? removed : added).push(i); i++; }
    for (const [r, a] of pairRuns(removed.map(x => lines[x].text), added.map(x => lines[x].text))) {
      if (budget.pairs <= 0) return out;
      budget.pairs--;
      const w = wordChanges(lines[removed[r]].text, lines[added[a]].text);
      if (!w) continue;
      if (w.old.length) out.set(removed[r], w.old);
      if (w.new.length) out.set(added[a], w.new);
    }
  }
  return out;
}

export type SplitRow = { readonly left: number | null; readonly right: number | null; readonly changeStart: boolean };
/**
 * Split (side-by-side) rows for one hunk, as line indexes. Context lines sit on both
 * sides; in a change block the n-th removed line sits next to the n-th added line.
 */
export function splitRows(lines: readonly DiffLine[]): SplitRow[] {
  const out: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind === 'context') { out.push({ left: i, right: i, changeStart: false }); i++; continue; }
    const removed: number[] = [], added: number[] = [];
    while (i < lines.length && lines[i].kind !== 'context') { (lines[i].kind === 'removed' ? removed : added).push(i); i++; }
    for (let r = 0; r < Math.max(removed.length, added.length); r++) out.push({ left: removed[r] ?? null, right: added[r] ?? null, changeStart: r === 0 });
  }
  return out;
}
