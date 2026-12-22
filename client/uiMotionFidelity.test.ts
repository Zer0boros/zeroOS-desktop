import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {loadCss} from './themeTokenTestUtils';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Mark } from '../src/components/zeroos/Mark';
import { Button } from '../src/components/ui/button';
const css = loadCss(new URL('../src/styles.css',import.meta.url).pathname).toString();
const read = (p: string) => fs.readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
for (const [family, seconds] of [['orb','7.4'],['logo','7.4'],['start','5.2'],['control','4.6'],['card','2.4'],['stage','4.8']]) {
  test(`${family} has its own literal perimeter period ${seconds}s`, () => {
    assert.ok(css.includes(`--zero-${family}-period: ${seconds}s`));
    assert.ok(css.includes(`var(--zero-${family}-period)`));
  });
}
test('Mark has independent inset face and stable semantic glyph', () => {
  const html = renderToStaticMarkup(React.createElement(Mark));
  assert.match(html, /zero-mark-face/); assert.match(html, /zero-glyph/);
  assert.match(css, /\.zero-mark::before\s*\{[^}]*animation: zero-border-orbit/s);
  assert.doesNotMatch(css, /\.zero-glyph\s*\{[^}]*animation:/s);
});
test('Start effective recipe outranks utilities and has independent reflection', () => {
  assert.match(css, /\/\* Motion fidelity: unlayered/);
  const final = css.slice(css.indexOf('/* Motion fidelity: unlayered'));
  assert.match(final, /\.zero-control\.zero-start\s*\{[^}]*border-radius: 22px;[^}]*780ms/s);
  assert.match(final, /\.zero-start::before\s*\{[^}]*800ms/s);
  assert.match(final, /\.zero-control\.zero-start::after\s*\{[^}]*opacity: 1;[^}]*var\(--zero-start-period\)/s);
  assert.match(renderToStaticMarkup(React.createElement(Button, { className: 'zero-start text-fg', children: 'Start' })), /zero-start/);
});
test('day/night fade and paired glyph micro-animation are distinct', () => {
  const top = read('components/zeroos/TopBar.tsx');
  assert.match(top, /zero-theme-sun/); assert.match(top, /zero-theme-moon/);
  assert.match(top, /onClick=\{\(\) => setTheme\(theme === "light" \? "dark" : "light"\)\}/);
  assert.match(css, /opacity 280ms[^;]*transform 460ms/);
  assert.match(css, /--zero-theme-duration: 900ms/);
  assert.match(css, /zero-canvas-light[^}]*opacity: var\(--zero-day\)/);
});
test('ceremony aura and real-stage animation are scoped', () => {
  assert.match(css, /width: 720px; height: 720px/); assert.match(css, /opacity: \.62/);
  for (const file of ['BootScreen', 'ShutdownScreen']) {
    const source = read(`components/zeroos/${file}.tsx`);
    assert.match(source, /zero-stage-icon/); assert.match(source, /zero-stage-working/);
    assert.doesNotMatch(source, /zero-working bg-panel|spin-slow/);
  }
  assert.match(css, /\.zero-checklist[\s\S]*420ms/);
});
test('all actual shutdown entry buttons use one local hold with unchanged action', () => {
  for (const file of ['TopBar', 'system/Power']) {
    const source = read(`components/zeroos/${file}.tsx`);
    assert.match(source, /useShutdownHold\(/); assert.match(source, /beginStop/);
    assert.doesNotMatch(source, /onClick=\{beginStop\}/);
    assert.match(source, /zero-hold-fill/);
  }
});
test('static panels stay static; selected cards are not perpetually animated', () => {
  assert.match(css, /\.zero-action-card/);
  assert.doesNotMatch(read('components/zeroos/primitives.tsx'), /onClick|role="button"/);
  assert.match(css, /zero-stage-working::after/);
});
test('selection lenses are contained and do not own navigation or Radix value', () => {
  assert.match(read('components/zeroos/Sidebar.tsx'), /SelectionLens/);
  assert.match(read('components/ui/tabs.tsx'), /SelectionLens/);
});
test('reduced motion freezes decorations while hold time remains literal', () => {
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*zero-mark::before[\s\S]*animation: none !important/);
  assert.match(css, /\.zero-hold\[data-holding="true"\] \.zero-hold-fill[\s\S]*720ms linear/);
});

