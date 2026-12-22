// Row 76 (Word to PDF chart fidelity), 217 source-side evidence. Synthetic QA data only.
// A Word file with a table, a bar chart and a pie chart is produced by the real generator, then a plain
// "Turn that into a PDF" is decided and rendered through the same chart functions Chat uses
// (conversionSourceCharts -> conversationDocumentCharts -> createGeneratedDocument). The model reply is fixed
// and omits the pie style on purpose. The rendered PDF bytes are then read back two ways: pdfjs-dist text
// positions and an independent parse of the page content stream (rectangles, colours, image placement).
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { PDFDocument, PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as gcd from './generatedChatDocument.js';
import { documentGraphicColors } from './documentGraphics.js';

type Rows = [string, number][];
const table = (rows: Rows) => ({ kind: 'table', headers: ['Plot', 'Yield (kg)'], rows: rows.map(([l, n]) => [l, String(n)]) });
const chart = (title: string, rows: Rows, style?: 'pie') => ({ kind: 'chart', title, ...(style ? { style } : {}), values: rows.map(([label, value]) => ({ label, value })) });
const model = (title: string, ...blocks: unknown[]) => JSON.stringify({ title, blocks });
const BARS: Rows = [['Basil Row', 412], ['Thyme Row', 137.5], ['Sage Row', -26]];
const PIE: Rows = [['Quokka Shelf', 73], ['Narwhal Annex', 18], ['Ibis Loft', 9]];
const BAR_TITLE = 'Greenhouse Yield (kg)', PIE_TITLE = 'Shelf Share (%)';
const margin = 54, pageWidth = 595.28, contentWidth = pageWidth - 2 * margin;
const near = (a: number, b: number, tol: number, why: string) => assert.ok(Math.abs(a - b) <= tol, why + ': ' + a + ' vs ' + b);

type Item = { str: string; x: number; y: number; w: number };
type Rect = { x: number; y: number; w: number; h: number; rgb: string };
async function rendered() {
  const word = await gcd.createGeneratedDocument('docx', model('Greenhouse Ledger', table(BARS), chart(BAR_TITLE, BARS), chart(PIE_TITLE, PIE, 'pie')));
  const turns = [{ role: 'user', content: 'Create a Word document called Greenhouse Ledger with a table, a bar chart and a pie chart.' },
    { role: 'assistant', content: 'Created ' + word.name + '.', generatedDocument: word }, { role: 'user', content: 'Turn that into a PDF, please.' }];
  const plain = turns.map(({ role, content }) => ({ role, content }));
  const source = await gcd.conversionSourceCharts(plain as never, turns as never);
  const charts = gcd.conversationDocumentCharts(plain as never, source);
  const reply = model('Greenhouse Ledger', table(BARS), chart(BAR_TITLE, BARS), chart(PIE_TITLE, PIE));
  const file = await gcd.createGeneratedDocument('pdf', reply, undefined, undefined, { requestText: plain[2].content, charts, sourceCharts: source });
  const bytes = Buffer.from(file.data, 'base64');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs', import.meta.url).href;
  const pd = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  assert.equal(pd.numPages, 1, 'synthetic document fits one page');
  const items: Item[] = ((await (await pd.getPage(1)).getTextContent()).items as Array<{ str: string; transform: number[]; width: number }>)
    .filter(i => i.str.trim()).map(i => ({ str: i.str, x: i.transform[4], y: i.transform[5], w: i.width }));
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPages()[0];
  const contents = page.node.Contents()!;
  const streams = contents instanceof PDFArray ? contents.asArray().map(r => doc.context.lookup(r)) : [contents];
  const ops = streams.map(s => Buffer.from(decodePDFRawStream(s as PDFRawStream).decode()).toString('latin1')).join('\n');
  const rects: Rect[] = []; const images: Array<{ name: string; x: number; y: number; w: number; h: number }> = [];
  for (const block of ops.split(/\nQ\n?/)) {
    const fill = /([\d.]+) ([\d.]+) ([\d.]+) rg\n0 w/.exec(block), at = /1 0 0 1 (-?[\d.]+) (-?[\d.]+) cm/.exec(block);
    const path = /0 0 m\n0 (-?[\d.]+) l\n(-?[\d.]+) -?[\d.]+ l/.exec(block);
    if (fill && at && path && /\nf\s*$/.test(block)) rects.push({ x: +at[1], y: +at[2], h: +path[1], w: +path[2],
      rgb: [fill[1], fill[2], fill[3]].map(v => Math.round(+v * 255).toString(16).padStart(2, '0')).join('') });
    const img = /1 0 0 1 (-?[\d.]+) (-?[\d.]+) cm\n(?:1 0 0 1 0 0 cm\n)*([\d.]+) 0 0 ([\d.]+) 0 0 cm\n[\s\S]*?\/(\S+) Do/.exec(block);
    if (img) images.push({ name: img[5], x: +img[1], y: +img[2], w: +img[3], h: +img[4] });
  }
  const xobjects = (page.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict));
  return { source, charts, items, rects, images, doc, xobjects, ops };
}

