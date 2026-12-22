// web-stream-1121 (Owner via the Coordinator, 21 Nov 2026): the web page's Mac Chat reply streams word by word like the
// phone and looks exactly like a finished reply from the first word, with no preview / not-yet-saved labels.
// Covers the pacer (the phone's LiveTypingPacer constants), the target and scroll rules, the ChatPane wiring, the kept
// Stop / time-out / restart lines, and the R20 guard for every removed string.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CHAT_STREAM_POLL_MS, LIVE_TYPING, LIVE_TYPING_EMPTY, liveReplyScroll, liveReplyTarget, stepLiveTyping, type LiveTypingState } from '../src/lib/zeroos/liveTypingPacer';
import { usePacedText } from '../src/components/zeroos/presentation/usePacedText';
import { PRODUCT05_COPY } from '../src/lib/zeroos/product05ChatState';
Object.assign(globalThis, { React });
const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('the pacer uses the phone LiveTypingPacer constants (20 Hz ticks) and a 150 ms stream read', () => {
  assert.deepEqual({ ...LIVE_TYPING }, { baseRate: 60, drainTime: 0.9, maxStep: 400, wordLookahead: 8, revealIntervalMs: 50 });
  assert.equal(CHAT_STREAM_POLL_MS, 150);
  assert.ok(Object.isFrozen(LIVE_TYPING));
});

test('shown is always a prefix of the target and reaches it; ticks prefer word ends', () => {
  const target = 'The quick brown fox jumps over the lazy dog and keeps running across the wide green field.';
  let s: LiveTypingState = LIVE_TYPING_EMPTY, ticks = 0;
  while (s.shown !== target) {
    const next = stepLiveTyping(s, target, 0.05);
    assert.ok(target.startsWith(next.shown));
    assert.ok(next.shown.length >= s.shown.length);
    if (next.shown !== s.shown && /[ \n]/.test(target.slice(next.shown.length))) assert.match(next.shown, /[ \n]$/, 'a step ends on a word end');
    s = next; assert.ok(++ticks < 200);
  }
});

test('a backlog drains with the phone\'s time constant (drainTime), and one tick never shows more than maxStep (+ lookahead)', () => {
  const target = 'word '.repeat(200);   // 1000 characters arriving at once (e.g. a rejoin)
  let s: LiveTypingState = LIVE_TYPING_EMPTY, t = 0, atDrain = -1;
  while (s.shown !== target) {
    const before = s.shown.length; s = stepLiveTyping(s, target, 0.05); t += 0.05;
    assert.ok(s.shown.length - before <= LIVE_TYPING.maxStep + LIVE_TYPING.wordLookahead + 1);
    if (atDrain < 0 && t >= LIVE_TYPING.drainTime - 1e-9) atDrain = target.length - s.shown.length;
  }
  assert.ok(atDrain <= target.length * 0.45, `after drainTime ${atDrain} of ${target.length} characters were still waiting`);
  assert.ok(t <= 3.5, `drained in ${t.toFixed(2)} s`);
});

test('streamed like the Mac (text read every 150 ms) it types about one word per tick, with no long pauses', () => {
  const words = Array.from({ length: 120 }, (_, i) => ['alpha', 'be', 'gamma', 'delta', 'epsilon', 'to', 'of'][i % 7]);
  const full = words.join(' ') + '.';
  // A model at ~15 words/s; the page reads the text so far every 150 ms (with up to 60 ms of jitter).
  const arrivedAt = (ms: number) => { const n = Math.min(words.length, Math.floor(ms / 1000 * 15)); return n >= words.length ? full : words.slice(0, n).join(' ') + (n ? ' ' : ''); };
  let s: LiveTypingState = LIVE_TYPING_EMPTY, target = '', nextRead = 0, last = -1;
  const gaps: number[] = [], perTick: number[] = [];
  for (let ms = 0; ms <= 12_000 && s.shown !== full; ms += 50) {
    if (ms >= nextRead) { target = arrivedAt(ms); nextRead = ms + 150 + (ms % 3) * 30; }
    const before = s.shown;
    s = stepLiveTyping(s, target, 0.05);
    if (s.shown !== before) { if (last >= 0) gaps.push(ms - last); last = ms; perTick.push(s.shown.slice(before.length).trim().split(/\s+/).filter(Boolean).length); }
  }
  assert.equal(s.shown, full);
  const steady = gaps.slice(5, -5);
  assert.ok(Math.max(...steady) <= 150, `longest pause ${Math.max(...steady)} ms`);
  const mean = perTick.reduce((a, b) => a + b, 0) / perTick.length;
  assert.ok(mean <= 2, `mean ${mean.toFixed(2)} words per visible step`);
  assert.ok(Math.max(...perTick.slice(5, -5)) <= 3, 'never a burst of a poll\'s worth of words');
});

