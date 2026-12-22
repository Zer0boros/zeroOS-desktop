import {expandPresentation} from './sharedPresentationTestUtils';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as React from 'react';

process.env.HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-recents-scroll-'));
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


const { SelectionLens } = await import('../src/components/zeroos/primitives');
const section = (tree: El[], name: string) => tree.find(n => n.props['data-sidebar-section'] === name)!;
const cls = (n: El) => String(n.props.className);
const text = (n: React.ReactNode): string => Array.isArray(n) ? n.map(text).join('') : typeof n === 'string' ? n : React.isValidElement<Record<string, unknown>>(n) ? text(n.props.children as React.ReactNode) : '';

test('navigation and all recent chats share one scroll container and one selection indicator', () => {
  const many = Array.from({ length: 30 }, (_, i) => chat(`c${i}`, `Chat ${i}`, 100 - i));
  withState({ ...state(true), access: 'admin', conversations: many, currentId: 'c0', nav: 'system' }, () => {
    const tree = nodes(shallow(() => Sidebar({})));
    const nav = section(tree, 'navigation'), recents = section(tree, 'recents');
    assert.ok(nav && recents);
    const inNav = nodes(nav), inRecents = nodes(recents);
    assert.ok(!inNav.includes(recents), 'Recents follows the navigation section');
    assert.ok(!inNav.some(n => n.type === ChatRow), 'chat rows belong to the Recents section');
    const titles = inRecents.filter(n => n.type === ChatRow).map(n => (n.props.chat as {title:string}).title);
    assert.deepEqual(titles.sort(), [...many, local, advanced].map(c => c.title).sort());
    assert.match(text(recents), /Recents/);
    assert.match(text(nav), /System/);
    const scrollers = tree.filter(n => cls(n).split(/\s+/).includes('overflow-y-auto'));
    assert.equal(scrollers.length, 1, 'one shared vertical scrollbar');
    const [scroller] = scrollers;
    const contents = React.Children.toArray(scroller.props.children as React.ReactNode) as El[];
    assert.deepEqual(contents.filter(n => n.props['data-sidebar-section']).map(n => n.props['data-sidebar-section']), ['navigation', 'recents']);
    assert.equal(contents.filter(n => n.type === SelectionLens).length, 1);
    assert.match(cls(scroller), /zero-sidebar-lens-scope/);
    assert.ok(!text(scroller).includes('Settings'), 'the footer stays outside the scrolling content');
  });
});

test('full navigation stays accessible above Recents on desktop and touch layouts', () => {
  withState({ ...state(true), access: 'admin', nav: 'chat' }, () => {
    const tree = nodes(shallow(() => Sidebar({})));
    const nav = section(tree, 'navigation');
    for (const area of [nav, section(tree, 'recents')]) {
      assert.doesNotMatch(cls(area), /max-h-|overflow-y-(auto|scroll)/);
    }
    const labels = nodes(nav).filter(n => typeof n.type === 'function' && (n.type as { name?: string }).name === 'NavButton')
      .map(n => text(n.props.children as React.ReactNode).trim());
    const systemAt = nodes(nav).findIndex(n => (n.type as { name?: string }).name === 'CollapseHead' && n.props.label === 'System' && n.props.open === true);
    assert.ok(systemAt >= 0, 'System heading is open in the navigation');
    for (const item of ['Models', 'System', 'Permissions', 'Users & Access', 'Security', 'Logs', 'Network', 'Power', 'Recovery'])
      assert.ok(labels.includes(item), `${item} in the navigation: ${JSON.stringify(labels)}`);
    assert.equal(labels.filter(l => l === 'Memory').length, 2, 'Workspace Memory and the admin Memory (RAM) item both stay');
    const rows = nodes(nav).filter(n => typeof n.type === 'function' && (n.type as { name?: string }).name === 'NavButton');
    for (const row of rows) {
      const rendered = (row.type as (p: Record<string, unknown>) => El)(row.props);
      assert.match(cls(rendered), /\blg:min-h-8\b/, 'compact desktop rows');
      assert.match(cls(rendered), /\bzero-nav-row\b/, 'touch guards in styles.css still apply (44px on coarse/narrow)');
    }
  });
});
