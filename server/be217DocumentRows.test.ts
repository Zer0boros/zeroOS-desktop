// 217 rows #37, #38 and #83 (Backend Engineer source guards). Synthetic QA data only. No model, no network.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-217-rows-docs-')));
const fixtureOs = { ...os, homedir: () => home };
mock.module('node:os', { defaultExport: fixtureOs, namedExports: fixtureOs });
const { createGeneratedDocument, storedDocxCharts, requestedDocumentCharts } = await import('./generatedChatDocument.js');
const { storeGeneratedDocument, readGeneratedDocument, generatedDocumentLibraryPath } = await import('./generatedDocumentLibrary.js');
const { generatedDocumentName } = await import('../shared/contracts/generatedDocument.js');
const { extractDocument } = await import('./documentExtraction.js');
const { renderStyledDocument } = await import('./styledDocuments.js');
const { renderOfficeDocument } = await import('./officeDocumentOutput.js');
const { extractChatSpreadsheet } = await import('./chatSpreadsheet.js');
const { extractChatPresentation } = await import('./chatPresentation.js');
const { CHAT_DOCUMENT_LIMITS } = await import('../shared/contracts/chatAttachments.js');
const { readConfig } = await import('./config.js');
await fs.mkdir((await readConfig()).dataRoot, { recursive: true, mode: 0o700 });
// XLSX and PPTX attachment readers open the container through the pinned archive helper, which is a built runtime
// artifact and not tracked in Git. Without it those cases are a Setup limit (reported as skipped), never a pass.
const archiveHelper = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'runtime/tools/archive/libarchive-3.8.9-arm64/archive-helper');
const noArchive = await fs.access(archiveHelper).then(() => false, () => 'Setup: pinned archive helper is not present in this checkout');
test.after(() => fs.rm(home, { recursive: true, force: true }));

const chat = { bytes: CHAT_DOCUMENT_LIMITS.itemBytes, chars: CHAT_DOCUMENT_LIMITS.textChars, timeoutMs: CHAT_DOCUMENT_LIMITS.documentMs, chat: true } as const;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const SURVEY = [{ label: 'Print', value: 60 }, { label: 'Digital', value: 25 }, { label: 'Audio', value: 15 }];

// ---- #83 One .docx extension only
test('#83 every docx file name has exactly one .docx extension and no doubled suffix', () => {
  const titles = ['Cedar Reading Survey', 'Cedar Reading Survey.docx', 'Cedar Reading Survey.DOCX', 'Cedar Reading Survey.docx.docx',
    'Cedar Reading Survey .docx', 'Cedar Reading Survey.docx ', ' cedar-reading-survey.Docx', '.docx', 'Cedar.v2.docx', 'Cedar Reading Survey.pdf'];
  for (const title of titles) {
    const name = generatedDocumentName(title, 'docx');
    assert.match(name, /^[a-z0-9-]+\.docx$/, title + ' -> ' + name);
    assert.equal(name.split('.').length, 2, 'exactly one extension: ' + name);
    assert.doesNotMatch(name, /[.-]docx\.docx$/, 'no doubled docx suffix: ' + title + ' -> ' + name);
  }
});

test('#83 a Word request titled with .docx is named, stored, reopened and headed without a second extension', async () => {
  const model = JSON.stringify({ title: 'Cedar Reading Survey.docx', blocks: [{ kind: 'heading', text: 'Cedar Reading Survey.docx' }, { kind: 'paragraph', text: 'Synthetic survey of 100 readers.' }] });
  const file = await createGeneratedDocument('docx', model);
  assert.equal(file.name, 'cedar-reading-survey.docx');
  const text = await extractDocument(Buffer.from(file.data, 'base64'), '.docx', chat);
  assert.doesNotMatch(text, /\.docx/i, 'the printed title carries no file extension');
  const ref = await storeGeneratedDocument(file, () => {});
  assert.equal(ref.name, 'cedar-reading-survey.docx');
  assert.match(generatedDocumentLibraryPath(ref), /^assets\/documents\/[0-9a-f]{64}\.docx$/);
  const reopened = await readGeneratedDocument(ref);
  assert.equal(reopened.name, 'cedar-reading-survey.docx');
});

