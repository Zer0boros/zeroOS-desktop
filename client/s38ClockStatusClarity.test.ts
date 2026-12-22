import assert from 'node:assert/strict';
import test from 'node:test';
import { Button } from '../src/components/ui/button.tsx';
import { PurgeClockNotice } from '../src/components/zeroos/PurgeClockNotice.tsx';
import { deferred, elements, harness, settle, words } from './phase2dUiHarness.ts';

const listeners = new Map<string, () => void>();
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
  removeEventListener: (name: string) => listeners.delete(name),
} });

const firstTime = 1_700_000_000_000;
const secondTime = 1_700_086_400_000;
const confirmed = (eligibilityTime: unknown, maintenanceFault: string | null = null) => ({
  confirmationRequired: false, fault: null, maintenanceFault, eligibilityTime,
});
const response = (data: unknown) => Response.json({ ok: true, data });
const displayed = (time: number) => new Date(time).toLocaleString(undefined, { timeZoneName: 'long' });
function focusReturn() {
  const listener = listeners.get('focus');
  assert.ok(listener, 'existing focus status refresh is registered');
  listener();
}

test('clock notice displays the exact confirmed Supervisor sample with timezone and separate maintenance warning', async t => {
  t.mock.method(Date, 'now', () => 1_900_000_000_000);
  const requests: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return response(confirmed(firstTime, 'Synthetic maintenance is unavailable.'));
  });
  const ui = harness(PurgeClockNotice);
  try {
    ui.render(); ui.flush(); await settle();
    const text = words(ui.render());
    assert.ok(text.replace(/\s+/g, ' ').includes(`Supervisor time: ${displayed(firstTime).replace(/\s+/g, ' ')}`));
    assert.match(text, /Used for expiry checks\. Updates automatically while this view is open\./);
    assert.match(text, /Time is confirmed; purge maintenance reports a fault\./);
    assert.match(text, /Synthetic maintenance is unavailable\./);
    assert.doesNotMatch(text, /2030/);
    assert.equal(elements(ui.render()).filter(item => item.type === Button && words(item.props.children) === 'Refresh clock status').length, 0);
    focusReturn(); await settle();
    assert.deepEqual(requests.map(item => [new URL(item.url).pathname, item.method]), [
      ['/lifecycle/purge-clock', 'GET'], ['/lifecycle/purge-clock', 'GET'],
    ]);
  } finally { ui.restore(); }
});

test('automatic polling replaces the prior Supervisor time sample', async t => {
  let calls = 0;
  let poll: (() => void) | undefined;
  t.mock.method(globalThis, 'setInterval', (callback: () => void, delay?: number) => {
    if (delay === 5000) poll = callback;
    return 1 as unknown as ReturnType<typeof setInterval>;
  });
  t.mock.method(globalThis, 'clearInterval', () => {});
  t.mock.method(globalThis, 'fetch', async () => response(confirmed(++calls === 1 ? firstTime : secondTime)));
  const ui = harness(PurgeClockNotice);
  try {
    ui.render(); ui.flush(); await settle();
    assert.ok(words(ui.render()).includes(displayed(firstTime)));
    assert.match(words(ui.render()), /Clock authority is available for expiry checks and scheduled purge/);
    assert.ok(poll, 'existing five-second status poll is registered');
    poll(); await settle();
    const text = words(ui.render());
    assert.ok(text.includes(displayed(secondTime)));
    assert.ok(!text.includes(displayed(firstTime)));
  } finally { ui.restore(); }
});

test('invalid, absent, unconfirmed and faulted status cannot retain a trusted time', async t => {
  const invalid = [
    confirmed(null),
    { confirmationRequired: false, fault: null, maintenanceFault: null },
    confirmed('1700000000000'),
    confirmed(-1),
    confirmed(9_000_000_000_000_000),
    { ...confirmed(firstTime), confirmationRequired: true },
    { ...confirmed(firstTime), fault: 'Synthetic clock fault.' },
  ];
  const queue = [confirmed(firstTime), ...invalid];
  t.mock.method(globalThis, 'fetch', async () => response(queue.shift()));
  const ui = harness(PurgeClockNotice);
  try {
    ui.render(); ui.flush(); await settle();
    assert.match(words(ui.render()), /Supervisor time:/);
    for (const _ of invalid) {
      focusReturn(); await settle();
      assert.doesNotMatch(words(ui.render()), /Supervisor time:|Used for expiry checks\./);
    }
    assert.match(words(ui.render()), /Synthetic clock fault\./);
    assert.match(words(ui.render()), /Recovery expiry decisions and automatic purge are paused/);
  } finally { ui.restore(); }
});

test('request failure clears the previous Supervisor sample', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) return response(confirmed(firstTime));
    throw new Error('Synthetic status failure');
  });
  const ui = harness(PurgeClockNotice);
  try {
    ui.render(); ui.flush(); await settle();
    assert.ok(words(ui.render()).includes(displayed(firstTime)));
    focusReturn(); await settle();
    assert.doesNotMatch(words(ui.render()), /Supervisor time:/);
    assert.match(words(ui.render()), /Unable to verify clock status/);
  } finally { ui.restore(); }
});

test('late status responses cannot replace a newer invalidation', async t => {
  const old = deferred<Response>();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    if (calls === 1) return response(confirmed(firstTime));
    if (calls === 2) return old.promise;
    return response({ confirmationRequired: true, fault: null, maintenanceFault: null, eligibilityTime: null });
  });
  const ui = harness(PurgeClockNotice);
  try {
    ui.render(); ui.flush(); await settle();
    focusReturn();
    // Another focus return starts a newer status check while the old response is pending.
    focusReturn();
    await settle();
    old.resolve(response(confirmed(secondTime)));
    await settle();
    assert.doesNotMatch(words(ui.render()), /Supervisor time:/);
    assert.match(words(ui.render()), /Content is retained while time is unconfirmed/);
  } finally { ui.restore(); }
});