test('flush shows everything at once; null (withdrawn) clears at once; a rewrite falls back to the common prefix', () => {
  const s = stepLiveTyping(LIVE_TYPING_EMPTY, 'Hello there world', 0.05);
  assert.equal(stepLiveTyping(s, 'Hello there world', 0, true).shown, 'Hello there world');
  assert.equal(stepLiveTyping(s, null, 0), LIVE_TYPING_EMPTY);
  assert.equal(stepLiveTyping(LIVE_TYPING_EMPTY, null, 0), LIVE_TYPING_EMPTY, 'nothing to clear keeps the same state');
  const typed = stepLiveTyping(LIVE_TYPING_EMPTY, 'Hello there', 0, true);
  const rewritten = stepLiveTyping(typed, 'Help me', 0);
  assert.ok('Help me'.startsWith(rewritten.shown)); assert.ok(rewritten.shown.startsWith('Hel'));
  assert.equal(stepLiveTyping(typed, 'Hello there', 0.05), typed, 'caught up: unchanged');
});

test('a step never splits a surrogate pair', () => {
  const target = '😀'.repeat(40);
  let s: LiveTypingState = LIVE_TYPING_EMPTY;
  for (let i = 0; i < 100 && s.shown !== target; i++) {
    s = stepLiveTyping(s, target, 0.017 * (1 + (i % 3)));
    const last = s.shown.charCodeAt(s.shown.length - 1);
    assert.ok(!(last >= 0xd800 && last <= 0xdbff), 'no lone high surrogate at the end');
  }
  const typed = Object.freeze({ shown: '😀😀', carry: 0 });
  const rewritten = stepLiveTyping(typed, '😀😃', 0);
  assert.ok(!rewritten.shown.endsWith('\ud83d'));
});

test('the target: only the visible chat\'s own text; withdrawn or empty text shows nothing', () => {
  assert.equal(liveReplyTarget({ text: 'abc' }, true), 'abc');
  assert.equal(liveReplyTarget({ text: 'abc' }, false), null);
  assert.equal(liveReplyTarget({ text: 'abc', disabled: true }, true), null);
  assert.equal(liveReplyTarget({ text: '' }, true), null);
  assert.equal(liveReplyTarget(null, true), null);
});

test('follow-tail: the growing live reply scrolls instantly only while the reader follows the tail', () => {
  assert.equal(liveReplyScroll(12, true), 'instant');
  assert.equal(liveReplyScroll(12, false), null);
  assert.equal(liveReplyScroll(0, true), null);
});

test('usePacedText with a 0 interval shows the target as-is (and nothing for null)', () => {
  const Probe = ({ target }: { target: string | null }) => React.createElement('p', null, usePacedText(target, false, 0));
  assert.equal(renderToStaticMarkup(React.createElement(Probe, { target: 'Typed **text**' })), '<p>Typed **text**</p>');
  assert.equal(renderToStaticMarkup(React.createElement(Probe, { target: null })), '<p></p>');
});

test('switching the request hides its prior paced text before effects run, even for a matching prefix', async () => {
  const { harness, words } = await import('./phase2dUiHarness');
  let id = 'a';
  let target = 'A preview';
  const h = harness(() => React.createElement('p', null, usePacedText(target, true, 50, id)));
  try {
    h.render();
    h.flush();
    assert.equal(words(h.render()), 'A preview');
    id = 'b';
    target = 'A preview followed by B';
    assert.equal(words(h.render()), '');
    h.flush();
    assert.equal(words(h.render()), target);
  } finally { h.restore(); }
});

test('Reduce Motion shows buffered text immediately and resuming motion keeps the visible prefix', async () => {
  const { harness, words } = await import('./phase2dUiHarness');
  const first = 'The full prefix available from the server';
  let target = first;
  let reducedMotion = false;
  const h = harness(() => React.createElement('p', null, usePacedText(target, false, reducedMotion ? 0 : undefined, 'motion-probe')));
  try {
    assert.equal(words(h.render()), '');
    h.flush();
    reducedMotion = true;
    assert.equal(words(h.render()), first);
    h.flush();
    target = `${first} plus more text`;
    assert.equal(words(h.render()), target);
    h.flush();
    // Restoring the preference must not send already-visible text back through the animation.
    reducedMotion = false;
    assert.equal(words(h.render()), target);
  } finally { h.restore(); }
});

