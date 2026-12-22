import { expandPresentation } from './desktopPresentation.fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Cpu } from 'lucide-react';
import { ProjectsView, MemoryView, FilesView, KnowledgeView, AssetsView, SettingsView } from '../src/components/zeroos/workspace';
import { CodingAgentView } from '../src/components/zeroos/CodingAgentView';
import { Snap } from '../src/components/zeroos/biovault/shared';
import { LabsTab } from '../src/components/zeroos/biovault/Labs';
import { BodyTab } from '../src/components/zeroos/biovault/BodyTab';
import { RecentChangesTab } from '../src/components/zeroos/biovault/RecentChanges';
import { TimelineTab } from '../src/components/zeroos/biovault/Timeline';
import { SystemChrome, StatCard } from '../src/components/zeroos/system/shared';
import { DiagnosticsView } from '../src/components/zeroos/system/Diagnostics';
import { OverviewView } from '../src/components/zeroos/system/Overview';
import { Panel } from '../src/components/zeroos/primitives';
import { Button } from '../src/components/ui/button';
import { Switch } from '../src/components/ui/switch';
import { AppearanceChoices } from '../src/components/zeroos/presentation/Appearance';
import { useZeroOS } from '../src/lib/zeroos/store';
import type { Project } from '../src/lib/zeroos/types';
import type { PresentedAsset } from '../src/lib/zeroos/assetsApi';
import type { DurableMemory } from '../src/lib/zeroos/memoryApi';
import type { CodingStatus } from '../src/lib/zeroos/codingApi';
import type { KnowledgeSource } from '../src/lib/zeroos/knowledgeApi';

const noop = () => {};
type Element = React.ReactElement<Record<string, unknown>>;
function nodes(tree: React.ReactNode): Element[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!React.isValidElement<Record<string, unknown>>(tree)) return [];
  const node = expandPresentation(tree);
  return [node, ...nodes(node.props.children as React.ReactNode), ...nodes(node.props.actions as React.ReactNode)];
}
const has = (node: Element, recipe: string) => String(node.props.className).split(/\s+/).includes(recipe);
const text = (tree: React.ReactNode): string => Array.isArray(tree) ? tree.map(text).join('') : React.isValidElement<Record<string, unknown>>(tree)
  ? text(tree.props.children as React.ReactNode) : typeof tree === 'string' || typeof tree === 'number' ? String(tree) : '';
