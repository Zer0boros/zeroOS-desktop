import { getDocument, PDFWorker } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

/** A local dedicated worker: PDF data never requests a document URL or server preview. */
export function createPdfThumbnailTask(bytes: Uint8Array) {
  const port = new Worker(workerUrl, { type: 'module' });
  let worker: PDFWorker | undefined;
  try {
    worker = PDFWorker.create({ port });
    const loading = getDocument({ data: bytes, worker, enableXfa: false,
      useWorkerFetch: false, useSystemFonts: true, maxImageSize: 16_000_000,
      canvasMaxAreaInBytes: 4 * 1024 * 1024, disableAutoFetch: true, disableStream: true });
    let destroyed = false;
    return { promise: loading.promise, destroy() {
      if (destroyed) return;
      destroyed = true;
      void loading.destroy().catch(() => {});
      worker?.destroy(); port.terminate();
    } };
  } catch (error) { worker?.destroy(); port.terminate(); throw error; }
}
