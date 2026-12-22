import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const helper = new URL('../src/components/zeroos/useShutdownHold.ts', import.meta.url);
test('shutdown admission helper exists as local presentation code', () => assert.ok(fs.existsSync(helper), '720ms hold admission is missing'));
const pointer = (pointerId = 1, isPrimary = true, button = 0) => ({ pointerId, isPrimary, button });
for (const mode of ['early release', 'complete once', 'pointercancel', 'pointerleave', 'lost capture', 'blur', 'Escape', 'unmount', 'eligibility loss', 'second pointer', 'non-primary', 'right button', 'keyboard early', 'keyboard complete', 'autorepeat', 'click only'] as const) {
  test(`hold: ${mode}`, async t => {
    assert.ok(fs.existsSync(helper), '720ms hold admission is missing');
    const { createShutdownHold } = await import('../src/components/zeroos/useShutdownHold.ts');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let calls = 0; let eligible = true; let holding = false;
    const hold = createShutdownHold({ confirm: () => { calls++; }, eligible: () => eligible, holding: value => { holding = value; } });
    const key = (key: string, repeat = false) => ({ key, repeat, preventDefault() {} });
    if (mode === 'keyboard early' || mode === 'keyboard complete' || mode === 'autorepeat') {
      hold.keyDown(key(' '));
      if (mode === 'autorepeat') { t.mock.timers.tick(400); hold.keyDown(key(' ', true)); t.mock.timers.tick(320); }
      else { t.mock.timers.tick(mode === 'keyboard early' ? 719 : 720); }
      hold.keyUp(key(' ')); hold.click({ preventDefault() {} });
    } else if (mode === 'click only') { hold.click({ preventDefault() {} }); }
    else {
      hold.pointerDown(pointer(1, mode !== 'non-primary', mode === 'right button' ? 2 : 0));
      if (mode === 'complete once') { t.mock.timers.tick(719); assert.equal(calls, 0); t.mock.timers.tick(1); hold.pointerEnd(pointer()); hold.click({ preventDefault() {} }); }
      else if (mode === 'second pointer') { t.mock.timers.tick(400); hold.pointerDown(pointer(2)); hold.pointerEnd(pointer(2)); t.mock.timers.tick(320); hold.pointerEnd(pointer()); }
      else if (mode === 'eligibility loss') { eligible = false; }
      else if (mode === 'early release') { t.mock.timers.tick(719); hold.pointerEnd(pointer()); }
      else if (mode === 'pointercancel' || mode === 'pointerleave' || mode === 'lost capture') { hold.pointerEnd(pointer()); }
      else if (mode === 'Escape') { hold.keyDown(key('Escape')); }
      else if (mode === 'unmount') { hold.dispose(); }
      else if (mode === 'blur') { hold.cancel(); }
    }
    t.mock.timers.tick(2000);
    assert.equal(calls, ['complete once', 'second pointer', 'keyboard complete', 'autorepeat'].includes(mode) ? 1 : 0);
    assert.equal(holding, false);
    hold.dispose();
  });
}

for (const reason of ['pointerleave', 'pointercancel', 'lostpointercapture', 'focus blur', 'window blur', 'global Escape', 'eligibility loss', 'unmount', 'unfocused Space'] as const) {
  test(`real hook binding cancels on ${reason}`, async t => {
    const React = await import('react');
    const { useShutdownHold } = await import('../src/components/zeroos/useShutdownHold');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    const previous = internals.H; const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const listeners = new Map<string, (event?: unknown) => void>();
    const effects: Array<() => void | (() => void)> = [];
    let calls = 0; let cleanup: void | (() => void) = undefined;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { addEventListener: (type: string, fn: (event?: unknown) => void) => listeners.set(type, fn), removeEventListener: (type: string) => listeners.delete(type) } });
    internals.H = { useState: () => [false, () => {}], useMemo: (fn: () => unknown) => fn(), useLayoutEffect: (fn: () => void | (() => void)) => effects.push(fn) };
    try {
      const props = useShutdownHold(true, () => { calls++; }); cleanup = effects.pop()!();
      const event = pointer() as unknown as React.PointerEvent<HTMLButtonElement>;
      if (reason === 'unfocused Space') listeners.get('keydown')?.({ key: ' ', repeat: false, preventDefault() {} });
      else props.onPointerDown!(event);
      t.mock.timers.tick(400);
      if (reason === 'pointerleave') props.onPointerLeave!(event);
      if (reason === 'pointercancel') props.onPointerCancel!(event);
      if (reason === 'lostpointercapture') props.onLostPointerCapture!(event);
      if (reason === 'focus blur') props.onBlur!({} as React.FocusEvent<HTMLButtonElement>);
      if (reason === 'window blur') listeners.get('blur')?.();
      if (reason === 'global Escape') listeners.get('keydown')?.({ key: 'Escape' });
      if (reason === 'unmount' || reason === 'eligibility loss') { cleanup?.(); cleanup = undefined; }
      if (reason === 'eligibility loss') { useShutdownHold(false, () => { calls++; }); cleanup = effects.pop()!(); }
      t.mock.timers.tick(1000); assert.equal(calls, 0);
    } finally {
      cleanup?.(); internals.H = previous;
      if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else Reflect.deleteProperty(globalThis, 'window');
    }
    assert.equal(listeners.size, 0);
  });
}

test('implicit touch capture still cancels when owning pointer moves outside', async t => {
  const { createShutdownHold } = await import('../src/components/zeroos/useShutdownHold');
  t.mock.timers.enable({ apis: ['setTimeout'] }); let calls = 0;
  const hold = createShutdownHold({ confirm: () => calls++, eligible: () => true, holding() {} });
  hold.pointerDown(pointer());
  t.mock.timers.tick(400);
  assert.equal(typeof hold.pointerMove, 'function', 'captured touch requires coordinate cancellation');
  hold.pointerMove({ pointerId: 2, clientX: 500, clientY: 500, currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 44 }) } });
  t.mock.timers.tick(100); assert.equal(calls, 0);
  hold.pointerMove({ pointerId: 1, clientX: 101, clientY: 20, currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 44 }) } });
  t.mock.timers.tick(500); assert.equal(calls, 0);
});
