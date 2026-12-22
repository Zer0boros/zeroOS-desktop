import assert from 'node:assert/strict';
import test from 'node:test';

// W56: with nothing stored the store default follows prefers-color-scheme; a stored theme wins.
const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage, addEventListener: () => {}, removeEventListener: () => {} } });
const queries: string[] = [];
Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: (query: string) => { queries.push(query); return { matches: query === '(prefers-color-scheme: light)' }; } });
const { useZeroOS } = await import('../src/lib/zeroos/store/index.ts');
const { persistOptions } = await import('../src/lib/zeroos/store/persistence.ts');
const { preferredTheme } = await import('../src/lib/zeroos/themeSync.ts');

test('preferredTheme follows the OS light/dark preference and is safe without matchMedia', () => {
  const media = (light: boolean) => (query: string) => ({ matches: light && query === '(prefers-color-scheme: light)' });
  assert.equal(preferredTheme(media(true)), 'light');
  assert.equal(preferredTheme(media(false)), 'dark');
  assert.equal(preferredTheme(() => { throw new Error('blocked'); }), 'dark');
  const real = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia')!;
  Reflect.deleteProperty(globalThis, 'matchMedia');
  try { assert.equal(preferredTheme(), 'dark', 'node without matchMedia'); } finally { Object.defineProperty(globalThis, 'matchMedia', real); }
  assert.equal(preferredTheme(), 'light', 'uses globalThis.matchMedia by default');
});

test('with nothing stored the store starts in the OS theme', async () => {
  // Storage was empty at import; the first hydration then persists the OS-derived theme.
  assert.equal(useZeroOS.getState().theme, 'light');
  assert.equal((JSON.parse(values.get(persistOptions.name) ?? 'null') as { state?: { theme?: unknown } } | null)?.state?.theme, 'light');
  values.clear();
  assert.ok(queries.includes('(prefers-color-scheme: light)'));
  await useZeroOS.persist.rehydrate();
  assert.equal(useZeroOS.getState().theme, 'light', 'an empty store keeps the OS theme');
});

test('a stored theme wins over the OS preference', async () => {
  values.set(persistOptions.name, JSON.stringify({ version: persistOptions.version, state: { theme: 'dark', access: 'user', nav: 'chat' } }));
  await useZeroOS.persist.rehydrate();
  assert.equal(useZeroOS.getState().theme, 'dark');
});
