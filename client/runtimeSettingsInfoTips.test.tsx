// 69191 D + UIP rev1 (T1, T2, N1–N4): an info tip next to both switches and all five limits. No DOM library is installed (no new dependencies), so the
// interaction is exercised through the real button handlers of InfoTipView plus the open/close rule, re-rendered each step.
import assert from 'node:assert/strict';
import test from 'node:test';
import React, {type ReactElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {RAM_LIMIT_COPY, RUNTIME_SHAPE_COPY, RUNTIME_TIPS, RuntimeSettingsView} from '../src/components/zeroos/system/RuntimeSettings';
import {INFO_TIP_HOVER_DELAY_MS, InfoTipView, createInfoTipController, positionInfoTip} from '../src/components/zeroos/system/InfoTip';
import {RAM_LIMIT_KEYS, defaultRamLimits, type RuntimePreferencesView} from '../shared/contracts/runtimePreferences';

const view = (adaptive: boolean): RuntimePreferencesView => ({
  ram: {adaptive, totalGb: 24, limits: defaultRamLimits(24), defaults: defaultRamLimits(24)}, imageIdleUnloadEnabled: true,
});
const fields = Object.fromEntries(RAM_LIMIT_KEYS.map(key => [key, String(defaultRamLimits(24)[key])])) as never;
const page = (adaptive = false) => renderToStaticMarkup(
  <RuntimeSettingsView view={view(adaptive)} fields={fields} saving={false} onField={() => {}} onSaveLimits={() => {}} onSave={() => {}} />);
const html = (text: string) => text.replace(/&/g, '&amp;');

const SETTINGS = [
  [RUNTIME_SHAPE_COPY.adaptive, RUNTIME_TIPS.adaptive],
  [RUNTIME_SHAPE_COPY.imageIdle, RUNTIME_TIPS.imageIdle],
  ...RAM_LIMIT_KEYS.map(key => [RAM_LIMIT_COPY[key].label, RUNTIME_TIPS[key]] as const),
] as const;

test('7 info icons: both switches and all five limits, in Adaptive and Manual', () => {
  for (const adaptive of [true, false]) {
    const markup = page(adaptive);
    assert.equal(markup.match(/data-info-tip=""/g)?.length, 7);
    assert.equal(markup.match(/lucide-info/g)?.length, 7);
    for (const [label, text] of SETTINGS) {
      assert.ok(markup.includes(`aria-label="About ${html(label)}"`), label);
      assert.ok(markup.includes(html(text)), `${label} tip text`);
    }
  }
  // Each limit tip starts with UIP's hint; the visible line under the input keeps only the default.
  for (const key of RAM_LIMIT_KEYS) assert.ok(RUNTIME_TIPS[key].startsWith(RAM_LIMIT_COPY[key].hint), key);
  assert.ok(RUNTIME_TIPS.imageIdle.includes('5 minutes') && RUNTIME_TIPS.imageIdle.includes('main chat model is never unloaded'));
});

test('aria wiring: a focusable button named "About …" described by its role=tooltip', () => {
  const markup = page();
  const buttons = [...markup.matchAll(/<button type="button" aria-label="About [^"]+" aria-describedby="([^"]+)"/g)];
  assert.equal(buttons.length, 7);
  const ids = buttons.map(match => match[1]);
  assert.equal(new Set(ids).size, 7, 'unique ids');
  for (const id of ids) assert.match(markup, new RegExp(`<span role="tooltip" id="${id}" hidden=""`));
  // Labels still name their controls: limit inputs have their own ids and the ⓘ sits outside each <label>.
  for (const key of RAM_LIMIT_KEYS) assert.ok(markup.includes(`for="runtime-limit-${key}"`) && markup.includes(`id="runtime-limit-${key}"`), key);
  assert.doesNotMatch(markup, /<label[^>]*>(?:(?!<\/label>).)*<button/s);
});

/** Drives the real InfoTipView button handlers into the real controller; returns the rendered open state after each step. */
function harness() {
  let open = false;
  const controller = createInfoTipController(next => { open = next; });
  const button = () => {
    const element = InfoTipView({id: 't', label: 'Swap use limit (GB)', text: 'TIP', open, onEvent: controller.handle}) as ReactElement<{children: ReactElement[]}>;
    return element.props.children[0] as ReactElement<Record<string, (value?: unknown) => void>>;
  };
  const shown = () => {
    const markup = renderToStaticMarkup(<InfoTipView id="t" label="Swap use limit (GB)" text="TIP" open={open} onEvent={() => {}} />);
    return !/<span role="tooltip" id="t" hidden=""/.test(markup);
  };
  const fire = (handler: string, argument?: unknown) => { button().props[handler](argument); return shown(); };
  return {fire, shown};
}

test('hover shows the tip after ~300 ms (not before) and mouse-leave hides it at once; leaving early cancels', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  assert.equal(INFO_TIP_HOVER_DELAY_MS, 300);
  const tip = harness();
  assert.equal(tip.fire('onMouseEnter'), false);
  t.mock.timers.tick(299);
  assert.equal(tip.shown(), false);
  t.mock.timers.tick(1);
  assert.equal(tip.shown(), true);
  assert.equal(tip.fire('onMouseLeave'), false);
  // Crossing the grid: enter then leave before the delay never opens it.
  assert.equal(tip.fire('onMouseEnter'), false);
  t.mock.timers.tick(150);
  assert.equal(tip.fire('onMouseLeave'), false);
  t.mock.timers.tick(1000);
  assert.equal(tip.shown(), false);
});

test('keyboard focus shows the tip at once; blur and Escape hide it; other keys keep it', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const tip = harness();
  assert.equal(tip.fire('onFocus'), true, 'instant, no timer tick');
  assert.equal(tip.fire('onBlur'), false);
  assert.equal(tip.fire('onFocus'), true);
  assert.equal(tip.fire('onKeyDown', {key: 'Tab'}), true);
  assert.equal(tip.fire('onKeyDown', {key: 'Escape'}), false);
  // A hover that is still waiting is cancelled by Escape.
  tip.fire('onMouseEnter'); tip.fire('onKeyDown', {key: 'Escape'}); t.mock.timers.tick(500);
  assert.equal(tip.shown(), false);
});

