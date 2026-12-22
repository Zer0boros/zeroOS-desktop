import assert from 'node:assert/strict';
import test from 'node:test';
import { GRANT_META, accessSummary } from '../src/lib/zeroos/access';
import type { OsUser } from '../src/lib/zeroos/types';

// W37 / P-24, RB3 A5 (Ruling 11): video is not a grant, so the grant metadata
// carries no video entry and a stale video grant from an old record is never named.
test('GRANT_META has no video entry and never labels video generation', () => {
  assert.equal(Object.hasOwn(GRANT_META, 'video'), false);
  assert.ok(!Object.values(GRANT_META).some(meta => /video/i.test(meta.label)));
});

test('access summary skips a stale video grant instead of naming it', () => {
  const user = (grants: string[]) => ({ status: 'active', grants } as unknown as OsUser);
  assert.equal(accessSummary(user(['chat', 'video'])), 'Baseline');
  assert.equal(accessSummary(user(['chat', 'video', 'system_view'])), '+ System View');
});
