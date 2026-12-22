// REVIEW2 L5: BioVault browser copies go once the Supervisor holds them, and at sign-out;
// a copy holding data only this browser has is retained, never deleted.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

class MemoryStorage {
  map = new Map<string, string>();
  getItem(key: string) { return this.map.has(key) ? this.map.get(key)! : null; }
  setItem(key: string, value: string) { this.map.set(key, String(value)); }
  removeItem(key: string) { this.map.delete(key); }
}
const CURRENT = 'zeroos-biovault-v012', LEGACY = 'zeroos-biovault-legacy-v012';
const payload = (state: Record<string, unknown>) => JSON.stringify({ state, version: 0 });
const vault = (over: Record<string, unknown> = {}) => ({
  body: { heightCm: 180, weightKg: 80 }, updatedAt: '2026-01-01T00:00:00Z', bmi: 24.7,
  documents: [{ id: 'd1', title: 'Blood panel', originalName: 'panel.pdf', importedAt: '2026-01-01T00:00:00Z', source: 'manual', hash: 'h', bytes: 1 }],
  measurements: [{ id: 'm1', type: 'weight', values: { kg: 80 }, unit: 'kg', date: '2026-01-01', source: 'manual', origin: 'entered', createdAt: 1 }, { id: 'ah1' }],
  ...over,
});
const legacyState = { body: { heightCm: 180, weightKg: 80 }, files: [{ id: 'd1', name: 'Blood panel' }], // R1: no import summary here; Apple Health samples are held by id
 
  measurements: [{ id: 'm1', source: 'manual' }, { id: 'ah1', source: 'apple_health' }], medications: [], notes: [], labs: [] };

test('a post-migration browser payload is never copied into a new legacy key', async () => {
  const store = new MemoryStorage();
  store.setItem(CURRENT, payload({ measurements: [{ id: 'm2', type: 'weight', source: 'manual', values: { kg: 81 }, unit: 'kg', date: '2026-02-01', origin: 'entered', createdAt: 2 }], medications: [], notes: [], labs: [] }));
  (globalThis as { localStorage?: unknown }).localStorage = store;
  const { useBioVault } = await import('../src/lib/zeroos/biovault');
  useBioVault.getState();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(store.getItem(LEGACY), null);
});

test('a successful hydrate retires the archived copy once the Supervisor read-back matches it', async () => {
  const { settleBrowserCopyAfterHydrate } = await import('../src/lib/zeroos/bioVaultApi');
  const store = new MemoryStorage();
  store.setItem(CURRENT, payload(legacyState));
  settleBrowserCopyAfterHydrate(store, vault() as never);
  assert.equal(store.getItem(LEGACY), null, 'matched legacy copy must not linger');
  const current = JSON.parse(store.getItem(CURRENT)!).state;
  assert.ok(!('body' in current) && !('files' in current) && !('appleImport' in current));
  assert.deepEqual(current.measurements, [{ id: 'm1', source: 'manual' }]);
});

test('an archived copy the Supervisor does not hold is retained', async () => {
  const { settleBrowserCopyAfterHydrate } = await import('../src/lib/zeroos/bioVaultApi');
  const store = new MemoryStorage();
  store.setItem(LEGACY, payload({ ...legacyState, body: { heightCm: 170, weightKg: 80 } }));
  settleBrowserCopyAfterHydrate(store, vault() as never);
  assert.notEqual(store.getItem(LEGACY), null, 'a body profile only the browser has is never deleted');
  const unmatchedFile = new MemoryStorage();
  unmatchedFile.setItem(LEGACY, payload({ ...legacyState, files: [{ id: 'x9', name: 'Scan only here' }] }));
  settleBrowserCopyAfterHydrate(unmatchedFile, vault() as never);
  assert.notEqual(unmatchedFile.getItem(LEGACY), null);
});

test('sign-out removes both copies when the Supervisor holds their data, and keeps browser-only entries', async () => {
  const { settleBrowserCopyAfterHydrate } = await import('../src/lib/zeroos/bioVaultApi');
  const { clearBioVaultBrowserCopies } = await import('../src/lib/zeroos/bioVaultBrowserCopy');
  const store = new MemoryStorage();
  store.setItem(LEGACY, payload({ ...legacyState, body: { heightCm: 170, weightKg: 80 } }));
  store.setItem(CURRENT, payload({ measurements: [{ id: 'm1', source: 'manual' }], medications: [], notes: [], labs: [] }));
  settleBrowserCopyAfterHydrate(store, vault({ body: { heightCm: 170, weightKg: 80 } }) as never);
  assert.deepEqual(clearBioVaultBrowserCopies(store), { legacy: 'absent', current: 'removed' });
  assert.equal(store.getItem(CURRENT), null);
  const browserOnly = new MemoryStorage();
  browserOnly.setItem(LEGACY, payload({ ...legacyState, body: { heightCm: 170, weightKg: 80 } }));
  browserOnly.setItem(CURRENT, payload({ measurements: [{ id: 'm1', source: 'manual' }, { id: 'local-only', source: 'manual' }], medications: [], notes: [], labs: [] }));
  assert.deepEqual(clearBioVaultBrowserCopies(browserOnly), { legacy: 'removed', current: 'retained' });
  assert.notEqual(browserOnly.getItem(CURRENT), null, 'a measurement only this browser has is never deleted');
});

test('a confirmed sign-out in Sessions & security clears the BioVault browser copies', () => {
  const source = readFileSync(new URL('../src/components/zeroos/users-access/PersonalAccessView.tsx', import.meta.url), 'utf8');
  const settled = source.slice(source.indexOf('const settled = useCallback'), source.indexOf('const ready ='));
  assert.match(settled, /outcome\.status === "confirmed"/);
  assert.match(settled, /"sign-out"/);
  assert.match(settled, /"sign-out-everywhere"/);
  assert.match(settled, /clearBioVaultBrowserCopiesAtSignOut\(\)/);
});
