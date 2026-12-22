import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { promisify } from 'node:util';
import ExcelJS from 'exceljs';
import { GENERATED_DOCUMENT_BYTES } from '../shared/contracts/generatedDocument.js';
import { renderOfficeDocument } from './officeDocumentOutput.js';

const execute = promisify(execFile);
const spec = {
  title: 'Water & infrastructure', subtitle: 'Synthetic report',
  blocks: [
    { kind: 'heading', text: 'Overview' },
    { kind: 'paragraph', text: 'A measured <comparison>.' },
    { kind: 'list', items: ['Collect readings', 'Compare values'], ordered: true },
    { kind: 'table', headers: ['Location', 'Note'], rows: [['Reservoir', '=SUM(1,2)'], ['Tower', 'https://inert.invalid/']] },
    { kind: 'chart', title: 'Quarterly levels', values: [{ label: 'Before', value: -5 }, { label: 'After', value: 12 }] },
    { kind: 'diagram', title: 'Review flow', steps: [{ label: 'Gather', detail: 'Record the inputs' }, { label: 'Publish' }] },
  ],
};

function checkZip(bytes: Buffer) {
  assert.ok(bytes.length > 0 && bytes.length <= GENERATED_DOCUMENT_BYTES);
  assert.equal(bytes.subarray(0, 4).toString('hex'), '504b0304');
}

async function archiveReader(t: TestContext, name: string, bytes: Buffer) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-office-output-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, name);
  await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
  return async (flags: string, entry?: string) => (await execute('/usr/bin/unzip', [flags, file, ...(entry ? [entry] : [])],
    { timeout: 10_000, maxBuffer: 1_048_576 })).stdout;
}

test('XLSX creates a styled workbook and reads back exact text and chart values', async t => {
  const bytes = await renderOfficeDocument('xlsx', spec);
  checkZip(bytes);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Uint8Array.from(bytes).buffer);
  const sheet = workbook.getWorksheet('Document')!;
  assert.equal(sheet.getCell('A1').value, 'Water & infrastructure');
  assert.equal(sheet.getCell('A1').font.bold, true);
  assert.equal(sheet.getCell('A2').value, 'Synthetic report');
  const material: (string | number)[][] = [];
  sheet.eachRow(row => {
    const values: (string | number)[] = [];
    row.eachCell(cell => {
      if (cell.type === ExcelJS.ValueType.Merge) return;
      assert.notEqual(cell.type, ExcelJS.ValueType.Formula);
      assert.notEqual(cell.type, ExcelJS.ValueType.Hyperlink);
      if (typeof cell.value === 'string' || typeof cell.value === 'number') values.push(cell.value);
    });
    material.push(values);
  });
  assert.ok(material.some(row => row[0] === 'A measured <comparison>.'));
  assert.ok(material.some(row => row[0] === '1. Collect readings'));
  assert.ok(material.some(row => row[0] === 'Reservoir' && row[1] === '=SUM(1,2)'));
  assert.ok(material.some(row => row[0] === 'Before' && row[1] === -5));
  assert.ok(material.some(row => row[0] === 'After' && row[1] === 12));
  assert.ok(material.some(row => row[0] === '1. Gather' && row[1] === 'Record the inputs'));
  const read = await archiveReader(t, 'synthetic.xlsx', bytes);
  const sheetXml = await read('-p', 'xl/worksheets/sheet1.xml');
  assert.match(sheetXml, /<dataBar>/);
  assert.match(sheetXml, /<pageSetUpPr fitToPage="1"/);
  assert.match(sheetXml, /<pageSetup\b[^>]*fitToWidth="1"[^>]*fitToHeight="0"/);
});

test('PPTX creates a deck with a native chart and diagram and reads back text and values', async t => {
  const bytes = await renderOfficeDocument('pptx', spec);
  checkZip(bytes);
  const read = await archiveReader(t, 'synthetic.pptx', bytes);
  const inventory = await read('-Z1');
  assert.match(inventory, /ppt\/presentation\.xml/);
  assert.match(inventory, /ppt\/embeddings\/.+\.xlsx/);
  const slides = await read('-p', 'ppt/slides/slide*.xml');
  assert.match(slides, /Water &amp; infrastructure/);
  assert.match(slides, /A measured &lt;comparison&gt;\./);
  assert.match(slides, /Reservoir/);
  assert.match(slides, /=SUM\(1,2\)/);
  assert.match(slides, /Review flow/);
  assert.match(slides, /Gather · Record the inputs/);
  assert.deepEqual(Array.from(slides.matchAll(/<a:tr h="(\d+)">/g), match => Number(match[1])), Array(3).fill(384048));
  const charts = await read('-p', 'ppt/charts/chart*.xml');
  assert.match(charts, /<c:barChart>/);
  assert.match(charts, /<c:v>Before<\/c:v>/);
  assert.match(charts, /<c:v>-5<\/c:v>/);
  assert.match(charts, /<c:v>12<\/c:v>/);
  assert.match(charts, /<c:cat>[\s\S]*?<c:v>After<\/c:v>[\s\S]*?<c:v>Before<\/c:v>/);
  assert.match(charts, /<c:catAx>[\s\S]*?<c:tickLblPos val="low"/);
  assert.match(charts, /<c:dPt>[\s\S]*?<a:srgbClr val="A3443D"/);
  assert.match(charts, /<c:majorGridlines>[\s\S]*?<a:ln w="6350"[\s\S]*?<a:srgbClr val="C9DBDE"/);
  assert.doesNotMatch(await read('-p', '*.rels'), /TargetMode="External"|inert\.invalid/);
  assert.doesNotMatch(inventory, /vbaProject|macroEnabled/i);
});

test('Excel writes only fixed local aggregate formulas and caches the same results on readback', async () => {
  const block = { kind: 'calculation', title: 'Local totals', operation: 'SUM', values: [4, 7, -2] };
  const bytes = await renderOfficeDocument('xlsx', { title: 'Calculation', blocks: [block] });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Uint8Array.from(bytes).buffer);
  const sheet = book.getWorksheet('Document')!;
  const result = sheet.findRows(1, sheet.rowCount)!.find(row => row?.getCell(1).value === 'SUM')!.getCell(2);
  assert.match(result.formula, /^SUM\(B\d+:B\d+\)$/);
  assert.equal(result.result, 9);
  await assert.rejects(renderOfficeDocument('xlsx', { title: 'Calculation', blocks: [{ ...block, operation: 'WEBSERVICE' }] }), /invalid/);
  await assert.rejects(renderOfficeDocument('pptx', { title: 'Calculation', blocks: [block] }), /require an Excel document/);
});

for (const format of ['xlsx', 'pptx'] as const) {
  test(`${format.toUpperCase()} refuses unsupported executable or resource fields`, async () => {
    for (const block of [{kind:'diagram',title:'Unsafe',steps:[{label:'a',src:'file:///discard'},{label:'b'}]},
      {kind:'paragraph',text:'Inert?',html:'<script></script>'}, {kind:'chart',title:'Huge',values:[{label:'A',value:Infinity}]}]) {
      await assert.rejects(renderOfficeDocument(format, { title: 'Rejected', blocks: [block] }), /invalid|limits/);
    }
  });
}
