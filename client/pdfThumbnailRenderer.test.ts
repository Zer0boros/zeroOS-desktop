import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { deferred, settle } from './phase2dUiHarness.ts';

const url = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.7 SYNTHETIC').toString('base64');
const png = 'data:image/png;base64,cGFnZTE=';
let width = 612; let height = 792; let fail = false;
let loadWait: Promise<unknown> | undefined; let renderWait: Promise<void> | undefined;
const pages: number[] = []; const inputs: Uint8Array[] = []; const renderSizes: number[][] = [];
let destroyed = 0; let cancelled = 0;
const canvases: Array<{ width: number; height: number; toDataURL: (mime: string) => string }> = [];
Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: (name: string) => {
  assert.equal(name, 'canvas'); const canvas = { width: 0, height: 0, toDataURL(mime: string) { assert.equal(mime, 'image/png'); renderSizes.push([this.width, this.height]); return png; } };
  canvases.push(canvas); return canvas;
} } });
const page = { getViewport: ({ scale }: { scale: number }) => ({ width: width * scale, height: height * scale }),
  render: ({ canvas, viewport, background }: { canvas: { width: number; height: number }; viewport: { width: number; height: number }; background: string }) => {
    assert.equal(background, 'white'); assert.ok(canvas.width <= 128 && canvas.height <= 160); assert.ok(viewport.width <= 128.001 && viewport.height <= 160.001);
    return { promise: renderWait ?? Promise.resolve(), cancel: () => { cancelled++; } };
  } };
const pdf = { getPage: async (number: number) => { pages.push(number); if (fail) throw new Error('Malformed PDF'); return page; } };
mock.module(new URL('../src/lib/zeroos/pdfThumbnailPdfjs.ts', import.meta.url).href, { exports: { createPdfThumbnailTask: (bytes: Uint8Array) => {
  inputs.push(bytes); return { promise: loadWait ?? Promise.resolve(pdf), destroy: () => { destroyed++; } };
} } } as unknown as Parameters<typeof mock.module>[1]);
const { renderPdfAttachmentThumbnail: render } = await import('../src/lib/zeroos/pdfAttachmentThumbnail.ts');
function reset() { width = 612; height = 792; fail = false; loadWait = undefined; renderWait = undefined; pages.length = 0; inputs.length = 0; renderSizes.length = 0; canvases.length = 0; destroyed = 0; cancelled = 0; }

test('page 1 only; bounded portrait canvas and transient PNG; worker/task cleanup', async () => {
  reset(); assert.equal(await render(url, new AbortController().signal), png);
  assert.deepEqual(pages, [1]); assert.match(Buffer.from(inputs[0]).toString(), /^%PDF-/);
  assert.deepEqual(renderSizes, [[124, 160]]); assert.equal(destroyed, 1); assert.equal(cancelled, 1); assert.equal(canvases[0].width, 0); assert.equal(canvases[0].height, 0);
});
test('landscape aspect ratio stays correct without full-resolution rendering', async () => {
  reset(); width = 1200; height = 600; await render(url, new AbortController().signal); assert.deepEqual(renderSizes, [[128, 64]]);
});
for (const invalid of ['https://example.invalid/file.pdf', 'data:application/pdf;base64,@@@@', 'data:application/pdf;base64,aGVsbG8=', 'data:image/png;base64,JVBERi0='])
  test(`refuses nonpreviewable bytes without remote fetch: ${invalid.slice(0, 45)}`, async () => {
    reset(); await assert.rejects(render(invalid, new AbortController().signal)); assert.equal(inputs.length, 0);
  });
test('retains existing one-MiB byte cap before decode or worker creation', async () => {
  reset(); await assert.rejects(render('data:application/pdf;base64,' + Buffer.alloc(1_048_577, 65).toString('base64'), new AbortController().signal), /MiB/); assert.equal(inputs.length, 0);
});
test('already aborted work creates no worker/canvas', async () => {
  reset(); const c = new AbortController(); c.abort(); await assert.rejects(render(url, c.signal)); assert.equal(inputs.length, 0);
});
test('parse failure frees task and leaves no bitmap', async () => {
  reset(); fail = true; await assert.rejects(render(url, new AbortController().signal), /Malformed/); assert.equal(destroyed, 1); assert.equal(canvases.length, 0);
});
test('invalid dimensions are rejected before canvas allocation', async () => {
  reset(); width = Infinity; await assert.rejects(render(url, new AbortController().signal), /dimensions/); assert.equal(canvases.length, 0); assert.equal(destroyed, 1);
});
test('abort during load destroys worker and late completion cannot render', async () => {
  reset(); const pending = deferred<typeof pdf>(); loadWait = pending.promise; const c = new AbortController(); const run = render(url, c.signal); const refused = assert.rejects(run);
  await settle(); assert.equal(inputs.length, 1); c.abort(); await refused; assert.equal(destroyed, 1);
  pending.resolve(pdf); await settle(); assert.equal(canvases.length, 0); assert.deepEqual(pages, []);
});
test('abort during render cancels task and never exports stale image', async () => {
  reset(); const pending = deferred<void>(); renderWait = pending.promise; const c = new AbortController(); const run = render(url, c.signal); const refused = assert.rejects(run);
  await settle(); c.abort(); await refused; assert.equal(cancelled, 1); assert.equal(destroyed, 1); assert.equal(canvases[0].width, 0);
  pending.resolve(); await settle(); assert.equal(renderSizes.length, 0);
});
test('ten-second deadline cancels hung preview and releases resources', async () => {
  reset(); mock.timers.enable({ apis: ['setTimeout'] });
  try {
    loadWait = deferred<typeof pdf>().promise; const refused = assert.rejects(render(url, new AbortController().signal), /timed out/);
    await settle(); mock.timers.tick(10_000); await refused; assert.equal(destroyed, 1);
  } finally { mock.timers.reset(); }
});
test('at most two active renderers; cancelled queued work never creates worker', async () => {
  reset(); const pending = deferred<typeof pdf>(); loadWait = pending.promise;
  const one = render(url, new AbortController().signal); const two = render(url, new AbortController().signal); const c = new AbortController();
  const three = render(url, c.signal); const refused = assert.rejects(three); await settle(); assert.equal(inputs.length, 2);
  c.abort(); await refused; pending.resolve(pdf); assert.deepEqual(await Promise.all([one, two]), [png, png]); assert.equal(inputs.length, 2); assert.equal(destroyed, 2);
});
