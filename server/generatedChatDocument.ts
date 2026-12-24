import type { StyledDocument, StyledDocumentBlock } from './styledDocuments.js';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { GENERATED_DOCUMENT_BYTES, GENERATED_DOCUMENT_MIME, generatedDocumentByteLimit, generatedDocumentFormat, generatedDocumentName, chartPdfConversion, pdfChartRevision, plainConversionFormat, type GeneratedDocument, type GeneratedDocumentEntry, type GeneratedDocumentFormat, type GeneratedDocumentReference } from '../shared/contracts/generatedDocument.js';

export const GENERATED_DOCUMENT_PROMPT = `Return exactly one JSON object describing the entire file. zeroOS renders the file and provides the download. The complete output shape is {"title":"Example.docx","blocks":[{"kind":"heading","text":"Example heading"},{"kind":"paragraph","text":"Example sentence."}]}. Replace all example values with the requested content. Put the requested file name in title if supplied. A separate requested heading belongs in blocks. The top level requires title (1–110 characters) and blocks (1–30 entries). Only subtitle (1–160 characters) is optional. Never put kind, text, a link or a download field at the top level. Omit unused fields. No Markdown fences or surrounding explanation. Each block must have one of the following shapes: {"kind":"heading","text":"..."}, {"kind":"paragraph","text":"..."}, {"kind":"list","items":["..."]}, {"kind":"table","headers":["..."],"rows":[["..."]]}, {"kind":"chart","title":"...","values":[{"label":"...","value":10}]}, {"kind":"diagram","title":"...","steps":[{"label":"...","detail":"..."}]}, and {"kind":"illustration","title":"...","labels":["..."]}. For a pie chart, add "style":"pie" and use 2 to 6 nonnegative values. A diagram may use "mermaid" instead of "steps" for a single flowchart of 2 to 6 nodes written one edge per line, such as A[Collect] --> B[Review]. Use up to 5 illustration labels. Use visuals only when requested. Keep lists, data and prose concise. Respond with data only. No executable code, HTML, paths, URLs or external assets. Even a single sentence requires the complete object with title and blocks.`;
export const SPREADSHEET_CALCULATION_PROMPT = `For an Excel calculation, use {"kind":"calculation","title":"...","operation":"SUM","values":[10,20]}. Operation may be SUM, AVERAGE, MIN or MAX, with up to 24 numeric inputs. Do not supply spreadsheet formula strings.`;

type ChartRequest = Readonly<{
  minimum: number; pie: number; bar: number;
  table?: true; allowCountSeries?: true; excludePie?: true; excludeBar?: true; unsupported?: true;
}>;
export class MissingDocumentChart extends Error {}
const countWords = ['zero','one','two','three','four','five','six','seven','eight','nine','ten'];

/** Require an explicit output instruction or a coordinated item in its list.
 * A document explaining charts is different from one containing them. */