test('lens preserves partially clipped targets and hides offscreen/collapsed targets', async () => {
  const { selectionLensPlacement } = await import('../src/components/zeroos/primitives');
  const host = { top: 100, left: 20, right: 220, bottom: 400, width: 200, height: 300 };
  const target = { top: 130, left: 28, right: 212, bottom: 174, width: 184, height: 44 };
  assert.deepEqual(selectionLensPlacement(host, target, 0, 240), { x: 8, y: 270, width: 184, height: 44 });
  assert.deepEqual(selectionLensPlacement(host, { ...target, top: 90, bottom: 134 }, 0, 240), { x: 8, y: 230, width: 184, height: 44 });
  assert.equal(selectionLensPlacement(host, { ...target, top: 410, bottom: 454 }), null);
  assert.equal(selectionLensPlacement(host, { ...target, width: 0 }), null);
});

test('READY visual retention is gated, inert, and removed at 560ms', async t => {
  const { retainReadyArtwork } = await import('../src/components/zeroos/primitives');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reduced = false; let appended = 0; let removed = 0; let heading = '';
  let readyCount = ''; let stageLabel = 'Working…'; let stageDetail = 'old detail';
  const status = { lifecycle: 'ready', bootStages: [{ name: 'runtime', state: 'optional', message: 'Knowledge degraded: synthetic' }, { name: 'Security', state: 'ready' }] };
  const row = { dataset: { stageName: 'runtime' }, querySelector: (selector: string) => selector === '[data-stage-label]' ? { set textContent(value: string) { stageLabel = value; } } : selector === '[data-stage-detail]' ? { set textContent(value: string) { stageDetail = value; } } : null };
  const classes: string[] = []; const attributes = new Map<string, string>();
  const snapshot = { inert: false, classList: { add: (value: string) => classes.push(value) },
    setAttribute: (key: string, value: string) => attributes.set(key, value),
    querySelector: (selector: string) => selector === '[data-boot-heading]' ? ({ set textContent(value: string) { heading = value; }, classList: { remove() {}, add() {} } }) : selector === '[data-boot-ready-count]' ? { set textContent(value: string) { readyCount = value; } } : null,
    querySelectorAll: (selector: string) => selector === '.zero-stage-row' ? [row] : [], remove: () => { removed++; } };
  const root = { dataset: { bootPhase: 'starting' }, cloneNode: () => snapshot };
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window'); const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { matchMedia: () => ({ matches: reduced }), addEventListener() {}, removeEventListener() {} } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { body: { appendChild() { appended++; } } } });
  try {
    retainReadyArtwork(root as unknown as HTMLElement, false, status); assert.equal(appended, 0);
    reduced = true; retainReadyArtwork(root as unknown as HTMLElement, true, status); assert.equal(appended, 0);
    reduced = false; root.dataset.bootPhase = 'off'; retainReadyArtwork(root as unknown as HTMLElement, true, status); assert.equal(appended, 0);
    root.dataset.bootPhase = 'starting'; retainReadyArtwork(root as unknown as HTMLElement, true, status);
    assert.equal(appended, 1); assert.equal(snapshot.inert, true); assert.equal(attributes.get('aria-hidden'), 'true'); assert.equal(heading, 'zeroOS READY'); assert.equal(readyCount, '0 of 1 ready'); assert.equal(stageLabel, 'Degraded'); assert.equal(stageDetail, 'Knowledge degraded: synthetic'); assert.ok(classes.includes('zero-ready-exit'));
    t.mock.timers.tick(559); assert.equal(removed, 0); t.mock.timers.tick(1); assert.equal(removed, 1);
  } finally {
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else Reflect.deleteProperty(globalThis, 'window');
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('final cascade preserves Light Mark and Start rail across interaction states', () => {
  const final = css.slice(css.indexOf('/* Motion fidelity: unlayered'));
  assert.match(final, /\.zero-sidebar \.zero-mark\s*\{[^}]*linear-gradient\(150deg, color-mix[^}]*#ffffff[^}]*#e8edf3[^}]*#f7f8fb/s);
  assert.match(css, /@property --zero-day/);
  assert.match(final, /\.zero-control\.zero-start:is\(:hover, :active, :focus-visible\)::after\s*\{[^}]*var\(--zero-start-period\)/s);
  assert.match(final, /\.zero-control\s*\{[^}]*scale: 1/s);
});

test('Power retains running eligibility and delegates the same held action', async t => {
  const { useZeroOS } = await import('../src/lib/zeroos/store');
  const { PowerView } = await import('../src/components/zeroos/system/Power');
  const old = useZeroOS.getState();
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.H;
  const nodes = (tree: React.ReactNode): React.ReactElement<Record<string, unknown>>[] => Array.isArray(tree) ? tree.flatMap(nodes) : React.isValidElement<Record<string, unknown>>(tree) ? [tree, ...nodes(tree.props.children as React.ReactNode)] : [];
  internals.H = { useSyncExternalStore: (_s: unknown, get: () => unknown) => get(), useDebugValue() {}, useCallback: (fn: unknown) => fn, useState: (value: unknown) => [value, () => {}], useMemo: (fn: () => unknown) => fn(), useLayoutEffect() {} };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  try {
    for (const lifecycle of ['ready', 'active', 'off', 'starting', 'stopping', 'recovery'] as const) {
      useZeroOS.setState({ lifecycle, beginStop: () => { calls++; } });
      const control = nodes(PowerView()).find(node => node.props['aria-label'] === 'Hold to shut down')!;
      const enabled = lifecycle === 'ready' || lifecycle === 'active' || lifecycle === 'recovery';
      assert.equal(control.props.disabled, !enabled);
      const before = calls;
      (control.props.onPointerDown as (event: unknown) => void)({ pointerId: 1, isPrimary: true, button: 0 });
      t.mock.timers.tick(719); assert.equal(calls, before);
      t.mock.timers.tick(1); assert.equal(calls, before + Number(enabled));
      (control.props.onClick as (event: unknown) => void)({ preventDefault() {} });
      assert.equal(calls, before + Number(enabled));
      if(lifecycle==='recovery'){
        const start=nodes(PowerView()).find(node=>node.props.children==='Start zeroOS');
        assert.equal(start?.props.disabled,true,'Start cannot bypass Recovery');
      }
    }
  } finally { internals.H = previous; useZeroOS.setState(old); }
});

test('moving Tabs lens preserves Radix value, disabled semantics and content', async () => {
  const { Tabs, TabsList, TabsTrigger, TabsContent } = await import('../src/components/ui/tabs');
  const markup = renderToStaticMarkup(React.createElement(Tabs, { defaultValue: 'one' },
    React.createElement(TabsList, {}, React.createElement(TabsTrigger, { value: 'one' }, 'First'), React.createElement(TabsTrigger, { value: 'two', disabled: true }, 'Second')),
    React.createElement(TabsContent, { value: 'one' }, 'Actual content')));
  assert.match(markup, /zero-selection-lens/); assert.match(markup, /aria-selected="true"/); assert.match(markup, /disabled=""/); assert.match(markup, /Actual content/);
});

test('ordinary hover/focus material overrides the more specific resting selector', () => {
  const prefix = '.zero-control:not(.bg-accent):not(.bg-fail):not(.bg-fg):not(:disabled)';
  const final = css.slice(css.indexOf('/* Motion fidelity: unlayered'));
  for (const state of [':hover', ':focus-visible']) {
    const selector = `${prefix}${state}`;
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const material = final.match(new RegExp(`${escaped}\\s*\\{([^}]+)`))?.[1];
    assert.ok(material, selector);
    assert.match(material, /backdrop-filter: blur\(18px\) saturate\(145%\)/);
    assert.match(material, /box-shadow: 0 16px 34px/);
    const reflection = final.match(new RegExp(`${escaped}::before\\s*\\{([^}]+)`))?.[1];
    assert.ok(reflection, `${selector}::before`); assert.match(reflection, /opacity: \.86; height: 54%/);
  }
});
