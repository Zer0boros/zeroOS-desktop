// Fix 5 (owner requirement): the identity chip must not say "owner"; on the Mac it shows only "Admin".
import assert from 'node:assert/strict';
import test from 'node:test';
import { harness, words } from './phase2dUiHarness.ts';

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); },
  removeItem: (key: string) => { values.delete(key); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, addEventListener: () => {}, removeEventListener: () => {},
} });
const [{ useZeroOS }, { persistOptions }, shared, { RoleSwitcher, identityChipWhere }, { interpretStudioContext }] = await Promise.all([
  import('../src/lib/zeroos/store/index.ts'),
  import('../src/lib/zeroos/store/persistence.ts'),
  import('../src/lib/zeroos/store/shared.ts'),
  import('../src/components/zeroos/RoleSwitcher.tsx'),
  import('../src/lib/zeroos/studioAccess.ts'),
]);
type S = ReturnType<typeof useZeroOS.getState>;
const merge = (stored: unknown) => (persistOptions.merge!({ settings: stored } as never, useZeroOS.getState() as S) as S).settings.displayName;

test('the default Mac name is just "Admin"', () => {
  assert.equal(shared.defaultSettings.displayName, 'Admin');
  assert.equal(useZeroOS.getInitialState().settings.displayName, 'Admin');
});

test('stored "Owner" and "Mac admin" migrate to "Admin"; a typed name is kept', () => {
  assert.equal(merge({ displayName: 'Owner' }), 'Admin');
  assert.equal(merge({ displayName: 'Mac admin' }), 'Admin');
  assert.equal(merge({ displayName: ' Mac admin ' }), 'Admin');
  assert.equal(merge({ displayName: 'Testuser' }), 'Testuser');
  assert.equal(merge({}), 'Admin');
  assert.equal(merge({ displayName: 'OWNER' }), 'Admin');
  assert.equal(merge({ displayName: 'Owner of house' }), 'Owner of house');
});

const ctx = (context: 'admin' | 'personal', admin: boolean) => interpretStudioContext(200, { status: 'ready', context: {
  principal: 'local-admin', account: 'studio', subcontexts: { content: true, admin }, context, displayName: 'x', audience: 'host-local',
  sessionId: 's', trustedLocalConfirmation: false, recoveryRequired: false, writer: 'ok' } as never });

test('the server admin state is read from /identity/context, not the window', () => {
  assert.equal(ctx('admin', true).admin, true);
  assert.equal(ctx('admin', false).admin, false);
  assert.equal(ctx('personal', true).admin, false);
});

test('the chip says "administration available" only when the server says so', () => {
  assert.equal(identityChipWhere(true, { phase: 'allowed', admin: true }), 'This Mac · administration available');
  for (const a of [{ phase: 'allowed', admin: false }, { phase: 'checking' }, { phase: 'held' }, { phase: 'no-session' }, { phase: 'unavailable' }, { phase: 'disabled' }] as const)
    assert.doesNotMatch(identityChipWhere(true, a), /administration available/, JSON.stringify(a));
  assert.equal(identityChipWhere(false, { phase: 'allowed', admin: true }), 'This device');
  assert.equal(identityChipWhere(null, { phase: 'allowed', admin: true }), 'This device');
});

test('the rendered chip on a wide Mac window without a server admin session does not claim administration', () => {
  useZeroOS.setState({ localSeat: true, settings: { ...useZeroOS.getState().settings, displayName: 'Admin' } });
  const view = harness(() => RoleSwitcher({ compact: true }));
  try {
    const text = words(view.render());
    assert.match(text, /Admin/);
    assert.doesNotMatch(text, /Owner|Mac admin/);
    assert.doesNotMatch(text, /administration available/);
    assert.match(text, /This Mac/);
  } finally { view.restore(); }
});
