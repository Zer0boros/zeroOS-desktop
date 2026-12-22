// UIP notes on 759a1dc: (a) defaults read like their field, (b) Manual save result next to Save, (c) disclosure state kept.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {RuntimeSettingsView, formatGb, nextAdvancedDisclosure} from '../src/components/zeroos/system/RuntimeSettings';
import {RAM_LIMIT_KEYS, defaultRamLimits, type RamLimits, type RuntimePreferencesView} from '../shared/contracts/runtimePreferences';

const view = (adaptive: boolean, memory = 64): RuntimePreferencesView => ({
  ram: {adaptive, totalGb: memory, limits: defaultRamLimits(memory), defaults: defaultRamLimits(memory)}, imageIdleUnloadEnabled: true});
const fieldsOf = (l: RamLimits) => Object.fromEntries(RAM_LIMIT_KEYS.map(k => [k, String(l[k])])) as Record<keyof RamLimits, string>;
const render = (adaptive: boolean, status: {area: 'ram' | 'image'; text: string} | null = null, memory = 64) => renderToStaticMarkup(
  <RuntimeSettingsView view={view(adaptive, memory)} fields={fieldsOf(defaultRamLimits(memory))} saving={false} status={status}
    onField={() => {}} onSaveLimits={() => {}} onSave={() => {}} />);

test('(a) a default reads the same as its field: 0.75 shows 0.75, whole numbers stay whole', () => {
  assert.equal(defaultRamLimits(64).swapRiseThresholdGb, .75);
  for (const adaptive of [true, false]) {
    const html = render(adaptive);
    assert.match(html, /Default 0\.75 GB/);
    assert.doesNotMatch(html, /Default 0\.8 GB/);
    assert.match(html, /value="0\.75"/);
    assert.match(html, /Default 9 GB/);
  }
  assert.equal(formatGb(6), '6');
  assert.equal(formatGb(0), '0');
});

test('(b) in Manual the RAM save result sits next to Save RAM limits; in Adaptive it stays under Restore defaults', () => {
  const manual = render(false, {area: 'ram', text: 'Saved'});
  assert.equal(manual.match(/role="status"/g)?.length, 1);
  assert.match(manual, /<div class="flex flex-wrap items-center gap-3" data-runtime-save-row=""><button[^>]*>Save RAM limits<\/button><p role="status" class="text-sm text-muted">Saved<\/p><\/div>/);
  assert.ok(manual.indexOf('role="status"') < manual.indexOf('>Restore defaults</button>'));
  const adaptive = render(true, {area: 'ram', text: 'Saved'});
  assert.equal(adaptive.match(/role="status"/g)?.length, 1);
  assert.ok(adaptive.indexOf('role="status"') > adaptive.indexOf('>Restore defaults</button>'));
  assert.doesNotMatch(adaptive, /data-runtime-save-row/);
  // The image panel's status is unchanged.
  const image = render(false, {area: 'image', text: 'Saved'});
  assert.equal(image.match(/role="status"/g)?.length, 1);
  assert.ok(image.indexOf('role="status"') > image.indexOf('runtime-image-idle'));
});

test('(c) Advanced limits: opens on switching to Manual, collapses on switching to Adaptive, otherwise keeps the owner toggle', () => {
  let state = {open: false, manual: false};
  // Re-renders in Adaptive keep an owner-opened disclosure open.
  state = {open: true, manual: false};
  assert.equal(nextAdvancedDisclosure(state, false), state);
  // Switching to Manual opens it.
  state = nextAdvancedDisclosure(state, true);
  assert.deepEqual(state, {open: true, manual: true});
  // The owner closes it in Manual; re-renders (typing, Saving…, Saved) keep it closed instead of snapping.
  state = {open: false, manual: true};
  for (let i = 0; i < 3; i++) assert.equal(nextAdvancedDisclosure(state, true), state);
  // Switching back to Adaptive collapses it; switching to Manual again opens it.
  state = nextAdvancedDisclosure(state, false);
  assert.deepEqual(state, {open: false, manual: false});
  assert.deepEqual(nextAdvancedDisclosure(state, true), {open: true, manual: true});
  // First render follows the mode.
  assert.match(render(false), /<details[^>]* open=""/);
  assert.doesNotMatch(render(true).slice(render(true).indexOf('<details'), render(true).indexOf('<summary')), /open=""/);
});
