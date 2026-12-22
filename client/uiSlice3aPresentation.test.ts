import { expandPresentation } from './desktopPresentation.fixture';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import React from 'react';
import { AssetsView, FilesView, KnowledgeView, MemoryView, ProjectsView } from '../src/components/zeroos/workspace';
import { ProjectArchiveChoices, ProjectArchiveDialog } from '../src/components/zeroos/ProjectArchiveDialog';
import { DialogContent } from '../src/components/ui/dialog';
import { Panel } from '../src/components/zeroos/primitives';
import { useZeroOS } from '../src/lib/zeroos/store';
import type { Project } from '../src/lib/zeroos/types';
import type { ProjectArchiveReview } from '../src/lib/zeroos/projectsApi';

type Node = React.ReactElement<Record<string, unknown>>;
function nodes(tree: React.ReactNode): Node[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!React.isValidElement<Record<string, unknown>>(tree)) return [];
  const node = expandPresentation(tree);
  return [node, ...nodes(node.props.children as React.ReactNode), ...nodes(node.props.actions as React.ReactNode)];
}
function text(tree: React.ReactNode): string {
  if (Array.isArray(tree)) return tree.map(text).join(' ');
  if (React.isValidElement<{ children?: React.ReactNode }>(tree)) return text(tree.props.children);
  return typeof tree === 'string' || typeof tree === 'number' ? String(tree) : '';
}
// Render the real JSX with synthetic hook state; lifecycle/network I/O stays off.
function view(render: () => React.ReactNode, states: Record<number, unknown> = {}) {
  const writes = new Map<number, unknown>(); let index = 0;
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.H;
  internals.H = {
    useSyncExternalStore: (_s: unknown, get: () => unknown) => get(), useDebugValue() {}, useEffect() {}, useLayoutEffect() {},
    useCallback: (fn: unknown) => fn, useMemo: (fn: () => unknown) => fn(), useRef: (value: unknown) => ({ current: value }),
    useState: (initial: unknown) => {
      const slot = index++; const value = slot in states ? states[slot] : typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [value, (next: unknown) => writes.set(slot, typeof next === 'function' ? (next as (v: unknown) => unknown)(value) : next)];
    },
  };
  try { const tree = render(); return { tree, all: nodes(tree), writes }; } finally { internals.H = previous; }
}
const has = (n: Node, cls: string) => String(n.props.className ?? '').split(' ').includes(cls);
const click = (n: Node | undefined) => { assert.ok(n); assert.equal(typeof n.props.onClick, 'function'); (n.props.onClick as () => void)(); };
const project = (state: 'active' | 'archived'): Project => ({ id: 'synthetic-project', name: 'Synthetic project', note: 'Test working set', state, updatedAt: 1, archivedAt: state === 'archived' ? 2 : undefined, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 });
const css = fs.readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8').split('/* Slice 3A:')[1];

test('Projects active and archived cards use shared recipes and keep authoritative action choices', () => {
  const old = useZeroOS.getState(); const calls: unknown[] = [];
  try {
    for (const state of ['active', 'archived'] as const) {
      useZeroOS.setState({ projects: [project(state)], conversations: [], projectNavigationTarget: undefined,
        newConversation: id => { calls.push(id); return ''; } });
      const v = view(ProjectsView, { 0: state, 1: 'synthetic-project' });
      const card = v.all.find(n => has(n, 'zero-workspace-card'))!;
      assert.equal(card.type, 'button'); assert.equal(card.props['data-selected'], true);
      assert.equal(typeof card.props.onDrop, 'function'); click(card);
      assert.equal(v.writes.get(1), 'synthetic-project');
      assert.ok(v.all.some(n => has(n, 'zero-workspace-selector')));
      assert.ok(v.all.some(n => n.props.role === 'tab' && n.props['aria-selected'] === true));
      const content = text(v.tree);
      assert.match(content, state === 'active' ? /Rename project/ : /Restore project/);
      assert.match(content, /Delete project/);
      if (state === 'active') click(v.all.find(n => text(n.props.children as React.ReactNode).trim() === 'New chat in project'));
    }
    assert.deepEqual(calls, ['synthetic-project']);
  } finally { useZeroOS.setState(old); }
});

test('Project delete and rename portals adopt material without replacing their controls', () => {
  const old = useZeroOS.getState();
  try {
    useZeroOS.setState({ projects: [project('active')], conversations: [] });
    const v = view(ProjectsView, { 0: 'active', 1: 'synthetic-project', 6: true, 10: true });
    const dialogs = v.all.filter(n => n.type === DialogContent);
    assert.equal(dialogs.length, 2);
    dialogs.forEach(n => assert.ok(has(n, 'zero-workspace-dialog')));
    assert.match(text(dialogs), /Delete project only/); assert.match(text(dialogs), /Delete project and chats/);
    assert.match(text(dialogs), /Save name/);
    assert.ok(v.all.some(n => n.props['aria-label'] === 'Project name' && typeof n.props.onChange === 'function'));
  } finally { useZeroOS.setState(old); }
});

test('Archive choices retain checked identity, disabled guards and selection callbacks', () => {
  const review: ProjectArchiveReview = { project: { id: 'synthetic-project', name: 'Synthetic project', state: 'active' }, token: 'synthetic-token', revisions: { user: 1, advanced: 1, admin: 1 }, members: [{ access: 'user', id: 'chat-1', title: 'Synthetic chat' }] };
  const selected: unknown[] = [];
  const v = nodes(ProjectArchiveChoices({ review, selected: [], busy: false, onSelection: value => selected.push(value) }));
  assert.ok(v.some(n => n.type === 'label' && has(n, 'zero-workspace-choice')));
  const checkbox = v.find(n => n.props.type === 'checkbox')!;
  (checkbox.props.onChange as (e: unknown) => void)({ target: { checked: true } });
  assert.deepEqual(selected, [[{ access: 'user', id: 'chat-1' }]]);
  const dialog = view(() => ProjectArchiveDialog({ projectId: 'synthetic-project', onClose() {}, onArchive: async () => true }), { 0: review, 3: true });
  assert.ok(dialog.all.some(n => n.type === DialogContent && has(n, 'zero-workspace-dialog')));
  assert.ok(dialog.all.filter(n => n.props.type === 'radio').every(n => n.props.disabled === true));
});

for (const mode of ['grid', 'list']) test(`Library ${mode} adopts records and keeps filters, sorting and preview controls`, () => {
  const old = useZeroOS.getState();
  try {
    useZeroOS.setState({ access: 'advanced', projects: [project('active')] });
    const asset = { id: 'synthetic-image', filename: 'fixture.png', createdAt: '2026-01-01', source: 'image-generation', presentation: { state: 'active', references: [] } };
    const v = view(FilesView, { 0: { category: 'all', view: mode, sort: 'name', direction: 'asc', type: 'all' }, 8: false, 11: [asset], 13: false });
    assert.ok(v.all.some(n => has(n, `zero-workspace-${mode}`)));
    assert.ok(v.all.some(n => n.type === Panel && has(n, 'zero-workspace-record') && n.props.presentation === 'control-group'));
    for (const label of ['Search Library metadata', 'Filter Library type', 'Sort Library']) {
      assert.ok(v.all.some(n => n.props['aria-label'] === label && typeof n.props.onChange === 'function'));
    }
    click(v.all.find(n => n.props['aria-label'] === 'Preview fixture.png'));
    assert.equal(v.writes.get(5), asset);
    assert.ok(v.all.some(n => n.props.download !== undefined && typeof n.props.href === 'string'));
    click(v.all.find(n => n.props.children === 'List'));
    assert.equal((v.writes.get(0) as { view: string }).view, 'list');
  } finally { useZeroOS.setState(old); }
});

test('Library Images portals are scoped only when embedded, preserving the standalone Images surface', () => {
  for (const embedded of [false, true]) {
    const v = view(() => AssetsView({ embedded }));
    const review = v.all.find(n => typeof n.type === 'function' && n.type.name === 'AssetDeletionReview');
    assert.ok(review);
    const renderReview = review.type as (props: Record<string, unknown>) => React.ReactNode;
    const dialogs = [...v.all, ...nodes(renderReview(review.props))].filter(n => n.type === DialogContent);
    assert.equal(dialogs.length, 2);
    dialogs.forEach(n => assert.equal(has(n, 'zero-workspace-dialog'), embedded));
    assert.equal(has(v.all[0], 'zero-workspace'), embedded);
  }
});

for (const status of ['active', 'archived', 'candidate', 'superseded']) test(`Memory ${status} keeps status, scope and lifecycle actions in its shared card`, () => {
  const memory = { id: 'synthetic-memory', title: 'Synthetic record', body: 'Example only', status, class: 'A', kind: 'fact', scope: 'project', projectId: 'synthetic-project', tags: [], updatedAt: 1, provenance: { sourceType: 'manual', createdBy: 'user' } };
  const v = view(MemoryView, { 1: { memories: [memory], path: '/synthetic' }, 2: memory.id, 4: true, 6: false, 8: false });
  assert.ok(v.all.some(n => has(n, 'zero-workspace-card') && n.props['aria-pressed'] === true));
  const detail = v.all.find(n => has(n, 'zero-workspace-detail'))!;
  assert.match(text(detail), new RegExp(status)); assert.match(text(detail), /Scope:.*project/); assert.match(text(detail), /manual.*user/);
  const labels = v.all.filter(n => typeof n.props.onClick === 'function').map(n => text(n.props.children as React.ReactNode).trim());
  assert.equal(labels.includes('Archive memory'), status === 'active');
  assert.equal(labels.includes('Reactivate memory'), status === 'archived');
  assert.ok(labels.some(label => label.includes('Delete permanently')));
  assert.ok(v.all.some(n => n.type === DialogContent && has(n, 'zero-workspace-dialog')));
  assert.ok(labels.includes('Save memory'));
});

test('Knowledge keeps imported/project provenance, switches and source removal within stationary rows', () => {
  const component = KnowledgeView();
  const render = component.type as (props: typeof component.props) => React.ReactNode;
  const sources = ['imported', 'project'].map((sourceType, i) => ({ id: `synthetic-${i}`, name: `${sourceType}.txt`, sourceType, extension: '.txt', state: 'active', availability: 'available', sizeBytes: 2, chunks: 1, importedAt: 1, indexedAt: 1, sha256: 'fixture' }));
  const v = view(() => render(component.props), { 0: { sources }, 1: false });
  assert.equal(v.all.filter(n => has(n, 'zero-workspace-source')).length, 2);
  assert.equal(v.all.filter(n => has(n, 'zero-workspace-card')).length, 0);
  assert.match(text(v.tree), /Approved project/); assert.match(text(v.tree), /imported\.txt/);
  assert.equal(v.all.filter(n => typeof n.props.onCheckedChange === 'function').length, 2);
  assert.equal(v.all.filter(n => String(n.props['aria-label']).startsWith('Remove ') && typeof n.props.onClick === 'function').length, 2);
});

test('Workspace materials inherit Appearance and expose a central tuning surface', () => {
  for (const token of ['material', 'blur', 'highlight', 'shadow', 'border', 'selection', 'lift', 'rails', 'duration', 'ease', 'padding', 'gap', 'radius']) assert.ok(css.includes(`--zero-workspace-${token}:`));
  assert.match(css, /--zero-workspace-material: var\(--zero-material-body\)/);
  assert.match(css, /--zero-workspace-selection: var\(--zero-skin-active\)/);
  assert.doesNotMatch(css, /#[\da-f]{3,8}\b|@keyframes/);
});
test('Lift and perimeter remain confined to actionable cards; reduced motion removes them', () => {
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\)/);
  assert.match(css, /\.zero-workspace-card:focus-visible:not\(:disabled\)/);
  assert.match(css, /\.zero-workspace-card::after \{ display: var\(--zero-workspace-rails\)/);
  assert.doesNotMatch(css, /\.zero-panel::after|\.zero-workspace-record::after/);
  const reduced = css.split('@media (prefers-reduced-motion: reduce)')[1];
  assert.match(reduced, /transform: none; transition: none/); assert.match(reduced, /display: none; animation: none/);
});
test('Phone guards are scoped and preserve 44px controls, 16px fields and wrapping', () => {
  const mobile = css.split('@media (max-width: 639px)')[1].split('@media')[0];
  assert.match(mobile, /min-height: 44px/); assert.match(mobile, /font-size: 16px/);
  assert.match(css, /\.zero-workspace :is\(\.zero-workspace-actions, \.zero-workspace-toolbar\) \{ min-width: 0; flex-wrap: wrap/);
  assert.match(css, /\.zero-workspace select \{ min-width: 0/);
  assert.doesNotMatch(css, /zero-chat|zero-sidebar|zero-composer|zero-topbar/);
});