export function requestedDocumentCharts(text: string): ChartRequest | undefined {
  let minimum = 0, pie = 0, bar = 0;
  let table = false, excludePie = false, excludeBar = false, unsupported = false;
  for (const part of text.split(/[.!?;\n]|\bbut\b|,\s*(?=(?:not|no|without)\b)/iu)) {
    const clause = part
      .replace(/\bwith\s+the\s+same\s+data,\s+/giu,'with ')
      .replace(/\b(?:how|when|where|why|way|ways)\s+to\s+(?:add|use|draw|insert|display|show|include)\s+/giu,'how to ')
      .replace(/\b(?:with\s+)?no\s+(?:images?|illustrations?|tables?)\s+and\s+(?=an?\s+)/giu,'with ')
      .replace(/\b(two|three|four|five|six|seven|eight|nine|\d)\s+or\s+(?:three|four|five|six|seven|eight|nine|ten|\d{1,2})\s+/giu,'$1 ')
      .replace(/\b(pie|bar)\s+and\s+(?:a\s+)?(bar|pie)\s+charts?\b/giu,'$1 chart and $2 chart');
    const request = /\b(with|including|include|add|insert|show|draw|using|plus|use|display|containing|and|no|not|without|omit|exclude|avoid|,)\s+(?:(?:both|any)\s+|the\s+same\s+(?=(?:(?:pie|bar)[ -])?(?:tables?|charts?|graphs?)\b))?(?:(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})\s+)?(?:(?:second|third|supporting|labeled|labelled|clear|simple|colorful|colourful|nice|small)\s+)?(?:(pie|bar|line|area|scatter|radar|doughnut|donut)[ -])?(charts?|graphs?|tables?|images?|illustrations?|pictures?|text|titles?|diagrams?)\b/giu;
    const negation = clause.search(/\b(?:no|not|never|without|omit|exclude|avoid|don['’]t)\b/iu);
    let list = false;
    for (const match of clause.matchAll(request)) {
      const verb = match[1].toLowerCase();
      if ((verb === 'and' || verb === ',') && !list) continue;
      list = true;
      if (/^tables?$/iu.test(match[4]) && (negation < 0 || negation > match.index!)) table = true;
      if (!/^(?:charts?|graphs?)$/iu.test(match[4])) continue;
      const style = match[3]?.toLowerCase();
      if (negation >= 0 && negation <= match.index!) {
        if (!style || style === 'pie') excludePie = true;
        if (!style || style === 'bar') excludeBar = true;
        continue;
      }
      const amount = match[2]?.toLowerCase();
      const count = !amount || amount === 'an' || amount === 'a' ? 1
        : /^\d+$/.test(amount) ? Number(amount) : countWords.indexOf(amount);
      if (count < 1) continue;
      if (verb !== 'including' || minimum === 0) minimum += count;
      if (style === 'pie') pie += count;
      else if (style === 'bar') bar += count;
      else if (style) unsupported = true;
    }
  }
  if (!minimum && !excludePie && !excludeBar) return undefined;
  // Only a bare table-and-bar instruction can borrow the table's sole
  // count series. Let explicitly qualified measures keep their own series.
  const allowCountSeries = table && bar === 1 && minimum === 1 &&
    /\b(?:include|add|with|including)\s+(?:a\s+)?table\s+and\s+(?:a\s+)?bar[ -]chart(?:\s+of\s+counts?)?[.!?]?\s*$/iu.test(text) &&
    !/%|\b(?:percent(?:age)?s?|shares?|proportions?|ratios?|rates?|averages?|means?|medians?|prices?|costs?|amounts?|sales|revenue|growth|changes?|differences?|normalized|normalised|fractions?|per)\b/iu.test(text);
  return {minimum:Math.max(minimum,pie+bar), pie, bar, ...(table ? {table:true} : {}),
    ...(allowCountSeries ? {allowCountSeries:true} : {}), ...(excludePie ? {excludePie:true} : {}), ...(excludeBar ? {excludeBar:true} : {}),
    ...(unsupported ? {unsupported:true} : {})};
}

const wordText = (value: string) => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const wordParagraphText = (paragraph: string) => wordText([...paragraph.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map(m => m[1]).join(''));

export type SourceChart = Readonly<{documentTitle?: string; title: string; headers?: readonly string[]; style: 'pie' | 'bar'; values: ReadonlyArray<{label: string; value: number}>}>;
// Only a direct conversion may reuse the preceding document.
const latestUser = (turns: readonly {role: string; content: string}[]) => [...turns].reverse().find(turn => turn.role === 'user')?.content.trim() ?? '';

// Read one stored entry of a generated DOCX (a zip written by zeroOS).
function zipEntry(bytes: Buffer, name: string): Buffer | undefined {
  try {
    const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0) return;
    let at = bytes.readUInt32LE(end + 16);
    for (let i = bytes.readUInt16LE(end + 10); i > 0; i--) {
      if (bytes.readUInt32LE(at) !== 0x02014b50) return;
      const method = bytes.readUInt16LE(at + 10), size = bytes.readUInt32LE(at + 20), length = bytes.readUInt16LE(at + 28);
      if (bytes.toString('utf8', at + 46, at + 46 + length) === name) {
        const local = bytes.readUInt32LE(at + 42);
        const data = bytes.subarray(local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28)).subarray(0, size);
        if (data.length !== size || size > (4 << 20)) return;
        return method === 0 ? data : method === 8 ? inflateRawSync(data, {maxOutputLength: 4 << 20}) : undefined;
      }
      at += 46 + length + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    }
  } catch { return; }
}

type CountTable = Pick<Extract<StyledDocumentBlock,{kind:'table'}>,'headers'|'rows'>;
type ConversionSource = { sourceCharts: SourceChart[]; sourceCountTable?: CountTable };
// A standalone table uses the StyledDocument table limit, independent of charts.
const TABLE_ROW_LIMIT = 24;
const tableLabel = (value: string) => value.replace(/ +/g, ' ');

/** Only for Word documents produced by styledDocumentWord. Pie drawings
 * have a legend. Each bar row has three cells with a nested rail in cell two. */
export function storedDocxCharts(bytes: Buffer, includeTable = false): SourceChart[] | undefined {
  return storedDocxSource(bytes,includeTable)?.sourceCharts;
}

// A separately labelled percentage is presentation of the same counts.
// Verify it at the precision printed, without rounding the source counts,
// inventing a share or dropping an additional column.
function countTableMatches(headers: string[], rows: string[][], values: SourceChart['values'], unit?: string) {
  const share = headers.length === 3 && /^(?:share|percentage)(?: \(%\))?$/i.test(headers[2]);
  if ((!share && headers.length !== 2) || rows.length !== values.length) return false;
  const total = values.reduce((sum,v) => sum + v.value, 0);
  if (share && (!total || !values.every(v => Number.isSafeInteger(v.value) && v.value >= 0 && v.value <= 1e9))) return false;
  return rows.every((row,i) => {
    const [label,n,percent] = row;
    const value = values[i].value;
    if (row.length !== headers.length || label !== values[i].label ||
        (n !== String(value) && (!unit || n !== value+' '+unit))) return false;
    if (!share) return true;
    const printed = /^(0|[1-9]\d{0,2})(?:\.(\d{1,4}))?%$/.exec(percent);
    if (!printed) return false;
    const decimals = printed[2] ?? '';
    // At most 10^9 counts and four decimal places keep the scaled integer exact.
    const scaled = value * 100 * 10 ** decimals.length;
    return Number(printed[1]+decimals) === Math.floor((2 * scaled + total) / (2 * total));
  });
}

function storedDocxSource(bytes: Buffer, includeTable: boolean): ConversionSource | undefined {
  const xml = zipEntry(bytes, 'word/document.xml')?.toString('utf8');
  if (!xml) return;
  const charts: SourceChart[] = [];
  let open: {title: string; values: Array<{label: string; value: number}>} | undefined;
  const close = () => { if (open && open.values.length >= 2) charts.push({title: open.title, style: 'pie', values: open.values}); open = undefined; };
  let depth = 0, title = '', lastText = '', hasRail = false;
  let cells: string[] = [];
  const tables: string[][][] = [];
  let rows: string[][] = [];
  let bars: Array<{label: string; value: number}> = [];
  for (const [paragraph] of xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>|<\/?w:tbl>|<w:tr>|<\/w:tr>|<w:tc>/g)) {
    if (paragraph === '<w:tbl>') {
      close();
      depth++;
      if (depth === 1) { title = lastText; bars = []; rows = []; }
      if (depth === 2 && cells.length === 2) hasRail = true;
      continue;
    }
    if (paragraph === '</w:tbl>') {
      if (includeTable && depth === 1 && !bars.length && rows.length > 1) tables.push(rows);
      if (--depth === 0 && bars.length) charts.push({title, style: 'bar', values: bars});
      continue;
    }
    if (depth > 1) continue;
    if (depth === 1) {
      if (paragraph === '<w:tr>') { cells = []; hasRail = false; }
      else if (paragraph === '<w:tc>') cells.push('');
      else if (paragraph === '</w:tr>') {
        if (includeTable && !hasRail) rows.push(cells);
        if (hasRail) {
          if (cells.length !== 3 || !cells[0] || !cells[2] || !Number.isFinite(Number(cells[2]))) return;
          bars.push({label: cells[0], value: Number(cells[2])});
        }
      } else if (cells.length) cells[cells.length - 1] += wordParagraphText(paragraph);
      continue;
    }
    const drawing = /<wp:docPr\b[^>]*\bdescr="([^"]*)"/.exec(paragraph);
    // Word pies are square. A labelled illustration is rectangular and can
    // independently use numbers in its caption.
    const extent = /<wp:extent\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/.exec(paragraph);
    if (drawing && extent && extent[1] === extent[2] && paragraph.includes('<w:drawing')) { close(); open = {title: wordText(drawing[1]), values: []}; continue; }
    const text = wordParagraphText(paragraph);
    lastText = text;
    const item = open && /^\u25a0\s+(.+) \u00b7 (-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?)$/u.exec(text);
    if (open && item) { open.values.push({label: item[1], value: Number(item[2])}); continue; }
    close();
  }
  close();
  if (includeTable && charts.length === 1) {
    // Preserve the original units only from an unambiguous table for this series.
    const [chart] = charts;
    const matches = tables.filter(([headers, ...rows]) => countTableMatches(headers,rows,chart.values));
    if (matches.length === 1) return {sourceCharts:[{...chart, headers: matches[0][0]}]};
  }
  // A verified table can carry its own literal unit, including units outside
  // the creation grammar. Do not infer a unit from arbitrary header prose.
  if (!charts.length && tables.length === 1) {
    const [headers,...rows] = tables[0];
    const unit = headers.length === 2 && /^Count \(([A-Za-z]{1,32})\)$/i.exec(headers[1])?.[1];
    if (unit && !/^(?:unknown|unspecified|none|undefined|null|tbd)$/i.test(unit) &&
        rows.length >= 2 && rows.length <= TABLE_ROW_LIMIT && rows.every(row => row.length === 2 && row[0] && /^(?:0|[1-9]\d{0,8})$/.test(row[1])) &&
        new Set(rows.map(row => tableLabel(row[0]).toLowerCase())).size === rows.length) {
      return {sourceCharts:charts,sourceCountTable:{headers,rows}};
    }
  }
  return {sourceCharts:charts};
}

/** For a direct conversion, the charts or single count table of the file the assistant produced on the
 * directly preceding turn of this same conversation. Reads the stored file only. */
