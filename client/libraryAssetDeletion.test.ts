import { expandPresentation } from './sharedPresentationTestUtils';
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import * as React from 'react';
import { harness, settle, words, deferred } from './phase2dUiHarness.ts';
import { Dialog } from '../src/components/ui/dialog.tsx';
import type { PresentedAsset, PendingAssetCleanup } from '../src/lib/zeroos/assetsApi.ts';

// Catches the omitted All action, wrong identity/token, bypassed inventory,
// category-local hiding/resurrection, stale success and changes to non-Assets.
const notices: string[] = [];
mock.module('sonner', { exports: { toast: Object.assign((s: string) => notices.push(s), {
  success: (s: string) => notices.push(s), error: (s: string) => notices.push(s),
}) } } as never);
const saved = new Map<string, string>();
const storage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); }, removeItem: (k: string) => { saved.delete(k); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, addEventListener() {}, removeEventListener() {},
} });
const [{ FilesView, AssetsView }, { useZeroOS }] = await Promise.all([
  import('../src/components/zeroos/workspace.tsx'), import('../src/lib/zeroos/store/index.ts'),
]);
type Props = { children?: React.ReactNode; open?: boolean; disabled?: boolean; className?: string; href?: string;
  'aria-label'?: string; onClick?: () => unknown; onChange?: (event: { target: { value: string } }) => void };
type Item = React.ReactElement<Props>;
function expand(node: React.ReactNode): React.ReactNode {
  if (Array.isArray(node)) return node.map(expand);
  if (!React.isValidElement(node)) return node;
  const n = node as Item;
  if (n.type === Dialog && !n.props.open) return null;
  // Execute actual presentation consumers; Radix DOM mechanics are outside this Node fixture.
  if (typeof n.type === 'function' && [AssetsView.name, 'AssetDeletionReview', 'AssetDeletionDetails'].includes(n.type.name)) {
    return expand((n.type as (p: Props) => React.ReactNode)(n.props));
  }
  return React.cloneElement(n, { children: expand(n.props.children) });
}
function flat(node: React.ReactNode): Item[] {
  if (Array.isArray(node)) return node.flatMap(flat);
  if (React.isValidElement(node)) { const shared = expandPresentation(node); if (shared) return flat(shared); }
  return React.isValidElement(node) ? [node as Item, ...flat((node as Item).props.children)] : [];
}
const text = (node: React.ReactNode) => words(node).replace(/\s+/g, ' ').trim();
function button(node: React.ReactNode, label: string) {
  const found = flat(node).find(n => n.props.onClick && (text(n.props.children) === label || n.props['aria-label'] === label));
  assert.ok(found, `Missing ${label}`); return found;
}
function card(node: React.ReactNode, filename: string) {
  const found = flat(node).find(n => n.props.className?.includes('zero-workspace-record') && text(n).includes(filename));
  assert.ok(found, `Missing active card ${filename}`); return found;
}
const image = (id: string): PresentedAsset => ({ id, filename: `${id}.png`, createdAt: '2026-10-01T00:00:00Z',
  source: 'image-generation', width: 100, height: 100, prompt: 'synthetic generated image', sha256: 'a'.repeat(64),
  presentation: { state: 'unreferenced', references: [] } });
const first = image('asset_img_first'), second = image('asset_img_second');
const source = { id: first.id, name: 'Guide.pdf', extension: '.pdf', sourceType: 'imported', state: 'active', availability: 'available',
  sizeBytes: 20, importedAt: 1, indexedAt: 1, modifiedAt: 1, chunks: 1, sha256: 'b'.repeat(64), originalPath: 'Guide.pdf', extractedPath: 'Guide.pdf' };
