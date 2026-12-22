// 69191 C (Owner b): Manual with all five limits at 0 shows one warning in the existing warning style.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {RUNTIME_SHAPE_COPY, RuntimeSettingsView, allLimitsOff} from '../src/components/zeroos/system/RuntimeSettings';
import {RAM_LIMIT_KEYS, defaultRamLimits, type RamLimits, type RuntimePreferencesView} from '../shared/contracts/runtimePreferences';

const WARNING = 'All memory limits are off. Memory protection is effectively turned off, and the Mac can slow down or freeze under heavy work.';
const zeros = Object.fromEntries(RAM_LIMIT_KEYS.map(key => [key, 0])) as RamLimits;
const asFields = (limits: RamLimits) => Object.fromEntries(RAM_LIMIT_KEYS.map(key => [key, String(limits[key])])) as Record<keyof RamLimits, string>;
const view = (adaptive: boolean, limits: RamLimits): RuntimePreferencesView => ({
  ram: {adaptive, totalGb: 24, limits: adaptive ? defaultRamLimits(24) : limits, defaults: defaultRamLimits(24)}, imageIdleUnloadEnabled: true,
});
const render = (adaptive: boolean, saved: RamLimits, fields = asFields(saved)) => renderToStaticMarkup(
  <RuntimeSettingsView view={view(adaptive, saved)} fields={fields} saving={false} onField={() => {}} onSaveLimits={() => {}} onSave={() => {}} />);
const escape = (text: string) => text.replace(/’/g, '’');

test('all five limits at 0 in Manual show the warning (edited values, and saved values when reopening)', () => {
  assert.equal(RUNTIME_SHAPE_COPY.allLimitsOff, WARNING);
  // Reopening: the page starts its fields from the saved limits.
  const reopened = render(false, zeros);
  assert.ok(reopened.includes(escape(WARNING)));
  assert.match(reopened, /role="alert" data-runtime-all-limits-off="" class="[^"]*bg-warn\/10[^"]*text-warn/);
  // Editing: saved values are the defaults, the fields being edited are all 0.
  assert.ok(render(false, defaultRamLimits(24), asFields(zeros)).includes(escape(WARNING)));
  assert.equal(allLimitsOff(false, {...asFields(zeros), swapRiseThresholdGb: '0.0'}), true);
});

test('four zeros, an empty field, or any non-zero limit show no warning', () => {
  for (const key of RAM_LIMIT_KEYS) {
    const four = {...asFields(zeros), [key]: '1'};
    assert.equal(allLimitsOff(false, four), false, key);
    assert.ok(!render(false, zeros, four).includes('data-runtime-all-limits-off'), key);
    assert.equal(allLimitsOff(false, {...asFields(zeros), [key]: ''}), false, `${key} empty`);
  }
  assert.ok(!render(false, defaultRamLimits(24)).includes('data-runtime-all-limits-off'));
});

test('Adaptive ON never shows the warning, even with zeros left in the fields', () => {
  assert.equal(allLimitsOff(true, asFields(zeros)), false);
  assert.ok(!render(true, zeros, asFields(zeros)).includes('data-runtime-all-limits-off'));
  assert.ok(!render(true, zeros, asFields(zeros)).includes('All memory limits are off'));
});
