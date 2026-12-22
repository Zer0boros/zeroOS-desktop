// 69191: RAM Police shows the five limits with the same labels as Settings → Runtime → Advanced limits.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {RAM_LIMIT_COPY} from '../src/components/zeroos/system/RuntimeSettings';
import {RamPoliceView} from '../src/components/zeroos/system/RamPolice';
import {RAM_LIMIT_KEYS} from '../shared/contracts/runtimePreferences';

test('RAM Police lists every limit with its Advanced limits label and none of the old labels', () => {
  const html = renderToStaticMarkup(<RamPoliceView />);
  for (const key of RAM_LIMIT_KEYS) assert.ok(html.includes(RAM_LIMIT_COPY[key].label), key);
  const source = readFileSync(new URL('../src/components/zeroos/system/RamPolice.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(html + source, /Emergency reserve|Optional-load headroom|Sustained swap threshold|Swap rise trigger/);
});
