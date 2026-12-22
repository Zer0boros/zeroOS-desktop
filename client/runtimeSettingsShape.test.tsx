// 69191 Settings → Runtime shape (Owner): exactly two switches, Adaptive ON shows resolved values read-only,
// Adaptive OFF (Manual) makes the Advanced limits editable. The old RAM policy switch must not come back.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {RUNTIME_SHAPE_COPY, RuntimeSettingsView} from '../src/components/zeroos/system/RuntimeSettings';
import {RAM_LIMIT_KEYS, defaultRamLimits, type RuntimePreferencesView} from '../shared/contracts/runtimePreferences';

const view = (adaptive: boolean): RuntimePreferencesView => ({
  ram: {adaptive, totalGb: 24, limits: adaptive ? defaultRamLimits(24) : {...defaultRamLimits(24), highHeadroomGb: 7},
    defaults: defaultRamLimits(24)},
  imageIdleUnloadEnabled: true,
});
const render = (v: RuntimePreferencesView, fields = Object.fromEntries(RAM_LIMIT_KEYS.map(key => [key, String(v.ram.limits[key])]))) =>
  renderToStaticMarkup(<RuntimeSettingsView view={v} fields={fields as never} saving={false}
    onField={() => {}} onSaveLimits={() => {}} onSave={() => {}} />);
const advanced = (html: string) => html.slice(html.indexOf('<details'), html.indexOf('</details>'));

test('the page has exactly two switches: Adaptive RAM limits and Unload image model when idle', () => {
  for (const adaptive of [true, false]) {
    const html = render(view(adaptive));
    assert.equal(html.match(/role="switch"/g)?.length, 2, `adaptive=${adaptive}`);
    assert.match(html, /id="runtime-ram-adaptive"/);
    assert.match(html, /id="runtime-image-idle"/);
    assert.ok(html.includes(RUNTIME_SHAPE_COPY.adaptive) && html.includes(RUNTIME_SHAPE_COPY.imageIdle));
    assert.equal(html.match(/<select/g), null, 'no Parallel replies select');
    assert.doesNotMatch(html, /parallel replies/i, 'the settings page offers no reply mode or help for changing it');
    assert.match(html, /Restore defaults/);
  }
});

test('Adaptive ON shows the resolved values read-only, collapsed, without Save', () => {
  const html = render(view(true));
  const details = advanced(html);
  assert.match(details, /data-runtime-advanced="read-only"/);
  assert.doesNotMatch(details.slice(0, details.indexOf('>')), /\sopen/);
  // UIP rev1 T1: the fieldset is not disabled (the ⓘ tips stay reachable); the five inputs are read-only instead.
  assert.doesNotMatch(details, /<fieldset disabled/);
  assert.equal(details.match(/readOnly=""/g)?.length, 5);
  for (const key of RAM_LIMIT_KEYS) assert.match(details, new RegExp(`value="${defaultRamLimits(24)[key]}"`));
  assert.doesNotMatch(html, /Save RAM limits/);
  assert.ok(html.includes(RUNTIME_SHAPE_COPY.adaptiveOn(24)));
});

test('Adaptive OFF (Manual) makes the five limits editable with Save, and 0 still turns off one limit', () => {
  const html = render(view(false));
  const details = advanced(html);
  assert.match(details, /data-runtime-advanced="editable"/);
  assert.match(details.slice(0, details.indexOf('>')), /\sopen/);
  assert.doesNotMatch(details, /<fieldset disabled/);
  assert.equal(details.match(/readOnly=""/g), null);
  assert.equal(details.match(/type="number"/g)?.length, 5);
  assert.match(details, /value="7"/);
  assert.match(details, /Save RAM limits/);
  assert.match(details, /Enter 0 to turn off/);
  assert.ok(html.includes(RUNTIME_SHAPE_COPY.adaptiveOff));
});

test('guard: the old RAM policy on/off switch and its off-state warning are gone', () => {
  const source = readFileSync(new URL('../src/components/zeroos/system/RuntimeSettings.tsx', import.meta.url), 'utf8');
  for (const removed of [/runtime-ram-limits/, /Use RAM limits/, /With RAM limits off/, /ram:\s*\{\s*enabled/, /\.ram\.enabled/]) {
    assert.doesNotMatch(source, removed);
  }
  const contract = readFileSync(new URL('../shared/contracts/runtimePreferences.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(contract.slice(contract.indexOf('export type RuntimePreferencesPatch')), /enabled\?: boolean;\s*thresholds|\benabled: boolean/);
});