let active: PresentedAsset[], pending: PendingAssetCleanup[], calls: Array<{ path: string; body: Record<string, unknown> }>;
let stale: boolean, cleanupPending: boolean, outcomeId: string | undefined;
let confirmGate: ReturnType<typeof deferred<void>> | null;
let listGate: ReturnType<typeof deferred<Response>> | null;
let prepared = new Map<string, string>();
const originalFetch = globalThis.fetch;
function reset() {
  saved.clear(); notices.length = 0; active = [first, second]; pending = []; calls = []; stale = false; cleanupPending = false; outcomeId = undefined;
  prepared = new Map(); confirmGate = null; listGate = null;
  useZeroOS.setState({ access: 'advanced', projects: [{ id: 'project_first', name: 'Atlas', note: '', state: 'active', updatedAt: 1,
    chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 }], conversations: [], currentId: '' });
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    const ok = (data: unknown) => Response.json({ ok: true, data });
    if (path === '/knowledge') return ok({ sources: [source], chunkCount: 1, activeCount: 1, path: '', supportedExtensions: [], approvedProjectPaths: [] });
    if (path === '/assets') return listGate?.promise ?? ok(active);
    if (path === '/assets/pending-cleanup') return ok(pending);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>; calls.push({ path, body });
    if (path === '/assets/delete/prepare') {
      const id = String(body.id); const token = calls.length.toString(16).padStart(64, 'a'); prepared.set(token, id);
      return ok({ token, expiresAt: 1_900_000_000_000, asset: { id, filename: `${id}.png` }, message: 'Backend reviewed', references: [
        { access: 'advanced', conversationId: 'canonical-chat', conversationTitle: 'Backend reference only', projectId: 'p_inventory',
          messageId: 'canonical-message', occurrence: 2, role: 'assistant' },
      ] });
    }
    if (path === '/assets/delete/confirm') {
      if (confirmGate) await confirmGate.promise;
      if (stale) return Response.json({ ok: false, error: { message: 'Asset or reference inventory changed. Prepare again.' } }, { status: 409 });
      const id = prepared.get(String(body.token)); assert.ok(id, 'server fixture accepts only its opaque token');
      if (!outcomeId) active = active.filter(a => a.id !== id);
      return ok({ id: outcomeId ?? id, cleanupPending });
    }
    throw new Error(`Unexpected request ${path}`);
  };
}
async function fixture(run: (v: ReturnType<typeof harness<React.ReactNode>>, tree: () => React.ReactNode, step: () => Promise<void>) => Promise<void>) {
  reset(); const v = harness(() => expand(FilesView())); let tree: React.ReactNode;
  const step = async () => { tree = v.render(); v.flush(); await settle(); tree = v.render(); };
  try { await step(); await run(v, () => tree, step); } finally { v.restore(); globalThis.fetch = originalFetch; }
}
for (const category of ['Images', 'All']) test(`${category}: active generated Asset retains distinct Details, Download and S15 Delete`, async () => {
  await fixture(async (_v, tree, step) => {
    button(tree(), category).props.onClick!(); await step();
    const row = card(tree(), first.filename); button(row, 'Details');
    assert.ok(flat(row).some(n => n.props.href?.endsWith(`/assets/${first.id}?download=1`)));
    button(row, 'Delete').props.onClick!(); await step();
    assert.deepEqual(calls, [{ path: '/assets/delete/prepare', body: { id: 'asset_img_first' } }]);
    assert.match(text(tree()), /Delete generated Asset/); assert.match(text(tree()), /Backend reference only/);
    assert.match(text(tree()), /p_inventory/); assert.match(text(tree()), /occurrence 3/);
    assert.match(text(tree()), /does not guarantee complete image erasure/);
  });
});
test('All cancellation retains the active downloadable Asset and makes no confirmation request', async () => {
  await fixture(async (_v, tree, step) => {
    button(card(tree(), first.filename), 'Delete').props.onClick!(); await step();
    button(tree(), 'Cancel').props.onClick!(); await step();
    assert.equal(calls.length, 1); assert.ok(flat(card(tree(), first.filename)).some(n => n.props.href?.includes('?download=1')));
    assert.doesNotMatch(text(tree()), /Delete generated Asset/);
  });
});
for (const from of ['All', 'Images']) test(`${from} deletion uses one captured token, updates shared inventory and survives category transitions`, async () => {
  await fixture(async (_v, tree, step) => {
    button(tree(), from).props.onClick!(); await step(); button(card(tree(), first.filename), 'Delete').props.onClick!(); await step();
    const confirm = button(tree(), 'Delete stored file').props.onClick!;
    confirmGate = deferred<void>(); confirm(); confirm(); await step();
    assert.equal(calls.filter(c => c.path.endsWith('/confirm')).length, 1);
    button(tree(), from === 'All' ? 'Images' : 'All').props.onClick!(); await step();
    assert.match(text(tree()), /Confirming…/, 'the same S15 review remains mounted across category changes');
    confirmGate.resolve(); await step();
    for (const category of ['All', 'Images', 'All']) {
      button(tree(), category).props.onClick!(); await step();
      assert.ok(!flat(tree()).some(n => n.props.href?.includes(`/assets/${first.id}?`) || n.props['aria-label'] === `Preview ${first.filename}`));
      card(tree(), second.filename);
    }
    assert.deepEqual(calls[1], { path: '/assets/delete/confirm', body: { token: 'a'.repeat(63) + '1', confirm: true } });
    assert.match(text(tree()), /Guide.pdf|Atlas/); assert.match(notices.join(' '), /historical Asset identity retained/);
  });
});
test('All stale proof refuses success, refreshes authority, and requires a fresh preparation token', async () => {
  await fixture(async (_v, tree, step) => {
    button(card(tree(), first.filename), 'Delete').props.onClick!(); await step(); stale = true;
    button(tree(), 'Delete stored file').props.onClick!(); await step();
    assert.match(text(tree()), /Asset or reference inventory changed/); card(tree(), first.filename);
    assert.ok(!flat(tree()).some(n => text(n.props.children) === 'Delete stored file'));
    assert.equal(notices.length, 0); stale = false;
    button(tree(), 'Prepare again').props.onClick!(); await step(); button(tree(), 'Delete stored file').props.onClick!(); await step();
    const tokens = calls.filter(c => c.path.endsWith('/confirm')).map(c => c.body.token);
    assert.equal(tokens.length, 2); assert.notEqual(tokens[0], tokens[1]);
  });
});
for (const status of ['pending', 'manual-review-required'] as const) test(`All pending settlement stays truthful and ${status} remains actionable in Images`, async () => {
  await fixture(async (_v, tree, step) => {
    button(card(tree(), first.filename), 'Delete').props.onClick!(); await step(); cleanupPending = true;
    pending = [{ id: first.id, committedAt: '2026-10-01T00:00:00Z', status, message: 'Verified cleanup remains outstanding.' }];
    button(tree(), 'Delete stored file').props.onClick!(); await step();
    assert.match(notices.join(' '), /deletion pending/); assert.doesNotMatch(notices.join(' '), /file deleted|completed/);
    assert.ok(!flat(tree()).some(n => n.props.href?.includes(`/assets/${first.id}?`)));
    button(tree(), 'Images').props.onClick!(); await step();
    assert.match(text(tree()), status === 'pending' ? /Cleanup pending/ : /Manual review required/); button(tree(), 'Retry cleanup');
  });
});
test('Non-Asset Project/source records never acquire generated-Asset Delete even with colliding IDs', async () => {
  await fixture(async (_v, tree, step) => {
    for (const name of ['Guide.pdf', 'Atlas']) assert.ok(!flat(card(tree(), name)).some(n => n.props.onClick && text(n.props.children) === 'Delete'));
    for (const category of ['Files', 'Projects']) {
      button(tree(), category).props.onClick!(); await step();
      assert.ok(!flat(tree()).some(n => n.props.onClick && text(n.props.children) === 'Delete'));
    }
    assert.equal(calls.length, 0);
  });
});
for (const layout of ['Grid', 'List']) test(`All ${layout} search/type presentation preserves Delete and captured identity after sorting`, async () => {
  await fixture(async (_v, tree, step) => {
    button(tree(), layout).props.onClick!(); await step();
    const filter = flat(tree()).find(n => n.props['aria-label'] === 'Filter Library type')!; filter.props.onChange!({ target: { value: 'image:.png' } }); await step();
    button(card(tree(), second.filename), 'Delete').props.onClick!(); await step();
    button(tree(), 'Ascending').props.onClick!(); await step(); button(tree(), 'Delete stored file').props.onClick!(); await step();
    assert.deepEqual(calls[0].body, { id: 'asset_img_second' }); card(tree(), first.filename);
    assert.ok(!flat(tree()).some(n => n.props.href?.includes(`/assets/${second.id}?`)));
  });
});
test('Terminal All deletion invalidates an older in-flight shared inventory response', async () => {
  await fixture(async (_v, tree, step) => {
    button(tree(), 'Images').props.onClick!(); await step(); listGate = deferred<Response>();
    button(tree(), 'Refresh Assets').props.onClick!(); await step();
    button(tree(), 'All').props.onClick!(); await step(); button(card(tree(), first.filename), 'Delete').props.onClick!(); await step();
    button(tree(), 'Delete stored file').props.onClick!(); await step();
    listGate.resolve(Response.json({ ok: true, data: [first, second] })); listGate = null; await step();
    assert.ok(!flat(tree()).some(n => n.props.href?.includes(`/assets/${first.id}?`))); card(tree(), second.filename);
  });
});

test('All mismatched confirmation identity is refused and retains active content without success', async () => {
  await fixture(async (_v, tree, step) => {
    button(card(tree(), first.filename), 'Delete').props.onClick!(); await step(); outcomeId = second.id;
    button(tree(), 'Delete stored file').props.onClick!(); await step();
    assert.match(text(tree()), /did not match the reviewed Asset/); button(tree(), 'Prepare again');
    card(tree(), first.filename); card(tree(), second.filename); assert.equal(notices.length, 0);
  });
});
