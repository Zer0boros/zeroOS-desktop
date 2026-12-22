import { documentDataUrl } from '../../../shared/contracts/chatAttachments';
import type { createPdfThumbnailTask } from './pdfThumbnailPdfjs';

const MAX_WIDTH = 128;
const MAX_HEIGHT = 160;
const TIMEOUT_MS = 10_000;
let active = 0;
const waiting = new Set<() => void>();

/** Transient page-one bitmap; existing canonical PDF bytes and extraction are untouched. */
export async function renderPdfAttachmentThumbnail(dataUrl: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const data = documentDataUrl(dataUrl);
  if (!['application/pdf', 'application/octet-stream'].includes(data.mime.toLowerCase())) throw new Error('PDF preview bytes unavailable.');
  const decoded = atob(data.encoded);
  if (!decoded.startsWith('%PDF-')) throw new Error('PDF preview header invalid.');
  const bytes = Uint8Array.from(decoded, character => character.charCodeAt(0));
  let loading: ReturnType<typeof createPdfThumbnailTask> | undefined;
  let render: { cancel(): void } | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let finished = false;
  let queued: (() => void) | undefined;
  let release: (() => void) | undefined;
  let rejectAbort!: (reason: unknown) => void;
  const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
  const onAbort = () => rejectAbort(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  const timeout = setTimeout(() => rejectAbort(new Error('PDF preview timed out.')), TIMEOUT_MS);
  const check = () => { signal.throwIfAborted(); if (finished) throw new Error('PDF preview cancelled.'); };
  try {
    return await Promise.race([aborted, (async () => {
      await new Promise<void>(resolve => {
        queued = () => {
          waiting.delete(queued!);
          if (finished || signal.aborted) return;
          active++;
          release = () => { active--; waiting.values().next().value?.(); };
          resolve();
        };
        if (active < 2) queued(); else waiting.add(queued);
      });
      check();
      const { createPdfThumbnailTask } = await import('./pdfThumbnailPdfjs');
      check(); loading = createPdfThumbnailTask(bytes);
      const pdf = await loading.promise; check();
      const page = await pdf.getPage(1); check();
      const natural = page.getViewport({ scale: 1 });
      if (![natural.width, natural.height].every(n => Number.isFinite(n) && n > 0)) throw new Error('PDF page dimensions invalid.');
      const viewport = page.getViewport({ scale: Math.min(MAX_WIDTH / natural.width, MAX_HEIGHT / natural.height) });
      canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.min(MAX_WIDTH, Math.ceil(viewport.width)));
      canvas.height = Math.max(1, Math.min(MAX_HEIGHT, Math.ceil(viewport.height)));
      const task = page.render({ canvas, viewport, background: 'white' }); render = task;
      await task.promise; check();
      return canvas.toDataURL('image/png');
    })()]);
  } finally {
    finished = true; clearTimeout(timeout); signal.removeEventListener('abort', onAbort);
    if (queued) waiting.delete(queued);
    render?.cancel(); loading?.destroy(); release?.();
    if (canvas) { canvas.width = 0; canvas.height = 0; }
  }
}
