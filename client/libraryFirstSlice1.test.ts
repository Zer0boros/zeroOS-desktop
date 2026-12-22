import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { RoleSwitcher } from '../src/components/zeroos/RoleSwitcher';
import { elements, harness, settle, words } from './phase2dUiHarness.ts';

const saved = new Map<string, string>();
const storage = { getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => { saved.set(key, value); }, removeItem: (key: string) => { saved.delete(key); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, addEventListener: () => {}, removeEventListener: () => {},
} });

const [{ useZeroOS }, { Sidebar }, { FilesView, AssetsView, ProjectsView }] = await Promise.all([
  import('../src/lib/zeroos/store/index.ts'), import('../src/components/zeroos/Sidebar.tsx'),
  import('../src/components/zeroos/workspace.tsx'),
]);

type Item = React.ReactElement<{ children?: React.ReactNode; onClick?: () => void; 'aria-pressed'?: boolean }>;
function expand(value: React.ReactNode): React.ReactNode {
  if (Array.isArray(value)) return value.map(expand);
  if (!React.isValidElement(value)) return value;
  const item = value as Item;
  // Capability-menu internals are outside this navigation fixture's boundary.
  if (item.type === RoleSwitcher) return item;
  if (typeof item.type === 'function') return expand((item.type as (props: Item['props']) => React.ReactNode)(item.props));
  return React.cloneElement(item, { children: expand(item.props.children) });
}
function button(tree: React.ReactNode, label: string): Item {
  const found = elements(tree).find(item => item.props.onClick &&
    (words(item.props.children).replace(/\s+/g, ' ').trim() === label || (item.props as { 'aria-label'?: string })['aria-label'] === label));
  assert.ok(found, `Missing ${label} button in ${words(tree).slice(0, 800)}`);
  return found as Item;
}
function choose(tree: React.ReactNode, label: string, value: string) {
  const field = elements(tree).find(item => (item.props as { 'aria-label'?: string })['aria-label'] === label);
  assert.ok(field, `Missing ${label}`);
  const onChange = (field.props as { onChange?: (event: { target: { value: string } }) => void }).onChange;
  assert.ok(onChange, `Missing ${label} change handler`);
  onChange({ target: { value } });
}
function reset(access: 'user' | 'advanced' = 'advanced') {
  saved.clear();
  useZeroOS.setState({ access, lifecycle: 'ready', nav: 'chat', capability: 'auto', conversations: [], currentId: '',
    projects: [{ id: 'p_library', name: 'Atlas', note: '', state: 'active', updatedAt: 1,
      chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 }], settings: { ...useZeroOS.getState().settings, displayName: 'Owner' } });
}

test('main Sidebar has New chat and Imagine entries without a separate Chat action, while Library remains available', () => {
  reset();
  const view = harness(() => Sidebar({}));
  try {
    let tree = expand(view.render());
    button(tree, 'New chat'); button(tree, 'Imagine'); button(tree, 'Library');
    assert.equal(elements(tree).some(item=>typeof item.props.onClick==='function'&&words(item).trim()==='Chat'),false);
    button(tree, 'Imagine').props.onClick?.();
    assert.equal(useZeroOS.getState().nav, 'imagine');
    assert.equal(useZeroOS.getState().capability, 'auto');
    const chatView = harness(() => Sidebar({}));
    try {
      tree = expand(chatView.render());
      button(tree, 'New chat').props.onClick?.();
      assert.equal(useZeroOS.getState().capability, 'auto');
      assert.equal(useZeroOS.getState().nav, 'chat');
      button(tree, 'Library').props.onClick?.();
      assert.equal(useZeroOS.getState().nav, 'files');
    } finally { chatView.restore(); }
  } finally { view.restore(); }
});

