import assert from 'node:assert/strict';
import test from 'node:test';
import { elements, harness, settle, words } from './phase2dUiHarness.ts';
import type { Conversation } from '../src/lib/zeroos/types.ts';

/** RESTORE-GUIDANCE-01: zeroOS web Restore explains the clock and the 30-day limit; other outcomes keep their text. */
const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, addEventListener: () => {}, removeEventListener: () => {},
} });
const [{ useZeroOS }, { HistoryView }, { RecentlyDeletedView }, { conversationDurability }] = await Promise.all([
  import('../src/lib/zeroos/store/index.ts'), import('../src/components/zeroos/workspace.tsx'),
  import('../src/components/zeroos/RecentlyDeletedView.tsx'), import('../src/lib/zeroos/conversationApi.ts'),
]);

const CLOCK_REASON = 'Restore is paused because the clock on this computer hasn’t been confirmed since zeroOS last started.';
const ADMIN = `${CLOCK_REASON} Open System → Recovery, choose Review current time and confirm it on this computer, then restore again.`;
const MEMBER = `${CLOCK_REASON} Only the Admin can confirm it, in zeroOS → System → Recovery. Ask them, then restore again.`;
const EXPIRED = 'This chat was deleted more than 30 days ago. Its recovery period has ended, so it can’t be restored and is waiting to be permanently deleted.';
const RELOAD = 'The chat was not restored. Reload its current state before retrying.';
const SERVER_CLOCK = 'Confirm the computer clock in Recently Deleted before deciding recovery expiry.';
const SERVER_EXPIRED = 'Recovery deadline passed; pending permanent deletion.';
const SERVER_STALE = 'This workspace changed on the server. Export your unsaved copy before loading the server version.';

const now = Date.now();
const deleted = (id: string): Conversation => ({
  id, title: `Orion ${id}`, createdAt: now, updatedAt: now, state: 'deleted',
  messages: [{ id: `${id}-m`, role: 'user', content: 'Orion synthetic text', createdAt: now }],
  deletedAt: now - 31 * 86_400_000, purgeAfter: now - 86_400_000, beforeDeleteState: 'active',
});
function reset(access: 'user' | 'admin') {
  useZeroOS.setState({ access, nav: 'history', currentId: '', projects: [], conversations: [], workspaces: {
    user: { conversations: [], currentId: '' }, advanced: { conversations: [], currentId: '' }, admin: { conversations: [], currentId: '' },
  } });
}
function serve(t: { mock: { method: typeof test.mock.method } }, clockRequired: boolean, scope: string) {
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/purge-clock')) return Response.json({ ok: true, data: { confirmationRequired: clockRequired, fault: null } });
    return Response.json({ ok: true, data: { workspace: { conversations: url.searchParams.get('access') === scope && url.searchParams.get('view') === 'deleted'
      ? [{ ...deleted('gone'), effectiveState: 'deleted' }] : [] } } });
  });
}
async function restoreFromRecentlyDeleted() {
  const ui = harness(RecentlyDeletedView);
  ui.render(); ui.flush(); await settle();
  const action = elements(ui.render()).find(item => item.props.onClick && words(item.props.children) === 'Restore chat');
  assert.ok(action, 'Restore chat is offered');
  action.props.onClick?.(); await settle();
  return ui;
}
/** The real store's catch path: conversationDurability.fail records the server reason and transitionConversation returns false. */
function refuseWith(message: string, status: number) {
  const original = useZeroOS.getState().transitionConversation;
  const calls: string[] = [];
  useZeroOS.setState({
    hydrateConversations: async () => true,
    transitionConversation: async (id, _state, requested) => { const scope = requested ?? useZeroOS.getState().access; calls.push(`${scope}:${id}`); conversationDurability.fail(scope, Object.assign(new Error(message), { status })); return false; },
  });
  return { calls, restore: () => useZeroOS.setState({ transitionConversation: original }) };
}

test('Mac admin: unconfirmed clock points to System → Recovery and sends no Restore', async t => {
  reset('admin'); serve(t, true, 'admin');
  const original = useZeroOS.getState().hydrateConversations; let hydrate = 0;
  useZeroOS.setState({ hydrateConversations: async () => { hydrate++; return true; } });
  const ui = await restoreFromRecentlyDeleted();
  try {
    const text = words(ui.render());
    assert.ok(text.includes(ADMIN), text);
    assert.doesNotMatch(text, /Admin → System → Recovery|Confirm the Mac clock in Recently Deleted/);
    assert.equal(hydrate, 0);
  } finally { ui.restore(); useZeroOS.setState({ hydrateConversations: original }); }
});

