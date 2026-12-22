import {expandPresentation} from './sharedPresentationTestUtils';
// Fix 2 (b69118, t962u): on the Mac seat, Recents lists every saved chat set, and opening a chat
// from another set switches to that set first, so the first admin chat never vanishes.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as React from 'react';

process.env.HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-mac-chat-list-'));
const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.assign(globalThis, { localStorage: storage, sessionStorage: storage, window: { localStorage: storage, sessionStorage: storage, addEventListener: () => {}, removeEventListener: () => {} } });
const { Sidebar, ChatRow } = await import('../src/components/zeroos/Sidebar');
const { useZeroOS } = await import('../src/lib/zeroos/store');
type State = ReturnType<typeof useZeroOS.getState>;
type El = React.ReactElement<Record<string, unknown>>;

const chat = (id: string, title: string, updatedAt: number) => ({ id, title, createdAt: 1, updatedAt,
  messages: [{ id: `${id}-m`, role: 'user' as const, content: 'hello', createdAt: 1 }] }) as unknown as State['conversations'][number];
const first = chat('c-admin-first', 'Hello first admin chat', 3);
const local = chat('c-user', 'Local chat', 2);
const advanced = chat('c-adv', 'Advanced chat', 1);
const state = (localSeat: boolean | null): Partial<State> => ({
  hydrated: true, access: 'user', localSeat, nav: 'chat', conversations: [local], currentId: local.id, projects: [],
  workspaces: { user: { conversations: [local], currentId: local.id }, admin: { conversations: [first], currentId: first.id }, advanced: { conversations: [advanced], currentId: advanced.id } } as State['workspaces'],
});
function withState(patch: Partial<State>, run: () => void) {
  const old = useZeroOS.getState();
  try { useZeroOS.setState(patch); run(); } finally { useZeroOS.setState(old, true); }
}
function nodes(tree: React.ReactNode): El[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!React.isValidElement<Record<string, unknown>>(tree)) return [];
  const expanded=expandPresentation(tree);if(expanded)return nodes(expanded);
  return [tree, ...nodes(tree.props.children as React.ReactNode)];
}
function shallow<T>(render: () => T): T {
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.H;
  internals.H = { useSyncExternalStore: (_s: unknown, get: () => unknown) => get(), useDebugValue: () => {}, useEffect: () => {}, useLayoutEffect: () => {},
    useCallback: (fn: unknown) => fn, useMemo: (fn: () => unknown) => fn(), useRef: (v: unknown) => ({ current: v }), useId: () => 'id',
    useState: (initial: unknown) => [typeof initial === 'function' ? (initial as () => unknown)() : initial, () => {}] };
  try { return render(); } finally { internals.H = previous; }
}

const listed = () => nodes(shallow(() => Sidebar({}))).filter(n => n.type === ChatRow).map(n => (n.props.chat as { title: string }).title);

test('Mac seat: Recents shows the chats of every saved set, newest first', () => {
  withState(state(true), () => {
    assert.deepEqual(listed(), ['Hello first admin chat', 'Local chat', 'Advanced chat']);
  });
});

test('off the Mac seat only the open set is listed (no admin chats on other devices, D-062)', () => {
  for (const seat of [false, null]) withState(state(seat), () => {
    assert.deepEqual(listed(), ['Local chat'], String(seat));
  });
  // An admin set opened off the seat still lists only itself.
  withState({ ...state(false), access: 'admin', conversations: [first], currentId: first.id }, () => {
    assert.deepEqual(listed(), ['Hello first admin chat']);
  });
});

test('opening a chat saved in another set switches to that set and opens the chat', () => {
  withState(state(true), () => {
    const rows = nodes(shallow(() => Sidebar({}))).filter(n => n.type === ChatRow);
    const row = rows.find(n => (n.props.chat as { id: string }).id === first.id)!;
    assert.ok(row, 'admin chat row rendered');
    (row.props.onOpen as () => void)();
    const s = useZeroOS.getState();
    assert.equal(s.access, 'admin');
    assert.equal(s.currentId, first.id);
    assert.equal(s.nav, 'chat');
    assert.deepEqual(s.workspaces.user.conversations.map(c => c.id), ['c-user'], 'the user set is saved, not lost');
  });
});

test('a row action on another set\'s chat switches to that set first', () => {
  withState(state(true), () => {
    const row = nodes(shallow(() => Sidebar({}))).filter(n => n.type === ChatRow).find(n => (n.props.chat as { id: string }).id === advanced.id)!;
    (row.props.prepare as () => void)();
    assert.equal(useZeroOS.getState().access, 'advanced');
  });
});