// Render the actual component tree with synthetic state, retaining real selectors and event handlers.
// Effects are deliberately suppressed: these presentation tests must never fetch owner data.
function view<T>(render: () => T, states: Record<number, unknown> = {}, updates: Array<[number, unknown]> = []): T {
  let index = 0;
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.H;
  internals.H = {
    useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(), useDebugValue: noop,
    useEffect: noop, useLayoutEffect: noop, useCallback: (fn: unknown) => fn,
    useMemo: (fn: () => unknown) => fn(), useRef: (initial: unknown) => ({ current: initial }),
    useState: (initial: unknown) => { const slot = index++; return [Object.hasOwn(states, slot) ? states[slot] : typeof initial === 'function' ? (initial as () => unknown)() : initial, (value: unknown) => updates.push([slot, value])]; },
  };
  try { return render(); } finally { internals.H = previous; }
}
function withStore(run: () => void, patch: Partial<ReturnType<typeof useZeroOS.getState>> = {}) {
  const original = useZeroOS.getState();
  try { useZeroOS.setState({ projects: [], conversations: [], projectNavigationTarget: null, ...patch }); run(); }
  finally { useZeroOS.setState(original); }
}
const project: Project = { id: 'synthetic-project', name: 'Synthetic project', note: 'Disposable fixture', updatedAt: 0, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0, state: 'active' };
const memory: DurableMemory = { id: 'synthetic-memory', title: 'Synthetic memory', body: 'Disposable fixture', class: 'A', kind: 'fact', scope: 'personal', status: 'active', tags: [], createdAt: 0, updatedAt: 0, provenance: { sourceType: 'manual', createdBy: 'user' } };
const asset: PresentedAsset = { id: 'synthetic-asset', filename: 'synthetic.png', prompt: 'Disposable fixture', createdAt: '2026-01-01T00:00:00Z', width: 1, height: 1, sha256: 'synthetic', source: 'image-generation', presentation: { state: 'unreferenced', references: [] } };
const source: KnowledgeSource = { id: 'synthetic-source', name: 'Synthetic source', extension: '.txt', mediaType: 'text/plain', sourceType: 'imported', state: 'active', availability: 'available', availabilityChangedAt: 0, sizeBytes: 1, sha256: 'synthetic', importedAt: 0, indexedAt: 0, modifiedAt: 0, textChars: 1, chunks: 1, originalPath: '/synthetic/source', extractedPath: '/synthetic/text' };
function assertCard(card: Element | undefined, selected: boolean) {
  assert.ok(card, 'actual action exists'); assert.equal(card.type, 'button');
  assert.ok(has(card, 'zero-action-card'), 'actual action opts into the shared action-card recipe');
  assert.equal(card.props['aria-pressed'], selected); assert.equal(card.props['data-selected'], selected);
  assert.equal(typeof card.props.onClick, 'function');
}
function assertGroup(group: Element | undefined) {
  assert.ok(group, 'actual group exists');
  const native: Element = group.type === Panel ? Panel(group.props as React.ComponentProps<typeof Panel>) : group;
  assert.ok(has(native, 'zero-control-group')); assert.equal(has(native, 'zero-static-panel'), false, 'group has exactly one presentation category');
  assert.equal(native.type, 'div'); assert.equal(native.props.onClick, undefined);
  assert.equal(native.props.role, undefined); assert.equal(native.props.tabIndex, undefined);
  assert.equal(has(native, 'zero-action-card'), false);
}

test('actual Project cards adopt the shared recipe with existing selection and drag/drop handlers', () => withStore(() => {
  for (const selected of [project.id, 'other']) {
    const updates: Array<[number, unknown]> = [];
    const card = nodes(view(ProjectsView, { 0: 'active', 1: selected }, updates)).find(n => n.type === 'button' && n.key === project.id);
    assertCard(card, selected === project.id);
    assert.equal(typeof card!.props.onDragOver, 'function'); assert.equal(typeof card!.props.onDrop, 'function');
    (card!.props.onClick as () => void)(); assert.deepEqual(updates, [[1, project.id]]);
  }
}, { projects: [project] }));

test('actual Memory cards adopt the shared recipe without changing selection', () => withStore(() => {
  for (const selected of [memory.id, 'other']) {
    const updates: Array<[number, unknown]> = [];
    const card = nodes(view(MemoryView, { 1: { memories: [memory], path: '/synthetic' }, 2: selected, 6: false }, updates)).find(n => n.type === 'button' && n.key === memory.id);
    assertCard(card, selected === memory.id); (card!.props.onClick as () => void)(); assert.deepEqual(updates, [[2, memory.id]]);
  }
}));

test('actual Coding history task uses action-card and its disclosure stays an action-row', () => {
  const status: CodingStatus = { projects: [], activeTaskId: null, tasks: [{ id: 'task', projectId: 'repository', prompt: 'Synthetic task', targetPaths: [], status: 'merged', createdAt: 0, updatedAt: 0, evidence: [] }], limits: { networkAccess: false, arbitraryShell: false, automaticMerge: false, automaticDeployment: false, maxTargetFiles: 8 } };
  const updates: Array<[number, unknown]> = [];
  const tree = nodes(view(CodingAgentView, { 1: status, 2: false, 4: 'task', 5: true }, updates));
  const card = tree.find(n => n.type === 'button' && n.key === 'task'); assertCard(card, true);
  (card!.props.onClick as () => void)(); assert.deepEqual(updates, [[4, 'task']]);
  const disclosure = tree.find(n => n.props['aria-controls'] === 'coding-history-list')!;
  assert.ok(has(disclosure, 'zero-action-row')); assert.equal(has(disclosure, 'zero-action-card'), false); assert.equal(disclosure.props['aria-expanded'], true);
});

