// Fix B3 (Owner t1080u): the zoomed generated image used a bare <img> against the local API,
// which carries no zeroOS session, so it showed a broken image while the thumbnail (loaded
// through ProtectedImage) displayed fine. The lightbox must use the same protected source.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'react';
import { elements, harness, settle } from './phase2dUiHarness';

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, innerWidth: 1440, innerHeight: 900,
  addEventListener: () => {}, removeEventListener: () => {},
} });
const [{ useZeroOS: store }, { ChatPane }, { GeneratedImagePreview }, { ProtectedImage }, studio] = await Promise.all([
  import('../src/lib/zeroos/store'), import('../src/components/zeroos/ChatPane'),
  import('../src/components/zeroos/GeneratedImagePreview'), import('../src/components/zeroos/ProtectedResource'),
  import('../src/lib/zeroos/studioAccess'),
]);
type Props = Record<string, unknown>;
const nodes = (tree: React.ReactNode) => elements(tree) as React.ReactElement<Props>[];
const SOURCE = 'http://127.0.0.1:8787/assets/asset_img_fixture';

function reset(messages: unknown[]) {
  values.clear();
  store.setState({ nav: 'imagine', capability: 'auto', sending: false, currentId: 'img-chat', access: 'user', projects: [], reasoningChats: {}, activeTask: null,
    conversations: [{ id: 'img-chat', title: 'Blue bird', createdAt: 1, updatedAt: 1, messages }] } as never);
}

test('B3 the expanded generated image uses ProtectedImage with the thumbnail source', () => {
  reset([{ id: 'u', role: 'user', content: 'a blue bird', createdAt: 1 },
    { id: 'a', role: 'assistant', content: '', createdAt: 2, imageUrl: SOURCE }]);
  const view = harness(() => ChatPane());
  try {
    const preview = nodes(view.render()).find(e => e.type === GeneratedImagePreview);
    assert.ok(preview, 'the generated image preview renders');
    (preview.props.onOpen as (src: string) => void)(SOURCE);
    const tree = view.render();
    const dialog = nodes(tree).find(e => e.props.role === 'dialog' && e.props['aria-label'] === 'Generated image');
    assert.ok(dialog, 'the lightbox opens');
    const inside = nodes(dialog);
    const image = inside.find(e => e.type === ProtectedImage);
    assert.ok(image, 'the zoomed image loads through ProtectedImage, like the thumbnail');
    assert.equal(image.props.src, SOURCE);
    assert.equal(image.props.alt, 'Generated image');
    assert.equal(inside.filter(e => e.type === 'img').length, 0, 'no bare <img> for a protected local asset');
  } finally { view.restore(); }
});

test('B3 an attachment data URL still opens in the lightbox (ProtectedImage passes it through)', () => {
  reset([{ id: 'm', role: 'assistant', content: '', createdAt: 1, attachments: [{ id: 'pixel', name: 'pixel.png', kind: 'image', dataUrl: 'data:image/png;base64,fixture' }] }]);
  const view = harness(() => ChatPane());
  try {
    const opener = nodes(view.render()).find(e => e.type === 'button' && nodes(e).some(child => child.type === 'img'))!;
    (opener.props.onClick as () => void)();
    const dialog = nodes(view.render()).find(e => e.props.role === 'dialog')!;
    const image = nodes(dialog).find(e => e.type === ProtectedImage)!;
    assert.equal(image.props.src, 'data:image/png;base64,fixture');
    // Outside the protected local API origin ProtectedImage renders the source unchanged.
    const rendered = harness(() => ProtectedImage(image.props as never));
    try { assert.equal((rendered.render() as React.ReactElement<Props>).props.src, 'data:image/png;base64,fixture'); } finally { rendered.restore(); }
  } finally { view.restore(); }
});

// Identity enabled (as on 69121): the protected fetch is refused or succeeds. Synthetic fetch, no I/O.
let assetStatus = 403;
const requested: string[] = [];
function enableIdentity() {
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input); requested.push(url);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/session')) return new Response('{}', { status: 200 });
    if (url.endsWith('/health')) return json(200, { ok: true, service: 'zeroos-supervisor-api' });
    if (url.includes('/identity/context')) return json(200, { data: { status: 'ready', context: { account: 'studio', sessionId: 's1', context: 'user', writer: 'ok', subcontexts: { content: true, admin: false } } } });
    if (url === SOURCE) return assetStatus === 200 ? new Response(new Blob([new Uint8Array([1, 2, 3])]), { status: 200 }) : json(assetStatus, { ok: false });
    return json(404, {});
  }) as typeof fetch;
  (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () => 'blob:lightbox-fixture';
  (URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => {};
}
async function openLightbox() {
  reset([{ id: 'a', role: 'assistant', content: '', createdAt: 2, imageUrl: SOURCE }]);
  const view = harness(() => ChatPane());
  (nodes(view.render()).find(e => e.type === GeneratedImagePreview)!.props.onOpen as (src: string) => void)(SOURCE);
  const dialog = () => nodes(view.render()).find(e => e.props.role === 'dialog')!;
  return { view, dialog };
}

for (const status of [403, 401, 500]) test(`B3 a refused full-size image (${status}) shows a short message, never the raw URL or an empty box`, async () => {
  enableIdentity(); assetStatus = status;
  await studio.revalidateStudioAccess();
  assert.equal(studio.studioAccess.get().enabled, true); assert.equal(studio.studioAccess.get().phase, 'allowed');
  const { view, dialog } = await openLightbox();
  try {
    const image = nodes(dialog()).find(e => e.type === ProtectedImage)!;
    assert.ok(image);
    const inner = harness(() => ProtectedImage(image.props as never));
    try {
      let img = inner.render() as React.ReactElement<Props>;
      assert.equal(img.props.src, undefined, 'no src (and so no raw URL) before the protected fetch resolves');
      requested.length = 0;
      inner.flush(); await settle();
      assert.ok(requested.includes(SOURCE), 'the asset is read through fetch with the session');
      img = inner.render() as React.ReactElement<Props>;
      assert.equal(img.props.src, undefined, 'a refused fetch never falls back to the raw URL');
      // A browser-level <img> error must not swap in the raw URL either (raw-URL-on-error fallback).
      const target = { src: '' };
      (img.props.onError as ((event: unknown) => void) | undefined)?.({ currentTarget: target, target });
      assert.notEqual(target.src, SOURCE, 'onError never assigns the raw URL');
    } finally { inner.restore(); }
    const after = nodes(dialog());
    assert.match(after.map(e => typeof e.props.children === 'string' ? e.props.children : '').join(' '), /Image unavailable/);
    assert.equal(after.filter(e => e.type === ProtectedImage || e.type === 'img').length, 0, 'no empty dark image box');
    assert.ok(!JSON.stringify(after.map(e => e.props.src ?? null)).includes(SOURCE));
  } finally { view.restore(); }
});

test('B3 with identity enabled an allowed full-size image shows the fetched blob, not the raw URL', async () => {
  enableIdentity(); assetStatus = 200;
  await studio.revalidateStudioAccess();
  const { view, dialog } = await openLightbox();
  try {
    const image = nodes(dialog()).find(e => e.type === ProtectedImage)!;
    const inner = harness(() => ProtectedImage(image.props as never));
    try {
      inner.render(); inner.flush(); await settle();
      assert.equal((inner.render() as React.ReactElement<Props>).props.src, 'blob:lightbox-fixture');
    } finally { inner.restore(); }
    assert.equal(nodes(dialog()).filter(e => e.type === ProtectedImage).length, 1, 'no message when the image loads');
  } finally { view.restore(); }
});