test('Library shell routes to backed Files, Images and Projects while preserving the existing Project view', () => {
  reset();
  const view = harness(() => FilesView());
  try {
    let tree = view.render();
    for (const label of ['Files', 'Images', 'Projects']) button(tree, label);
    assert.doesNotMatch(words(tree), /Apps/);
    button(tree, 'Images').props.onClick?.();
    tree = view.render();
    assert.ok(elements(tree).some(item => item.type === AssetsView), 'Images uses the existing S15 backed Asset view');
    button(tree, 'Projects').props.onClick?.();
    tree = view.render();
    assert.match(words(tree), /Atlas/);
    button(tree, 'Open Atlas').props.onClick?.();
    assert.equal(useZeroOS.getState().nav, 'projects');
  } finally { view.restore(); }
});

test('ordinary User Library does not broaden advanced Asset inventory access', () => {
  reset('user');
  const view = harness(() => FilesView());
  try {
    const tree = view.render();
    button(tree, 'Files');
    assert.ok(!elements(tree).some(item => item.props.onClick && words(item.props.children).trim() === 'Images'));
  } finally { view.restore(); }
});

test('Library has one content-first header and backed All, search, view and sort controls', () => {
  reset();
  const view = harness(() => FilesView());
  try {
    const tree = view.render();
    button(tree, 'All');
    button(tree, 'Grid');
    button(tree, 'List');
    assert.ok(elements(tree).some(item => item.props['aria-label'] === 'Search Library metadata'));
    assert.ok(elements(tree).some(item => item.props['aria-label'] === 'Sort Library'));
    assert.ok(elements(tree).some(item => item.props['aria-label'] === 'Filter Library type'));
    assert.equal(elements(tree).filter(item => item.props.title === 'Library').length, 1);
    assert.doesNotMatch(words(tree), /Indexed chunks|RAG v1 trust boundary/);
  } finally { view.restore(); }
});

test('Library Project cards open the selected Project identity, including archived records', () => {
  reset();
  useZeroOS.setState({ projects: [
    { id: 'p_first', name: 'First', note: '', state: 'active', updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 },
    { id: 'p_second', name: 'Second', note: 'Selected description', state: 'archived', archivedAt: 2, updatedAt: 2, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 },
  ] });
  const view = harness(() => FilesView());
  try {
    let tree = view.render();
    button(tree, 'Projects').props.onClick?.();
    tree = view.render();
    button(tree, 'Open Second').props.onClick?.();
    assert.equal(useZeroOS.getState().nav, 'projects');
    assert.equal(useZeroOS.getState().projectNavigationTarget?.id, 'p_second');
    const projectView = harness(() => ProjectsView());
    try {
      const projectTree = projectView.render();
      assert.match(words(projectTree), /Selected description/);
      assert.ok(elements(projectTree).some(item => item.props['aria-selected'] === true && /Archived/.test(words(item.props.children))));
    } finally { projectView.restore(); }
  } finally { view.restore(); }
});

test('Library controls search metadata and apply backed type, size order and List presentation', async () => {
  reset();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = String(input);
    const data = url.endsWith('/knowledge') ? { sources: [source], chunkCount: 1, activeCount: 1, path: '', supportedExtensions: [], approvedProjectPaths: [] }
      : url.endsWith('/assets/pending-cleanup') ? [] : url.endsWith('/assets') ? [image] : null;
    assert.notEqual(data, null);
    return Response.json({ ok: true, data });
  };
  const view = harness(() => FilesView());
  try {
    view.render(); view.flush(); await settle();
    let tree = view.render();
    choose(tree, 'Search Library metadata', 'orchard');
    tree = view.render();
    assert.match(words(tree), /apple\.png/);
    assert.doesNotMatch(words(tree), /Guide\.pdf|Atlas/);
    choose(tree, 'Search Library metadata', '');
    tree = view.render();
    choose(tree, 'Filter Library type', 'file:.pdf');
    tree = view.render();
    assert.match(words(tree), /Guide\.pdf/);
    assert.doesNotMatch(words(tree), /apple\.png|Atlas/);
    choose(tree, 'Filter Library type', 'all');
    tree = view.render();
    choose(tree, 'Sort Library', 'size');
    tree = view.render();
    button(tree, 'Ascending').props.onClick?.();
    tree = view.render();
    button(tree, 'List').props.onClick?.();
    tree = view.render();
    const visible = words(tree);
    assert.ok(visible.indexOf('Guide.pdf') < visible.indexOf('apple.png'), 'known byte size sorts before unknown image size');
    assert.equal(button(tree, 'List').props['aria-pressed'], true);
    assert.equal(JSON.parse(saved.get('zeroos-library-browse-v1') ?? '{}').sort, 'size');
  } finally { view.restore(); globalThis.fetch = originalFetch; }
});