test('ordinary user: unconfirmed clock says only the Mac admin can confirm it, with no clock control', async t => {
  reset('user'); serve(t, true, 'user');
  const ui = await restoreFromRecentlyDeleted();
  try {
    const text = words(ui.render());
    assert.ok(text.includes(MEMBER), text);
    assert.doesNotMatch(text, /Review current Mac time and confirm|Confirm the Mac clock in Recently Deleted/);
  } finally { ui.restore(); }
});

test('expired chat: the server refusal becomes the 30-day explanation, not a reload hint', async t => {
  reset('admin'); serve(t, false, 'advanced');
  const refusal = refuseWith(SERVER_EXPIRED, 409);
  const ui = await restoreFromRecentlyDeleted();
  try {
    const text = words(ui.render());
    assert.deepEqual(refusal.calls, ['advanced:gone']);
    assert.ok(text.includes(EXPIRED), text);
    assert.doesNotMatch(text, /Reload its current state|Recovery deadline passed/);
  } finally { ui.restore(); refusal.restore(); }
});

test('clock that lapses after the check: the server refusal also becomes the role guidance', async t => {
  reset('admin'); serve(t, false, 'admin');
  const refusal = refuseWith(SERVER_CLOCK, 400);
  const ui = await restoreFromRecentlyDeleted();
  try {
    const text = words(ui.render());
    assert.deepEqual(refusal.calls, ['admin:gone']);
    assert.ok(text.includes(ADMIN), text);
  } finally { ui.restore(); refusal.restore(); }
});

test('genuine stale state keeps the existing reload-and-retry text', async t => {
  reset('admin'); serve(t, false, 'user');
  const refusal = refuseWith(SERVER_STALE, 409);
  const ui = await restoreFromRecentlyDeleted();
  try {
    const text = words(ui.render());
    assert.deepEqual(refusal.calls, ['user:gone']);
    assert.ok(text.includes(RELOAD), text);
    assert.doesNotMatch(text, /30 days|Mac clock/);
  } finally { ui.restore(); refusal.restore(); }
});

test('Search chats Restore gives the same role-specific clock guidance', async t => {
  reset('admin'); serve(t, true, 'admin');
  const original = useZeroOS.getState().transitionConversation; let attempts = 0;
  useZeroOS.setState({ transitionConversation: async () => { attempts++; return true; } });
  const ui = harness(HistoryView);
  try {
    let tree = ui.render(); ui.flush();
    const search = elements(tree).find(item => (item.props as { 'aria-label'?: string })['aria-label'] === 'Search chats' || (item.props as { placeholder?: string }).placeholder?.startsWith('Search'));
    assert.ok(search);
    (search.props as { onChange: (event: { target: { value: string } }) => void }).onChange({ target: { value: 'Orion' } });
    tree = ui.render(); ui.flush(); await settle(); tree = ui.render();
    const action = elements(tree).find(item => item.props.onClick && words(item.props.children) === 'Restore');
    assert.ok(action);
    action.props.onClick?.(); await settle();
    assert.ok(words(ui.render()).includes(ADMIN), words(ui.render()));
    assert.equal(attempts, 0);
  } finally { ui.restore(); useZeroOS.setState({ transitionConversation: original }); }
});

test('Search chats Restore of an expired chat explains the 30-day limit', async t => {
  reset('admin'); serve(t, false, 'admin');
  const refusal = refuseWith(SERVER_EXPIRED, 409);
  const ui = harness(HistoryView);
  try {
    let tree = ui.render(); ui.flush();
    const search = elements(tree).find(item => (item.props as { 'aria-label'?: string })['aria-label'] === 'Search chats' || (item.props as { placeholder?: string }).placeholder?.startsWith('Search'));
    assert.ok(search);
    (search.props as { onChange: (event: { target: { value: string } }) => void }).onChange({ target: { value: 'Orion' } });
    tree = ui.render(); ui.flush(); await settle(); tree = ui.render();
    const action = elements(tree).find(item => item.props.onClick && words(item.props.children) === 'Restore');
    assert.ok(action);
    action.props.onClick?.(); await settle();
    const text = words(ui.render());
    assert.equal(refusal.calls.length, 1);
    assert.ok(text.includes(EXPIRED), text);
    assert.doesNotMatch(text, /Reload its current state|Recovery deadline passed/);
  } finally { ui.restore(); refusal.restore(); }
});
