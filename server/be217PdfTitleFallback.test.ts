import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { parseStyledDocument, renderStyledDocument, StyledDocumentError } from './styledDocuments.js';
import { createGeneratedDocument } from './generatedChatDocument.js';
import { extractDocument } from './documentExtraction.js';
import { spawnSync } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument as PdfDoc, PDFName, PDFRawStream, PDFRef } from 'pdf-lib';

const chat = { bytes: 10 * 1024 * 1024, chars: 120_000, timeoutMs: 10_000, chat: true };

test('PDF preserves CJK (JP/SC/TC/KR), emoji, ffi ligature, Roman IV, and math bold in title, subtitle, and body with no ? substitution', async () => {
  const title = 'Cedar \uFB03le \u2163 \u{1D400}\u{1D401} \u{1F680} 日本語';
  const subtitle = '简体中文 繁體中文 한국어 \u{1F4CA} \uFB03 \u2163';
  const body = 'Body keeps \uFB03, \u2163, \u{1D400}\u{1D401}, \u{1F680}, 日本語, 简体中文, 繁體中文, and 한국어 intact.';
  const bytes = await renderStyledDocument('pdf', {
    title,
    subtitle,
    blocks: [
      { kind: 'heading', text: '見出し \u2163 \u{1F680}' },
      { kind: 'paragraph', text: body },
      { kind: 'table', headers: ['Script', 'Sample'], rows: [['CJK+Emoji', '日本語 简体中文 繁體中文 한국어 \u{1F4CA}']] },
    ],
  });
  const loaded = await PDFDocument.load(bytes);
  assert.equal(loaded.getTitle(), title, 'PDF metadata keeps original title');
  const text = await extractDocument(Buffer.from(bytes), '.pdf', chat);
  assert.doesNotMatch(text, /\?/, 'must never substitute ? for supported scripts/emoji: ' + JSON.stringify(text));
  for (const needle of ['Cedar', '\uFB03le', '\u2163', '\u{1D400}\u{1D401}', '\u{1F680}', '日本語', '简体中文', '繁體中文', '한국어', '\u{1F4CA}', '見出し']) {
    assert.ok(text.includes(needle), `PDF readback missing ${JSON.stringify(needle)} in: ${JSON.stringify(text.slice(0, 600))}`);
  }
});

test('createGeneratedDocument PDF preserves CJK, emoji, ligature, Roman IV, and math bold in title, subtitle, and body', async () => {
  const title = 'Quarterly \u2163 \u{1D411}\u{1D41E}\u{1D429}\u{1D428}\u{1D42B}\u{1D42D} \u{1F4CA} 日本語';
  const model = JSON.stringify({
    title,
    subtitle: '概要 \uFB03 \u{1F680}',
    blocks: [{ kind: 'paragraph', text: '要約: 简体中文 繁體中文 한국어 \u2163 \u{1D400}.' }],
  });
  const file = await createGeneratedDocument('pdf', model);
  assert.equal(file.name, 'quarterly-iv-report.pdf');
  const bytes = Buffer.from(file.data, 'base64');
  const loaded = await PDFDocument.load(bytes);
  assert.equal(loaded.getTitle(), title, 'PDF metadata keeps original title');
  const text = await extractDocument(bytes, '.pdf', chat);
  assert.doesNotMatch(text, /\?/, 'must not contain ? substitution: ' + JSON.stringify(text));
  for (const needle of ['\u2163', '\u{1F4CA}', '日本語', '概要', '\uFB03', '\u{1F680}', '简体中文', '繁體中文', '한국어']) {
    assert.ok(text.includes(needle), `Generated PDF readback missing ${JSON.stringify(needle)} in: ${JSON.stringify(text.slice(0, 600))}`);
  }
});

test('PDF generation never crashes on out-of-scope shaped scripts (Arabic, Hebrew, Indic, Thai) in title, subtitle, or body', async () => {
  const title = 'Notes مرحبا שלום नमस्ते สวัสดี';
  const bytes = await renderStyledDocument('pdf', {
    title,
    subtitle: 'مرحبا שלום',
    blocks: [{ kind: 'paragraph', text: 'Out-of-scope scripts: مرحبا שלום नमस्ते สวัสดี (safe).' }],
  });
  const loaded = await PDFDocument.load(bytes);
  assert.equal(loaded.getTitle(), title, 'PDF metadata still preserves original title');
  const text = await extractDocument(Buffer.from(bytes), '.pdf', chat);
  assert.match(text, /Notes/, text.slice(0, 300));
  assert.match(text, /Out-of-scope scripts:/, text.slice(0, 300));
});

