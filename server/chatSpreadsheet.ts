import { CHAT_DOCUMENT_LIMITS } from '../shared/contracts/chatAttachments.js';
import { assertOfficeMainType, checkWorkbenchOfficeMarkup, DOCUMENT_RELATIONSHIP_NAMESPACES, ILLEGAL_XML_TEXT, rejectLossyWorkbenchSource,
  officeXmlChildren as children, officeXmlText as text, PACKAGE_RELATIONSHIP_NAMESPACES,
  parseOfficeXml as parseXml, readOfficeAttachmentParts, type OfficeXmlElement as Element } from './officeAttachmentXml.js';
import { checkExtraction } from './documentExtraction.js';

// XLSX cell extraction adapted from our Tools/Docs candidate 618d6bb.
// See docs/architecture-gates/2026-11-22-chat-xlsx-read.md for provenance.
const SHEET_NAMESPACES = new Set([
  'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  'http://purl.oclc.org/ooxml/spreadsheetml/main',
]);
const WORKBOOK_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  'application/vnd.ms-excel.sheet.main+xml',
]);
const METADATA_PARTS = new Set(['[Content_Types].xml', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml']);
const WORKSHEET_PART = /^xl\/worksheets\/[A-Za-z0-9_-]+\.xml$/;

type SpreadsheetCell = string | number | boolean | null;
type SpreadsheetSheet = { name: string; rows: SpreadsheetCell[][] };

const MAX_ROWS = 512;
const MAX_COLUMNS = 64;
const MAX_SHEETS = 8;
const SPREADSHEET_TEXT_LIMIT = CHAT_DOCUMENT_LIMITS.textChars;
const TABLE_BYTE_LIMIT = 192 * 1024;


function tableLimit(): never {
  throw new Error('The table exceeds its size limit.');
}
type TableBudget = { chars: number; bytes: number };
function admitJson(budget: TableBudget, data: string) {
  budget.chars += data.length;
  budget.bytes += Buffer.byteLength(data);
  if (budget.chars > SPREADSHEET_TEXT_LIMIT || budget.bytes > TABLE_BYTE_LIMIT) tableLimit();
}
function admitCell(budget: TableBudget, cell: SpreadsheetCell) {
  // Shared XLSX strings can be referenced repeatedly. Refuse before scanning or
  // encoding a value whose unescaped size alone would exhaust this response.
  if (typeof cell === 'string' && cell.length > SPREADSHEET_TEXT_LIMIT - budget.chars) tableLimit();
  if (cell !== null && typeof cell !== 'boolean' && !(typeof cell === 'number' && Number.isFinite(cell))
    && !(typeof cell === 'string' && !ILLEGAL_XML_TEXT.test(cell))) throw new Error('The table has an invalid cell value.');
  admitJson(budget, JSON.stringify(cell));
}
function badWorkbook(): never {
  throw new Error('The spreadsheet is malformed or uses an unsupported layout.');
}
function richText(element: Element | undefined) {
  return children(element, 't').map(text).join('') + children(element, 'r').flatMap(run => children(run, 't')).map(text).join('');
}
function externalSheet(): never {
  throw new Error('Only sheets embedded in the spreadsheet can be read.');
}
const ALLOWED_RELATIONSHIP_TYPES = new Set([...DOCUMENT_RELATIONSHIP_NAMESPACES].map(uri => `${uri}/worksheet`));

function readWorkbookParts(files: ReadonlyMap<string, Buffer>, workbench: boolean): SpreadsheetSheet[] {
  assertOfficeMainType(files, '/xl/workbook.xml', WORKBOOK_TYPES, 'XLSX');
  const book = parseXml(files.get('xl/workbook.xml'), 'workbook', SHEET_NAMESPACES);
  const relations = parseXml(files.get('xl/_rels/workbook.xml.rels'), 'Relationships', PACKAGE_RELATIONSHIP_NAMESPACES);
  const declared = children(children(book, 'sheets')[0], 'sheet');
  if (!declared.length || declared.length > MAX_SHEETS) tableLimit();
  const stringsFile = files.get('xl/sharedStrings.xml');
  const strings = stringsFile ? children(parseXml(stringsFile, 'sst', SHEET_NAMESPACES), 'si').map(richText) : [];
  if (strings.length > MAX_ROWS * MAX_COLUMNS) tableLimit();

  const sheets: SpreadsheetSheet[] = [];
  const names = new Set<string>();
  const budget = { chars: 2, bytes: 2 }; // outer array brackets
  for (const sheet of declared) {
    const name = sheet.attributes.get('name');
    if (!name || name.length > 31 || names.has(name.toLowerCase())) badWorkbook();
    names.add(name.toLowerCase());
    // Excel often picks its own prefix for the relationship namespace.
    const id = sheet.relationshipId;
    if (!id) badWorkbook();
    const rel = children(relations, 'Relationship').filter(node => node.attributes.get('Id') === id);
    if (rel.length !== 1) badWorkbook();
    const attributes = rel[0].attributes;
    const mode = attributes.get('TargetMode');
    if ((mode && mode !== 'Internal') || !ALLOWED_RELATIONSHIP_TYPES.has(attributes.get('Type') ?? '')) externalSheet();
    const rawTarget = attributes.get('Target') ?? '';
    const target = rawTarget.startsWith('/xl/') ? rawTarget.slice(1) : 'xl/' + rawTarget;
    if (!WORKSHEET_PART.test(target)) externalSheet();
    const worksheet = parseXml(files.get(target), 'worksheet', SHEET_NAMESPACES);
    if (workbench) checkWorkbenchOfficeMarkup(worksheet, element => {
      if (!SHEET_NAMESPACES.has(element.namespace)) return;
      const local = element.name.split(':').at(-1);
      if (local === 'f') return 'spreadsheet formulas';
      if (local === 'headerFooter' && element.content.length) return 'spreadsheet headers or footers';
      if (local === 'drawing' || local === 'legacyDrawing' || local === 'picture') return 'spreadsheet images or charts';
    });
    const cells = children(children(worksheet, 'sheetData')[0], 'row');
    if (cells.length > MAX_ROWS) tableLimit();
    if (sheets.length) admitJson(budget, ',');
    admitJson(budget, '{"name":' + JSON.stringify(name) + ',"rows":[]}');
    const rows: SpreadsheetCell[][] = [];
    function pushRow(values: SpreadsheetCell[]) {
      admitJson(budget, rows.length ? ',[]' : '[]');
      rows.push(values);
    }
    for (const [index, row] of cells.entries()) {
      const r = row.attributes.get('r') ?? String(index + 1);
      if (!/^[1-9]\d{0,2}$/.test(r)) tableLimit();
      const n = Number(r);
      if (n > MAX_ROWS || n <= rows.length) tableLimit();
      while (rows.length < n - 1) pushRow([]);
      const values: SpreadsheetCell[] = [];
      pushRow(values);
      function pushCell(value: SpreadsheetCell) {
        if (values.length) admitJson(budget, ',');
        admitCell(budget, value);
        values.push(value);
      }
      for (const node of children(row, 'c')) {
        const address = /^([A-Z]{1,3})([1-9]\d*)$/.exec(node.attributes.get('r') ?? '');
        let col = values.length;
        if (address) {
          if (Number(address[2]) !== n) badWorkbook();
          col = [...address[1]].reduce((acc, char) => acc * 26 + char.charCodeAt(0) - 64, 0) - 1;
        } else if (node.attributes.has('r')) badWorkbook();
        if (col < values.length || col >= MAX_COLUMNS) tableLimit();
        while (values.length < col) pushCell(null);
        const type = node.attributes.get('t') ?? 'n';
        const value = text(children(node, 'v')[0]);
        // Formula expressions are never interpreted. Only a cached value is data.
        if (type === 'inlineStr') pushCell(richText(children(node, 'is')[0]));
        else if (!value) pushCell(null);
        else if (type === 's') {
          const pointer = /^\d{1,5}$/.test(value) ? Number(value) : -1;
          if (pointer < 0 || pointer >= strings.length) badWorkbook();
          pushCell(strings[pointer]);
        } else if (type === 'b') {
          if (value !== '0' && value !== '1') badWorkbook();
          pushCell(value === '1');
        } else if (type === 'n') {
          const number = Number(value);
          if (!Number.isFinite(number)) badWorkbook();
          pushCell(number);
        } else if (type === 'str' || type === 'd' || type === 'e') pushCell(value);
        else badWorkbook();
      }
    }
    sheets.push({ name, rows });
  }
  return sheets;
}

/** Read only selected workbook XML by ordinal. No member is written to disk or opened as a file. */
export async function extractChatSpreadsheet(bytes: Buffer, signal: AbortSignal | undefined, deadline: number, workbench = false): Promise<string> {
  const { files, names, end } = await readOfficeAttachmentParts(bytes, path => METADATA_PARTS.has(path) || WORKSHEET_PART.test(path),
    MAX_SHEETS + METADATA_PARTS.size, signal, deadline);
  if (workbench && names.some(name => /^xl\/(?:drawings|media|charts)\//i.test(name))) rejectLossyWorkbenchSource('spreadsheet images or charts');
  const text = JSON.stringify(readWorkbookParts(files, workbench));
  if (text.length > SPREADSHEET_TEXT_LIMIT || Buffer.byteLength(text) > TABLE_BYTE_LIMIT) tableLimit();
  checkExtraction(signal, end);
  return text;
}

/** Optional model view of the validated, compact workbook. Keep the Workbench and
 * fallback envelope on their original arrays, including blank rows and cells. */
export function spreadsheetWithAddresses(text: string): string {
  const sheets: SpreadsheetSheet[] = JSON.parse(text);
  const columns = Array.from({ length: MAX_COLUMNS }, (_, index) => {
    let label = '';
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) label = String.fromCharCode(65 + (n - 1) % 26) + label;
    return label;
  });
  const labeled = JSON.stringify(sheets.map(sheet => ({
    name: sheet.name,
    rows: sheet.rows.map((row, r) => Object.fromEntries(row.map((value, c) => [columns[c] + (r + 1), value]))),
  })));
  return labeled.length <= SPREADSHEET_TEXT_LIMIT && Buffer.byteLength(labeled) <= TABLE_BYTE_LIMIT ? labeled : text;
}