test('a tap or click toggles the tip (touch), and a mouse press does not open-then-close it', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const tip = harness();
  // Touch / Safari: no focus event, just click.
  assert.equal(tip.fire('onClick'), true);
  assert.equal(tip.fire('onClick'), false);
  // Mouse click: press → focus → click opens once; a second click closes.
  tip.fire('onMouseDown'); assert.equal(tip.fire('onFocus'), false); assert.equal(tip.fire('onClick'), true);
  assert.equal(tip.fire('onClick'), false);
  // A click during the hover delay opens at once and the pending timer can't flip it later.
  tip.fire('onMouseEnter'); assert.equal(tip.fire('onClick'), true); t.mock.timers.tick(500);
  assert.equal(tip.shown(), true);
});

test('UIP T1: in Adaptive ON the limit tips are reachable (no disabled fieldset) while the values stay read-only and Save is absent', () => {
  const markup = page(true);
  const details = markup.slice(markup.indexOf('<details'), markup.indexOf('</details>'));
  assert.doesNotMatch(details, /<fieldset disabled/);
  assert.equal(details.match(/<button type="button" aria-label="About /g)?.length, 5);
  assert.doesNotMatch(details, /<button[^>]*disabled/);
  assert.equal(details.match(/readOnly=""/g)?.length, 5);
  assert.doesNotMatch(markup, /Save RAM limits/);
});

test('info tip keeps a 24 px trigger and uses a fixed-position overlay', () => {
  const markup = page(false);
  assert.equal(markup.match(/<span class="inline-flex align-middle" data-info-tip="">/g)?.length, 7, 'tip root is not positioned');
  assert.equal(markup.match(/role="tooltip"[^>]*class="pointer-events-none fixed z-50 /g)?.length, 7);
  assert.doesNotMatch(markup, /w-72/);
  for (const key of RAM_LIMIT_KEYS) assert.match(markup, new RegExp(`<span class="relative mb-1 flex items-center gap-1.5"><label for="runtime-limit-${key}"`));
  assert.equal(markup.match(/<div class="relative (my-4 )?flex items-center justify-between gap-4">/g)?.length, 2, 'both switch rows');
  assert.equal(markup.match(/class="inline-flex size-6 items-center/g)?.length, 7);
  assert.equal(markup.match(/<svg[^>]*lucide-info[^>]*aria-hidden="true"/g)?.length, 7);
  assert.doesNotMatch(markup, /ⓘ/);
});


test('a focus-open image tip flips above the button at the lower edge', () => {
  const tip = harness();
  assert.equal(tip.fire('onFocus'), true);
  const viewport = {left: 0, top: 0, width: 1100, height: 828};
  const button = {left: 305, right: 329, top: 729, bottom: 753};
  const position = positionInfoTip(button, {width: 360, height: 78}, viewport);
  assert.ok(position.top + 78 < button.top, 'tip flips above the button');
  assert.ok(position.top >= viewport.top);
  assert.equal(tip.fire('onKeyDown', {key: 'Escape'}), false);
});

test('the tip stays within a narrow and offset viewport even when it cannot fit on either side of the trigger', () => {
  const viewport = {left: 25, top: 35, width: 280, height: 200};
  const button = {left: 275, right: 299, top: 110, bottom: 134};
  const tip = {width: 260, height: 156};
  const position = positionInfoTip(button, tip, viewport);
  assert.ok(position.left >= viewport.left);
  assert.ok(position.left + tip.width <= viewport.left + viewport.width);
  assert.ok(position.top >= viewport.top);
  assert.ok(position.top + tip.height <= viewport.top + viewport.height);
});