const PDF_EXPORT_UNAVAILABLE = "PDF export isn't working. Contact your Admin.";
const LOCAL_PATH = /\/Users\/|\/private\/|\/tmp\/|\/var\/|file:\/\/|[A-Za-z]:\\/;

/**
 * Runs one PDF render in a fresh child process whose node:fs/promises reads of the
 * bundled document fonts are altered by `fault` (never touching the repository files).
 * fault: 'none' | 'missing-jp' | 'corrupt-jp' | 'tamper-jp' | 'missing-folder' | 'missing-sums' | 'missing-liberation'.
 */
function renderInFaultedChild(fault: string, document: unknown) {
  const script = `
    import { mock } from 'node:test';
    import * as realFs from 'node:fs/promises';
    const fault = process.env.BE217_FONT_FAULT;
    const target = p => String(p instanceof URL ? p.pathname : p);
    const enoent = p => { const e = new Error('ENOENT: no such file or directory, open ' + p); e.code = 'ENOENT'; return e; };
    mock.module('node:fs/promises', { exports: { ...realFs, readFile: async (p, ...rest) => {
      const s = target(p);
      const inFonts = s.includes('/document-fonts/');
      if (inFonts && fault === 'missing-folder') throw enoent(s);
      if (inFonts && fault === 'missing-sums' && s.endsWith('/SHA256SUMS')) throw enoent(s);
      if (fault === 'missing-liberation' && s.endsWith('/document-fonts/LiberationSans-Regular.ttf')) throw enoent(s);
      if (fault === 'missing-jp' && s.endsWith('/document-fonts/NotoSansJP-Regular.ttf')) throw enoent(s);
      const bytes = await realFs.readFile(p, ...rest);
      if (fault === 'corrupt-jp' && s.endsWith('/document-fonts/NotoSansJP-Regular.ttf')) return Buffer.from('not a font');
      if (fault === 'tamper-jp' && s.endsWith('/document-fonts/NotoSansJP-Regular.ttf')) { const copy = Buffer.from(bytes); copy[copy.length - 1] ^= 0xff; return copy; }
      return bytes;
    } } });
    const logs = [];
    for (const level of ['error', 'warn', 'log']) console[level] = (...args) => { logs.push(level + ': ' + args.map(String).join(' ')); };
    const { renderStyledDocument } = await import(${JSON.stringify(new URL('./styledDocuments.ts', import.meta.url).href)});
    const { extractDocument } = await import(${JSON.stringify(new URL('./documentExtraction.ts', import.meta.url).href)});
    let result;
    try {
      const bytes = await renderStyledDocument('pdf', JSON.parse(process.env.BE217_DOCUMENT));
      let text = '';
      try { text = await extractDocument(Buffer.from(bytes), '.pdf', { bytes: 10 * 1024 * 1024, chars: 120_000, timeoutMs: 10_000, chat: true }); } catch (e) { text = 'EXTRACT_FAILED ' + e.message; }
      result = { ok: true, text, base64: Buffer.from(bytes).toString('base64') };
    } catch (e) {
      result = { ok: false, name: e?.constructor?.name, message: String(e?.message ?? e), styled: e?.constructor?.name === 'StyledDocumentError' };
    }
    process.stdout.write('BE217_RESULT ' + JSON.stringify({ ...result, logs }) + '\\n');
  `;
  const run = spawnSync(process.execPath, ['--import', './scripts/offline-build-preload.mjs', '--experimental-test-module-mocks', '--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, BE217_FONT_FAULT: fault, BE217_DOCUMENT: JSON.stringify(document) },
    encoding: 'utf8', timeout: 120_000,
  });
  const line = run.stdout.split('\n').find(l => l.startsWith('BE217_RESULT '));
  assert.ok(line, `child produced no result (status ${run.status}): ${run.stdout}\n${run.stderr}`);
  return { ...JSON.parse(line.slice('BE217_RESULT '.length)), stderr: run.stderr };
}

function assertControlledFontFailure(result: { ok: boolean; name?: string; message?: string; styled?: boolean; logs: string[]; stderr: string }, label: string) {
  assert.equal(result.ok, false, `${label}: generation must fail, not drop text: ${JSON.stringify(result)}`);
  assert.equal(result.styled, true, `${label}: expected StyledDocumentError, got ${result.name}: ${result.message}`);
  assert.equal(result.message, PDF_EXPORT_UNAVAILABLE, `${label}: exact controlled message`);
  const errors = result.logs.filter(l => l.startsWith('error: '));
  assert.ok(errors.some(l => /PDF_FONT_(LOAD|INTEGRITY)_FAILED/.test(l)), `${label}: server log names an internal font error code: ${JSON.stringify(result.logs)}`);
  assert.ok(errors.some(l => /reinstall|restore/i.test(l)), `${label}: server log names an action: ${JSON.stringify(result.logs)}`);
  for (const text of [result.message ?? '', ...result.logs]) assert.doesNotMatch(text, LOCAL_PATH, `${label}: no local filesystem path in error or server log`);
}