const source = { id: 'same', name: 'Guide.pdf', extension: '.pdf', mediaType: 'application/pdf', sourceType: 'imported',
  state: 'active', availability: 'available', availabilityChangedAt: 1, sizeBytes: 40, sha256: 'a'.repeat(64),
  importedAt: 10, indexedAt: 9000, modifiedAt: 5, textChars: 20, chunks: 1, originalPath: 'Guide.pdf', extractedPath: 'Guide.pdf' };
const image = { id: 'same', createdAt: '2026-09-27T12:00:00Z', prompt: 'red apple', filename: 'apple.png', sha256: 'b'.repeat(64),
  width: 100, height: 100, source: 'image-generation', presentation: { state: 'active', references: [{ access: 'advanced',
    conversationId: 'c', conversationTitle: 'Garden chat', projectId: 'p', projectName: 'Orchard', messageId: 'm',
    occurrence: 0, role: 'assistant', state: 'active' }] } };

test('All aggregates real indexed files, generated images and Projects, with one browsing header', async () => {
  reset();
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input); calls.push(url);
    const data = url.endsWith('/knowledge') ? { sources: [source], chunkCount: 1, activeCount: 1, path: '', supportedExtensions: [], approvedProjectPaths: [] }
      : url.endsWith('/assets/pending-cleanup') ? [] : url.endsWith('/assets') ? [image] : null;
    assert.notEqual(data, null, `Unexpected request ${url}`);
    return Response.json({ ok: true, data });
  };
  const view = harness(() => FilesView());
  try {
    view.render(); view.flush(); await settle();
    let tree = view.render();
    assert.match(words(tree), /Guide\.pdf/);
    assert.match(words(tree), /apple\.png/);
    assert.match(words(tree), /Atlas/);
    assert.equal(elements(tree).filter(item => item.props.title === 'Library').length, 1);
    assert.doesNotMatch(words(tree), /Indexed chunks|RAG v1 trust boundary/);
    assert.ok(calls.some(url => url.endsWith('/knowledge')) && calls.some(url => url.endsWith('/assets')));
    button(tree, 'Details').props.onClick?.();
    tree = view.render();
    assert.match(words(tree), /Garden chat/);
    button(tree, 'Manage indexed sources').props.onClick?.();
    tree = view.render();
    assert.ok(elements(tree).some(item => typeof item.type === 'function' && item.type.name === 'KnowledgeLibraryView'));
  } finally { view.restore(); globalThis.fetch = originalFetch; }
});

test('partial source failure is explicit, while available Project and image records remain visible', async () => {
  reset();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/knowledge')) return Response.json({ ok: false, error: { message: 'Index unavailable' } }, { status: 503 });
    if (url.endsWith('/assets')) return Response.json({ ok: true, data: [image] });
    if (url.endsWith('/assets/pending-cleanup')) return Response.json({ ok: true, data: [] });
    throw new Error(`Unexpected ${url}`);
  };
  const view = harness(() => FilesView());
  try {
    view.render(); view.flush(); await settle();
    const tree = view.render();
    assert.match(words(tree).replace(/\s+/g, ' '), /Indexed files unavailable: Index unavailable/);
    assert.match(words(tree), /apple\.png|Atlas/);
    assert.doesNotMatch(words(tree), /No items match/);
  } finally { view.restore(); globalThis.fetch = originalFetch; }
});