// ---- #38 First Word request, save, reopen and verify
test('#38 first Word request with a chart: stored bytes reopen with the exact table, chart labels, values and order', async () => {
  const request = 'Create a Word document about the Cedar reading survey with a table and a bar chart: Print 60, Digital 25, Audio 15.';
  const charts = requestedDocumentCharts(request);
  assert.ok(charts, 'the request asks for a chart');
  const model = JSON.stringify({ title: 'Cedar Reading Survey', subtitle: 'Synthetic QA data', blocks: [
    { kind: 'paragraph', text: '100 synthetic readers chose one format.' },
    { kind: 'table', headers: ['Format', 'Readers'], rows: SURVEY.map(v => [v.label, String(v.value)]) },
    { kind: 'chart', title: 'Preferred format', values: SURVEY },
  ] });
  const file = await createGeneratedDocument('docx', model, undefined, undefined, { charts, requestText: request });
  const bytes = Buffer.from(file.data, 'base64');
  assert.equal(file.format, 'docx'); assert.equal(file.sha256, sha(bytes)); assert.equal(file.sizeBytes, bytes.length);
  const ref = await storeGeneratedDocument(file, () => {});
  const reopened = await readGeneratedDocument(ref);
  const again = Buffer.from(reopened.data, 'base64');
  assert.equal(sha(again), file.sha256, 'reopen returns the saved bytes');
  const stored = storedDocxCharts(again, true);
  assert.ok(stored && stored.length >= 1, 'the reopened Word file carries its chart');
  const chart = stored!.find(c => c.values.length === 3);
  assert.ok(chart, JSON.stringify(stored));
  assert.deepEqual(chart!.values.map(v => [v.label, v.value]), SURVEY.map(v => [v.label, v.value]));
  const text = await extractDocument(again, '.docx', chat);
  for (const v of SURVEY) assert.match(text, new RegExp(v.label + '\\t' + v.value + '(\\s|$)'), 'table row ' + v.label);
  assert.ok(text.indexOf('Print') < text.indexOf('Digital') && text.indexOf('Digital') < text.indexOf('Audio'), 'row order');
});

// ---- #37 Read TXT and Office attachments accurately
test('#37 TXT attachment text is returned exactly, including Unicode, tabs and numbers', async () => {
  const txt = 'Cedar QA ledger\nItem\tCount\nPrint\t60\nDigital\t25\nAudio\t15\nCafé – naïve – 東京 – 12.5%\n';
  // The reader trims only trailing whitespace at the end of the whole text; every character before it is unchanged.
  assert.equal(await extractDocument(Buffer.from(txt, 'utf8'), '.txt', chat), txt.trimEnd());
});

test('#37 DOCX attachment keeps every paragraph and each table label beside its own value', async () => {
  const bytes = await renderStyledDocument('docx', { title: 'Cedar Attachment', blocks: [
    { kind: 'paragraph', text: 'Synthetic paragraph with 3 formats and 100 readers.' },
    { kind: 'table', headers: ['Format', 'Readers'], rows: SURVEY.map(v => [v.label, String(v.value)]) },
  ] });
  const text = await extractDocument(bytes, '.docx', chat);
  assert.match(text, /Synthetic paragraph with 3 formats and 100 readers\./);
  assert.match(text, /Format\tReaders/);
  for (const v of SURVEY) assert.match(text, new RegExp(v.label + '\\t' + v.value + '(\\s|$)'));
});

test('#37 XLSX attachment reads each cell value and label exactly', { skip: noArchive }, async () => {
  const bytes = await renderOfficeDocument('xlsx', { title: 'Cedar Sheet', blocks: [
    { kind: 'table', headers: ['Format', 'Readers'], rows: SURVEY.map(v => [v.label, String(v.value)]) },
  ] });
  const text = await extractChatSpreadsheet(bytes, undefined, Infinity);
  for (const v of SURVEY) {
    const line = text.split('\n').find(l => l.includes(v.label));
    assert.ok(line, 'row ' + v.label + ' in ' + text.slice(0, 400));
    assert.match(line!, new RegExp('\\b' + v.value + '\\b'), line!);
  }
});

test('#37 PPTX attachment reads slide text and chart values exactly', { skip: noArchive }, async () => {
  const bytes = await renderOfficeDocument('pptx', { title: 'Cedar Deck', blocks: [
    { kind: 'paragraph', text: 'Synthetic deck paragraph 42.' },
    { kind: 'chart', title: 'Preferred format', values: SURVEY },
  ] });
  const text = await extractChatPresentation(bytes, undefined, Infinity);
  assert.match(text, /Cedar Deck/);
  assert.match(text, /Synthetic deck paragraph 42\./);
  assert.match(text, /Preferred format/);
  for (const v of SURVEY) assert.match(text, new RegExp(v.label + '[^\\n]*\\b' + v.value + '\\b'), text.slice(0, 600));
});