test('ChatPane uses Reduce Motion for live text, keeps Stop flush and follows the tail', () => {
  const pane = read('src/components/zeroos/ChatPane.tsx');
  assert.match(pane, /const liveTarget = liveReplyTarget\(request\.preview, ownsVisibleChat\);/);
  assert.match(pane, /const reducedMotion = useChatReducedMotion\(\);/);
  assert.match(pane, /const liveText = usePacedText\(liveTarget, request\.cancelling, reducedMotion \? 0 : undefined, request\.active\?\.id\);/);
  assert.match(pane, /<LiveReply origin=\{request\.active\} access=\{access\} conversationId=\{conv\?\.id\} text=\{liveText\} \/>/);
  assert.match(pane, /const behavior = liveReplyScroll\(liveText\.length, followTail\);/);
  assert.doesNotMatch(pane, /ResponsePreview/);
  const transcript = pane.match(/<ChatTranscript\b.*?<\/ChatTranscript>/s)?.[0];
  assert.ok(transcript, 'the live transcript is present');
  assert.doesNotMatch(transcript, /previewStale/, 'stale telemetry must not replace the live reply');
  const live = read('src/components/zeroos/LiveReply.tsx');
  assert.match(live, /<ChatMessageFrame user=\{false\}>/); assert.match(live, /<ChatMessageBody user=\{false\}>/); assert.match(live, /<MarkdownMessage content=\{text\} \/>/);
  assert.doesNotMatch(live, /aria-label|text-muted|zero-chat-preview|AssistantMessageControls|SourceDisclosure/);
  assert.equal(fs.existsSync(path.join(ROOT, 'src/components/zeroos/ResponsePreview.tsx')), false);
});

test('the approved Stop / time-out / stall / restart lines are kept verbatim', () => {
  assert.equal(PRODUCT05_COPY.replyStopped, 'Reply stopped');
  assert.equal(PRODUCT05_COPY.replyTimedOutKept, 'This reply took too long and wasn’t finished. Your message is still in this chat.');
  assert.equal(PRODUCT05_COPY.replyStalledKept, 'This reply stopped partway and wasn’t finished. Your message is still in this chat.');
  assert.equal(PRODUCT05_COPY.replyRestartedKept, 'zeroOS restarted during this reply, so it wasn’t finished. Your message is still in this chat.');
});

// R20: every string removed by web-stream-1121 is gone from all product source (tests and docs excluded).
const REMOVED = [
  'Answer preview — not yet saved.',
  'Preview paused. Waiting for the final reply.',
  'Last received preview — connection unavailable.',
  'aria-label="Answer preview"',
  'Showing only the last received preview',
];
const PRODUCT_DIRS = ['src', 'personal', 'shared', 'server', 'native', 'public', 'scripts'];
const PRODUCT_FILES = ['index.html', 'zer0.html'];
function walk(dir: string, out: string[] = []): string[] {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return out;
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'dist') walk(rel, out); }
    else if (/\.(tsx?|mjs|cjs|js|html|css|swift|py|json)$/.test(e.name) && !/(\.test\.|_test\.py$|\.test\.mjs$)/.test(e.name)) out.push(rel);
  }
  return out;
}
test('R20 guard: no removed preview / not-yet-saved label remains in product source', () => {
  const files = [...PRODUCT_DIRS.flatMap(d => walk(d)), ...PRODUCT_FILES.filter(f => fs.existsSync(path.join(ROOT, f)))];
  assert.ok(files.length > 100, 'the walk covers the product source');
  const hits = files.flatMap(f => { const text = read(f); return REMOVED.filter(s => text.includes(s)).map(s => `${f}: ${s}`); });
  assert.deepEqual(hits, []);
  // No product component applies the old grey preview class (the dead CSS rule in styles.css is shared with the phone
  // page's stylesheet and is left byte-identical; nothing renders it).
  const users = files.filter(f => /\.(tsx?|html)$/.test(f) && read(f).includes('zero-chat-preview'));
  assert.deepEqual(users, []);
});
