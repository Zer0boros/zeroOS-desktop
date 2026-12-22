/**
 * B13 (L16) diff v2: keyboard moves (J/K and N/P) and inline comments that are
 * collected into one "Ask for these changes" message. Pure helpers; the message
 * only ever goes into the chat box for the person to read and send.
 */
import type {DiffLineKind} from './lineDiff';
import {REVIEW_COPY} from './reviewCopy';

/** Diff areas at least this wide show the split (side-by-side) layout. */
export const DIFF_SPLIT_MIN_WIDTH = 900;
/** Each quoted line in the message is cut to this many characters. */
export const ASK_QUOTE_MAX_CHARS = 120;
/** A comment is cut to this many characters. */
export const COMMENT_MAX_CHARS = 2_000;

export type DiffNavUnit = 'change' | 'file';
export type DiffNavMove = { readonly unit: DiffNavUnit; readonly delta: 1 | -1 };
type KeyLike = { key: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; target?: unknown };

/** Typing targets never move the diff. */
function typing(target: unknown): boolean {
  const t = target as { tagName?: string; isContentEditable?: boolean } | null | undefined;
  if (!t) return false;
  return !!t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(String(t.tagName ?? '').toUpperCase());
}
/**
 * J/K: next/previous change. N/P: next/previous file. Plain letters only (either
 * case, no Command, Control or Option), and never while typing in a field.
 */
export function diffNavKey(e: KeyLike): DiffNavMove | null {
  if (e.altKey || e.ctrlKey || e.metaKey || typing(e.target)) return null;
  switch (e.key.toLowerCase()) {
    case 'j': return { unit: 'change', delta: 1 };
    case 'k': return { unit: 'change', delta: -1 };
    case 'n': return { unit: 'file', delta: 1 };
    case 'p': return { unit: 'file', delta: -1 };
    default: return null;
  }
}
export type TargetRelation = 'before' | 'self' | 'after';
/**
 * Picks the target to focus from each target's place relative to the focus:
 * forward is the first target after it, back is the last target before it. A
 * target that holds the focus ('self') is skipped. -1 when there is none.
 */
export function pickTarget(relations: readonly TargetRelation[], delta: 1 | -1): number {
  if (delta === 1) return relations.indexOf('after');
  return relations.lastIndexOf('before');
}
/** DOM wrapper for pickTarget. `active` null or outside the targets: forward picks the first one. */
export function relationsTo(targets: readonly Element[], active: Element | null): TargetRelation[] {
  return targets.map(t => {
    if (!active) return 'after';
    if (t === active || t.contains(active)) return 'self';
    // FOLLOWING (4): t comes after active in the document.
    return active.compareDocumentPosition(t) & 4 ? 'after' : 'before';
  });
}

export type DiffSide = 'old' | 'new';
export type DiffCommentTarget = { readonly path: string; readonly side: DiffSide; readonly line: number; readonly kind: DiffLineKind; readonly lineText: string };
export type DiffComment = DiffCommentTarget & { readonly text: string };
export const commentKey = (t: Pick<DiffCommentTarget, 'path' | 'side' | 'line'>) => `${t.side}:${t.line}:${t.path}`;
/** The side a line is commented on: removed lines on the old side, everything else on the new side. */
export const commentSide = (kind: DiffLineKind): DiffSide => kind === 'removed' ? 'old' : 'new';

/** Adds or replaces one comment. Blank text removes it. Returns a new list in file and line order. */
export function putComment(list: readonly DiffComment[], target: DiffCommentTarget, text: string, order: readonly string[] = []): DiffComment[] {
  const key = commentKey(target), body = text.trim().slice(0, COMMENT_MAX_CHARS);
  const rest = list.filter(c => commentKey(c) !== key);
  const next = body ? [...rest, { ...target, text: body }] : rest;
  const at = (p: string) => { const i = order.indexOf(p); return i === -1 ? order.length : i; };
  return next.sort((a, b) => at(a.path) - at(b.path) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.line - b.line || (a.side === b.side ? 0 : a.side === 'old' ? -1 : 1));
}
export const removeComment = (list: readonly DiffComment[], key: string) => list.filter(c => commentKey(c) !== key);

/** The one message the comments become. Plain text, quoted lines cut short. */
export function askForChangesMessage(list: readonly DiffComment[]): string {
  const C = REVIEW_COPY.comments;
  const quote = (s: string) => { const t = s.trim(); return t.length > ASK_QUOTE_MAX_CHARS ? `${t.slice(0, ASK_QUOTE_MAX_CHARS - 1)}…` : t; };
  const items = list.map((c, i) => {
    const where = C.messageWhere(c.path, c.line, c.kind);
    const q = quote(c.lineText);
    return `${i + 1}. ${where}${q ? `: ${q}` : ''}\n   ${c.text.replace(/\n/g, '\n   ')}`;
  });
  return [C.messageIntro, '', ...items].join('\n');
}