const romanIvDoc = { title: 'Quarterly \u2163 report', blocks: [{ kind: 'paragraph', text: 'Roman \u2163 and \u65e5\u672c\u8a9e body.' }] };

test('missing bundled NotoSansJP fallback fails with the controlled PDF export error instead of dropping text', () => {
  assertControlledFontFailure(renderInFaultedChild('missing-jp', romanIvDoc), 'missing JP');
});

test('unparseable or checksum-mismatched bundled fallback fails with the controlled PDF export error', () => {
  assertControlledFontFailure(renderInFaultedChild('corrupt-jp', romanIvDoc), 'corrupt JP');
  assertControlledFontFailure(renderInFaultedChild('tamper-jp', romanIvDoc), 'tampered JP');
});

test('missing server/document-fonts folder fails accented (primary-font) PDF export with the controlled error and no local path', () => {
  assertControlledFontFailure(renderInFaultedChild('missing-folder', { title: 'R\u00e9sum\u00e9 caf\u00e9', blocks: [{ kind: 'paragraph', text: 'Accented \u00e9\u00e8\u00fc \u2192 text.' }] }), 'missing folder');
  assertControlledFontFailure(renderInFaultedChild('missing-liberation', { title: 'R\u00e9sum\u00e9 caf\u00e9', blocks: [{ kind: 'paragraph', text: 'Accented \u2192 text.' }] }), 'missing Liberation');
  assertControlledFontFailure(renderInFaultedChild('missing-sums', { title: 'R\u00e9sum\u00e9 caf\u00e9', blocks: [{ kind: 'paragraph', text: 'Accented \u2192 text.' }] }), 'missing SHA256SUMS');
});

test('Latin-only and accented PDFs still render when only a fallback font is missing (lazy fallback loading)', () => {
  const latin = renderInFaultedChild('missing-jp', { title: 'Plain ASCII title', blocks: [{ kind: 'paragraph', text: 'Plain body.' }] });
  assert.equal(latin.ok, true, JSON.stringify(latin));
  const accented = renderInFaultedChild('missing-jp', { title: 'R\u00e9sum\u00e9', blocks: [{ kind: 'paragraph', text: 'Caf\u00e9 \u2192 menu.' }] });
  assert.equal(accented.ok, true, JSON.stringify(accented));
  assert.match(accented.text, /Caf\u00e9/);
});

async function embeddedFontPrograms(bytes: Buffer) {
  const pdf = await PdfDoc.load(bytes);
  const programs: Array<{ base: string; bytes: Buffer; toUnicode: string }> = [];
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    if (obj.get(PDFName.of('Subtype'))?.toString() !== '/Type0') continue;
    const descendants = pdf.context.lookup(obj.get(PDFName.of('DescendantFonts')));
    if (!(descendants instanceof PDFArray)) continue;
    const cid = pdf.context.lookup(descendants.get(0));
    if (!(cid instanceof PDFDict)) continue;
    const descriptor = pdf.context.lookup(cid.get(PDFName.of('FontDescriptor')));
    if (!(descriptor instanceof PDFDict)) continue;
    const file = pdf.context.lookup(descriptor.get(PDFName.of('FontFile2')));
    const toUni = pdf.context.lookup(obj.get(PDFName.of('ToUnicode')));
    if (!(file instanceof PDFRawStream)) continue;
    programs.push({
      base: String(obj.get(PDFName.of('BaseFont'))),
      bytes: Buffer.from(decodePDFRawStream(file).decode()),
      toUnicode: toUni instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(toUni).decode()).toString('latin1') : '',
    });
  }
  return programs;
}

