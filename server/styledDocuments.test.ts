import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { decodePDFRawStream, PDFArray, PDFDocument, PDFRawStream } from 'pdf-lib';
import { pieGraphic } from './documentGraphics.js';
import { extractDocument } from './documentExtraction.js';
import { parseStyledDocument, renderStyledDocument, type StyledDocument } from './styledDocuments.js';

const source: StyledDocument = {
  title: 'Library service review',
  subtitle: 'Support and circulation',
  blocks: [
    { kind: 'heading', text: 'Latest observations' },
    { kind: 'paragraph', text: 'Demand at the café counter rose.\nReturns & reservations moved to <review>.' },
    { kind: 'list', ordered: true, items: ['Review daily capacity', 'Confirm follow-up hours'] },
    { kind: 'table', headers: ['Queue', 'Resolved'], rows: [['Returns', '84'], ['Loans', '34']] },
    { kind: 'chart', title: 'Weekly difference', values: [{ label: 'Messages', value: 27.5 }, { label: 'Waiting', value: -18 }, { label: 'Unassigned', value: 0 }] },
    { kind: 'diagram', title: 'Service workflow', steps: [{ label: 'Collect', detail: 'Log the original request' }, { label: 'Review', detail: 'Confirm with the owner' }, { label: 'Publish' }] },
  ],
};
const limits = { bytes: 4 * 1024 * 1024, chars: 24_000, timeoutMs: 20_000, chat: true };
const compared = ['Library service review', 'Support and circulation', 'Latest observations', 'Demand at the café counter rose.',
  'Returns & reservations moved to <review>.', 'Review daily capacity', 'Confirm follow-up hours', 'Queue', 'Resolved',
  'Returns 84', 'Loans 34', 'Weekly difference', 'Messages 27.5', 'Waiting -18', 'Unassigned 0',
  'Service workflow', 'Collect Log the original request', 'Review Confirm with the owner', 'Publish'];

function assertText(text: string) {
  const flat = text.replace(/\s+/gu, ' ').trim();
  let position = 0;
  for (const value of compared) {
    const next = flat.indexOf(value, position);
    assert.notEqual(next, -1, `missing or reordered document content: ${value}`);
    position = next + value.length;
  }
}

test('professional renderer accepts only bounded typed document content', async () => {
  assert.deepEqual(parseStyledDocument(source), source);
  for (const block of [
    { kind: 'html', text: '<script>alert(1)</script>' },
    { kind: 'chart', title: 'Metrics', values: [{ label: 'Bad value', value: Infinity }] },
    { kind: 'table', headers: ['Key', 'Value'], rows: [['surplus']] },
    { kind: 'diagram', title: 'Steps', steps: [{ label: 'Read', url: 'https://fixture.invalid' }, { label: 'Done' }] },
    { kind: 'paragraph', text: 'X'.repeat(1_801) },
    { kind: 'paragraph', text: '\x01' },
  ]) await assert.rejects(renderStyledDocument('pdf', { title: 'Fixture', blocks: [block] }), /invalid or exceeds/);
  assert.throws(() => parseStyledDocument({ title: 'Fixture', outputPath: '/private/tmp/fixture', blocks: source.blocks }), /invalid or exceeds/);
  assert.throws(() => parseStyledDocument({ title: 'Fixture', blocks: Array.from({ length: 12 }, () => ({ kind: 'paragraph', text: 'x'.repeat(1_800) })) }), /invalid or exceeds/);
  const japanese = await renderStyledDocument('pdf', { title: 'Fixture', blocks: [{ kind: 'paragraph', text: '日本語' }] });
  assert.equal(japanese.subarray(0, 5).toString(), '%PDF-');
  const japaneseText = await extractDocument(japanese, '.pdf', limits);
  assert.ok(japaneseText.includes('日本語'), 'Japanese body text reads back from the PDF: ' + JSON.stringify(japaneseText));
  assert.doesNotMatch(japaneseText, /\?/);
});

test('styled PDF has flowing pages, repeated table headings, and matching bounded readback', { skip: process.platform !== 'darwin' }, async () => {
  const bytes = await renderStyledDocument('pdf', source);
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  assertText(await extractDocument(bytes, '.pdf', limits));
  const rows = Array.from({ length: 24 }, (_, index) => [`Row ${index + 1}`, 'Editorial description that uses enough width to wrap onto multiple lines in this table.']);
  const long = await renderStyledDocument('pdf', { title: 'Multipage comparison', blocks: [{ kind: 'table', headers: ['Item', 'Recorded description'], rows }] });
  const pdf = await PDFDocument.load(long);
  assert.ok(pdf.getPageCount() > 1);
  const text = await extractDocument(long, '.pdf', limits);
  assert.equal((text.match(/Recorded description/g) || []).length, pdf.getPageCount());
  assert.match(text, /Row 24/);
});

test('styled Word keeps the same readback and uses editable offline tables and chart bars', async t => {
  const bytes = await renderStyledDocument('docx', source);
  assertText(await extractDocument(bytes, '.docx', limits));
  const unicode = await renderStyledDocument('docx', { title: '日本語', blocks: [{ kind: 'paragraph', text: 'Résumé & données' }] });
  assert.match(await extractDocument(unicode, '.docx', limits), /日本語\s+Résumé & données/);
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-styled-docx-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'review.docx');
  await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
  const xml = execFileSync('/usr/bin/unzip', ['-p', file, 'word/document.xml'], { encoding: 'utf8', maxBuffer: 256 * 1024 });
  const rels = execFileSync('/usr/bin/unzip', ['-p', file, 'word/_rels/document.xml.rels'], { encoding: 'utf8', maxBuffer: 24 * 1024 });
  assert.ok((xml.match(/<w:tbl>/g) || []).length >= 6);
  assert.match(xml, /w:fill="086C70"/);
  assert.match(xml, /w:fill="A3443D"/);
  assert.match(xml, /<w:numPr>/);
  assert.doesNotMatch(rels, /TargetMode="External"/);
  assert.doesNotMatch(xml, /<w:drawing|<w:object|<w:hyperlink/);
});

