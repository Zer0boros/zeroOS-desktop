import {expandPresentation} from './sharedPresentationTestUtils';
// Item 20 CANCELLED (Owner t999u): the two "Memory" entries on the Mac are intended (Workspace Memory and the admin RAM view).
// Guard so nobody dedupes them later. Real Sidebar component, shallow-rendered.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as React from 'react';

process.env.HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-memory-entries-'));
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


const text = (n: React.ReactNode): string => Array.isArray(n) ? n.map(text).join('') : typeof n === 'string' ? n : React.isValidElement<Record<string, unknown>>(n) ? text(n.props.children as React.ReactNode) : '';
const navButtons = () => nodes(shallow(() => Sidebar({}))).filter(n => typeof n.type === 'function' && (n.type as { name?: string }).name === 'NavButton');

test('Mac seat: both Memory entries render (Workspace Memory and the admin RAM view)', () => {
  withState(state(true), () => {
    const memory = navButtons().filter(n => text(n.props.children as React.ReactNode).trim() === 'Memory');
    assert.equal(memory.length, 2, 'both intended Memory entries are listed');
  });
});