export async function conversionSource(turns: readonly {role: string; content: string}[],
  history?: readonly {role: string; content: string; generatedDocument?: GeneratedDocumentEntry; attachments?: readonly unknown[]}[]): Promise<ConversionSource | undefined> {
  const request = latestUser(turns);
  const revision=pdfChartRevision(request);
  const chartConversion = chartPdfConversion(request);
  if (!history || (!revision && !chartConversion && plainConversionFormat(request) === undefined)) return;
  // Only the immediately preceding reply of this active conversation can supply file data.
  const current = history[history.length - 1];
  const previous = history[history.length - 2];
  if (current?.role !== 'user' || current.content.trim() !== request || previous?.role !== 'assistant') return;
  // A new attachment is the subject of this conversion, even when the wording also fits the prior file.
  if (current.attachments?.length) return;
  const entry = previous.generatedDocument;
  if (!entry || entry.format !== (revision?'pdf':'docx')) return;
  try {
    const { readGeneratedDocument } = await import('./generatedDocumentLibrary.js');
    const bytes=Buffer.from((await readGeneratedDocument(entry)).data,'base64');
    if(revision){
      const {PDFDocument,PDFName,PDFHexString}=await import('pdf-lib');
      const pdf=await PDFDocument.load(bytes,{updateMetadata:false});
      const marker=pdf.catalog.get(PDFName.of('ZeroOSChartV1'));
      if(!(marker instanceof PDFHexString)||marker.asBytes().length>32002)throw new MissingDocumentChart();
      const {chart,headers}=JSON.parse(marker.decodeText());
      const {parseStyledDocument}=await import('./styledDocuments.js');
      const verified=parseStyledDocument({title:'Chart',blocks:[chart]}).blocks[0];
      if(verified.kind!=='chart'||(headers!==undefined&&(!Array.isArray(headers)||headers.length!==2||headers.some(h=>typeof h!=='string'||h.length>160))))throw new MissingDocumentChart();
      return {sourceCharts:[{title:verified.title,style:verified.style??'bar',values:verified.values,...(headers?{headers}:{})}]};
    }
    const stored = storedDocxSource(bytes,true);
    const charts = stored?.sourceCharts;
    const preserve = /\b(?:keep|preserve|keeping|preserving)\b/i.test(request);
    const plainPdf = !chartConversion && plainConversionFormat(request) === 'pdf';
    // A bare conversion keeps the preceding file's printed title, even if the
    // model echoes the filename. Explicit preservation also verifies the table.
    if (charts && (preserve || (plainPdf && charts.length === 1))) {
      // Only preserve data we can attest from the generated file. A plain
      // table and an unrelated chart cannot stand in for a verified pair.
      if (charts.length !== 1 || (preserve && !charts[0].headers) ||
          (/\bpie chart\b/i.test(request) && charts[0].style !== 'pie') ||
          (/\bbar chart\b/i.test(request) && charts[0].style !== 'bar')) throw new MissingDocumentChart();
      const xml = zipEntry(bytes, 'word/document.xml')?.toString('utf8') ?? '';
      const title = [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].filter(p => p[0].includes('<w:pStyle w:val="Title"/>'));
      if (title.length !== 1) throw new MissingDocumentChart();
      const documentTitle = wordParagraphText(title[0][0]);
      if (!documentTitle) throw new MissingDocumentChart();
      return {sourceCharts:[{...charts[0], documentTitle}]};
    }
    if (stored) return plainPdf
      ? stored : {sourceCharts:stored.sourceCharts};
  } catch { /* Never substitute model output for an unavailable source. */ }
  throw new Error('The previous Word document could not be verified.');
}

export async function conversionSourceCharts(...args: Parameters<typeof conversionSource>) {
  return (await conversionSource(...args))?.sourceCharts;
}

/** An explicit chart instruction in the latest turn always wins. Otherwise a
 * bare conversion asks for the charts read from the stored source file. */
export function conversationDocumentCharts(turns: readonly {role: string; content: string}[], source?: readonly SourceChart[]): ChartRequest | undefined {
  const latest = latestUser(turns);
  const revision=pdfChartRevision(latest);
  if(revision&&source?.length===1)return {minimum:1,pie:revision==='pie'?1:0,bar:revision==='bar'?1:0,...(source[0].headers?{table:true}:{})};
  const direct = requestedDocumentCharts(latest);
  if (direct || !source?.length || plainConversionFormat(latest) === undefined) return direct;
  const pie = source.filter(chart => chart.style === 'pie').length;
  return {minimum: source.length, pie, bar: source.length - pie,...(source.some(c=>c.headers)?{table:true}:{})};
}

export function generationPrompt(format: GeneratedDocumentFormat, charts?: ChartRequest) {
  const base = GENERATED_DOCUMENT_PROMPT.replace('Example.docx', 'Example.' + format);
  if (!charts) return base;
  if (!charts.minimum) return base + ' Respect the requested exclusions. Omit any prohibited chart types.';
  const required = [
    'Include the requested chart blocks. Use only the supplied facts and numbers. Do not invent missing data.',
    charts.pie ? 'For each requested pie chart include "style":"pie" inside the chart block.' : '',
    charts.bar ? 'For a bar chart omit style.' : '',
    charts.table ? 'Include a separate table block. Use exactly one flat array of cells for each row. Match the column count. Example: {"kind":"table","headers":["Item","Count"],"rows":[["A","3"],["B","7"]]}. Replace all example labels and counts. Table cells are strings. Chart values are numbers. For a survey of original counts use Category and Count as headers and Survey results as the chart title. Copy each label and count exactly, in order, into both blocks.' : '',
  ];
  return base + ' ' + required.filter(Boolean).join(' ');
}

function checksum(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

function parseDocumentObject(input: unknown, transient: boolean): GeneratedDocumentEntry {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype) throw new Error('Invalid generated document.');
  const d = input as Record<string, unknown>;
  if (typeof d.format !== 'string' || !Object.hasOwn(GENERATED_DOCUMENT_MIME, d.format) ||
      typeof d.name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}\.(?:pdf|docx|xlsx|pptx)$/.test(d.name) || !d.name.endsWith('.' + d.format) ||
      typeof d.sizeBytes !== 'number' || !Number.isSafeInteger(d.sizeBytes) || d.sizeBytes < 4 ||
      typeof d.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(d.sha256)) throw new Error('Invalid generated document.');
  const metadata = { name: d.name, format: d.format as GeneratedDocumentFormat, sha256: d.sha256, sizeBytes: d.sizeBytes };
  const keys = Object.keys(d).sort().join(',');
  const limit = generatedDocumentByteLimit(metadata.format);
  if (keys === 'format,name,sha256,sizeBytes,storage' && d.storage === 'library-v1' && d.sizeBytes <= limit)
    return { ...metadata, storage: d.storage };
  // Large PDF bytes are transient. Persisted legacy inline rows keep their original bound.
  if (keys !== 'data,format,name,sha256,sizeBytes' || d.sizeBytes > (transient ? limit : GENERATED_DOCUMENT_BYTES) ||
      typeof d.data !== 'string' || d.data.length !== 4 * Math.ceil(d.sizeBytes / 3))
    throw new Error('Invalid generated document.');
  const bytes = Buffer.from(d.data, 'base64');
  if (bytes.length !== d.sizeBytes || bytes.toString('base64') !== d.data || checksum(bytes) !== d.sha256 ||
      (d.format === 'pdf' ? bytes.subarray(0, 5).toString() !== '%PDF-' : !bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))))
    throw new Error('Generated document bytes could not be verified.');
  return { ...metadata, data: d.data };
}

