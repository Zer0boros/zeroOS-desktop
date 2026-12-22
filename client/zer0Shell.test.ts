import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

async function presentation() {
  assert.ok(fs.existsSync(new URL('../src/zer0/presentation.ts', import.meta.url)), 'Run2 presentation is implemented');
  return import('../src/zer0/presentation');
}

// Removing a width boundary or changing a drawer transition breaks these Owner-visible contracts.
// Codex pass (Owner, Nov 20): the Review rail starts closed at every width; View changes / the toggle opens it.
test('right rail is closed by default at every width, opens on toggle at desktop, and navigation compacts below 1100', async () => {
  const { createPresentation, presentationReducer: reduce, visiblePanels } = await presentation();
  for (const [width, navigation, context] of [[1440, 'expanded', false], [1240, 'expanded', false], [1239, 'expanded', false], [1100, 'expanded', false], [1099, 'compact', false], [1080, 'compact', false]] as const) {
    assert.deepEqual(visiblePanels(createPresentation(width)), { navigation, context });
  }
  for (const width of [1440, 1240]) assert.deepEqual(visiblePanels(reduce(createPresentation(width), { type: 'toggle-context' })), { navigation: 'expanded', context: true });
  assert.equal(reduce(createPresentation(1239), { type: 'toggle-context' }).overlay, 'context', 'below 1240 the rail opens as the drawer');
});

test('opening the other drawer replaces the first at the minimum desktop width', async () => {
  const { createPresentation, presentationReducer: reduce, visiblePanels } = await presentation();
  let state = reduce(createPresentation(1080), { type: 'toggle-navigation' });
  assert.equal(state.overlay, 'navigation');
  state = reduce(state, { type: 'toggle-context' });
  assert.equal(state.overlay, 'context');
  assert.deepEqual(visiblePanels(state), { navigation: 'compact', context: true });
  state = reduce(state, { type: 'toggle-navigation' });
  assert.equal(state.overlay, 'navigation');
  assert.equal(visiblePanels(state).context, false);
});

test('Escape dismisses overlays and preserves desktop collapse preferences and tabs', async () => {
  const { createPresentation, presentationReducer: reduce, visiblePanels } = await presentation();
  const desktop = reduce(createPresentation(1440), { type: 'select-tab', tab: 'Tests' });
  assert.deepEqual(reduce(desktop, { type: 'close-overlay' }), desktop);
  let state = reduce(createPresentation(1080), { type: 'toggle-context' });
  state = reduce(state, { type: 'select-tab', tab: 'Preview' });
  state = reduce(state, { type: 'close-overlay' });
  assert.equal(state.overlay, null);
  assert.equal(state.tab, 'Preview');
  assert.equal(visiblePanels(state).context, false);
});

test('resize closes a drawer, preserves user collapse, and permits desktop re-expansion', async () => {
  const { createPresentation, presentationReducer: reduce, visiblePanels } = await presentation();
  let state = reduce(createPresentation(1440), { type: 'toggle-navigation' });
  state = reduce(state, { type: 'toggle-context' });
  state = reduce(state, { type: 'resize', width: 1080 });
  state = reduce(state, { type: 'toggle-context' });
  state = reduce(state, { type: 'resize', width: 1440 });
  assert.equal(state.overlay, null);
  // The rail starts closed (Codex pass); the user opened it at desktop, and that choice survives the drawer round trip.
  assert.deepEqual(visiblePanels(state), { navigation: 'compact', context: true });
  state = reduce(state, { type: 'toggle-navigation' });
  state = reduce(state, { type: 'toggle-context' });
  assert.deepEqual(visiblePanels(state), { navigation: 'expanded', context: false });
});

test('the actual shell exposes a draft and disables unwired product controls', async () => {
  assert.ok(fs.existsSync(new URL('../src/zer0/ZER0Shell.tsx', import.meta.url)), 'Dedicated Run2 shell is implemented');
  const { ZER0Shell } = await import('../src/zer0/ZER0Shell');
  const html = renderToStaticMarkup(React.createElement(ZER0Shell));
  for (const label of ['History', 'Search', 'Send']) {
    const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
    const button = buttons.find(value => value.includes(`aria-label="${label}"`));
    assert.ok(button, `${label} has a named affordance`);
    assert.match(button, /disabled=""/, `${label} cannot execute before wiring`);
    assert.match(button, /title="[^"]+"/, `${label} explains unavailability`);
  }
  assert.match(html,/aria-label="Projects" aria-expanded="true"/);
  assert.match(html,/aria-label="Create Project"/);
  const settings=(html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? []).find(value=>value.includes('aria-label="Settings"'));
  assert.ok(settings); assert.doesNotMatch(settings,/disabled=""/); assert.match(settings,/title="Settings/);
  const newChat = (html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? []).find(value => value.includes('aria-label="New Chat"'));
  assert.ok(newChat);
  assert.doesNotMatch(newChat, /disabled=""/);
  assert.match(newChat, /title="[^"]+"/);
  assert.match(html, /<textarea[^>]*aria-label="Message"/);
  assert.match(html, /Waiting for zeroOS/);
  assert.doesNotMatch(html, /No Project selected/);
  assert.match(html, /aria-label="Recents"/);
  assert.match(html, /New Chat/);
  assert.doesNotMatch(html, /Running|Local AI Ready|GPT-6|localhost:5173|Auto-approve|Apply|Sync/);
});

test('each rail tab has a truthful empty state and a selected accessible tab', async () => {
  assert.ok(fs.existsSync(new URL('../src/zer0/context/ContextRail.tsx', import.meta.url)), 'Context rail is implemented');
  const { ContextRail } = await import('../src/zer0/context/ContextRail');
  for (const [tab, empty] of [['Context', 'No goal available'], ['Changes', 'Changes unavailable'], ['Tests', 'CHECK results unavailable'], ['Preview', 'Retained preview unavailable']] as const) {
    const html = renderToStaticMarkup(React.createElement(ContextRail, { tab, onSelectTab() {}, overlay: false, onClose() {} }));
    assert.match(html, new RegExp(empty));
    assert.ok(html.includes(`aria-selected="true"`));
    assert.match(html, /role="tabpanel"/);
  }
});