function ttfTables(b: Buffer) {
  const tables = new Map<string, { offset: number; length: number }>();
  for (let i = 0; i < b.readUInt16BE(4); i++) { const o = 12 + i * 16; tables.set(b.toString('ascii', o, o + 4), { offset: b.readUInt32BE(o + 8), length: b.readUInt32BE(o + 12) }); }
  return tables;
}
function glyphOutline(b: Buffer, gid: number) {
  const t = ttfTables(b);
  const head = t.get('head')!, loca = t.get('loca')!, glyf = t.get('glyf')!;
  const long = b.readInt16BE(head.offset + 50) === 1;
  const loc = (i: number) => long ? b.readUInt32BE(loca.offset + i * 4) : b.readUInt16BE(loca.offset + i * 2) * 2;
  return b.subarray(glyf.offset + loc(gid), glyf.offset + loc(gid + 1));
}
function glyphAdvance(b: Buffer, gid: number) {
  const t = ttfTables(b);
  const count = b.readUInt16BE(t.get('hhea')!.offset + 34);
  return b.readUInt16BE(t.get('hmtx')!.offset + Math.min(gid, count - 1) * 4);
}

test('private-use and unassigned code points render the visible .notdef box mapped to U+FFFD, never ? and never dropped', async () => {
  const result = renderInFaultedChild('none', { title: 'Private \uE000 end', blocks: [{ kind: 'paragraph', text: 'Unassigned \u0378 end and private \uE000 again.' }] });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.doesNotMatch(result.text, /\?/, 'never emit ?: ' + JSON.stringify(result.text));
  assert.equal((result.text.match(/\uFFFD/g) || []).length, 3, 'each undrawable code point reads back as U+FFFD: ' + JSON.stringify(result.text));
  assert.match(result.text, /Private \uFFFD end/);
  assert.match(result.text, /Unassigned \uFFFD end and private \uFFFD again\./);
  const warns = result.logs.filter((l: string) => l.startsWith('warn: ') && /PDF_GLYPH_NOTDEF/.test(l));
  assert.equal(warns.length, 1, 'one warning with internal code and count: ' + JSON.stringify(result.logs));
  assert.match(warns[0], /\b3\b/, 'warning logs the undrawable count');
  for (const l of result.logs) assert.doesNotMatch(l, LOCAL_PATH);
  assert.doesNotMatch(warns[0], /Private|Unassigned/, 'warning does not log raw user text');

  const programs = await embeddedFontPrograms(Buffer.from(result.base64, 'base64'));
  const liberation = await readFile(new URL('./document-fonts/LiberationSans-Regular.ttf', import.meta.url));
  const notdef = glyphOutline(liberation, 0);
  assert.ok(notdef.length > 0, 'Liberation .notdef has an outline');
  let proven = false;
  for (const program of programs) {
    // Find the subset glyph whose ToUnicode maps to U+FFFD.
    for (const m of program.toUnicode.matchAll(/<([0-9A-Fa-f]{4})>\s*<FFFD>/g)) {
      const gid = Number.parseInt(m[1], 16);
      if (glyphOutline(program.bytes, gid).equals(notdef) && glyphAdvance(program.bytes, gid) === glyphAdvance(liberation, 0)) proven = true;
    }
  }
  assert.ok(proven, 'the U+FFFD text code draws glyph 0 (.notdef) of the bundled primary font with its hmtx advance');
});

test('out-of-scope shaped scripts keep surrounding Latin text and show visible U+FFFD markers', async () => {
  const bytes = await renderStyledDocument('pdf', {
    title: 'Notes \u0645\u0631\u062d\u0628\u0627 end',
    blocks: [{ kind: 'paragraph', text: 'Latin before \u05e9\u05dc\u05d5\u05dd Latin after.' }],
  });
  const text = await extractDocument(Buffer.from(bytes), '.pdf', chat);
  assert.doesNotMatch(text, /\?/);
  assert.match(text, /Notes \uFFFD+ end/, text);
  assert.match(text, /Latin before \uFFFD+ Latin after\./, text);
});

test('bundled document font set and size are pinned', async () => {
  const dir = new URL('./document-fonts/', import.meta.url);
  const names = (await readdir(dir)).sort();
  assert.deepEqual(names.filter(n => n.endsWith('.ttf')), [
    'LiberationSans-Bold.ttf', 'LiberationSans-Regular.ttf', 'NotoEmoji-Regular.ttf', 'NotoSans-Regular.ttf',
    'NotoSansJP-Regular.ttf', 'NotoSansKR-Regular.ttf', 'NotoSansMath-Regular.ttf', 'NotoSansSC-Regular.ttf', 'NotoSansTC-Regular.ttf',
  ]);
  assert.ok(names.includes('SHA256SUMS'), 'server/document-fonts/SHA256SUMS ships with the fonts');
  let noto = 0;
  for (const n of names.filter(n => n.startsWith('Noto') && n.endsWith('.ttf'))) noto += (await stat(new URL(n, dir))).size;
  assert.equal(noto, 32_115_076, 'the 7 bundled Noto fallback TTFs total 32,115,076 bytes');
  const sums = await readFile(new URL('SHA256SUMS', dir), 'utf8');
  for (const n of names.filter(n => n.endsWith('.ttf'))) assert.match(sums, new RegExp('^[0-9a-f]{64}  ' + n.replace(/\./g, '\\.') + '$', 'm'), `SHA256SUMS covers ${n}`);
});