function only(items: Item[], str: string, count: number) {
  const found = items.filter(i => i.str === str);
  assert.equal(found.length, count, 'exact text "' + str + '" appears ' + count + 'x; saw ' + JSON.stringify(items.map(i => i.str)));
  return found;
}

function piePixels(doc: PDFDocument, stream: PDFRawStream) {
  const dict = stream.dict, w = (dict.lookup(PDFName.of('Width'), PDFNumber)).asNumber(), h = (dict.lookup(PDFName.of('Height'), PDFNumber)).asNumber();
  const parms = dict.lookup(PDFName.of('DecodeParms')) as PDFDict | undefined;
  const colors = parms?.lookup(PDFName.of('Colors')) ? (parms.lookup(PDFName.of('Colors'), PDFNumber)).asNumber() : 3;
  let raw = inflateSync(Buffer.from(stream.getContents()));
  const predictor = parms?.lookup(PDFName.of('Predictor')) ? (parms.lookup(PDFName.of('Predictor'), PDFNumber)).asNumber() : 1;
  const bpp = colors, stride = w * bpp;
  if (predictor >= 10) {
    const out = Buffer.alloc(h * stride);
    for (let r = 0; r < h; r++) {
      const type = raw[r * (stride + 1)], line = raw.subarray(r * (stride + 1) + 1, (r + 1) * (stride + 1));
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? out[r * stride + i - bpp] : 0, b = r ? out[(r - 1) * stride + i] : 0, c = r && i >= bpp ? out[(r - 1) * stride + i - bpp] : 0;
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        const pred = type === 0 ? 0 : type === 1 ? a : type === 2 ? b : type === 3 ? (a + b) >> 1 : (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
        out[r * stride + i] = (line[i] + pred) & 255;
      }
    }
    raw = out;
  }
  assert.equal(colors, 3, 'pie image is RGB');
  const counts = new Map<string, number>();
  for (let i = 0; i + 2 < raw.length; i += 3) { const k = [raw[i], raw[i + 1], raw[i + 2]].map(v => v.toString(16).padStart(2, '0')).join(''); counts.set(k, (counts.get(k) ?? 0) + 1); }
  return counts;
}

test('row 76: stored Word series are read back exactly before conversion', async () => {
  const r = await rendered();
  assert.deepEqual(r.charts, { minimum: 2, pie: 1, bar: 1 });
  assert.deepEqual(r.source, [
    { title: BAR_TITLE, style: 'bar', values: BARS.map(([label, value]) => ({ label, value })) },
    { title: PIE_TITLE, style: 'pie', values: PIE.map(([label, value]) => ({ label, value })) }]);
});

test('row 76: rendered PDF table keeps every label beside its exact value', async () => {
  const { items } = await rendered();
  only(items, 'Greenhouse Ledger', 1); only(items, 'Plot', 1); only(items, 'Yield (kg)', 1);
  let previous = Infinity;
  for (const [label, value] of BARS) {
    const [l] = only(items, label, 2).sort((a, b) => b.y - a.y), [v] = only(items, String(value), 2).sort((a, b) => b.y - a.y);
    near(l.y, v.y, 0.5, label + ' table row shares its value baseline'); near(l.x, margin + 7, 0.5, label + ' first column');
    near(v.x, margin + contentWidth / 2 + 7, 0.5, String(value) + ' second column'); assert.ok(l.y < previous, 'table order'); previous = l.y;
  }
});

