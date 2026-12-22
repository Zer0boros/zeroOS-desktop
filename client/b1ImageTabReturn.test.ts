// Fixpack B-1 (auditor blocker on 62c32e5): a tab hide/return recheck must not turn a shown protected image into
// 'Generated image preview unavailable.' / 'Image unavailable…'. Real studioAccess + fetch fence, synthetic network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'react';
import { harness, settle } from './phase2dUiHarness';
const values = new Map<string, string>();
const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: globalThis });
Object.assign(globalThis, { localStorage: storage, sessionStorage: storage });
const SOURCE = 'http://127.0.0.1:8787/assets/asset_img_b1';
let sessionId='s1',contentAllowed=true;let assetDelay:Promise<void>|null=null;
let network: string[] = []; let contextDelay: Promise<void> | null = null; let assetStatus = 200; let blobs = 0; const revoked: string[] = [];
const json = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });
globalThis.fetch = (async (input: unknown) => {
  const url = String(input); network.push(url);
  if (url.endsWith('/session')) return new Response('{}', { status: 200 });
  if (url.endsWith('/health')) return json(200, { ok: true, service: 'zeroos-supervisor-api' });
  if (url.includes('/identity/context')) { if (contextDelay) await contextDelay; return json(200, { data: { status: 'ready', context: { account: 'studio', sessionId, context: 'admin', writer: 'ok', subcontexts: { content: contentAllowed, admin: true } } } }); }
  if (url === SOURCE) {if(assetDelay)await assetDelay;return assetStatus === 200 ? new Response(new Blob([new Uint8Array([1])]), { status: 200 }) : json(assetStatus, {});}
  return json(404, {});
}) as typeof fetch;
(URL as unknown as { createObjectURL: () => string }).createObjectURL = () => `blob:b1-${++blobs}`;
(URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = (u: string) => { revoked.push(u); };
const sa = await import('../src/lib/zeroos/studioAccess');
const { ProtectedImage, useAccessAllowedAgain } = await import('../src/components/zeroos/ProtectedResource');
const restore = sa.observeStudioFetch(globalThis as unknown as { fetch: typeof fetch });
const assetReads = () => network.filter(u => u === SOURCE).length;
async function tabReturn(view: { render: () => unknown; flush: () => void }, during: () => void) {
  let release!: () => void; contextDelay = new Promise<void>(r => { release = r; });
  network = [];
  sa.pauseStudioContent(); assert.equal(sa.studioAccess.get().phase, 'checking');
  const check = sa.revalidateStudioAccess();
  for (let i = 0; i < 3; i++) { view.render(); view.flush(); await settle(); during(); }
  release(); await check; contextDelay = null; assert.equal(sa.studioAccess.get().phase, 'allowed');
}

test('B-1 a shown image survives a tab hide/return recheck: kept during the check, no request, no error, still shown after allowed', async () => {
  await sa.revalidateStudioAccess(); assert.equal(sa.studioAccess.get().phase, 'allowed');
  let errors = 0;
  const view = harness(() => ProtectedImage({ src: SOURCE, onError: () => { errors++; } }) as React.ReactElement<{ src?: string }>);
  view.render(); view.flush(); await settle();
  const first = view.render().props.src; assert.match(String(first), /^blob:b1-/); assert.equal(errors, 0);
  await tabReturn(view, () => {
    assert.equal(view.render().props.src, first, 'the last good image stays on screen while access is checking');
    assert.equal(assetReads(), 0, 'no asset request while access is checking');
    assert.equal(errors, 0, 'no error while access is checking');
    assert.ok(!revoked.includes(String(first)), 'the shown bitmap is not revoked by the recheck');
  });
  view.render(); view.flush(); await settle();
  const after = view.render().props.src;
  assert.match(String(after), /^blob:b1-/, 'the image is still shown after access is allowed again');
  assert.equal(errors, 0, 'a routine recheck never marks the image failed');
  assert.equal(assetReads(), 1, 'the image is re-read once access is allowed again');
  view.restore();
});

test('B-1 a refusal while access is allowed is still an error (no raw URL, no image)', async () => {
  assert.equal(sa.studioAccess.get().phase, 'allowed');
  let errors = 0; assetStatus = 404;
  const view = harness(() => ProtectedImage({ src: SOURCE, onError: () => { errors++; } }) as React.ReactElement<{ src?: string }>);
  view.render(); view.flush(); await settle();
  assert.equal(view.render().props.src, undefined); assert.equal(errors, 1);
  assetStatus = 200; view.restore();
});

test('B-1 a failure flag is cleared once access is allowed again after a recheck (preview and lightbox recover)', async () => {
  assert.equal(sa.studioAccess.get().phase, 'allowed');
  let failed = true; let calls = 0;
  const view = harness(() => { useAccessAllowedAgain(() => { calls++; failed = false; }); return null; });
  view.render(); view.flush(); await settle();
  assert.equal(calls, 0, 'nothing is cleared on mount');
  await tabReturn(view, () => assert.equal(failed, true, 'still failed while checking'));
  view.render(); view.flush(); await settle();
  assert.equal(failed, false); assert.equal(calls, 1);
  view.render(); view.flush(); await settle(); assert.equal(calls, 1, 'fires once per allowed recheck');
  view.restore();
});

test('B-1 GeneratedImagePreview: a failed preview is shown again once access is allowed after a recheck', async () => {
  const { GeneratedImagePreview } = await import('../src/components/zeroos/GeneratedImagePreview');
  assert.equal(sa.studioAccess.get().phase, 'allowed');
  const view = harness(() => GeneratedImagePreview({ imageUrl: SOURCE, onOpen: () => {} }) as React.ReactElement<{ failed: boolean; onError: () => void }>);
  view.render(); view.flush(); await settle();
  view.render().props.onError(); assert.equal(view.render().props.failed, true, 'a real refusal shows "preview unavailable"');
  await tabReturn(view, () => {});
  view.render(); view.flush(); await settle();
  assert.equal(view.render().props.failed, false, 'cleared once access is allowed again');
  view.restore();
});
test.after(() => restore());

test('B1 identity custody: new session, denial and late completion cannot display the previous bitmap',async()=>{
 sessionId='s1';contentAllowed=true;await sa.revalidateStudioAccess();
 const view=harness(()=>ProtectedImage({src:SOURCE}) as React.ReactElement<{src?:string}>);
 view.render();view.flush();await settle();const first=view.render().props.src;assert.match(String(first),/^blob:/);
 let release!:()=>void;assetDelay=new Promise<void>(resolve=>{release=resolve;});sessionId='s2';await sa.revalidateStudioAccess();
 assert.equal(view.render().props.src,undefined,'same URL under a new session must not retain the previous identity bitmap');view.flush();await settle();
 contentAllowed=false;await sa.revalidateStudioAccess();assert.equal(view.render().props.src,undefined);view.flush();release();assetDelay=null;await settle();assert.equal(view.render().props.src,undefined,'cancelled late body cannot repopulate denied content');
 view.restore();sessionId='s1';contentAllowed=true;await sa.revalidateStudioAccess();
});
