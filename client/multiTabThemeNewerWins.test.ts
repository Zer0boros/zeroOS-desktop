import assert from 'node:assert/strict';
import test from 'node:test';

// X review Low-3: two zeroOS tabs, each with its own real store, sharing one localStorage.
// A browser delivers a `storage` event to the OTHER tabs after each write, a little later.
// When tab A adopted tab B's theme, zustand persist wrote A's whole snapshot straight back, so
// (1) A's echo could put an older theme over a newer one B had written meanwhile, and
// (2) the echo itself was a new event for B, so the tabs kept rewriting each other.
// The newer stored value must win and the tabs must go quiet.
type Tab = 'A' | 'B';
const values = new Map<string, string>();
const queue: Array<{ to: Tab; key: string; newValue: string | null }> = [];
let writer: Tab = 'A';
const writes: Record<Tab, number> = { A: 0, B: 0 };
const storage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => {
    values.set(key, value); writes[writer] += 1;
    queue.push({ to: writer === 'A' ? 'B' : 'A', key, newValue: value });
  },
  removeItem: (key: string) => void values.delete(key),
};
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage, addEventListener: () => {}, removeEventListener: () => {} } });

const { useZeroOS: storeA } = await import('../src/lib/zeroos/store/index.ts');
writer = 'B';
// A second module instance (query suffix) is a second, independent tab store.
const tabBStore = new URL('../src/lib/zeroos/store/index.ts?tab=b', import.meta.url).href;
const { useZeroOS: storeB } = await import(tabBStore) as typeof import('../src/lib/zeroos/store/index.ts');
writer = 'A';
const { persistOptions } = await import('../src/lib/zeroos/store/persistence.ts');
const { followStoredTheme } = await import('../src/lib/zeroos/themeSync.ts');
const KEY = persistOptions.name;
assert.notEqual(storeA, storeB, 'two independent tab stores');

const windows: Record<Tab, EventTarget> = { A: new EventTarget(), B: new EventTarget() };
const stores = { A: storeA, B: storeB };
const stops = (['A', 'B'] as const).map(tab => followStoredTheme(windows[tab], stores[tab]));
test.after(() => stops.forEach(stop => stop()));

function as<T>(tab: Tab, run: () => T): T {
  const previous = writer; writer = tab;
  try { return run(); } finally { writer = previous; }
}
/** Deliver queued storage events in order (each in its receiving tab). Returns how many. */
function deliver(limit = 50) {
  let delivered = 0;
  while (queue.length && delivered < limit) {
    const { to, key, newValue } = queue.shift()!;
    as(to, () => windows[to].dispatchEvent(Object.assign(new Event('storage'), { key, newValue })));
    delivered += 1;
  }
  return delivered;
}
const stored = () => JSON.parse(values.get(KEY) ?? 'null') as { state: { theme?: string; nav?: string } };

test('tab A adopting tab B\'s theme does not write over B\'s newer value or echo it back', () => {
  as('A', () => storeA.getState().setTheme('dark'));
  deliver();
  assert.equal(storeB.getState().theme, 'dark');
  writes.A = 0; writes.B = 0;

  // Tab B switches light and then dark again before tab A has seen the first change.
  as('B', () => storeB.getState().setTheme('light'));
  as('B', () => storeB.getState().setTheme('dark'));
  const newest = values.get(KEY);
  // Tab A sees B's first write (light) now; B's second write (dark) is still in flight.
  const first = queue.shift()!;
  as('A', () => windows.A.dispatchEvent(Object.assign(new Event('storage'), { key: first.key, newValue: first.newValue })));
  assert.equal(storeA.getState().theme, 'light', 'tab A follows what it was told');
  assert.equal(stored().state.theme, 'dark', 'tab A did not put the older light theme over B\'s newer dark one');
  assert.equal(values.get(KEY), newest, 'storage still holds exactly B\'s newest write');

  const delivered = deliver();
  assert.equal(queue.length, 0, `tabs went quiet (delivered ${delivered}, still queued ${queue.length})`);
  assert.equal(writes.A, 0, 'adopting another tab\'s theme writes nothing');
  assert.equal(stored().state.theme, 'dark');
  assert.equal(storeA.getState().theme, 'dark', 'tab A ends on the newest theme');
  assert.equal(storeB.getState().theme, 'dark');
});

test('a later real change in tab A still persists, carrying the adopted theme', () => {
  queue.length = 0;
  as('B', () => storeB.getState().setTheme('light'));
  deliver();
  assert.equal(storeA.getState().theme, 'light');
  as('A', () => storeA.getState().setTheme('dark'));
  assert.equal(stored().state.theme, 'dark', 'tab A\'s own choice is written');
  deliver();
  assert.equal(storeB.getState().theme, 'dark', 'and tab B follows it');
  assert.equal(queue.length, 0);
});
