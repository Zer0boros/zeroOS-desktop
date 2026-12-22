// REVIEW2 N9: an archive key collision never overwrites a different archived payload.
import assert from 'node:assert/strict';
import test from 'node:test';
import { archivePreSupervisorPayload, bioVaultArchiveDigest } from '../src/lib/zeroos/bioVaultBrowserCopy';

class MemoryStorage {
  map = new Map<string, string>();
  getItem(key: string) { return this.map.has(key) ? this.map.get(key)! : null; }
  setItem(key: string, value: string) { this.map.set(key, String(value)); }
  removeItem(key: string) { this.map.delete(key); }
}
const LEGACY = 'zeroos-biovault-legacy-v012';

test('a colliding extra archive key keeps the earlier payload and stores the new one beside it', () => {
  const store = new MemoryStorage();
  store.setItem(LEGACY, '{"state":{"body":{"heightCm":170}}}');
  const raw = '{"state":{"body":{"heightCm":165}}}';
  const collided = `${LEGACY}-extra-${bioVaultArchiveDigest(raw)}`;
  const earlier = '{"state":{"files":[{"id":"only-here"}]}}';
  store.setItem(collided, earlier); // a different payload that happens to share the digest
  const key = archivePreSupervisorPayload(store, raw);
  assert.equal(store.getItem(collided), earlier, 'never overwritten');
  assert.notEqual(key, collided);
  assert.equal(store.getItem(key), raw);
  assert.equal(archivePreSupervisorPayload(store, raw), key, 'archiving the same payload again reuses its key');
  assert.equal(store.map.size, 3);
});