test('Snap opts into action-card only when its existing onClick makes it a button', () => {
  let calls = 0; const onClick = () => { calls++; };
  const active: Element = Snap({ label: 'Synthetic snapshot', onClick, children: 'Value' });
  assert.equal(active.type, 'button'); assert.ok(has(active, 'zero-action-card')); assert.equal(active.props.onClick, onClick);
  (active.props.onClick as () => void)(); assert.equal(calls, 1);
  const passive: Element = Snap({ label: 'Read-only snapshot', children: 'Value' });
  assert.equal(passive.type, 'div'); assert.equal(passive.props.onClick, undefined); assert.equal(has(passive, 'zero-action-card'), false);
});

test('real Library groups preserve independent details, project, preview and download controls', () => withStore(() => {
  const tree = nodes(view(FilesView, { 7: [source], 8: false, 11: [asset], 13: false }));
  const groups = tree.filter(n => n.type === Panel && ['project:synthetic-project', 'file:synthetic-source', 'image:synthetic-asset'].includes(String(n.key)));
  assert.equal(groups.length, 3); groups.forEach(assertGroup);
  const children = groups.flatMap(nodes);
  assert.ok(children.some(n => n.type === Button && text(n) === 'Details'));
  assert.ok(children.some(n => n.props['aria-label'] === 'Open Synthetic project'));
  const preview = children.find(n => n.props['aria-label'] === 'Preview synthetic.png')!;
  assert.equal(preview.type, 'button'); assert.ok(has(preview, 'zero-action-row'));
  const download = children.find(n => n.type === 'a')!; assert.ok(download.props.href); assert.equal(download.props.download, true);
}, { projects: [project], access: 'admin' }));

test('Knowledge source group keeps its real switch and remove button', () => {
  const shell = KnowledgeView();
  const tree = nodes(view(() => (shell.type as (props: typeof shell.props) => React.ReactNode)(shell.props), { 0: { sources: [source], path: '/synthetic', chunkCount: 1, activeCount: 1 }, 1: false }));
  const group = tree.find(n => n.type === 'div' && n.key === source.id); assertGroup(group);
  assert.ok(nodes(group).some(n => n.type === Switch && n.props.checked === true));
  assert.ok(nodes(group).some(n => n.type === Button && n.props['aria-label'] === 'Remove Synthetic source'));
});

test('Assets group preserves preview, download and deletion as separate controls', () => {
  const inventory = { assets: [asset], pendingCleanups: [], loading: false, error: '', setAssets: noop, setPendingCleanups: noop, setLoading: noop, setError: noop, invalidate: noop, refresh: async () => {} };
  const group = nodes(view(() => AssetsView({ inventory }))).find(n => n.type === Panel && n.key === asset.id); assertGroup(group);
  const children = nodes(group); const preview = children.find(n => n.props['aria-label'] === 'Preview synthetic.png')!;
  assert.equal(preview.type, 'button'); assert.ok(has(preview, 'zero-action-row'));
  assert.ok(children.some(n => n.type === 'a' && n.props.download === true));
  assert.ok(children.some(n => n.type === Button && text(n).includes('Delete')));
});