export function parseGeneratedDocumentEntry(input: unknown): GeneratedDocumentEntry {
  return parseDocumentObject(input, false);
}

export function parseGeneratedDocument(input: unknown): GeneratedDocument {
  const entry = parseDocumentObject(input, true);
  if (!('data' in entry)) throw new Error('Generated document bytes are unavailable.');
  return entry;
}

export function generatedDocumentReference({ name, format, sha256, sizeBytes }: GeneratedDocument): GeneratedDocumentReference {
  return { name, format, sha256, sizeBytes, storage: 'library-v1' };
}

// Accept the two unambiguous encodings observed from local Chat. Preserve
// the original numeric token, including trailing zeros and large identifiers.
// The normal document parser still validates the complete result.
function modelDocument(body: string, exactCounts: boolean, word?: {name?: string; unit: string; values: CountSeries; pie: boolean}): unknown {
  const tokens = new WeakMap<unknown[], Map<string, string>>();
  const input = JSON.parse(body, function (this: unknown, key: string, value: unknown, context?: {source?: string}) {
    // Do not let JSON rounding turn a fractional model value into an exact count.
    if (exactCounts && key === 'value' && typeof value === 'number' && context?.source !== String(value)) throw new MissingDocumentChart();
    if (Array.isArray(this) && typeof value === 'number' && Number.isFinite(value) && context?.source) {
      let row = tokens.get(this);
      if (!row) tokens.set(this, row = new Map());
      row.set(key, context.source);
    }
    return value;
  });

  // Only a complete current Word request supplies independent checks for
  // these equivalent encodings. Never discard an unknown field or invent
  // a value. The closed schema and chart comparisons still run afterwards.
  if (word?.name && input?.filename === word.name) delete input.filename;
  if (Array.isArray(input?.blocks)) for (const block of input.blocks) {
    // A redundant type tag cannot change the requested style, labels or counts.
    if (word?.pie && block?.kind === 'pie' && block.style === 'pie') block.kind = 'chart';
    if (word && block?.kind === 'chart' && Array.isArray(block.values)) {
      for (const [index,point] of block.values.entries()) {
        const expected = word.values[index];
        if (expected && point?.label === expected.label && point.value === String(expected.value)) point.value = expected.value;
      }
    }
    if (word && block?.kind === 'table') {
      if (block.unit === word.unit) delete block.unit;
      if (Array.isArray(block.rows) && block.rows.length === word.values.length &&
          block.rows.every((r:unknown) => Array.isArray(r) && r.length === 1 && Array.isArray(r[0]) && r[0].length === 2)) {
        block.rows = block.rows.map((r:unknown[]) => r[0]);
      }
    }
    if (block?.kind === 'chart' && block.style === 'bar') delete block.style;
    if (block?.kind === 'table' && Array.isArray(block.rows)) for (const row of block.rows) {
      if (!Array.isArray(row)) continue;
      for (const [index, source] of tokens.get(row) ?? []) row[Number(index)] = source;
    }
  }
  return input;
}

type CountContext = readonly {role:string; content:string}[];
type CountSeries = Array<{label:string; value:number}>;
type SurveyCounts = {title?:string; values:CountSeries; subject?:string};
const surveyTitleClause = /\. use the title ([\p{L}\d -]{1,110})[.!]?$/iu;

// A single, explicit survey in the retained user turns can substantiate a
// second view of the same counts. Never search omitted history or borrow
// numbers from an assistant reply, a system summary or a formatting brief.
function retainedSurveyCounts(request: ChartRequest, context?: CountContext): SurveyCounts | undefined {
  if (!context || !request.table || request.minimum !== 1 || request.pie + request.bar !== 1 ||
      request.excludePie || request.excludeBar || request.unsupported) return;
  const users = context.filter(m => m.role === 'user').map(m => {
    const turn = m.content.trim();
    return turn.length <= 1024 && /\bwith\s+the\s+same\s+data\b/iu.test(turn) ? turn.replace(/\s+/gu,' ') : turn;
  });
  const latest = users.at(-1) ?? '';
  const limit = request.pie ? 6 : 10;
  const stated = statedSurvey(users, limit);
  if (stated) return stated;
  // A self-contained request supplies its own data. Keep the same strict
  // request grammar and numeric checks as the multi-turn case.
  const inline = latest.length <= 1024 && /^(.*\bsurvey with [^.!?]+)\.\s+(?:keep|use) (?:these |the )?(?:original )?counts?:\s*([^.!?]+)[.!]?$/iu.exec(latest);
  // A title can identify a previous survey but never supplies its numbers.
  const sameData = latest.length <= 1024 ? sameDataSurvey.exec(latest) : null;
  if (latest.length <= 1024 && titledSurveyCounts.test(latest)) {
    const direct = parseSurveyCounts([latest], limit);
    if (!direct) throw new MissingDocumentChart();
    return direct;
  }
  const counts = inline
    ? parseSurveyCounts(['Survey counts: ' + inline[2], inline[1] + ' of the counts.'], limit)
    : parseSurveyCounts(users, limit);
  // Omitting the title must not let two matching model blocks replace the
  // user's survey. Leave unrelated, non-survey conversions on their normal path.
  if (!counts && /\bwith the same data\b/iu.test(latest)) {
    if (sameData?.[1]) throw new MissingDocumentChart();
    for (let i = users.length - 2; i >= 0; i--) {
      const prior = users[i];
      if (/\bsurvey(?: recorded | counts?: |\.\s+include )/iu.test(prior) && /\d/u.test(prior)) {
        throw new MissingDocumentChart();
      }
      // A separate document with a new series replaces the subject. Edits
      // and requests for a different layout cannot reset a disputed survey.
      if (!/\b(?:survey|same data)\b/iu.test(prior) && /:[^:\d]*\d+[^:,]*,[^:\d]*\d/u.test(prior) &&
          generatedDocumentFormat(prior)) break;
    }
  }
  // Agreement between model blocks alone cannot establish the original user data.
  if (!counts && /\b(?:that|this|the) (?:same )?(?:[\p{L}\d-]+ )?survey\b/iu.test(latest) &&
      (inline || /\b(?:original counts|chart of (?:the )?(?:\w+ )?counts?)\b/iu.test(latest))) throw new MissingDocumentChart();
  return counts;
}

const sameDataSurvey = /^(?:(?:please|now),? ){0,2}(?:(?:can|could|would) you (?:please )?)?(?:create|make|prepare|generate|export) (?:a )?(?:pdf|word document|docx)(?: titled ([\p{L}\d-]+) (?:reading )?survey)? with the same data,\s*(?:(?:a )?(?:pie|bar)[ -]chart and (?:a )?table|(?:a )?table and (?:a )?(?:pie|bar)[ -]chart)[.!?]?$/iu;
const titledSurveyCounts = /^(?:create|make|generate) a (?:pdf|word document|docx) titled ([\p{L}\d-]+) (?:reading )?survey\.\s+include a table and a (?:bar|pie) chart of these results from ([1-9]\d{0,8}) people:\s*([^.!?]+)(?:\.\s+add one sentence explaining which (?:format|category|option) led)?[.!]?$/iu;

