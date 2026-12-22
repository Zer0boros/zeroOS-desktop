import { expandPresentation } from './sharedPresentationTestUtils';
// Fix B4 (Owner t1081u): on the Mac seat with the Local Chat set open (stored access 'user',
// presentation level admin) the Library All view hid every generated image and showed
// "No items match the current Library view". The Library follows the presentation level,
// like the Sidebar, then filtered to the open set so another set's chat titles never appear;
// an ordinary User off the Mac seat still gets no Asset inventory.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { harness, settle, words } from './phase2dUiHarness.ts';
import type { PresentedAsset } from '../src/lib/zeroos/assetsApi.ts';

const saved = new Map<string, string>();
const storage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); }, removeItem: (k: string) => { saved.delete(k); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, addEventListener() {}, removeEventListener() {},
} });
const [{ FilesView, AssetsView }, { useZeroOS }] = await Promise.all([
  import('../src/components/zeroos/workspace.tsx'), import('../src/lib/zeroos/store/index.ts'),
]);
type Item = React.ReactElement<{ children?: React.ReactNode; onClick?: () => unknown; className?: string }>;
function flat(node: React.ReactNode): Item[] {
  if (Array.isArray(node)) return node.flatMap(flat);
  if (!React.isValidElement(node)) return [];
  const shared = expandPresentation(node);
  return shared ? flat(shared) : [node as Item, ...flat((node as Item).props.children)];
}
const text = (node: React.ReactNode) => words(node).replace(/\s+/g, ' ').trim();
const bird: PresentedAsset = { id: 'asset_img_bluebird', filename: 'asset_img_bluebird.png', createdAt: '2026-11-01T13:10:29Z',
  source: 'image-generation', width: 512, height: 512, prompt: 'a blue bird', sha256: 'a'.repeat(64),
  presentation: { state: 'unreferenced', references: [] } };
const ref = (access: string, conversationTitle: string) => ({ access, conversationId: `c-${access}-${conversationTitle.length}`,
  conversationTitle, messageId: 'm1', occurrence: 0, role: 'assistant', state: 'active' as const });
const asset = (id: string, prompt: string, references: ReturnType<typeof ref>[]): PresentedAsset => ({ ...bird, id, filename: `${id}.png`, prompt,
  sha256: id.slice(-1).repeat(64), presentation: { state: 'active', references } });
const userImg = asset('asset_img_userc', 'a red kite', [ref('user', 'Weekend birds')]);
const adminImg = asset('asset_img_admind', 'a server rack', [ref('admin', 'Admin payroll review')]);
const mixedImg = asset('asset_img_mixede', 'a green field', [ref('user', 'Fields'), ref('admin', 'Admin board notes')]);
const advancedImg = asset('asset_img_advf', 'a lab bench', [ref('advanced', 'Advanced lab notebook')]);
let pendingCleanups: unknown[] = [];
let inventory: PresentedAsset[] = [bird];
const originalFetch = globalThis.fetch;
let requested: string[] = [];

async function render(localSeat: boolean | null, access: 'user' | 'admin' = 'user', openImages = false) {
  saved.clear(); requested = [];
  useZeroOS.setState({ access, localSeat, projects: [], conversations: [], currentId: '' });
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname; requested.push(path);
    const ok = (data: unknown) => Response.json({ ok: true, data });
    if (path === '/knowledge') return ok({ sources: [], chunkCount: 0, activeCount: 0, path: '', supportedExtensions: [], approvedProjectPaths: [] });
    if (path === '/assets') return ok(inventory);
    if (path === '/assets/pending-cleanup') return ok(pendingCleanups);
    throw new Error(`Unexpected request ${path}`);
  };
  const v = harness(() => FilesView());
  v.render(); v.flush(); await settle(); v.render(); v.flush(); await settle();
  if (openImages) {
    const images = flat(v.render()).find(n => n.props.onClick && text(n.props.children) === 'Images');
    assert.ok(images, 'Images category is offered');
    images.props.onClick!(); v.render(); v.flush(); await settle();
  }
  const tree = v.render();
  v.restore(); globalThis.fetch = originalFetch;
  return tree;
}