// ---- #83 CR review of 42c8577 (ledger receipt runs/1797502727457654000): printed title and duplicate heading
for (const format of ['docx', 'pdf'] as const) {
  test('#83 CR MED a doubled .' + format + ' extension is removed from both the file name and the printed title', async () => {
    for (const title of ['Cedar Reading Survey.' + format + '.' + format, 'Cedar Reading Survey.' + format.toUpperCase() + '.' + format]) {
      const model = JSON.stringify({ title, blocks: [{ kind: 'heading', text: title }, { kind: 'paragraph', text: 'Synthetic survey of 100 readers.' }] });
      const file = await createGeneratedDocument(format, model);
      assert.equal(file.name, 'cedar-reading-survey.' + format, 'file name for ' + title);
      const text = await extractDocument(Buffer.from(file.data, 'base64'), ('.' + format) as '.docx' | '.pdf', chat);
      assert.match(text, /Cedar Reading Survey/, format + ' printed title for ' + title + ': ' + JSON.stringify(text.slice(0, 300)));
      assert.doesNotMatch(text, new RegExp('\\.' + format, 'i'), format + ' printed text keeps no .' + format + ' for ' + title + ': ' + JSON.stringify(text.slice(0, 300)));
    }
  });
}
test('#83 CR LOW a title ending .DOCX whose first heading ends .docx prints the heading only once', async () => {
  const model = JSON.stringify({ title: 'Cedar Reading Survey.DOCX', blocks: [{ kind: 'heading', text: 'Cedar Reading Survey.docx' }, { kind: 'paragraph', text: 'Synthetic survey of 100 readers.' }] });
  const file = await createGeneratedDocument('docx', model);
  assert.equal(file.name, 'cedar-reading-survey.docx');
  const text = await extractDocument(Buffer.from(file.data, 'base64'), '.docx', chat);
  assert.doesNotMatch(text, /\.docx/i, 'the duplicate heading is not printed: ' + JSON.stringify(text.slice(0, 300)));
  assert.equal((text.match(/Cedar Reading Survey/g) ?? []).length, 1, 'the title is printed exactly once: ' + JSON.stringify(text.slice(0, 300)));
});

// ---- #83 CR review of e7e7bb9 (ledger receipt runs/1797503393341495000): heading dedupe regression, empty fallback, NFKD
for (const format of ['docx', 'pdf'] as const) {
  test('#83 CR v3 MED doubled/tripled .' + format + ' title drops first heading with fewer extension copies', async () => {
    for (const title of ['Cedar Reading Survey.' + format + '.' + format, 'Cedar Reading Survey.' + format + '.' + format + '.' + format]) {
      const heading = 'Cedar Reading Survey.' + format;
      const model = JSON.stringify({ title, blocks: [{ kind: 'heading', text: heading }, { kind: 'paragraph', text: 'Synthetic survey of 100 readers.' }] });
      const file = await createGeneratedDocument(format, model);
      assert.equal(file.name, 'cedar-reading-survey.' + format);
      const text = await extractDocument(Buffer.from(file.data, 'base64'), ('.' + format) as '.docx' | '.pdf', chat);
      assert.doesNotMatch(text, new RegExp('\\.' + format, 'i'), format + ' dropped heading with fewer extension copies: ' + JSON.stringify(text.slice(0, 300)));
      assert.equal((text.match(/Cedar Reading Survey/g) ?? []).length, 1, format + ' prints title exactly once: ' + JSON.stringify(text.slice(0, 300)));
    }
  });
}
test('#83 CR v3 LOW extension-only title falls back to document default', async () => {
  const model = JSON.stringify({ title: '.docx.docx', blocks: [{ kind: 'paragraph', text: 'Synthetic survey of 100 readers.' }] });
  const file = await createGeneratedDocument('docx', model);
  assert.equal(file.name, 'document.docx');
  const text = await extractDocument(Buffer.from(file.data, 'base64'), '.docx', chat);
  assert.doesNotMatch(text, /\.docx/i, text.slice(0, 300));
  assert.match(text, /^document\b/m, text.slice(0, 300));
});
test('#83 CR v3 LOW fullwidth dot and extension are stripped after NFKD normalization', async () => {
  const model = JSON.stringify({ title: 'Cedar Reading Survey\uFF0E\uFF44\uFF4F\uFF43\uFF58', blocks: [{ kind: 'paragraph', text: 'Synthetic survey of 100 readers.' }] });
  const file = await createGeneratedDocument('docx', model);
  assert.equal(file.name, 'cedar-reading-survey.docx');
  const text = await extractDocument(Buffer.from(file.data, 'base64'), '.docx', chat);
  assert.doesNotMatch(text, /\uFF0E|\.docx|\uFF44\uFF4F\uFF43\uFF58/i, text.slice(0, 300));
  assert.match(text, /Cedar Reading Survey/, text.slice(0, 300));
});