function parseCountSeries(text:string, maxItems:number, unit?:string):CountSeries | undefined {
  let qualified = 0;
  const values: CountSeries = [];
  for (const part of text.split(/,\s*(?:and\s+)?|\s+and\s+/iu)) {
    const item = /^([\p{L}][\p{L} -]{0,59}?)\s+(0|[1-9]\d{0,8})(?:\s+([a-zA-Z]+))?$/u.exec(part);
    if (item?.[3]) {
      if (item[3].toLowerCase() !== unit?.toLowerCase()) return;
      qualified++;
    }
    if (!item || values.some(v => v.label.toLowerCase() === item[1].toLowerCase())) return;
    values.push({label:item[1],value:Number(item[2])});
  }
  if (values.length < 2 || values.length > maxItems || (qualified && qualified !== values.length)) return;
  return values;
}

// A survey can be stated conversationally before the first export. Reuse
// the ordinary count validator, including the duplicate-label and size limits.
// Don't infer data from a previous assistant answer or from chart layout prose.
function statedSurvey(users:string[], limit:number):SurveyCounts | undefined {
  const follow = /^(?:(?:now|please),?\s+){0,2}(?:make|create|generate|export|prepare) (?:a )?(?:pdf|word document|docx) with the same table and (?:a )?(pie|bar)[ -]chart(?:\. (?:use|keep) the same title and the original counts)?[.!]?$/iu;
  const first = /^(?:(?:now|please),?\s+){0,2}(?:make|create|generate|export|prepare) (?:a )?(?:pdf|word document|docx) (?:about|for|of) (?:this|that) survey with (?:a )?table (?:of the counts )?and (?:a )?(pie|bar)[ -]chart(?:\. (?:title it|use the title) ([\p{L}\d -]{1,110}))?[.!]?$/iu;
  const latest = users.at(-1) ?? '';
  const sameTable = /\bsame table\b/iu.test(latest);
  if (!sameTable && !/\b(?:this|that) survey\b/iu.test(latest)) return;
  let start = users.length - 2;
  for (; start >= 0; start--) {
    // A newer source with its own numbers starts a different document.
    if (/\bsurvey (?:recorded |counts?: |\.\s+include )/iu.test(users[start])) return;
    if (/\bsurvey,\s*\d+\s+(?:people\s+)?(?:chose|picked|selected|preferred)\b/iu.test(users[start])) break;
  }
  if (start < 0) {
    if (sameTable && /\boriginal counts\b/iu.test(latest)) throw new MissingDocumentChart();
    return;
  }
  const chain = users.slice(start);
  if (chain.some(turn=>turn.length>1024)) throw new MissingDocumentChart();
  const data=/^for (?:the |our |my )?([\p{L}\d -]{1,90} survey),\s*([^.!?]+)(?:\. (?:reply|answer) (?:only )?with the total(?: number of (?:respondents|people))?(?: only)?)?[.!]?$/iu.exec(chain[0]);
  const layout=first.exec(chain[1]);
  if (!data || !layout || (layout[2] && layout[2].toLowerCase()!==data[1].toLowerCase())) throw new MissingDocumentChart();
  for(const turn of chain.slice(2)) {
    if (follow.exec(turn)?.[1].toLowerCase()!==layout[1].toLowerCase()) throw new MissingDocumentChart();
  }
  const parts=data[2].split(/,\s*(?:and\s+)?|\s+and\s+/iu).map(part=>{
    const item=/^(0|[1-9]\d{0,8}) (?:people )?(?:chose|picked|selected|preferred) ([\p{L}][\p{L} -]{0,59})$/iu.exec(part);
    if (!item) throw new MissingDocumentChart();
    return item[2]+' '+item[1];
  });
  const values = parseCountSeries(parts.join(', '),limit);
  if (!values) throw new MissingDocumentChart();
  return {values,subject:data[1].split(' ')[0].toLowerCase(),title:layout[2]};
}

function parseSurveyCounts(users:string[], maxItems:number): SurveyCounts | undefined {
  // A user may give the survey data in the first document request.
  // Only accept one fully specified source, with consistent units and total.
  let total: number | undefined;
  // Ignore ordinary conversation before a source, never a competing source.
  // Later turns must all be unmodified requests for the same counts.
  const titled = users.findIndex(turn => turn.length <= 1024 && titledSurveyCounts.test(turn));
  if (titled >= 0) {
    if (users.some(turn => /\bsurvey (?:recorded |counts?: )/iu.test(turn))) return;
    const initial = titledSurveyCounts.exec(users[titled])!;
    const items = initial[3].split(/,\s*(?:and\s+)?|\s+and\s+/iu);
    const units = items.filter(item => /\d people$/iu.test(item)).length;
    if (units && units !== items.length) return;
    total = Number(initial[2]);
    users = [initial[1] + ' Survey counts: ' + items.map(item => item.replace(/ people$/iu, '')).join(', '), ...users.slice(titled + 1)];
  }
  const start = users.findIndex(text => /\bsurvey (?:recorded |counts?: )/iu.test(text));
  if (start < 0 || (total === undefined && start >= users.length - 1)) return;
  users = users.slice(start);
  if (users.some(text => text.length > 1024)) return;
  const source = /^(?:(?:our|the|my) )?(?:([\p{L}\d-]+) )?survey (?:recorded |counts?: )([^.!?]+)(?:\.\s+(?:please )?repeat the (\w+) counts?(?: in order)?)?[.!]?$/iu.exec(users[0]);
  if (!source || (!source[3] && !/\bsurvey counts?: /iu.test(users[0]))) return;
  const values = parseCountSeries(source[2], maxItems);
  if (!values) return;
  if (total !== undefined && values.reduce((sum, item) => sum + item.value, 0) !== total) return;
  const n = countWords[values.length];
  const agrees = (word?:string) => !word || word.toLowerCase() === n || word === String(values.length);
  if (!agrees(source[3])) return;
  for (const turn of users.slice(1)) {
    const conversion = sameDataSurvey.exec(turn);
    if (conversion) {
      if (conversion[1] && conversion[1].toLowerCase() !== source[1]?.toLowerCase()) return;
      continue;
    }
    // Any intervening edit, other subject, second metric or extra data
    // makes the series unsuitable for filling a missing block.
    const target = /\b(?:about|of|for) (?:that|this|the) (?:same )?(?:([\p{L}\d-]+) )?survey with (.+)$/iu.exec(turn);
    if (!target || (target[1] && target[1].toLowerCase() !== source[1]?.toLowerCase())) return;
    const command = turn.slice(0,target.index);
    if (!/^(?:(?:please|now),? ){0,2}(?:(?:can|could|would) you (?:please )?)?(?:create|make|prepare|generate|export) (?:a )?(?:pdf|word document|docx) $/iu.test(command)) return;
    const parts = target[2].replace(surveyTitleClause,'');
    const pair = /^(?:a )?(?:table and (?:a )?(?:pie|bar)[ -]chart|(?:pie|bar)[ -]chart and (?:a )?table)/iu.exec(parts);
    if (!pair) return;
    const measure = /^(?: of (?:the )?(?:(\w+) )?counts?|\. (?:keep|use) (?:all )?(?:(\w+) )?categories and their original counts)[.!]?$/iu.exec(parts.slice(pair[0].length));
    if (!measure || !agrees(measure[1] ?? measure[2])) return;
  }
  return {values, subject:source[1]?.toLowerCase()};
}