test('row 76: rendered PDF bar chart keeps title, labels, exact values, order and bar lengths', async () => {
  const { items, rects } = await rendered();
  const [title] = only(items, BAR_TITLE, 1);
  const min = Math.min(0, ...BARS.map(b => b[1])), max = Math.max(0, ...BARS.map(b => b[1])), span = max - min, zero = -min / span;
  let previous = title.y;
  for (const [label, value] of BARS) {
    const l = only(items, label, 2).sort((a, b) => a.y - b.y)[0], v = only(items, String(value), 2).sort((a, b) => a.y - b.y)[0];
    assert.ok(l.y < previous, label + ' follows the title and the previous bar'); previous = l.y;
    near(l.y, v.y, 0.5, label + ' value is on the label row'); near(l.x, margin, 0.5, label + ' starts at the left margin');
    near(v.x + v.w, pageWidth - margin, 1, String(value) + ' is right-aligned on its row');
    const below = rects.filter(r => r.h === 8 && r.y < l.y - 4 && r.y > l.y - 22);
    const rail = below.find(r => Math.abs(r.w - contentWidth) < 0.5);
    const bar = below.find(r => r !== rail && Math.abs(r.w - contentWidth) >= 0.5);
    assert.ok(rail, label + ' has its rail directly below'); assert.ok(bar, label + ' has its own bar directly below: ' + JSON.stringify(below));
    near(bar!.w, Math.abs(value) / span * contentWidth, 0.6, label + ' bar length is proportional to ' + value);
    const start = margin + contentWidth * Math.min(zero, (value - min) / span);
    near(bar!.x, start, 0.6, label + ' bar starts at the zero line or extends left of it for a negative value');
    if (value < 0) near(bar!.x + bar!.w, margin + contentWidth * zero, 0.6, 'negative bar ends at zero');
  }
  const widths = BARS.map(([label]) => { const l = only(items, label, 2).sort((a, b) => a.y - b.y)[0];
    return rects.find(r => r.h === 8 && r.y < l.y - 4 && r.y > l.y - 22 && Math.abs(r.w - contentWidth) >= 0.5)!.w; });
  console.log('ROW76_BAR_WIDTHS ' + JSON.stringify(widths.map(w => Math.round(w * 100) / 100)));
  near(widths[0] / widths[1], 412 / 137.5, 0.01, 'Basil:Thyme bar ratio');
});

test('row 76: rendered PDF pie keeps exact legend text, order, swatch colours and slice proportions', async () => {
  const { items, rects, images, xobjects } = await rendered();
  const [title] = only(items, PIE_TITLE, 1);
  assert.equal(images.length, 1, 'one pie image on the page: ' + JSON.stringify(images));
  const pie = images[0]; near(pie.w, 152, 0.5, 'pie width'); near(pie.x, margin, 0.5, 'pie x');
  assert.ok(pie.y + pie.h <= title.y, 'pie sits below its title');
  let previous = pie.y + 1;
  PIE.forEach(([label, value], index) => {
    const [l] = only(items, label + ' · ' + value, 1);
    assert.ok(l.y < previous, label + ' legend follows the pie and the previous entry'); previous = l.y;
    const swatch = rects.find(r => r.w === 8 && r.h === 8 && Math.abs(r.x - margin) < 0.5 && Math.abs(r.y - l.y) < 1.5);
    assert.ok(swatch, label + ' swatch beside its legend line');
    assert.equal(swatch!.rgb, documentGraphicColors[index], label + ' swatch colour is slice ' + index);
  });
  const stream = xobjects!.lookup(PDFName.of(pie.name)) as PDFRawStream;
  const counts = piePixels(undefined as never, stream);
  const slice = PIE.map((_, i) => counts.get(documentGraphicColors[i]) ?? 0), total = slice.reduce((a, b) => a + b, 0);
  assert.ok(total > 0, 'slice colours are present in the rendered image');
  console.log('ROW76_PIE_SHARES ' + JSON.stringify(slice.map(n => Math.round(n / total * 1000) / 10)));
  PIE.forEach(([label, value], i) => near(slice[i] / total * 100, value, 1.5, label + ' slice share (%)'));
});
