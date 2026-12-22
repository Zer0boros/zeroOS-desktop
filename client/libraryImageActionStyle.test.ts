import { expandPresentation } from './sharedPresentationTestUtils';
import { ProtectedDownload } from '../src/components/zeroos/ProtectedResource';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import fs from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { Button } from '../src/components/ui/button.tsx';
import { Badge } from '../src/components/ui/badge.tsx';
import type { AssetPresentationState } from '../src/lib/zeroos/assetsApi.ts';
import { harness, settle, words } from './phase2dUiHarness.ts';

// Catches bypassing Button material/geometry, diverging neutral variants,
// removing destructive distinction, changed download identity or added actions.
const saved = new Map<string, string>();
const storage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); }, removeItem: (k: string) => { saved.delete(k); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, addEventListener() {}, removeEventListener() {},
} });
const [{ FilesView, AssetsView }, { useZeroOS }] = await Promise.all([
  import('../src/components/zeroos/workspace.tsx'), import('../src/lib/zeroos/store/index.ts'),
]);
type Props = { children?: React.ReactNode; className?: string; href?: string; download?: boolean;
  variant?: string; size?: string; asChild?: boolean; onClick?: () => unknown };
type Item = React.ReactElement<Props>;
const text = (node: React.ReactNode) => words(node).replace(/\s+/g, ' ').trim();
function flat(node: React.ReactNode): Item[] {
  if (Array.isArray(node)) return node.flatMap(flat);
  return React.isValidElement(node) ? [node as Item, ...flat((node as Item).props.children)] : [];
}
function button(node: React.ReactNode, label: string) {
  const found = flat(node).find(n => n.props.onClick && text(n.props.children) === label);
  assert.ok(found, `Missing ${label}`); return found;
}
function expandImages(node: React.ReactNode): React.ReactNode {
  if (Array.isArray(node)) return React.Children.map(node, expandImages);
  if (!React.isValidElement(node)) return node;
  const shared = expandPresentation(node);
  if (shared) return expandImages(shared);
  const n = node as Item;
  if (n.type === ProtectedDownload) return expandImages(ProtectedDownload(n.props as Parameters<typeof ProtectedDownload>[0]));
  if (n.type === AssetsView) return expandImages(AssetsView(n.props as Parameters<typeof AssetsView>[0]));
  return React.cloneElement(n, { children: expandImages(n.props.children) });
}
async function fixture(run: (tree: () => React.ReactNode, step: () => Promise<void>, calls: Array<{ path: string; body: unknown }>) => Promise<void>, presentationState: AssetPresentationState = 'unreferenced') {
  saved.clear(); useZeroOS.setState({ access: 'advanced', projects: [{ id: 'p_style', name: 'Atlas', note: '', state: 'active', updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 }], conversations: [], currentId: '' });
  const calls: Array<{ path: string; body: unknown }> = [], original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    const data = path === '/assets' ? [{ id: 'asset_img_style', filename: 'generated/style.png', prompt: 'synthetic', createdAt: '2026-10-01T00:00:00Z',
      source: 'image-generation', width: 100, height: 100, sha256: 'a'.repeat(64), presentation: { state: presentationState, references: presentationState === 'unreferenced' ? [] : [{ state: presentationState, access: 'advanced', conversationId: 'c_style', conversationTitle: 'Synthetic reference', messageId: 'm_style', occurrence: 0, role: 'assistant' }] } }]
      : path === '/assets/pending-cleanup' ? [] : path === '/knowledge' ? { sources: [{ id: 'source_style', name: 'attachment-owner-library.txt', extension: '.txt', sourceType: 'imported', state: 'active', availability: 'available', sizeBytes: 20, importedAt: 1, chunks: 1 }], chunkCount: 1, activeCount: 1, path: '', supportedExtensions: [], approvedProjectPaths: [] }
      : path === '/assets/delete/prepare' ? { token: 'a'.repeat(64), expiresAt: 1_900_000_000_000, asset: { id: 'asset_img_style', filename: 'generated/style.png' }, references: [], message: 'Backend preparation' } : null;
    assert.notEqual(data, null, `Unexpected request ${path}`);
    if (init?.method === 'POST') calls.push({ path, body: JSON.parse(String(init.body)) });
    return Response.json({ ok: true, data });
  };
  const v = harness(() => expandImages(FilesView())); let tree: React.ReactNode;
  const step = async () => { tree = v.render(); v.flush(); await settle(); tree = v.render(); };
  try { await step(); await run(() => tree, step, calls); } finally { v.restore(); globalThis.fetch = original; }
}
for (const category of ['All', 'Images']) test(`${category} generated image uses one Button family while retaining neutral/destructive roles and handlers`, async () => {
  await fixture(async (tree, step, calls) => {
    button(tree(), category).props.onClick!(); await step();
    const card = flat(tree()).find(n => n.props.className?.includes('zero-workspace-record') && text(n).includes('generated/style.png'))!;
    const controls = ['Details', 'Download', 'Delete'].map(label => {
      const n = flat(card).find(n => n.type === Button && text(n.props.children) === label);
      assert.ok(n, `${label} must use the shared Button primitive`); assert.equal(n.props.variant, 'outline'); assert.equal(n.props.size, 'sm'); return n;
    });
    const classes = controls.map(n => renderToStaticMarkup(n).match(/class="([^"]+)"/)![1]);
    assert.equal(classes[0], classes[1], 'Details and Download inherit exactly the same neutral recipe');
    for (const css of classes) for (const token of ['zero-control', 'zero-rail', 'rounded-sm', 'px-3', 'text-sm', 'font-medium', 'gap-2', 'duration-200', 'focus-visible:ring-2']) assert.ok(css.split(' ').includes(token), token);
    assert.match(classes[2], /text-fail/); assert.doesNotMatch(classes[0], /text-fail/);
    assert.equal(controls[1].props.asChild, true);
    const anchor = flat(controls[1]).find(n => n.type === 'a')!;
    assert.equal(anchor.props.href, 'http://127.0.0.1:8787/assets/asset_img_style?download=1'); assert.equal(anchor.props.download, true);
    const html = renderToStaticMarkup(controls[1]); assert.match(html, /^<a /); assert.match(html, /download=""/); assert.doesNotMatch(html, /<button/);
    const icons = flat(card).filter(n => typeof n.props.className === 'string' && n.props.className.includes('size-3.5'));
    assert.ok(icons.length >= 1, 'existing trash icon retained at compact shared action scale');
    controls[0].props.onClick!(); await step(); assert.match(text(tree()), /No canonical conversation references/);
    controls[2].props.onClick!(); await step(); assert.deepEqual(calls, [{ path: '/assets/delete/prepare', body: { id: 'asset_img_style' } }]);
  });
});
test('Ordinary file and Project controls remain their original available actions', async () => {
  await fixture(async (tree, _step, calls) => {
    for (const [name, want] of [['attachment-owner-library.txt', ['Details']], ['Atlas', ['Details', 'Open Atlas']]] as const) {
      const card = flat(tree()).find(n => n.props.className?.includes('zero-workspace-record') && text(n).includes(name))!;
      const labels = flat(card).filter(n => n.type === Button).map(n => text(n.props.children)); assert.deepEqual(labels, [...want]);
      assert.ok(!flat(card).some(n => n.props.download));
    }
    assert.deepEqual(calls, []);
  });
});
test('Shared Button recipe preserves Appearance, wrapping, viewport containment and >=44px phone controls', () => {
  const css = fs.readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.zero-control:not\(\.zero-start\)[^}]*var\(--zero-material-shadow\)/s);
  assert.match(css, /\.zero-workspace :is\(\.zero-workspace-actions, \.zero-workspace-toolbar\) \{[^}]*flex-wrap: wrap/);
  assert.match(css, /\.zero-workspace :is\(button, a\[download\], select\) \{ max-width: 100%/);
  assert.match(css, /@media \(max-width: 639px\)[\s\S]*?\.zero-workspace :is\(button, a\[download\], select\) \{ min-height: 44px/);
  assert.match(css, /html\[data-theme="light"\]/);
});