test('image inventory failure is explicit and cannot turn All into an empty successful result', async () => {
  reset();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = String(input);
    if (url.endsWith('/knowledge')) return Response.json({ ok: true, data: { sources: [source], chunkCount: 1, activeCount: 1,
      path: '', supportedExtensions: [], approvedProjectPaths: [] } });
    if (url.endsWith('/assets')) return Response.json({ ok: false, error: { message: 'Asset inventory unavailable' } }, { status: 409 });
    if (url.endsWith('/assets/pending-cleanup')) return Response.json({ ok: true, data: [] });
    throw new Error(`Unexpected ${url}`);
  };
  const view = harness(() => FilesView());
  try {
    view.render(); view.flush(); await settle();
    const tree = view.render();
    assert.match(words(tree).replace(/\s+/g, ' '), /Generated images unavailable: Asset inventory unavailable/);
    assert.match(words(tree), /Guide\.pdf|Atlas/);
    assert.doesNotMatch(words(tree), /No items match/);
  } finally { view.restore(); globalThis.fetch = originalFetch; }
});

test('ordinary User Library never reads the cross-workspace image inventory', async () => {
  reset('user');
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async input => {
    const url = String(input); calls.push(url);
    assert.ok(url.endsWith('/knowledge'), `Unexpected User inventory request ${url}`);
    return Response.json({ ok: true, data: { sources: [source], chunkCount: 1, activeCount: 1,
      path: '', supportedExtensions: [], approvedProjectPaths: [] } });
  };
  const view = harness(() => FilesView());
  try {
    view.render(); view.flush(); await settle();
    const tree = view.render();
    assert.match(words(tree), /Guide\.pdf|Atlas/);
    assert.doesNotMatch(words(tree), /apple\.png/);
    assert.equal(calls.length, 1);
  } finally { view.restore(); globalThis.fetch = originalFetch; }
});

test('Library view preferences restore on remount and blocked storage falls back safely', () => {
  reset();
  let view = harness(() => FilesView());
  try {
    let tree = view.render();
    button(tree, 'List').props.onClick?.();
    tree = view.render();
    button(tree, 'Projects').props.onClick?.();
    assert.equal(JSON.parse(saved.get('zeroos-library-browse-v1') ?? '{}').category, 'projects');
  } finally { view.restore(); }
  view = harness(() => FilesView());
  try { assert.equal(button(view.render(), 'Projects').props['aria-pressed'], true); }
  finally { view.restore(); }
  saved.set('zeroos-library-browse-v1', '{bad json');
  view = harness(() => FilesView());
  try { assert.equal(button(view.render(), 'All').props['aria-pressed'], true); }
  finally { view.restore(); }
});

test('All and Images show verified files and explain omitted Project links without exposing private identifiers', async () => {
  reset();
  const originalFetch = globalThis.fetch;
  const visible = { ...image, filename: 'generated/bird.png' };
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/knowledge')) return Response.json({ ok: true, data: { sources: [], chunkCount: 0, activeCount: 0 } });
    if (url.endsWith('/assets/pending-cleanup')) return Response.json({ ok: true, data: [] });
    assert.ok(url.endsWith('/assets'));
    assert.equal(new Headers(init?.headers).get('Accept'), 'application/vnd.zeroos.verified-images+json');
    return Response.json({ ok: true, data: [visible], omitted: 'unverified-project' });
  };
  const view = harness(() => FilesView());
  try {
    view.render(); view.flush(); await settle();
    let tree = view.render();
    assert.match(words(tree), /bird\.png/);
    assert.match(words(tree), /Some images are hidden/);
    button(tree, 'Images').props.onClick?.();
    tree = view.render();
    const embedded = elements(tree).find(item => item.type === AssetsView)!;
    assert.ok(embedded);
    const gallery = harness(() => AssetsView(embedded.props as React.ComponentProps<typeof AssetsView>));
    try {
      const text = words(gallery.render());
      assert.match(text, /bird\.png/);
      assert.match(text, /Some images are hidden/);
      assert.doesNotMatch(text, /No generated assets are available/);
    } finally { gallery.restore(); }
  } finally { view.restore(); globalThis.fetch = originalFetch; }
});
