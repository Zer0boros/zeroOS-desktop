import {expandPresentation} from './sharedPresentationTestUtils';
// Fix 19 (the lead's call (AppArchitect) 09:07 CET; inventory O4): the "Not available yet" Activity page is hidden.
// R20 guard: not in any navigation list, not an allowed route, not in the rendered Sidebar.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as React from 'react';

process.env.HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-activity-hidden-'));
const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.assign(globalThis, { localStorage: storage, sessionStorage: storage, window: { localStorage: storage, sessionStorage: storage, addEventListener: () => {}, removeEventListener: () => {} } });
const { Sidebar } = await import('../src/components/zeroos/Sidebar');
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
  const expanded=expandPresentation(tree);return [tree, ...nodes(expanded??tree.props.children as React.ReactNode)];
}
function shallow<T>(render: () => T): T {
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.H;
  internals.H = { useSyncExternalStore: (_s: unknown, get: () => unknown) => get(), useDebugValue: () => {}, useEffect: () => {}, useLayoutEffect: () => {},
    useCallback: (fn: unknown) => fn, useMemo: (fn: () => unknown) => fn(), useRef: (v: unknown) => ({ current: v }), useId: () => 'id',
    useState: (initial: unknown) => [typeof initial === 'function' ? (initial as () => unknown)() : initial, () => {}] };
  try { return render(); } finally { internals.H = previous; }
}


const nav = await import('../src/lib/zeroos/nav');
const text = (n: React.ReactNode): string => Array.isArray(n) ? n.map(text).join('') : typeof n === 'string' ? n : React.isValidElement<Record<string, unknown>>(n) ? text(n.props.children as React.ReactNode) : '';

test('Activity is in no navigation list and is not an allowed route at any level', () => {
  for (const list of [nav.USER_WORKSPACE, nav.ADVANCED_WORKSPACE, nav.ADVANCED_SYSTEM, nav.ADMIN_NAV, nav.CAPABILITY_NAV])
    assert.ok(!list.some(i => i.id === 'activity' || i.label === 'Activity'));
  for (const level of ['user', 'advanced', 'admin'] as const) assert.equal(nav.allowedNav(level, true).has('activity'), false, level);
  assert.ok(nav.allowedNav('admin', true).has('models') && nav.allowedNav('advanced', true).has('permissions'), 'the rest of System stays');
});

test('the rendered Sidebar shows no Activity entry (Mac seat and Advanced)', () => {
  for (const patch of [state(true), { ...state(false), access: 'advanced' as const }]) withState(patch, () => {
    const labels = nodes(shallow(() => Sidebar({}))).filter(n => typeof n.type === 'function' && (n.type as { name?: string }).name === 'NavButton').map(n => text(n.props.children as React.ReactNode).trim());
    assert.ok(labels.includes('Models'), JSON.stringify(labels));
    assert.ok(!labels.includes('Activity'), JSON.stringify(labels));
  });
});