// Catches a status badge competing for action-row width, separating actions,
// or dropping either reference state in one Library category.
for (const category of ['All', 'Images']) for (const [state, label] of [
  ['active', 'Active reference'], ['deleted', 'Recently Deleted reference'],
] as const) test(`${category} ${state} reference badge precedes a separate sibling action row`, async () => {
  await fixture(async (tree, step) => {
    button(tree(), category).props.onClick!(); await step();
    const card = flat(tree()).find(n => n.props.className?.includes('zero-workspace-record') && text(n).includes('generated/style.png'))!;
    const children = (n: Item) => React.Children.toArray(n.props.children).filter(React.isValidElement) as Item[];
    const row = flat(card).find(n => children(n).filter(c => c.type === Button).map(c => text(c.props.children)).join('|') === 'Details|Download|Delete');
    assert.ok(row, 'all three actions must be direct siblings in one container');
    assert.ok(!flat(row).some(n => n.type === Badge), 'reference badge must not consume action-row width');
    assert.match(row.props.className ?? '', /flex/);
    const badgeRow = flat(card).find(n => children(n).some(c => c.type === Badge && text(c.props.children) === label));
    assert.ok(badgeRow, 'reference status must have its own metadata row');
    assert.ok(!flat(badgeRow).some(n => n.type === Button));
    const stack = flat(card).find(n => {
      const rows = children(n), actionIndex = rows.findIndex(c => c.props === row.props);
      return actionIndex > 0 && rows[actionIndex - 1].props === badgeRow.props;
    });
    assert.ok(stack, 'badge row must be immediately above action row in normal flow');
    const badge = flat(badgeRow).find(n => n.type === Badge)!;
    assert.equal(badge.props.variant, 'ready', 'existing badge semantic material retained');
    const download = flat(row).find(n => n.type === 'a')!;
    assert.equal(download.props.href, 'http://127.0.0.1:8787/assets/asset_img_style?download=1');
    assert.equal(download.props.download, true);
  }, state);
});