// A supplied chart and table must agree row for row. A chart can
// supply a missing count table only with exact user corroboration.
function countBlocks(doc: StyledDocument, expected?: SurveyCounts): StyledDocumentBlock[] | undefined {
  const tables = doc.blocks.filter(block => block.kind === 'table');
  const charts = doc.blocks.filter(block => block.kind === 'chart');
  if (tables.length > 1 || charts.length > 1) return;
  const chart = charts[0];
  const blocks = [...doc.blocks];
  if (!tables.length) {
    if (!expected || !chart) return;
    const table = {kind:'table' as const, headers:['Category','Count'], rows:expected.values.map(v => [v.label,String(v.value)])};
    tables.push(table);
    blocks.splice(blocks.indexOf(chart),0,table);
  }
  const {headers,rows} = tables[0];
  const legacyPercentage = !expected && headers.length === 3 && chart && /^percentage$/iu.test(headers[2]);
  if (headers.length !== 2 && !legacyPercentage) return;
  // With a verified source, the first column describes the grouping (e.g. Channel).
  // Require the count unit and check every label and value against the user below.
  if (!/^count$/iu.test(headers[1])) return;
  const grouping = /^(?:format|category|group|option|item)$/iu.test(headers[0]) ||
    (expected && /^(?:channel|media type|medium|choice|label|response|preference|reading format)$/iu.test(headers[0]));
  if (!grouping) return;
  if (rows.length < 2 || rows.length > 10) return;
  const seen = new Set<string>();
  const values: Array<{ label:string; value:number }> = [];
  for (const [label, count] of rows) {
    const key = label.toLowerCase();
    if (!key || key.length > 60 || seen.has(key) || /\b(?:sum|total|subtotal|average)\b/iu.test(key)
      || !/^(?:0|[1-9]\d{0,8})$/u.test(count)) return;
    seen.add(key);
    values.push({label,value:Number(count)});
  }
  const matches = (series:CountSeries) => series.length === values.length &&
    series.every((v,i) => v.label === values[i].label && v.value === values[i].value);
  if ((chart && !matches(chart.values)) || (expected && !matches(expected.values))) throw new MissingDocumentChart();
  // A matching number could still represent a percentage, price or other unit.
  if (expected && chart && !chart.title.toLowerCase().split(/\s+/u).every(word =>
    word === expected.subject || /^(?:survey|counts?|categories|category|results?|distribution|by|format|of|responses?)$/u.test(word))) return;
  const series = {kind:'chart' as const, title:chart?.title ?? (headers[1] + ' by ' + headers[0]), values};
  return chart ? blocks.map(block => block === chart ? series : block) : [...blocks, series];
}

// Read only an explicit title on this turn's deliverable. Neither chart labels nor
// earlier messages specify the document title. Leave ambiguous prose to the model.
// Keep a safe single-component output name distinct from its printed title.
function namedWordOutput(text: string) {
  return /^(?:please\s+)?(?:create|make|write|prepare|generate)\s+(?:a\s+)?(?:word document|docx)\s+named\s+([a-z0-9][a-z0-9_-]{0,63}\.docx)\s+titled\s+/i.exec(text);
}

function requestedChatTitle(format: GeneratedDocumentFormat, text?: string, survey?: SurveyCounts): string | undefined {
  if (!text || (format !== 'pdf' && format !== 'docx')) return;
  const request = text.trim();
  // For unquoted titles only accept simple title words. Prose following the
  // title can specify a recipient or another instruction.
  const unquoted = (value?: string) => {
    const words = value?.trim().split(/ +/u);
    if (!words?.every(word => /^[\p{Lu}\d]/u.test(word) &&
        !/^(?:and|for|with|about|including|containing|using|without|named)$/iu.test(word))) return;
    return value?.trim();
  };
  if (survey && surveyTitleClause.test(request)) return unquoted(surveyTitleClause.exec(request)?.[1]);
  const start = (format === 'docx' ? namedWordOutput(request) : null) ?? /^(?:(?:please|now),?\s+){0,2}(?:(?:can|could|would) you (?:please )?)?(?:create|make|write|prepare|generate|export) (?:a )?(pdf|word document|docx) titled /iu.exec(request);
  if (!start || (start[1].toLowerCase() === 'pdf') !== (format === 'pdf')) return;
  const rest = request.slice(start[0].length);
  const title = /^(?:"([^"\r\n]{1,110})"|“([^”\r\n]{1,110})”|‘([^’\r\n]{1,110})’|([\p{L}\d][\p{L}\d -]{0,109}?))(?=\s+with the same data[,.]|\.\s+(?:include|add|show)\b|[.?]?$)/iu.exec(rest);
  if (!title || /\b(?:title|filename|file|name|save|rename|retitle)\b|\.(?:pdf|docx)\b/iu.test(rest.slice(title[0].length))) return;
  return (title[1] ?? title[2] ?? title[3])?.trim() || unquoted(title[4]);
}

const countUnit = /^(?:people|persons|participants|respondents|items|units|votes|pieces|boxes|cartons|packages|cases|batches|samples|attendees|households|orders)$/i;

// Check explicit declarations after pie normalization. Never infer units
// from descriptive titles, years or the names of the chart categories.
function chartTitleMatchesUnit(chart: Pick<SourceChart,'title'|'values'>, unit: string) {
  const expected = unit.toLowerCase();
  const singular = expected === 'people' ? 'person' :
    expected.replace(/(box|batch)es$/u,'$1').replace(/s$/u,'');
  const declarations = /\b(?:counts?\s*\(\s*([^)]*?)\s*\)|(number\s+of|counts?\s+in)\s+([\p{L}]+|[%\p{Sc}]))/giu;
  for (const match of chart.title.matchAll(declarations)) {
    const label = (match[1] ?? match[3]).toLowerCase().replace(/\s+/gu,' ');
    if (label === expected || label === singular) continue;
    if (match[1] !== undefined) {
      if (/^(?:[0-9]{4}|by \p{L}+(?: \p{L}+)*)$/u.test(label)) continue;
      const groups = label.split(/ (?:vs\.?|versus|and) /u);
      if (groups.length > 1 && groups.every(g => chart.values.some(v => v.label.toLowerCase() === g))) continue;
    }
    if (/^count/iu.test(match[2] ?? '') &&
        /^(?:january|february|march|april|may|june|july|august|september|october|november|december)$/u.test(label)) continue;
    return false;
  }
  return true;
}

