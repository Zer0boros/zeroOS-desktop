import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { APPEARANCES } from '../src/lib/zeroos/appearance';

// Source-CSS contracts complement real component/admission tests in uiChatSlice2*.
// Browser automation is explicitly excluded: these are not claims of pixel QA.
const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const chat = css.slice(css.indexOf('/* Slice 2: centralized Chat presentation'));
function rule(selector: string, source = chat) {
  const offset = source.indexOf(`${selector} {`);
  assert.notEqual(offset, -1, `missing presentation rule: ${selector}`);
  return source.slice(offset + selector.length + 2, source.indexOf('}', offset));
}
function token(name: string) {
  const value = chat.match(new RegExp(`${name}: ([^;]+);`));
  assert.ok(value, `missing Chat paint token: ${name}`);
  return value[1];
}

test('Slice 2 phone remains bottom and tablet/desktop center only the genuine empty composition', () => {
  assert.match(rule('.zero-chat-layout'), /flex: 1 1 0/);
  assert.match(rule('.zero-chat-content'), /flex: 1 1 0/);
  assert.match(rule('.zero-chat-composer-slot'), /flex: 0 0 auto/);
  const boundary = chat.match(/@media \(min-width: (\d+)px\)/);
  assert.ok(boundary);
  const centeredAt = Number(boundary[1]);
  assert.equal(390 >= centeredAt, false);
  assert.equal(780 >= centeredAt, true);
  assert.equal(1024 >= centeredAt, true);
  const desktop = chat.slice(boundary.index);
  assert.match(rule('.zero-chat-layout[data-empty="true"] > .zero-chat-content', desktop), /flex: 0 0 auto/);
  assert.match(rule('.zero-chat-layout[data-empty="true"]::after', desktop), /flex: 1 1 0/);
});

test('Slice 2 first-message motion stays on composer slot and never transforms transcript or pane', () => {
  assert.match(rule('.zero-chat-composer-slot[data-first-message="true"]'), /animation: var\(--zero-chat-first-message-motion\)/);
  assert.match(rule('@keyframes zero-chat-first-message'), /translateY\(6px\)/);
  for (const selector of ['.zero-chat-pane', '.zero-chat-layout', '.zero-chat-content', '.zero-chat-transcript']) {
    assert.doesNotMatch(rule(selector), /\b(?:animation|transform|transition):/);
  }
});

test('Slice 2 glass and text remain stationary beneath noninteractive perimeter light', () => {
  assert.match(rule('.zero-chat-composer'), /isolation: isolate/);
  const body = rule('.zero-chat-composer-body');
  assert.match(body, /overflow: hidden/);
  assert.match(body, /background: var\(--zero-chat-composer-material\)/);
  assert.match(body, /border-radius: inherit/);
  assert.doesNotMatch(body, /\b(?:animation|transform):/);
  assert.match(rule('.zero-chat-composer-shell'), /pointer-events: none/);
  assert.match(rule('.zero-chat-perimeter'), /pointer-events: none/);
  assert.doesNotMatch(rule('.zero-chat-composer-shell'), /animation:/);
});

test('focus and owner-active work share one finite path clock without an angle or phase reset', () => {
  const rail = rule('.zero-chat-perimeter');
  assert.match(rail, /display: var\(--zero-chat-rails-display, var\(--zero-rails-display\)\)/);
  assert.match(rail, /opacity: 0/);
  const light = rule('.zero-chat-light');
  assert.match(light, /stroke-dasharray:/);
  assert.match(light, /animation-play-state: paused/);
  assert.doesNotMatch(light, /conic-gradient|color-accent|zero-skin/);
  const focus = chat.match(/--zero-chat-focus-motion: ([^;]+)/)![1];
  const work = chat.match(/--zero-chat-work-motion: ([^;]+)/)![1];
  assert.equal(focus, work, 'request cannot restart with a different speed');
  assert.match(rule('.zero-chat-composer[data-working="true"] > .zero-chat-perimeter'), /opacity:/);
  assert.doesNotMatch(chat, /zero-chat-light--echo/, 'working cannot introduce a second segment');
  assert.match(rule('@keyframes zero-chat-light-travel'), /stroke-dashoffset: -1000/);
});