// ---- #83 CR review of 58d86b8 (ledger receipt runs/1797504805521723000): preserve original chars when stripping extension
test('#83 CR v4 LOW stripping .docx preserves ligatures, superscripts, Roman numerals, NBSP, and fullwidth prefix chars', async () => {
  const title = 'Cedar \uFB01le\u00B2 \u2163\u00A0\uFF21\uFF22.docx';
  const model = JSON.stringify({ title, blocks: [{ kind: 'heading', text: title }, { kind: 'paragraph', text: 'Synthetic survey of 100 readers.' }] });
  const file = await createGeneratedDocument('docx', model);
  const text = await extractDocument(Buffer.from(file.data, 'base64'), '.docx', chat);
  assert.doesNotMatch(text, /\.docx/i, text.slice(0, 300));
  assert.ok(text.includes('\uFB01'), 'docx kept fi ligature: ' + JSON.stringify(text.slice(0, 300)));
  assert.ok(text.includes('\u00B2'), 'docx kept superscript 2: ' + JSON.stringify(text.slice(0, 300)));
  assert.ok(text.includes('\u2163'), 'docx kept Roman numeral IV: ' + JSON.stringify(text.slice(0, 300)));
  assert.ok(text.includes('\u00A0'), 'docx kept NBSP: ' + JSON.stringify(text.slice(0, 300)));
  assert.ok(text.includes('\uFF21\uFF22'), 'docx kept fullwidth prefix letters: ' + JSON.stringify(text.slice(0, 300)));
});
test('#83 CR v4 LOW stripping .pdf preserves WinAnsi NFKD-sensitive characters (superscripts and vulgar fractions)', async () => {
  const title = 'Cedar Survey\u00B2 \u00BD.pdf';
  const model = JSON.stringify({ title, blocks: [{ kind: 'heading', text: title }, { kind: 'paragraph', text: 'Synthetic survey of 100 readers.' }] });
  const file = await createGeneratedDocument('pdf', model);
  const text = await extractDocument(Buffer.from(file.data, 'base64'), '.pdf', chat);
  assert.doesNotMatch(text, /\.pdf/i, text.slice(0, 300));
  assert.ok(text.includes('\u00B2'), 'pdf kept superscript 2: ' + JSON.stringify(text.slice(0, 300)));
  assert.ok(text.includes('\u00BD'), 'pdf kept vulgar fraction 1/2: ' + JSON.stringify(text.slice(0, 300)));
});

// ---- #37 CR review of 5a63d78 (ledger receipt runs/1797506938613262000): reject external chart rels
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildStoredZip(entries: Array<[string, string]>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.from(content, 'utf8');
    const crc = crc32(dataBuf);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, dataBuf);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);

    offset += local.length + dataBuf.length;
  }
  const cdSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function buildPptxWithChartTargetMode(targetMode: string): Buffer {
  return buildStoredZip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
    ['ppt/presentation.xml', '<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>'],
    ['ppt/_rels/presentation.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'],
    ['ppt/slides/slide1.xml', '<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>External Chart Slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'],
    ['ppt/slides/_rels/slide1.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml" TargetMode="${targetMode}"/></Relationships>`],
    ['ppt/charts/chart1.xml', '<?xml version="1.0" encoding="UTF-8"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:tx><c:v>People</c:v></c:tx><c:cat><c:strRef><c:strCache><c:pt idx="0"><c:v>ExternalSecret</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>987654</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>'],
  ]);
}

test('#37 CR v6 PPTX slide chart rels with TargetMode="External" or "external" extract no chart values', { skip: noArchive }, async () => {
  for (const mode of ['External', 'external']) {
    const pptx = buildPptxWithChartTargetMode(mode);
    const text = await extractChatPresentation(pptx, undefined, Infinity);
    assert.match(text, /External Chart Slide/, mode + ' kept slide text: ' + JSON.stringify(text));
    assert.doesNotMatch(text, /ExternalSecret/, mode + ' must not extract external chart label: ' + JSON.stringify(text));
    assert.doesNotMatch(text, /987654/, mode + ' must not extract external chart value: ' + JSON.stringify(text));
  }
});

test('219 single internal chart series keeps its unit and excludes external units', {skip:noArchive}, async()=>{
 const text=await extractChatPresentation(buildPptxWithChartTargetMode('Internal'),undefined,Infinity);
 assert.match(text,/People/);
 assert.match(text,/ExternalSecret: 987654/);
 assert.doesNotMatch(await extractChatPresentation(buildPptxWithChartTargetMode('External'),undefined,Infinity),/People/);
});