// Read the entire series rather than cutting it off at the first dot.
// A decimal or a later correction must not become an apparent exact match.
function chartCountUnit(request: string) {
  const text = request.trim().replace(/\s+/gu,' ');
  const declarations = Array.from(text.matchAll(/\b(?:counts? in|(?:include|show|use) the unit) ([a-z]+)\b/gi), m => m[1]);
  const lists = [...text.matchAll(/\b(?:survey results *:|counts? in [a-z]+(?: are\b| *[.:])) */gi)];
  const first = lists[0];
  const tail = first && text.slice(first.index + first[0].length);
  // Unknown declarations must not hide a later verifiable unit.
  const unit = declarations.find(u => countUnit.test(u)) ?? (tail && /\d ([a-z]+)(?:,| and )/i.exec(tail)?.[1]);
  if (!unit || !countUnit.test(unit)) return;
  if (declarations.some(u => u.toLowerCase() !== unit.toLowerCase())) throw new MissingDocumentChart();
  // Preserve a stand-alone layout instruction. Without a complete source
  // the chart and table must already agree in their original, strict form.
  // A numeric source outside the supported syntax is not just layout.
  if (!lists.length && declarations.length === 1 && !/\p{N}/u.test(text) &&
      /(?:^|[.!?] )(?:please )?(?:include|show|use) the unit [a-z]+ in the table[.!]?$/i.test(text)) {
    return {unit,values:undefined};
  }
  if (!tail || lists.length !== 1) throw new MissingDocumentChart();
  // Allow a final layout instruction, but never silently omit another
  // measurement, a competing unit or an amendment after the list.
  const series = tail.replace(/\. (?:please )?(?:(?:include|show|use) (?:the unit [a-z]+ in the table|a (?:labell?ed )?table)|(?:put|add|include) a (?:short )?(?:summary|introduction|heading) (?:above|before) the table)[.!]?$/i,'')
    .replace(/[.!?]$/,'');
  const values = parseCountSeries(series,10,unit);
  if (!values) throw new MissingDocumentChart();
  return {unit,values};
}

// With no chart to cross-check, require a matching series in the current
// creation request or in the verified Word table for a direct conversion.
function tableOnlyUnit(format: GeneratedDocumentFormat, request: string, doc: StyledDocument, source?: CountTable) {
  if ((format !== 'docx' && format !== 'pdf') || !request || request.length > 1024 || doc.blocks.length !== 1) return;
  const table = doc.blocks[0];
  if (table.kind !== 'table' || table.headers.length !== 2 || !/^(?:counts?|number)$/i.test(table.headers[1])) return;
  if (source) {
    if (format !== 'pdf' || plainConversionFormat(request) !== 'pdf' || chartPdfConversion(request) ||
        tableLabel(table.headers[0]) !== tableLabel(source.headers[0]) || table.rows.length !== source.rows.length ||
        !table.rows.every(([label,n],i) => tableLabel(label) === tableLabel(source.rows[i][0]) && n === source.rows[i][1])) return;
    return {...table,headers:source.headers,rows:source.rows};
  }
  const text = request.trim().replace(/\s+/gu,' ').replace(/\. (?:do not include|no) charts?(?: or images?)?[.!]?$/i,'');
  const match = /^(.+?)(?: with |\. (?:include|show|add) )(?:only )?(?:a )?table of (?:(?:plain|raw|total) )?counts? in ([a-z]+)(?:[.:]| are) ([^.!?]+)[.!?]?$/i.exec(text);
  if (!match) return;
  const [,intro,unit,series] = match;
  if (!countUnit.test(unit)) return;
  // The title reader also accepts trailing instructions. A second table or
  // an earlier sentence could specify another unit for the same values.
  if (/[.!?]\s|\btables?\b|\bcounts? in\b/i.test(intro)) return;
  if (!/^(?:please )?(?:create|make|write|prepare|generate) (?:a )?(?:word document|docx|pdf)$/i.test(intro) &&
      !requestedChatTitle(format, intro)) return;
  const expected = parseCountSeries(series,TABLE_ROW_LIMIT,unit);
  if (!expected || table.rows.length !== expected.length ||
      !table.rows.every(([label,n],i) => tableLabel(label) === expected[i].label && n === String(expected[i].value))) return;
  return {...table, headers:[table.headers[0], 'Count ('+unit+')']};
}

export type DocumentStage = 'size' | 'json_parse' | 'schema' | 'chart_reconcile' | 'render' | 'verify';

