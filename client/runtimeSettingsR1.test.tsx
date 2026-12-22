// UIP rev1 R1/N2/N4/N5/N6 on the 69191 Runtime shape: labels, hints, per-panel status, one-sentence errors.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {RAM_LIMIT_COPY, RUNTIME_COPY, RuntimeSettingsView, formatGb} from '../src/components/zeroos/system/RuntimeSettings';
import {RUNTIME_PREFERENCES_UNREACHABLE, runtimePreferencesApi} from '../src/lib/zeroos/runtimePreferencesApi';
import {RAM_LIMIT_KEYS, defaultRamLimits, type RuntimePreferencesView} from '../shared/contracts/runtimePreferences';

const view = (patch: Partial<RuntimePreferencesView> = {}, adaptive = false): RuntimePreferencesView => ({
  ram: {adaptive, totalGb: 24, limits: defaultRamLimits(24), defaults: defaultRamLimits(24)},
  imageIdleUnloadEnabled: true, ...patch,
});
const fields = Object.fromEntries(RAM_LIMIT_KEYS.map(key => [key, String(defaultRamLimits(24)[key])])) as never;
const render = (v = view(), status: {area: 'ram' | 'image'; text: string} | null = null) => renderToStaticMarkup(
  <RuntimeSettingsView view={v} fields={fields} saving={false} status={status} onField={() => {}} onSaveLimits={() => {}} onSave={() => {}} />);
const advanced = (html: string) => html.slice(html.indexOf('<details'), html.indexOf('</details>'));

test('R1: every limit shows its plain label and hint, in both Adaptive and Manual', () => {
  for (const adaptive of [true, false]) {
    const inside = advanced(render(view({}, adaptive)));
    for (const key of RAM_LIMIT_KEYS) {
      assert.ok(inside.includes(RAM_LIMIT_COPY[key].label), `${key} label`);
      assert.ok(inside.includes(RAM_LIMIT_COPY[key].hint), `${key} hint`);
    }
  }
  assert.equal(RAM_LIMIT_COPY.swapRiseThresholdGb.label, 'Swap growth limit (GB per minute)');
  const html = render();
  assert.doesNotMatch(html, /Emergency reserve|High pressure threshold|Headroom for optional models|Sustained swap threshold|Swap increase per minute/);
  assert.ok(advanced(html).includes(RUNTIME_COPY.limitsNote), 'the 0-turns-off note shows in Manual');
  assert.ok(!advanced(render(view({}, true))).includes(RUNTIME_COPY.limitsNote), 'and not when the values are read-only');
});

test('N5 defaults match their field (up to two decimals); N4 image hint is always full strength', () => {
  // Revised after UIP's 759a1dc note a: up to two decimals, trailing zeros trimmed, so the default matches its field.
  assert.equal(formatGb(.4166), '0.42');
  assert.equal(formatGb(6), '6');
  assert.equal(formatGb(6.75), '6.75');
  assert.equal(formatGb(.75), '0.75');
  assert.equal(formatGb(.5), '0.5');
  const html = render(view({imageIdleUnloadEnabled: false}));
  assert.ok(html.includes(RUNTIME_COPY.imageIdleHint));
  assert.doesNotMatch(html, /opacity-50/);
  assert.match(html, /Default 0\.5 GB/);
});

test('N2 the status line shows only inside the panel that changed', () => {
  const html = render(view(), {area: 'image', text: 'Saved'});
  assert.equal(html.match(/role="status"/g)?.length, 1);
  assert.ok(html.indexOf('role="status"') > html.indexOf('runtime-image-idle'));
  const ram = render(view(), {area: 'ram', text: 'Saved'});
  assert.ok(ram.indexOf('role="status"') < ram.indexOf('runtime-image-idle'));
});

test('N6 a transport failure or timeout becomes one sentence', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = (async () => { throw new TypeError('Load failed'); }) as typeof fetch;
  await assert.rejects(runtimePreferencesApi.get(), {message: RUNTIME_PREFERENCES_UNREACHABLE});
  globalThis.fetch = (async () => new Response(JSON.stringify({ok: false, error: {message: 'Open Settings from Admin on this computer.'}}), {status: 403})) as typeof fetch;
  await assert.rejects(runtimePreferencesApi.get(), {message: 'Open Settings from Admin on this computer.'});
  globalThis.fetch = (async () => new Response(JSON.stringify({ok: false, error: {message: 'raw stack at x'}}), {status: 500})) as typeof fetch;
  await assert.rejects(runtimePreferencesApi.get(), {message: 'Runtime settings are unavailable.'});
});
