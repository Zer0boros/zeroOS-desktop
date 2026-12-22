// RB3 Fix B5 (Owner t1082u): with the Local Chat set switch gone, a set with no active chat in
// Recents (only archived or Recently Deleted chats) could no longer be opened, so its chats would be
// unreachable. Search chats on this Mac therefore covers every saved set; off the seat it covers only
// the open set, exactly as before. Synthetic, no I/O beyond a mocked fetch.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Input } from '../src/components/ui/input.tsx';
import { elements, harness, settle, words } from './phase2dUiHarness.ts';
import type { AccessLevel, Conversation } from '../src/lib/zeroos/types.ts';
import type { ReactNode } from 'react';

const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, addEventListener: () => {}, removeEventListener: () => {},
} });
const [{ useZeroOS }, { HistoryView }] = await Promise.all([
  import('../src/lib/zeroos/store/index.ts'), import('../src/components/zeroos/workspace.tsx'),
]);

const now = Date.now();
const chat = (id: string, state: Conversation['state'] = 'active'): Conversation => ({
  id, title: `Orion ${id}`, createdAt: now, updatedAt: now, state,
  messages: [{ id: `${id}-m`, role: 'user', content: 'Orion synthetic text', createdAt: now }],
  ...(state === 'deleted' ? { deletedAt: now, purgeAfter: now + 6 * 86_400_000, beforeDeleteState: 'active' as const } : {}),
  ...(state === 'archived' ? { archivedAt: now, archiveCause: { kind: 'individual' as const } } : {}),
} as Conversation);
const mine = chat('user-active');
const adminActive = chat('admin-active');

function reset(localSeat: boolean) {
  useZeroOS.setState({ access: 'user', localSeat, nav: 'history', currentId: mine.id, projects: [], conversations: [mine], workspaces: {
    user: { conversations: [mine], currentId: mine.id }, admin: { conversations: [adminActive], currentId: adminActive.id },
    advanced: { conversations: [], currentId: '' } } });
}
function mockViews(t: { mock: { method: (o: object, k: string, f: unknown) => unknown } }, requests: string[]) {
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const set = url.searchParams.get('access') as AccessLevel; const view = url.searchParams.get('view') as 'archived' | 'deleted';
    requests.push(`${set}:${view}`);
    const rows = set === 'user' ? [] : set === 'admin' ? [chat(`admin-${view}`, view)] : view === 'archived' ? [chat('advanced-archived', 'archived')] : [];
    return Response.json({ ok: true, data: { workspace: { conversations: rows.map(row => ({ ...row, effectiveState: view })) } } });
  });
}
async function search(ui: ReturnType<typeof harness<ReactNode>>) {
  const box = elements(ui.render()).find(item => item.type === Input);
  assert.ok(box);
  (box.props as { onChange: (event: { target: { value: string } }) => void }).onChange({ target: { value: 'Orion' } });
  ui.render(); ui.flush(); await settle();
  return ui.render();
}

test('B5 on this Mac Search chats finds active, archived and deleted chats of every saved set', async t => {
  reset(true);
  const requests: string[] = [];
  mockViews(t, requests);
  const selected: string[] = [];
  const originalSelect = useZeroOS.getState().selectConversation;
  useZeroOS.setState({ selectConversation: (id: string) => { selected.push(`${useZeroOS.getState().access}:${id}`); } });
  const ui = harness(HistoryView as () => ReactNode);
  try {
    ui.render(); ui.flush();
    const tree = await search(ui);
    assert.deepEqual([...requests].sort(), ['admin:archived', 'admin:deleted', 'advanced:archived', 'advanced:deleted', 'user:archived', 'user:deleted']);
    for (const title of ['Orion user-active', 'Orion admin-active', 'Orion admin-archived', 'Orion admin-deleted', 'Orion advanced-archived'])
      assert.match(words(tree), new RegExp(title), `${title} is reachable`);
    const open = elements(tree).find(item => item.type === 'button' && words(item.props.children as ReactNode).includes('Orion advanced-archived'));
    assert.ok(open);
    (open.props.onClick as () => void)();
    assert.equal(useZeroOS.getState().access, 'advanced', 'opening a result switches to its set first');
    assert.deepEqual(selected, ['advanced:advanced-archived']);
    assert.deepEqual(useZeroOS.getState().workspaces.admin.conversations.map(c => c.id), [adminActive.id], 'nothing moved');
  } finally { ui.restore(); useZeroOS.setState({ selectConversation: originalSelect }); }
});

test('B5 Restore on another set\'s chat switches to that set and stays on Search chats', async t => {
  reset(true);
  mockViews(t, []);
  const calls: string[] = [];
  const original = useZeroOS.getState().transitionConversation;
  useZeroOS.setState({ transitionConversation: async (id: string, to: string) => { calls.push(`${useZeroOS.getState().access}:${id}:${to}`); return true; } } as never);
  const ui = harness(HistoryView as () => ReactNode);
  try {
    ui.render(); ui.flush();
    const tree = await search(ui);
    const row = elements(tree).find(item => typeof item.props.className === 'string' && item.props.className.includes('justify-between')
      && words(item.props.children as ReactNode).includes('Orion admin-archived'));
    assert.ok(row);
    const restore = elements(row).find(item => item.props.onClick && words(item.props.children as ReactNode) === 'Restore');
    assert.ok(restore);
    await (restore.props.onClick as () => Promise<void>)(); await settle();
    assert.deepEqual(calls, ['admin:admin-archived:active']);
    assert.equal(useZeroOS.getState().access, 'admin');
    assert.equal(useZeroOS.getState().nav, 'history');
  } finally { ui.restore(); useZeroOS.setState({ transitionConversation: original } as never); }
});

test('B5 off the Mac seat Search chats still covers only the open set', async t => {
  reset(false);
  const requests: string[] = [];
  mockViews(t, requests);
  const ui = harness(HistoryView as () => ReactNode);
  try {
    ui.render(); ui.flush();
    const tree = await search(ui);
    assert.deepEqual([...requests].sort(), ['user:archived', 'user:deleted']);
    assert.match(words(tree), /Orion user-active/);
    assert.doesNotMatch(words(tree), /Orion admin|Orion advanced/);
  } finally { ui.restore(); }
});