test('B4 Mac seat with the Local Chat set open: Library All lists the generated image', async () => {
  const tree = await render(true);
  assert.ok(requested.includes('/assets'), 'the Asset inventory is read on the Mac seat');
  assert.ok(flat(tree).some(n => n.props.onClick && text(n.props.children) === 'Images'), 'Images category is offered');
  assert.ok(flat(tree).some(n => String(n.props.className ?? '').includes('zero-workspace-record') && text(n).includes(bird.filename)),
    `generated image card is listed: ${text(tree).slice(0, 400)}`);
  assert.doesNotMatch(text(tree), /No items match the current Library view/);
});

test('B4 an ordinary User off the Mac seat still has no Asset inventory', async () => {
  for (const seat of [false, null]) {
    const tree = await render(seat);
    assert.ok(!requested.includes('/assets'), `no Asset inventory read (localSeat ${seat})`);
    assert.ok(!flat(tree).some(n => n.props.onClick && text(n.props.children) === 'Images'));
    assert.doesNotMatch(text(tree), /asset_img_bluebird/);
  }
});

const cards = (tree: React.ReactNode) => flat(tree).filter(n => String(n.props.className ?? '').includes('zero-workspace-record')).map(text).join(' | ');

test('B4 the user set view lists only that set\'s images; admin-set titles never appear', async () => {
  inventory = [bird, userImg, adminImg, mixedImg];
  try {
    const tree = await render(true, 'user');
    const shown = cards(tree);
    assert.match(shown, /asset_img_bluebird/); assert.match(shown, /asset_img_userc/);
    assert.doesNotMatch(shown, /asset_img_admind|asset_img_mixede/, 'images used by an admin chat stay out of the user view');
    assert.doesNotMatch(text(tree), /Admin payroll review|Admin board notes|a server rack|a green field/);
    const admin = cards(await render(true, 'admin'));
    for (const id of ['bluebird', 'userc', 'admind', 'mixede']) assert.match(admin, new RegExp(`asset_img_${id}`), 'the admin set still lists every image');
  } finally { inventory = [bird]; }
});

test('B4 an advanced-set image is hidden from the user set view too', async () => {
  inventory = [bird, userImg, advancedImg];
  try {
    const tree = await render(true, 'user');
    assert.match(cards(tree), /asset_img_userc/);
    assert.doesNotMatch(cards(tree), /asset_img_advf/, 'an image used by an advanced chat stays out of the user view');
    assert.doesNotMatch(text(tree), /Advanced lab notebook|a lab bench/);
    assert.match(cards(await render(true, 'admin')), /asset_img_advf/);
  } finally { inventory = [bird]; }
});

test('B4 pending file cleanups follow the open set: the user set view lists only its own', async () => {
  inventory = [bird, userImg, adminImg, advancedImg];
  const pending = (id: string) => ({ id, committedAt: '2026-11-01T13:00:00Z', status: 'pending', message: `Cleanup of ${id} pending.` });
  pendingCleanups = [pending('asset_img_userc'), pending('asset_img_admind'), pending('asset_img_advf'), pending('asset_img_unknown')];
  // The embedded Images view (AssetsView) renders exactly the pending cleanups it is given.
  const listed = (tree: React.ReactNode) => {
    const view = flat(tree).find(n => n.type === AssetsView) as unknown as { props: { inventory: { pendingCleanups: { id: string }[] } } } | undefined;
    assert.ok(view, 'the Images category renders the embedded Images view');
    return view.props.inventory.pendingCleanups.map(item => item.id).sort();
  };
  try {
    assert.deepEqual(listed(await render(true, 'user', true)), ['asset_img_userc'], 'no other set\'s (or unknown) pending cleanup in the user view');
    assert.deepEqual(listed(await render(true, 'admin', true)), ['asset_img_admind', 'asset_img_advf', 'asset_img_unknown', 'asset_img_userc'],
      'the admin set view still lists every pending cleanup');
  } finally { inventory = [bird]; pendingCleanups = []; }
});
