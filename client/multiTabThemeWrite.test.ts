import type { ZeroOSState } from '../src/lib/zeroos/store/types';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

// W55: two zeroOS tabs. Tab A was opened dark; tab B switches to light (persisted). When tab A
// closes, its pagehide handler (clearReasoningSession) made zustand persist write A's whole
// stale snapshot, so the stored theme went back to dark and the next page load painted dark.
const browserStorage = new Map<string, string>();
const storage = {
  getItem: (key: string) => browserStorage.get(key) ?? null,
  setItem: (key: string, value: string) => void browserStorage.set(key, value),
  removeItem: (key: string) => void browserStorage.delete(key),
};
// zustand persist resolves window.localStorage (same setup as uiAppearancePersistence.test.ts).
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage, addEventListener: () => {}, removeEventListener: () => {} } });

const { useZeroOS } = await import('../src/lib/zeroos/store/index.ts');
const { persistOptions } = await import('../src/lib/zeroos/store/persistence.ts');
const { watchStoredTheme, followStoredTheme } = await import('../src/lib/zeroos/themeSync.ts');
const KEY = persistOptions.name;

const storedTheme = () => (JSON.parse(browserStorage.get(KEY) ?? 'null') as { state?: { theme?: unknown } } | null)?.state?.theme;
/** Another tab persisted its snapshot with this theme (the rest of the stored state unchanged). */
function otherTabWrites(theme: string) {
  const stored = JSON.parse(browserStorage.get(KEY)!) as { state: Record<string, unknown>; version: number };
  stored.state.theme = theme;
  const value = JSON.stringify(stored);
  browserStorage.set(KEY, value);
  return value;
}
function tabAOpenedDark() {
  useZeroOS.setState({ capability: 'auto', reasoningChats: {}, reasoningLastActivityAt: 0 });
  useZeroOS.getState().setTheme('dark');
  assert.equal(storedTheme(), 'dark');
}
function storageEvent(key: string | null, newValue: string | null) {
  return Object.assign(new Event('storage'), { key, newValue });
}

test('closing a stale tab with no reasoning session does not write its old theme back', () => {
  tabAOpenedDark();
  otherTabWrites('light');
  useZeroOS.getState().clearReasoningSession(); // tab A pagehide
  assert.equal(storedTheme(), 'light', 'tab B\'s newer light theme survives tab A closing');
  assert.equal(useZeroOS.getState().theme, 'dark', 'nothing else changed in tab A');
});

test('clearReasoningSession still clears any leftover reasoning state', () => {
  const leftovers: Array<Pick<ZeroOSState, 'capability' | 'reasoningChats' | 'reasoningLastActivityAt'>> = [
    { capability: 'reasoning', reasoningChats: {}, reasoningLastActivityAt: 0 },
    { capability: 'auto', reasoningChats: { c1: true }, reasoningLastActivityAt: 0 },
    { capability: 'auto', reasoningChats: {}, reasoningLastActivityAt: 123 },
  ];
  for (const leftover of leftovers) {
    useZeroOS.setState(leftover);
    useZeroOS.getState().clearReasoningSession();
    const s = useZeroOS.getState();
    assert.deepEqual([s.capability, s.reasoningChats, s.reasoningLastActivityAt], ['auto', {}, 0], JSON.stringify(leftover));
  }
});

test('a stale tab follows another tab\'s theme, so even a real reasoning clear on close keeps it', () => {
  tabAOpenedDark();
  const target = new EventTarget();
  const stop = followStoredTheme(target, useZeroOS);
  try {
    target.dispatchEvent(storageEvent(KEY, otherTabWrites('light')));
    assert.equal(useZeroOS.getState().theme, 'light', 'tab A picked up tab B\'s theme');
    useZeroOS.setState({ capability: 'reasoning', reasoningChats: { c1: true } as never, reasoningLastActivityAt: Date.now() });
    useZeroOS.getState().clearReasoningSession(); // must write: there is a session to clear
    assert.equal(useZeroOS.getState().capability, 'auto');
    assert.equal(storedTheme(), 'light');
  } finally { stop(); }
});

test('watchStoredTheme applies only a valid, different theme from the zeroOS key, and stops cleanly', () => {
  let theme: 'light' | 'dark' = 'dark';
  const applied: string[] = [];
  const target = new EventTarget();
  const stop = watchStoredTheme(target, () => theme, next => { applied.push(next); theme = next; });
  const state = (value: unknown) => JSON.stringify({ state: { theme: value }, version: 6 });
  target.dispatchEvent(storageEvent('other-key', state('light')));
  target.dispatchEvent(storageEvent(KEY, null)); // key removed
  target.dispatchEvent(storageEvent(null, null)); // storage cleared
  target.dispatchEvent(storageEvent(KEY, '{not json'));
  for (const bad of ['Light', 'system', '', 1, null, ['light'], { theme: 'light' }]) target.dispatchEvent(storageEvent(KEY, state(bad)));
  target.dispatchEvent(storageEvent(KEY, JSON.stringify({ version: 6 })));
  target.dispatchEvent(storageEvent(KEY, state('dark'))); // same as ours: no write-back
  assert.deepEqual(applied, []);
  target.dispatchEvent(storageEvent(KEY, state('light')));
  assert.deepEqual(applied, ['light']);
  target.dispatchEvent(storageEvent(KEY, state('light')));
  assert.deepEqual(applied, ['light'], 'no repeat when already equal');
  stop();
  target.dispatchEvent(storageEvent(KEY, state('dark')));
  assert.deepEqual(applied, ['light'], 'unsubscribed');
});

test('AppShell wires the cross-tab theme watcher to window and the store', async () => {
  const source = await fs.readFile(new URL('../src/components/zeroos/AppShell.tsx', import.meta.url), 'utf8');
  assert.match(source, /useEffect\(\(\) => followStoredTheme\(window, useZeroOS\), \[\]\);/);
});