test('System static metric Panel renders as a calm div while real navigation uses action-row', () => withStore(() => {
  const metric = renderToStaticMarkup(React.createElement(StatCard, { label: 'Synthetic metric', value: '1', hint: 'Read only', icon: Cpu }));
  assert.match(metric, /^<div class="zero-panel/); assert.doesNotMatch(metric, /zero-action-card|zero-control-group|zero-action-row|role="button"|tabindex=/);
  const calls: unknown[] = []; useZeroOS.setState({ setNav: id => { calls.push(id); } });
  const tabs = nodes(view(() => SystemChrome({ tab: 'diagnostics' }))).filter(n => n.type === 'button');
  assert.equal(tabs.length, 4); tabs.forEach(n => assert.ok(has(n, 'zero-action-row')));
  assert.equal(tabs.filter(n => n.props['aria-pressed'] === true).length, 1);
  (tabs[0].props.onClick as () => void)(); assert.deepEqual(calls, ['overview']);
  for (const render of [DiagnosticsView, OverviewView]) {
    const tree = nodes(view(render));
    tree.filter(n => n.type === 'button').forEach(n => assert.ok(has(n, 'zero-action-row')));
    tree.filter(n => n.type === Panel).forEach(n => assert.equal(has(n, 'zero-action-card'), false));
  }
}));

test('BioVault filter and timeline native actions stay contained rows with selected semantics', () => {
  const labs = nodes(LabsTab({ panelDate: '2026-01-01', fileById: () => undefined, viewedPanel: [], viewedOut: [], labFilter: 'out', setLabFilter: noop, panelDates: ['2026-01-01', '2026-02-01'], setLabPanelDate: noop, labs: [], setLabOpen: noop })).filter(n => n.type === 'button');
  const body = nodes(BodyTab({ bmi: null, currentWeightKg: null, currentWeightDate: null, heightCm: null, openProfile: noop, bodyRange: '1y', setBodyRange: noop, bodyWeightChart: [], bmiHist: [] })).filter(n => n.type === 'button');
  for (const row of [...labs, ...body]) { assert.ok(has(row, 'zero-action-row')); assert.equal(has(row, 'zero-action-card'), false); assert.equal(typeof row.props['aria-pressed'], 'boolean'); }
  assert.equal(labs.filter(n => n.props['aria-pressed'] === true).length, 2); assert.equal(body.filter(n => n.props['aria-pressed'] === true).length, 1);
  const event = { id: 'event', date: '2026-01-01', title: 'Synthetic event', kind: 'measure' as const, source: 'manual' as const, detail: 'Disposable fixture' };
  for (const component of [RecentChangesTab({ recentChanges: [event], onOpen: noop }), TimelineTab({ years: ['2026'], timeline: [event], onOpen: noop })]) {
    const rows = nodes(component).filter(n => n.type === 'button'); assert.equal(rows.length, 1); assert.ok(has(rows[0], 'zero-action-row')); assert.equal(has(rows[0], 'zero-action-card'), false);
  }
});

test('Settings renders compact Dark/Light controls for each role without Density or persistence mutation', () => withStore(() => {
  const calls: unknown[] = []; const originalSettings = { ...useZeroOS.getState().settings, density: 'compact' as const };
  useZeroOS.setState({ settings: originalSettings, setTheme: theme => { calls.push(theme); }, updateSettings: patch => { throw new Error(`Unexpected settings write: ${JSON.stringify(patch)}`); } });
  for (const access of ['user', 'advanced', 'admin'] as const) for (const theme of ['dark', 'light'] as const) {
    useZeroOS.setState({ access, theme });
    const rendered = view(SettingsView, { 0: 'appearance' }); const tree = nodes(rendered);
    const choices = tree.filter(n => n.type === 'button' && ['Dark', 'Light'].includes(text(n)));
    assert.equal(choices.length, 2); assert.equal(choices.filter(n => n.props['aria-pressed'] === true).length, 1);
    for (const choice of choices) { assert.ok(has(choice, 'zero-action-row')); assert.equal(choice.props.children, text(choice), 'compact controls contain their label only'); (choice.props.onClick as () => void)(); }
    assert.equal(tree.filter(n => n.type === AppearanceChoices).length, Number(theme === 'dark'));
    assert.doesNotMatch(tree.map(text).join(" "), /Density|Comfortable|Compact/); assert.equal(tree.some(n => n.type === 'select'), false);
    assert.equal(useZeroOS.getState().settings, originalSettings); assert.equal(originalSettings.density, 'compact');
  }
  assert.deepEqual(calls, Array.from({ length: 6 }, () => ['dark', 'light']).flat());
}));
