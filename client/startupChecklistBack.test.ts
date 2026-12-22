import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('native startup uses the ordinary controller without duplicating the browser checklist', () => {
  const window = read('native/zeroos/ControllerWindow.swift');
  assert.doesNotMatch(window, /StartupChecklist|startupChecklist/, 'the Mac window must not construct or present startup stages');
  assert.match(window, /statusLabel\.stringValue\s*=\s*presentation\.title/);
  assert.match(read('src/components/zeroos/BootScreen.tsx'), /boot\?\.bootStages/, 'the browser still shows observed startup stages');
});

test('a native status refresh never resizes the window to fit startup stages', () => {
  const window = read('native/zeroos/ControllerWindow.swift');
  const render = window.slice(window.indexOf('private func render()'), window.indexOf('func show()'));
  assert.match(render, /ControllerPresentation\(host:host\)/);
  assert.doesNotMatch(render, /window\.(?:setFrame|setContentSize)\s*\(/);
});