test('idle focus stays neutral and trusted working uses the existing theme green token', () => {
  assert.equal(token('--zero-chat-light-color'), 'var(--color-muted)');
  assert.equal(token('--zero-chat-light-halo'), 'var(--color-muted)');
  const work = rule('.zero-chat-composer[data-working="true"]');
  assert.match(work, /--zero-chat-light-color: var\(--color-ready\)/);
  assert.match(work, /--zero-chat-light-halo: var\(--color-ready\)/);
  const focusedOpacity = Number(rule('.zero-chat-composer:focus-within > .zero-chat-perimeter').match(/opacity: ([\d.]+)/)![1]);
  const workOpacity = Number(rule('.zero-chat-composer[data-working="true"] > .zero-chat-perimeter').match(/opacity: ([\d.]+)/)![1]);
  assert.ok(focusedOpacity > 0 && workOpacity > focusedOpacity && workOpacity < 1);
  assert.doesNotMatch(rule('.zero-chat-light'), /gradient|zero-skin|color-accent/);
});

test('Send material stays luminous when disabled while working and complete retain distinct finishes', () => {
  assert.match(rule('.zero-chat-send-state'), /--zero-chat-action-material: var\(--zero-chat-send-material\)/);
  assert.match(rule('.zero-chat-send-state:disabled'), /opacity: 1/);
  assert.match(rule('.zero-chat-send-state[data-send-state="stopping"]'), /var\(--zero-chat-stop-material\)/);
  assert.match(rule('.zero-chat-send-state[data-send-state="complete"]'), /var\(--zero-chat-check-material\)/);
  assert.match(rule('.zero-chat-send-motion[data-activation="true"]'), /animation: var\(--zero-chat-send-motion\)/);
  assert.match(rule('.zero-chat-send-outgoing'), /pointer-events: none/);
  assert.doesNotMatch(rule('@keyframes zero-chat-check-in'), /rotate/);
});

test('selected Reasoning uses active-appearance ink over restrained glass while OFF remains neutral', () => {
  const selected = rule('.zero-chat-reasoning[aria-pressed="true"]');
  assert.match(selected, /var\(--zero-chat-reasoning-material\)/);
  assert.match(selected, /var\(--zero-chat-reasoning-border\)/);
  assert.match(selected, /color: var\(--zero-chat-reasoning-selected-ink\)/);
  const ink = token('--zero-chat-reasoning-selected-ink');
  assert.match(ink, /var\(--color-accent\)/);
  assert.match(ink, /var\(--color-fg\)/, 'foreground mixing keeps darker accents readable');
  assert.match(rule('.zero-chat-reasoning'), /color: var\(--color-muted\)/);
  const hover = rule('.zero-chat-reasoning:not([aria-pressed="true"]):not(:disabled):hover');
  assert.match(hover, /color: var\(--color-fg\)/);
  assert.doesNotMatch(hover, /reasoning-selected-ink/);
  assert.doesNotMatch(selected, /zero-skin|color-accent|color-ready|animation:|transform:/);
  assert.match(rule('.zero-chat-reasoning[aria-pressed="true"] .zero-chat-reasoning-brain'), /animation: var\(--zero-chat-reasoning-motion\)/);
});

test('idle Send consumes shared appearance and mode tokens rather than a fixed skin finish', () => {
  const material = token('--zero-chat-send-material');
  for (const name of ['color-accent', 'zero-skin-b', 'color-surface', 'zero-day']) {
    assert.match(material, new RegExp(`var\\(--${name}\\)`));
  }
  const ink = token('--zero-chat-send-ink');
  assert.match(ink, /var\(--zero-day\)/);
  assert.match(ink, /var\(--appearance-light-foreground,/);
  const border = token('--zero-chat-send-border');
  assert.match(border, /var\(--color-accent\)/);
  assert.match(border, /var\(--color-fg\)/);
  const idle = rule('.zero-chat-send-state');
  assert.match(idle, /color: var\(--zero-chat-send-ink\)/);
  assert.match(idle, /border: 1px solid var\(--zero-chat-send-border\)/);
  const paint = [material, ink, border, token('--zero-chat-reasoning-selected-ink')].join(' ');
  for (const appearance of APPEARANCES) {
    assert.ok(!paint.includes(appearance.dark.accent), `${appearance.name} must come from active variables`);
    assert.ok(!paint.includes(appearance.light.accent), `${appearance.name} Light must come from active variables`);
  }
  assert.doesNotMatch(chat, /\[data-appearance=/, 'no per-skin Composer patch');
});

test('terminal finishes override idle themed paint without borrowing appearance success semantics', () => {
  const working = rule('.zero-chat-send-state[data-send-state="stopping"]');
  const complete = rule('.zero-chat-send-state[data-send-state="complete"]');
  assert.match(working, /--zero-chat-action-material: var\(--zero-chat-stop-material\)/);
  assert.match(complete, /--zero-chat-action-material: var\(--zero-chat-check-material\)/);
  for (const state of [working, complete]) {
    assert.match(state, /\bcolor:/);
    assert.match(state, /\bborder-color:/);
    assert.doesNotMatch(state, /zero-chat-send-(?:ink|border|material)|color-accent/);
  }
  assert.notEqual(working.match(/\bcolor: ([^;]+);/)![1], complete.match(/\bcolor: ([^;]+);/)![1]);
  assert.match(rule('.zero-chat-send-state:disabled'), /opacity: 1/);
});

test('Slice 2 Plus suppresses generic Button traveling rail and lift, including keyboard and hover', () => {
  assert.match(rule('.zero-chat-composer .zero-chat-plus::after'), /display: none/);
  const plus = rule('.zero-chat-composer .zero-chat-plus:is(:hover, :focus-visible, :active)');
  assert.match(plus, /transform: none/);
  assert.match(plus, /box-shadow: none/);
});

test('disabling outgoing motion leaves its decorative overlay invisible', () => {
  assert.match(rule('.zero-chat-send-outgoing'), /opacity: 0/);
});

test('Slice 2 touch keeps usable actions, 16px textarea and containment without hiding attachments', () => {
  const touch = chat.slice(chat.indexOf('@media (max-width: 639px), (pointer: coarse)'));
  assert.match(touch, /\.zero-chat-send-state[^}]*min-width: 44px[^}]*min-height: 44px/s);
  assert.match(touch, /\.zero-chat-composer textarea[^}]*font-size: 16px/s);
  assert.match(rule('.zero-chat-attachment'), /max-width: min\(100%, 18rem\)/);
  assert.match(rule('.zero-chat-image__bitmap'), /max-width: 100%/);
  assert.match(rule('.zero-chat-message'), /overflow-wrap: anywhere/);
});

