// Fix 5 (owner requirement): the identity chip must not say "owner"; on the Mac it shows only "Admin".
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { harness, words } from './phase2dUiHarness.ts';

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); },
  removeItem: (key: string) => { values.delete(key); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, addEventListener: () => {}, removeEventListener: () => {},
} });
const [{ useZeroOS }, { persistOptions }, shared, { RoleSwitcher, identityChipWhere }, { interpretStudioContext, studioAccess }] = await Promise.all([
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

test('only the verified local Admin has a one-line chip and rechecks keep their warnings', () => {
  const admin = ctx('admin', true);
  assert.equal(identityChipWhere(true, admin), '');
  assert.equal(identityChipWhere(false, admin), 'This device');
  assert.equal(identityChipWhere(null, admin), 'This device');
  for (const access of [ctx('admin', false), ctx('personal', true), { ...admin, account: undefined },
    { ...admin, account: 'person_0123' }, { ...admin, phase: 'checking' }, { ...admin, phase: 'held' },
    { ...admin, phase: 'no-session' }, { ...admin, phase: 'unavailable' }, { ...admin, phase: 'reconnecting' },
    { ...admin, phase: 'disabled' }] as const) {
    const caption = identityChipWhere(true, access);
    assert.match(caption, /^This Mac · .+/, JSON.stringify(access));
    assert.doesNotMatch(caption, /administration available/);
  }
});

test('the local Admin chip renders only the account name without a hidden or empty caption', (t) => {
  const before = useZeroOS.getState();
  t.mock.method(studioAccess, 'get', () => ({ ...ctx('admin', true), generation: 1 }));
  useZeroOS.setState({ localSeat: true, settings: { ...before.settings, displayName: 'Testuser' } });
  const view = harness(() => RoleSwitcher({ compact: true }));
  try {
    const html = renderToStaticMarkup(view.render());
    assert.match(html, /aria-hidden="true">A<\/span>/);
    assert.match(html, />Admin<\/span>/);
    assert.doesNotMatch(html, /Testuser|This Mac|administration|<span[^>]*><\/span>/i);
  } finally { view.restore(); useZeroOS.setState(before); }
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
