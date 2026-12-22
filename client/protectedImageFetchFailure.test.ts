import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { harness, settle } from './phase2dUiHarness';

// Protected (Identity-enabled) mode: images are fetched with credentials, not loaded by <img>.
mock.module(new URL('../src/lib/zeroos/studioAccess.ts', import.meta.url).href, { namedExports: {
  studioContentIdentity: () => 'synthetic-image-session',
  studioAccess: { get: () => ({ phase: 'allowed', enabled: true, reachable: true, generation: 1, message: '' }), subscribe: () => () => undefined },
} });
const { ProtectedImage } = await import('../src/components/zeroos/ProtectedResource');
const { GeneratedImagePreview } = await import('../src/components/zeroos/GeneratedImagePreview');
const src = 'http://127.0.0.1:8787/assets/asset_img_synthetic';

async function withFetch(result: () => Promise<Response>, run: () => Promise<void>) {
  const previous = globalThis.fetch;
  globalThis.fetch = (async () => result()) as typeof fetch;
  try { await run(); } finally { globalThis.fetch = previous; }
}

for (const [name, failure] of [
  ['a rejected fetch (CORS refusal)', () => Promise.reject(new TypeError('Failed to fetch'))],
  ['a non-OK reply', () => Promise.resolve(new Response('{}', { status: 401 }))],
] as const) {
  test(`ProtectedImage reports ${name} through onError`, async () => {
    let errors = 0;
    const view = harness(() => ProtectedImage({ src, alt: 'Generated image', onError: () => { errors++; } }));
    await withFetch(failure, async () => {
      try { view.render(); view.flush(); await settle(); assert.equal(errors, 1); } finally { view.restore(); }
    });
  });
}

test('ProtectedImage does not report an error when the protected fetch succeeds', async () => {
  let errors = 0;
  const previousCreate = URL.createObjectURL; URL.createObjectURL = () => 'blob:synthetic';
  const view = harness(() => ProtectedImage({ src, alt: '', onError: () => { errors++; } }));
  await withFetch(() => Promise.resolve(new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 })), async () => {
    try { view.render(); view.flush(); await settle(); assert.equal(errors, 0); } finally { view.restore(); URL.createObjectURL = previousCreate; }
  });
});

test('a failed protected fetch turns the generated-image preview into the unavailable notice', async () => {
  const props = { assetId: 'asset_img_synthetic', assetState: 'active' as const, onOpen: () => undefined };
  // Render the preview, then render the ProtectedImage it contains with the same hook harness.
  const preview = harness(() => GeneratedImagePreview(props));
  let image: ReturnType<typeof ProtectedImage> | undefined;
  await withFetch(() => Promise.reject(new TypeError('Failed to fetch')), async () => {
    try {
      const view = preview.render() as unknown as { props: { onError: () => void; failed: boolean } };
      const inner = harness(() => (image = ProtectedImage({ src, onError: view.props.onError })));
      try { inner.render(); inner.flush(); await settle(); } finally { inner.restore(); }
      assert.ok(image);
      const again = preview.render() as unknown as { props: { failed: boolean } };
      assert.equal(again.props.failed, true, 'GeneratedImagePreview marks its source failed');
    } finally { preview.restore(); }
  });
  const { GeneratedImagePreviewView } = await import('../src/components/zeroos/GeneratedImagePreview');
  const notice = GeneratedImagePreviewView({ ...props, failed: true, onError: () => undefined }) as unknown as { props: { children: string } };
  assert.equal(notice.props.children, 'Generated image preview unavailable.');
});
