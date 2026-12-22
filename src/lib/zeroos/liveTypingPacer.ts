/** web-stream-1121: the web page's live-typing pacer, a port of the phone app's LiveTypingPacer (same constants; see
 *  PHONE-LIVE-TYPING-POLISH-GUIDE §1). The page reads the reply's text so far every CHAT_STREAM_POLL_MS; the pacer
 *  reveals it at a steady pace so a reply types word by word instead of jumping a poll's worth at a time.
 *  Pure and clock-free: the caller passes the elapsed time. `shown` is always a prefix of the server's text (or the
 *  common prefix after a rewrite), so the pacer never invents text. Presentation only: it never decides anything. */
export const LIVE_TYPING = Object.freeze({
  /** Characters per second while the backlog is small (the phone's baseRate). */
  baseRate: 60,
  /** A backlog is shown within about this many seconds (the phone's drainTime). */
  drainTime: 0.9,
  /** Never more than this many characters per tick (the phone's maxStep). */
  maxStep: 400,
  /** Prefer a word end within this many characters, so words don't appear letter by letter. */
  wordLookahead: 8,
  /** Tick interval in ms (the phone's revealInterval, 20 Hz). */
  revealIntervalMs: 50,
});
/** web-stream-1121: how often the page reads a running Chat reply (was the 750 ms idle cadence for everything). */
export const CHAT_STREAM_POLL_MS = 150;

/** The pacer's target for the visible chat: the request's text so far, or null when this page's visible chat does not own
 *  the request, nothing is typed yet, or the text was withdrawn (a withdrawn reply shows no text). */
export function liveReplyTarget(preview: Readonly<{ text: string; disabled?: boolean }> | null | undefined, ownsVisibleChat: boolean): string | null {
  return ownsVisibleChat && preview && !preview.disabled && preview.text ? preview.text : null;
}

/** Follow the tail while the live reply grows: an instant scroll (a smooth one would restart on every typed word), and
 *  only while the reader has not scrolled away (PRODUCT-05C followTail). Nothing typed: no scroll. */
export function liveReplyScroll(liveLength: number, followTail: boolean): 'instant' | null {
  return liveLength > 0 && followTail ? 'instant' : null;
}

export type LiveTypingState = Readonly<{ shown: string; carry: number }>;
export const LIVE_TYPING_EMPTY: LiveTypingState = Object.freeze({ shown: '', carry: 0 });

const high = (code: number) => code >= 0xd800 && code <= 0xdbff;
/** Never end a revealed prefix between the two halves of a surrogate pair. */
function whole(text: string, end: number): number {
  return end > 0 && end < text.length && high(text.charCodeAt(end - 1)) ? end + 1 : end;
}
function commonPrefix(a: string, b: string): string {
  let i = 0;
  while (i < a.length && i < b.length && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return a.slice(0, i > 0 && high(a.charCodeAt(i - 1)) ? i - 1 : i);
}

/** One tick: move `shown` toward `target`. Returns the same state object when nothing changed.
 *  - target null (no live text, or withdrawn): show nothing at once.
 *  - flush (Stop, finish): show the whole target at once.
 *  - a target that no longer starts with `shown` (rewrite): fall back to the common prefix, then continue. */
export function stepLiveTyping(state: LiveTypingState, target: string | null, dt: number, flush = false): LiveTypingState {
  if (target === null) return state.shown === '' && state.carry === 0 ? state : LIVE_TYPING_EMPTY;
  if (flush) return state.shown === target && state.carry === 0 ? state : Object.freeze({ shown: target, carry: 0 });
  if (!target.startsWith(state.shown)) return stepLiveTyping(Object.freeze({ shown: commonPrefix(target, state.shown), carry: 0 }), target, dt);
  const backlog = target.length - state.shown.length;
  if (backlog <= 0) return state;
  const rate = Math.max(LIVE_TYPING.baseRate, backlog / LIVE_TYPING.drainTime);
  let carry = state.carry + rate * Math.max(0, dt);
  let n = Math.min(backlog, LIVE_TYPING.maxStep, Math.floor(carry));
  if (n <= 0) return carry === state.carry ? state : Object.freeze({ shown: state.shown, carry });
  carry -= n;
  const rest = target.slice(state.shown.length);
  const ahead = rest.slice(n, n + LIVE_TYPING.wordLookahead).search(/[ \n]/);
  if (ahead >= 0) n += ahead + 1;
  n = whole(rest, Math.min(n, rest.length));
  return Object.freeze({ shown: state.shown + rest.slice(0, n), carry });
}
