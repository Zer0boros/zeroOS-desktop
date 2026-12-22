// REVIEW2 R1 (BackendAuditor on 95b24b8): when in doubt, keep. A BioVault browser copy is removed only when
// every value in it is positively held elsewhere; Apple Health data needs the Supervisor to hold it by id.
import assert from 'node:assert/strict';
import test from 'node:test';
import { settleBrowserCopyAfterHydrate } from '../src/lib/zeroos/bioVaultApi';
import { clearBioVaultBrowserCopies, resetBioVaultReadBackForTests, retireLegacyBrowserCopy } from '../src/lib/zeroos/bioVaultBrowserCopy';

class MemoryStorage {
  map = new Map<string, string>();
  getItem(key: string) { return this.map.has(key) ? this.map.get(key)! : null; }
  setItem(key: string, value: string) { this.map.set(key, String(value)); }
  removeItem(key: string) { this.map.delete(key); }
}
const CURRENT = 'zeroos-biovault-v012', LEGACY = 'zeroos-biovault-legacy-v012';
const payload = (state: Record<string, unknown>) => JSON.stringify({ state, version: 0 });
const readBack = (over: Record<string, unknown> = {}) => ({
  body: { heightCm: 180, weightKg: 80 },
  documents: [{ id: 'd1', title: 'Blood panel', originalName: 'panel.pdf' }],
  measurements: [{ id: 'm1' }],
  ...over,
}) as never;
const apple = { id: 'ah-steps-2026-01-01', type: 'steps', source: 'apple_health', values: { count: 9000 } };
const withLegacy = (state: Record<string, unknown>) => { const s = new MemoryStorage(); s.setItem(LEGACY, payload(state)); return s; };

test('a legacy copy holding Apple Health samples the Supervisor lacks is kept, at hydrate and at sign-out', () => {
  const store = withLegacy({ measurements: [apple] });
  assert.equal(retireLegacyBrowserCopy(store, readBack()), 'retained');
  assert.equal(clearBioVaultBrowserCopies(store).legacy, 'retained');
  assert.notEqual(store.getItem(LEGACY), null);
  resetBioVaultReadBackForTests();
  assert.equal(clearBioVaultBrowserCopies(store).legacy, 'retained', 'no read-back: kept');
});

test('a legacy Apple Health import summary is kept even when everything else is held', () => {
  const store = withLegacy({ appleImport: { at: 1, fileName: 'export.xml', counts: { steps: 1 }, workouts: [], sleepMinutesByDate: [], skipped: 0 }, measurements: [{ id: 'm1', source: 'manual' }] });
  assert.equal(retireLegacyBrowserCopy(store, readBack()), 'retained');
});

test('Apple Health samples the Supervisor holds by id are retired only when everything else is also held', () => {
  const held = withLegacy({ measurements: [apple, { id: 'm1', source: 'manual' }], body: { heightCm: 180, heightUnit: 'cm' }, files: [{ id: 'd1', name: 'Blood panel' }] });
  assert.equal(retireLegacyBrowserCopy(held, readBack({ measurements: [{ id: 'm1' }, { id: apple.id }] })), 'removed');
  const notAll = withLegacy({ measurements: [apple, { id: 'm9', source: 'manual' }] });
  assert.equal(retireLegacyBrowserCopy(notAll, readBack({ measurements: [{ id: apple.id }] })), 'retained');
});

test('files match by id only: a name equal to a Supervisor document title or original name keeps the copy', () => {
  for (const name of ['Blood panel', 'panel.pdf']) {
    const store = withLegacy({ files: [{ id: 'browser-only-7', name }] });
    assert.equal(retireLegacyBrowserCopy(store, readBack()), 'retained', name);
  }
});

test('anything that cannot be proven held keeps the copy', () => {
  const cases: [string, Record<string, unknown>][] = [
    ['unknown field', { measurements: [], symptoms: [{ id: 'x' }] }],
    ['entry without an id', { measurements: [{ source: 'manual', values: { kg: 70 } }] }],
    ['non-object entry', { notes: ['remember this'] }],
    ['field that is not a list', { labs: { id: 'l1' } }],
    ['unknown body field', { body: { heightCm: 180, sex: 'f' } }],
    ['different body value', { body: { heightCm: 175 } }],
    ['medication not in the current copy', { medications: [{ id: 'med1', name: 'x' }] }],
  ];
  for (const [label, state] of cases) assert.equal(retireLegacyBrowserCopy(withLegacy(state), readBack()), 'retained', label);
  const edited = withLegacy({ notes: [{ id: 'n1', text: 'old text' }] });
  edited.setItem(CURRENT, payload({ notes: [{ id: 'n1', text: 'new text' }] }));
  assert.equal(retireLegacyBrowserCopy(edited, readBack()), 'retained', 'same id, different content');
  const malformed = new MemoryStorage(); malformed.setItem(LEGACY, '{not json');
  assert.equal(retireLegacyBrowserCopy(malformed, readBack()), 'retained', 'unreadable copy');
});

test('sign-out keeps a current copy holding entries the Supervisor does not hold', () => {
  const store = new MemoryStorage();
  retireLegacyBrowserCopy(store, readBack());
  store.setItem(CURRENT, payload({ measurements: [{ id: 'local-1', source: 'manual' }], medications: [], notes: [], labs: [] }));
  assert.deepEqual(clearBioVaultBrowserCopies(store), { legacy: 'absent', current: 'retained' });
  store.setItem(CURRENT, payload({ measurements: [], medications: [{ id: 'med1' }], notes: [], labs: [] }));
  assert.equal(clearBioVaultBrowserCopies(store).current, 'retained');
});

test('a second pre-Supervisor payload is archived beside an existing legacy copy, never dropped', () => {
  const store = withLegacy({ body: { heightCm: 170 } });
  const second = payload({ body: { heightCm: 165 }, files: [{ id: 'only-here', name: 'scan' }], measurements: [] });
  store.setItem(CURRENT, second);
  settleBrowserCopyAfterHydrate(store, { ...(readBack() as object), bmi: null, updatedAt: null } as never);
  const archived = [...store.map.entries()].filter(([key]) => key.startsWith(LEGACY + '-extra-'));
  assert.equal(archived.length, 1);
  assert.equal(archived[0][1], second);
  assert.notEqual(store.getItem(LEGACY), null, 'the first archive is still kept');
});

test('a payload holding only Apple Health samples counts as pre-Supervisor and is archived', async () => {
  const { holdsSupervisorOwnedFields } = await import('../src/lib/zeroos/bioVaultBrowserCopy');
  assert.equal(holdsSupervisorOwnedFields(payload({ measurements: [apple] })), true);
  assert.equal(holdsSupervisorOwnedFields(payload({ measurements: [{ id: 'm1', source: 'manual' }] })), false);
});
