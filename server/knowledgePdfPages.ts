import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const invoke = promisify(execFile);
const helper = fileURLToPath(new URL('./knowledgePdfPages.jxa', import.meta.url));
export type PdfPage = { page: number; text: string; method: 'text' | 'ocr' | 'partial' | 'unreadable' };

export async function readKnowledgePdf(bytes: Buffer, chars: number, timeLimitMs: number): Promise<PdfPage[]> {
  if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new Error('Knowledge needs a valid PDF.');
  }
  if (process.platform !== 'darwin') {
    throw new Error("PDF reading isn't working. Contact your Admin.");
  }
  const deadline = Date.now() + timeLimitMs;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-knowledge-pdf-'));
  const file = path.join(directory, 'original.pdf');
  const read = async (page: string, remaining: number): Promise<unknown> => {
    const time = deadline - Date.now();
    if (time < 1) throw new Error('PDF reading timed out.');
    const result = await invoke('/usr/bin/osascript', ['-l', 'JavaScript', helper, file, page, String(remaining)], {
      timeout: time, killSignal: 'SIGKILL', maxBuffer: Math.min(48_001_024, remaining * 6 + 1024), encoding: 'utf8',
    });
    return JSON.parse(result.stdout);
  };
  try {
    await fs.writeFile(file, bytes, {flag: 'wx', mode: 0o600});
    const embedded = await read('text', chars);
    if (!Array.isArray(embedded) || embedded.length < 1 || embedded.length > 128 ||
        embedded.some(r => !r || typeof r.text !== 'string' || typeof r.graphics !== 'boolean')) {
      throw new Error('Invalid PDF page evidence.');
    }
    const physicalPages = embedded as {text: string; graphics: boolean}[];
    let remaining = chars - physicalPages.reduce((total, r) => total + r.text.length, 0);
    if (remaining < 0) throw new Error('PDF extraction exceeds its character limit.');
    const pages: PdfPage[] = [];
    for (const [index, {text, graphics}] of physicalPages.entries()) {
      const page = index + 1;
      // Scans often have a digital page number or footer over the image.
      const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
      if (!graphics && words.length >= 3 && words.join('').length >= 12) { pages.push({page, text, method: 'text'}); continue; }
      let ocr = '';
      if (remaining > 0 && Date.now() < deadline) {
        try {
          const observed = await read(String(page), remaining);
          if (typeof observed === 'string' && observed.length <= remaining) ocr = observed.trim();
        } catch { /* The physical page stays visible as unreadable; other pages keep their own evidence. */ }
      }
      if (ocr) {
        const combined = text && !ocr.includes(text) ? text + '\n' + ocr : ocr;
        remaining -= combined.length - text.length;
        if (remaining < 0) throw new Error('PDF extraction exceeds its character limit.');
        pages.push({page, text: combined, method: 'ocr'});
      } else {
        pages.push({page, text, method: text ? 'partial' : 'unreadable'});
      }
    }
    if (!pages.some(page => page.text.trim())) throw new Error('No pages could be read from this PDF.');
    return pages;
  } finally {
    await fs.rm(directory, {recursive: true, force: true});
  }
}