test('pie, linear Mermaid and component illustrations render and retain their labels in PDF and Word', { skip: process.platform !== 'darwin' }, async () => {
  const visual = { title: 'Release overview', blocks: [
    { kind: 'chart', style: 'pie', title: 'Work split', values: [{ label: 'Review', value: 6 }, { label: 'Delivery', value: 4 }] },
    { kind: 'diagram', title: 'Review workflow', mermaid: 'flowchart TD\nA[Inspect] --> B[Test]\nB --> C[Publish]' },
    { kind: 'illustration', title: 'Three services', labels: ['Intake', 'Queue', 'Output'] },
  ] };
  for (const format of ['pdf', 'docx'] as const) {
    const bytes = await renderStyledDocument(format, visual);
    const read = await extractDocument(bytes, `.${format}`, limits);
    assert.match(read.replace(/\s+/g, ' '), /Work split.*Review · 6.*Delivery · 4.*Review workflow.*Inspect.*Test.*Publish.*Three services.*Intake.*Queue.*Output/);
  }
  for (const mermaid of ['flowchart TD\nA --> A', 'flowchart TD\nA --> B\nA --> C', 'flowchart TD\nA --> B\nclick B "https://fixture.invalid"']) {
    assert.throws(() => parseStyledDocument({ title: 'Invalid', blocks: [{kind: 'diagram', title: 'Unsupported', mermaid}] }), /invalid or exceeds|Mermaid/);
  }
});

test('PDF embeds Romanian glyphs and arrows with exact readback', { skip: process.platform !== 'darwin' }, async () => {
  const title = 'Știință și învățare →';
  const line = 'Ținem și măsurăm șase țări. A, ă, â, Ș, ș, Ț, ț → rezultate.';
  const bytes = await renderStyledDocument('pdf', { title, blocks: [{ kind: 'paragraph', text: line }] });
  assert.ok(bytes.length < 40_000, `expected subsetted fonts, generated ${bytes.length} bytes`);
  const text = await extractDocument(bytes, '.pdf', limits);
  assert.ok(text.includes(title), text);
  assert.ok(text.includes(line), text);
  const fonts = (await PDFDocument.load(bytes)).getPages()[0].node.Resources()?.toString();
  assert.match(fonts ?? '', /LiberationSans/);
});

test('text, bar chart and diagram headings keep their first content together on the next page', async () => {
  const filler = (count: number) => ({ kind: 'paragraph', text: Array(count).fill('Context line.').join('\n') });
  const cases = [
    [{ kind: 'heading', text: 'Text heading' }, { kind: 'paragraph', text: 'Text introduction' }],
    [{ kind: 'chart', title: 'Chart heading', values: [{ label: 'First bar', value: 4 }] }],
    [{ kind: 'diagram', title: 'Diagram heading', steps: [{ label: 'First step' }, { label: 'Second step' }] }],
  ];
  for (const [blocks, [heading, first]] of cases.map((blocks, index) => [
    blocks, [['Text heading', 'Text introduction'], ['Chart heading', 'First bar'], ['Diagram heading', 'First step']][index],
  ] as const)) {
    const bytes = await renderStyledDocument('pdf', { title: 'Review', blocks: [filler(32), filler(3), ...blocks] });
    const pdf = await PDFDocument.load(bytes);
    assert.equal(pdf.getPageCount(), 2, heading);
    const content = pdf.getPages().map(page => {
      const streams = page.node.Contents();
      assert.ok(streams instanceof PDFArray);
      return streams.asArray().map(ref => {
        const stream = pdf.context.lookup(ref);
        assert.ok(stream instanceof PDFRawStream);
        return Buffer.from(decodePDFRawStream(stream).decode()).toString();
      }).join('');
    });
    const hex = (value: string) => Buffer.from(value).toString('hex').toUpperCase();
    assert.ok(!content[0].includes(hex(heading)), heading);
    assert.ok(content[1].includes(hex(heading)), heading);
    assert.ok(content[1].includes(hex(first)), first);
  }
});

test('document pie image has enough pixels for twice its largest placement', () => {
  const image = pieGraphic([{ value: 6 }, { value: 4 }]);
  assert.ok(image.readUInt32BE(16) >= 380);
  assert.equal(image.readUInt32BE(20), image.readUInt32BE(16));
});

test('pie slices reach the centre and preserve the supplied proportions', async () => {
  const { inflateSync } = await import('node:zlib');
  const image = pieGraphic([{value:60},{value:25},{value:15}]);
  const data = image.indexOf('IDAT');
  const pixels = inflateSync(image.subarray(data+4, data+4+image.readUInt32BE(data-4)));
  const width = image.readUInt32BE(16);
  const pixel = (x:number, y:number) => pixels.readUIntBE(y*(width*3+1)+1+x*3,3);
  const counts = new Map<number,number>();
  assert.notEqual(pixel(width/2,width/2),0xffffff);
  for (let y=0;y<width;y++) for (let x=0;x<width;x++) {
    const color = pixel(x,y);
    if (color !== 0xffffff) counts.set(color, (counts.get(color)??0)+1);
  }
  assert.equal(counts.size,3);
  const total = [...counts.values()].reduce((sum,count)=>sum+count,0);
  assert.deepEqual([...counts.values()].map(n=>Math.round(100*n/total)).sort((a,b)=>b-a), [60,25,15]);
});