for (const count of [8188, 8189, 9600, 12000]) test('large BMP subset preserves text and glyphs at ' + count, async () => {
  const source = await readFile(new URL('./document-fonts/NotoSansJP-Regular.ttf', import.meta.url));
  const cmap = ttfTables(source).get('cmap')!.offset;
  const glyphs = new Map<number, number>();
  for (let r = 0; r < source.readUInt16BE(cmap + 2); r++) {
    const table = cmap + source.readUInt32BE(cmap + 8 + r * 8);
    if (source.readUInt16BE(table) !== 12) continue;
    for (let i = 0; i < source.readUInt32BE(table + 12); i++) {
      const group = table + 16 + i * 12;
      const start = source.readUInt32BE(group), end = source.readUInt32BE(group + 4);
      for (let cp = Math.max(0x4e00, start); cp <= Math.min(0x9fff, end); cp++) {
        glyphs.set(cp, source.readUInt32BE(group + 8) + cp - start);
      }
    }
    break;
  }
  const body = String.fromCodePoint(...Array.from(glyphs.keys()).slice(0, count));
  assert.equal(body.length, count);
  const blocks = body.match(/.{1,1500}/gu)!.map(text => ({ kind: 'paragraph', text }));
  const input = { title: 'Probe', blocks };
  // The larger sample exceeds the product's byte limit. Verify that refusal
  // and inspect the underlying renderer separately without changing the cap.
  if (count === 12000) {
    await assert.rejects(renderStyledDocument('pdf', input), error =>
      error instanceof StyledDocumentError && error.message === 'The rendered document exceeds its size limit.');
  }
  const bytes = count === 12000
    ? Buffer.from(await (await import('./styledDocumentPdf.js')).renderDocumentPdf(parseStyledDocument(input)))
    : await renderStyledDocument('pdf', input);
  const readback = await extractDocument(bytes, '.pdf', chat);
  assert.equal(readback.replace(/[^\u4e00-\u9fff]/gu, ''), body);
  const program = (await embeddedFontPrograms(bytes)).find(p => p.base.includes('NotoSansJP'));
  assert.ok(program);
  const codes = new Map<number, number>();
  for (const match of program.toUnicode.matchAll(/<([0-9a-f]{4})>\s*<([0-9a-f]{4})>/gi)) {
    codes.set(parseInt(match[2], 16), parseInt(match[1], 16));
  }
  if (count > 8188) {
    const map = ttfTables(program.bytes).get('cmap')!.offset;
    const table = map + program.bytes.readUInt32BE(map + 8);
    assert.equal(program.bytes.readUInt16BE(table), 12);
    assert.equal(program.bytes.readUInt32BE(table + 12), count);
    for (let i = 0; i < count; i++) {
      const offset = table + 16 + i * 12;
      assert.equal(program.bytes.readUInt32BE(offset), body.charCodeAt(i));
      assert.equal(program.bytes.readUInt32BE(offset + 4), body.charCodeAt(i));
      assert.equal(program.bytes.readUInt32BE(offset + 8), codes.get(body.charCodeAt(i)));
    }
  }
  for (const index of new Set([0, 8187, Math.min(8188, count - 1), count - 1])) {
    const cp = body.charCodeAt(index), gid = codes.get(cp);
    assert.ok(gid);
    const outline = glyphOutline(source, glyphs.get(cp)!);
    assert.ok(outline.length);
    assert.ok(glyphOutline(program.bytes, gid).subarray(0, outline.length).equals(outline));
  }
});

test('deferred PDF save failure hides local paths and document text', async t => {
  const log = t.mock.method(console, 'error', () => {});
  t.mock.method(PDFDocument.prototype, 'save', async () => { throw new Error('/private/tmp/font.ttf private-content'); });
  await assert.rejects(renderStyledDocument('pdf', romanIvDoc),
    error => error instanceof StyledDocumentError && error.message === PDF_EXPORT_UNAVAILABLE);
  assert.equal(log.mock.calls.length, 1);
  const message = log.mock.calls[0].arguments.join(' ');
  assert.match(message, /PDF_SAVE_FAILED/);
  assert.doesNotMatch(message, LOCAL_PATH);
  assert.doesNotMatch(message, /private-content/);
});