test('Slice 2 reduced motion cancels all decorative travel while keeping static selected and working state', () => {
  const reduced = chat.slice(chat.indexOf('@media (prefers-reduced-motion: reduce)'));
  for (const token of ['focus', 'work', 'breath', 'first-message', 'send', 'outgoing', 'stop', 'stop-enter', 'check', 'return', 'reasoning']) {
    assert.match(reduced, new RegExp(`--zero-chat-${token}-motion: none`));
  }
  assert.match(reduced, /animation: none !important/);
  assert.match(reduced, /transform: none !important/);
  assert.match(reduced, /stroke-dashoffset: 0/);
  assert.doesNotMatch(reduced, /opacity: 0/);
});

test('Slice 2 real ancillary controls, disclosures and warnings receive scoped recipes', () => {
  for (const selector of ['.zero-chat-user-message', '.zero-chat-assistant-message', '.zero-chat-message-controls', '.zero-chat-inline-action', '.zero-chat-source-disclosure', '.zero-chat-source-disclosure__record', '.zero-chat-attachment__pdf', '.zero-chat-notice', '.zero-chat-notice--warning', '.zero-chat-code', '.zero-chat-preview']) {
    assert.ok(rule(selector).trim());
  }
  assert.match(rule('.zero-chat-assistant-message'), /background: transparent/);
  assert.match(rule('.zero-chat-notice--warning'), /var\(--color-warn\)/);
  assert.doesNotMatch(chat, /\.zero-sidebar|\.zero-nav-row/);
});

test('Slice 2 composer avoids nested width/padding slabs and places outgoing glyph over the same action', () => {
  assert.match(rule('.zero-chat-composer-wrap'), /max-width: var\(--zero-chat-composer-width\)/);
  assert.match(rule('.zero-chat-composer-wrap'), /padding: 0/);
  assert.match(rule('.zero-chat-composer-body'), /min-height: var\(--zero-chat-composer-height\)/);
  assert.match(rule('.zero-chat-send-outgoing'), /inset: 0; margin: auto/);
  assert.match(rule('.zero-chat-send-state.zero-control'), /background: var\(--zero-chat-action-material\) !important/);
  assert.match(rule('.zero-chat-send-state.zero-control::after'), /display: none/);
});

test('Slice 2 terminal and stopping feedback remains visible when the real action is disabled', () => {
  assert.match(rule('.zero-chat-send-state[data-send-state="complete"]:disabled'), /opacity: 1/);
  assert.match(rule('.zero-chat-send-state[data-send-state="stopping"]:disabled'), /opacity: 1/);
});

test('Stop accessible label cannot create a second grid row and displace its visible square', () => {
  assert.match(rule('.zero-chat-send-state > .sr-only'), /position: absolute/);
  assert.match(rule('.zero-chat-send-state'), /place-items: center/);
});