export async function createGeneratedDocument(format: GeneratedDocumentFormat, modelText: string, signal?: AbortSignal,
  checkText?: (text: string) => void, options?: { onStage?: (stage: DocumentStage) => void; omitPageFooter?: true; charts?: ChartRequest; countContext?: CountContext; requestText?: string; sourceCharts?: readonly SourceChart[]; sourceCountTable?: CountTable }) {
  options?.onStage?.('size');
  if (modelText.length > 24000) throw new Error('Document description is too long.');
  options?.onStage?.('chart_reconcile');
  const requested = options?.charts;
  const counts = requested && retainedSurveyCounts(requested, options?.countContext);
  const request = options?.requestText ?? '';
  const declared = !options?.sourceCharts && requested?.table && requested.minimum === 1 ? chartCountUnit(request) : undefined;
  const word = format === 'docx' && declared?.values
    ? {unit:declared.unit, values:declared.values, pie:requested?.pie === 1 && requested.bar === 0, name:namedWordOutput(request.trim())?.[1]} : undefined;
  options?.onStage?.('json_parse');
  const output = word ? modelText.trim().replace(/^Here is the document[.:]\s*\n/i,'') : modelText.trim();
  const body = output.replace(/^```(?:json)?\s+([\s\S]*?)\s+```$/i, '$1');
  const input = modelDocument(body, !!counts || !!declared?.values, word);
  options?.onStage?.('schema');
  const { parseStyledDocument, renderStyledDocument } = await import('./styledDocuments.js');
  let doc = parseStyledDocument(input);
  const sourceTitle = format === 'pdf' ? options?.sourceCharts?.[0]?.documentTitle : undefined;
  const title = sourceTitle ?? requestedChatTitle(format, options?.requestText, counts) ?? counts?.title;
  if (title) {
    // A model may echo its file title as the first heading. Compare it before
    // replacing the title so this heading cannot reappear in the printed file.
    const first = doc.blocks[0];
    const original = doc.title.replace(format === 'pdf' ? /\.pdf$/iu : /\.docx$/iu,'').trim();
    const duplicate = doc.blocks.length > 1 && first.kind === 'heading' &&
      (first.text === doc.title || first.text === original);
    doc = parseStyledDocument({...doc,title,blocks:duplicate ? doc.blocks.slice(1) : doc.blocks});
  }
  options?.onStage?.('chart_reconcile');
  if (requested) {
    const source = options?.sourceCharts;
    const revision=pdfChartRevision(options?.requestText??'');
    if(revision&&!source?.length)throw new MissingDocumentChart();
    // Keep an explicit count unit in the matching table even when the model supplies only Count.
    if (declared) {
      const {unit,values:expected} = declared;
      const series=doc.blocks.filter(b=>b.kind==='chart');
      if (series.length !== 1 || !chartTitleMatchesUnit(series[0],unit)) throw new MissingDocumentChart();
      const values=series[0].values;
      const tables=doc.blocks.filter(b=>b.kind==='table');
      if (tables.length!==1 || !countTableMatches(tables[0].headers,tables[0].rows,values,unit) ||
          (!expected && tables[0].headers.length !== 2)) throw new MissingDocumentChart();
      const table=tables[0];
      const header = table.headers[1].trim().toLowerCase();
      const label = unit.toLowerCase();
      if (!['count','counts','number',label,'count ('+label+')','number of '+label].includes(header)) throw new MissingDocumentChart();
      // A model-generated table agreeing with its own chart is insufficient.
      // Check any explicit count list on this turn before assigning its unit.
      if (expected && (expected.length !== values.length ||
          expected.some((v,i)=>v.label!==values[i].label || v.value!==values[i].value))) throw new MissingDocumentChart();
      doc=parseStyledDocument({...doc,blocks:doc.blocks.map(b=>b===table?{...table,headers:[table.headers[0],'Count ('+unit+')',...table.headers.slice(2)],rows:values.map((v,i)=>[v.label,String(v.value),...table.rows[i].slice(2)])}:b)});
    }
    const explicit = source && options?.requestText && chartPdfConversion(options.requestText);
    // Count-table repair applies to new documents. It must never erase a
    // contradiction before comparing a conversion with its source.
    if (!explicit && (counts || (requested.allowCountSeries && !requested.excludeBar))) {
      const blocks = countBlocks(doc,counts);
      if (counts && !blocks) throw new MissingDocumentChart();
      if (blocks) doc = parseStyledDocument({...doc,blocks});
    }
    if (explicit && source && (source.length !== 1 || requested.minimum !== 1 || requested.pie + requested.bar !== 1)) {
      throw new MissingDocumentChart();
    }
    if (source?.length) {
      // A converted chart keeps the stored style only with the same labels and
      // values in order. A changed or missing series is refused, never repaired.
      const used = new Set<number>();
      const blocks = doc.blocks.map(b => {
        if ((explicit || source.length===1&&source[0].headers) && b.kind === 'table') {
          const {values, headers} = source[0];
          if (b.headers.length !== (headers?.length ?? 2) ||
              (headers?.length === 3 && !b.headers.every((h,i) => h === headers[i])) ||
              !countTableMatches(b.headers,b.rows,values)) throw new MissingDocumentChart();
          return headers ? {...b, headers: [...headers]} : b;
        }
        if (b.kind !== 'chart') return b;
        const index = source.findIndex((chart, i) => !used.has(i) && chart.values.length === b.values.length &&
          chart.values.every((v, k) => v.label === b.values[k].label && v.value === b.values[k].value));
        if (index < 0) throw new MissingDocumentChart();
        used.add(index);
        // Explicit styles still go through the normal checks below, including
        // the refusal of a pie when the user asked for bars.
        if(revision)return {kind:b.kind,title:source[index].title,values:b.values,...(revision==='pie'?{style:'pie' as const}:{})};
        if (explicit) return b;
        return source[index].style === 'pie' ? {...b,title:source[index].title, style: 'pie' as const}
          : {kind: b.kind, title: source[index].title, values: b.values};
      });
      if (used.size !== source.length) throw new MissingDocumentChart();
      try { doc = parseStyledDocument({...doc, blocks}); } catch { throw new MissingDocumentChart(); }
    }
    const charts = doc.blocks.filter(b => b.kind === 'chart');
    if (requested.table && !doc.blocks.some(block => block.kind === 'table')) throw new MissingDocumentChart();
    if (requested.unsupported || charts.length < requested.minimum) throw new MissingDocumentChart();
    const pies = charts.filter(c => c.style === 'pie').length;
    if (requested.pie > pies && requested.pie === charts.length && !requested.bar) {
      // Only the presentation is unambiguous here. Preserve each original label,
      // order and value. Revalidate every pie with the normal renderer limits.
      try {
        doc = parseStyledDocument({...doc,blocks:doc.blocks.map(b => b.kind === 'chart' ? {...b,style:'pie'} : b)});
      } catch { throw new MissingDocumentChart(); }
    } else if (pies < requested.pie || charts.length - pies < requested.bar) {
      throw new MissingDocumentChart();
    }
    if (doc.blocks.some(b => b.kind === 'chart' && (b.style === 'pie' ? requested.excludePie : requested.excludeBar))) {
      throw new MissingDocumentChart();
    }
  }
  if (!requested?.minimum && !options?.sourceCharts?.length && options?.requestText) {
    const table = tableOnlyUnit(format,options.requestText,doc,options.sourceCountTable);
    if (table) doc = parseStyledDocument({...doc,blocks:[table]});
  }
  const strings = (value: unknown): string[] => {
    if (typeof value === 'string') return [value];
    if (Array.isArray(value)) return value.flatMap(strings);
    return value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
  };
  checkText?.(strings(doc).join('\n'));
  signal?.throwIfAborted();
  const name = format === 'docx' && title ? namedWordOutput(options?.requestText?.trim() ?? '')?.[1] : undefined;
  const filename = generatedDocumentName(name ?? doc.title, format);
  const suffix = '.' + format;
  const stripTrailingExtensions = (raw: string) => {
    // Match trailing extensions on an NFKD-lowercased view, then slice the original string so
    // non-extension characters (ligatures, superscripts, Roman numerals, NBSP, fullwidth letters) stay intact.
    const originStart: number[] = [];
    let nfkd = '';
    for (let i = 0; i < raw.length; ) {
      const cp = raw.codePointAt(i)!;
      const ch = String.fromCodePoint(cp);
      const folded = ch.normalize('NFKD').toLowerCase();
      for (let j = 0; j < folded.length; j++) originStart.push(i);
      nfkd += folded;
      i += ch.length;
    }
    let end = nfkd.length;
    let stripped = false;
    while (true) {
      let probe = end;
      while (probe > 0 && /\s/.test(nfkd[probe - 1])) probe--;
      if (nfkd.slice(0, probe).endsWith(suffix)) {
        end = probe - suffix.length;
        stripped = true;
      } else {
        break;
      }
    }
    if (!stripped) return { text: raw, stripped: false };
    while (end > 0 && /\s/.test(nfkd[end - 1])) end--;
    const cut = end === 0 ? 0 : end >= originStart.length ? raw.length : originStart[end];
    return { text: raw.slice(0, cut).trim(), stripped: true };
  };
  // A title may repeat its own extension (including fullwidth variants after NFKD). Remove every trailing copy
  // so the printed title carries no extension, falling back to 'document' like generatedDocumentName does.
  const strippedTitle = stripTrailingExtensions(doc.title);
  if (strippedTitle.stripped) doc = {...doc, title: strippedTitle.text || 'document'};
  const first = doc.blocks[0];
  if ((format === 'pdf' || format === 'docx') && doc.blocks.length > 1 && first.kind === 'heading') {
    const strippedHeading = stripTrailingExtensions(first.text);
    const headingKey = (strippedHeading.text || (strippedHeading.stripped ? 'document' : '')).normalize('NFKD').trim().toLowerCase();
    const titleKey = doc.title.normalize('NFKD').trim().toLowerCase();
    if (headingKey === titleKey) {
      doc = {...doc, blocks:doc.blocks.slice(1)};
    }
  }
  options?.onStage?.('render');
  const bytes = format === 'pdf' || format === 'docx'
    ? await renderStyledDocument(format, doc, {omitPageFooter:options?.omitPageFooter})
    : await (await import('./officeDocumentOutput.js')).renderOfficeDocument(format, doc);
  signal?.throwIfAborted();
  options?.onStage?.('verify');
  return parseGeneratedDocument({ format, name: filename, sizeBytes: bytes.length, sha256: checksum(bytes), data: bytes.toString('base64') });
}
