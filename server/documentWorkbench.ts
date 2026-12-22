import { createHash, randomUUID } from 'node:crypto';
import { CHAT_DOCUMENT_LIMITS, documentFilenameExtension } from '../shared/contracts/chatAttachments.js';
import { GENERATED_DOCUMENT_MIME, type GeneratedDocumentFormat } from '../shared/contracts/generatedDocument.js';
import { validateDocumentPayload } from './chatAttachmentValidation.js';
import { extractChatPresentation } from './chatPresentation.js';
import { extractChatSpreadsheet } from './chatSpreadsheet.js';
import * as conversations from './conversations.js';
import { extractDocument } from './documentExtraction.js';
import { createGeneratedDocument, generatedDocumentReference, parseGeneratedDocument, parseGeneratedDocumentEntry } from './generatedChatDocument.js';
import { readGeneratedDocument } from './generatedDocumentLibrary.js';
import { assertOfficeMainType, checkWorkbenchOfficeMarkup, officeXmlChildren, officeXmlText, PACKAGE_RELATIONSHIP_NAMESPACES, parseOfficeXml, readOfficeAttachmentParts, rejectLossyWorkbenchSource, type OfficeXmlElement } from './officeAttachmentXml.js';
import { parseStyledDocument, StyledDocumentError, type StyledDocumentBlock } from './styledDocuments.js';

const FORMATS = new Set(['.pdf', '.docx', '.xlsx', '.pptx', '.md', '.txt']);
const EDIT_LIMIT = 20_000;
const unavailable = () => new Error('The Workbench source is unavailable. Restore the chat or select another file.');
const changed = () => new Error('The document or chat changed. Inspect the source again before saving.');
type Selector = { access: conversations.ConversationAccess; conversationId: string; messageId: string; attachmentId?: string };
type Draft = Selector & { sha256: string; expectedRevision: number; title: string; text: string; format: GeneratedDocumentFormat };

function identity(value: unknown): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) throw unavailable();
  return value;
}
function selector(input: Record<string, unknown>, saving = false): Selector {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype) throw unavailable();
  const fields = ['access', 'conversationId', 'messageId', ...(Object.hasOwn(input, 'attachmentId') ? ['attachmentId'] : []),
    ...(saving ? ['sha256', 'expectedRevision', 'title', 'text', 'format'] : [])];
  if (Object.keys(input).length !== fields.length || fields.some(field => !Object.hasOwn(input, field))) throw unavailable();
  return { access: conversations.parseConversationAccess(input.access), conversationId: identity(input.conversationId), messageId: identity(input.messageId),
    ...(Object.hasOwn(input, 'attachmentId') ? { attachmentId: identity(input.attachmentId) } : {}) };
}
function request(input: Record<string, unknown>): Draft {
  const source = selector(input, true);
  if (typeof input.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.sha256) || typeof input.title !== 'string' ||
      typeof input.text !== 'string' || input.text.length > EDIT_LIMIT || typeof input.format !== 'string' || !Object.hasOwn(GENERATED_DOCUMENT_MIME, input.format)) {
    throw new Error('The edited document is invalid or exceeds its limits.');
  }
  return { ...source, sha256: input.sha256, expectedRevision: conversations.requireRevision(input.expectedRevision), title: input.title,
    text: input.text, format: input.format as GeneratedDocumentFormat };
}

function findSource(rows: conversations.StoredConversation[], choice: Selector) {
  const chats = rows.filter(chat => chat.id === choice.conversationId && (chat.experience ?? 'zeroos') === 'zeroos');
  const messages = chats.length === 1 ? chats[0].messages.filter(message => message.id === choice.messageId) : [];
  if (messages.length !== 1) throw unavailable();
  const message = messages[0];
  if (choice.attachmentId) {
    if (message.role !== 'user') throw unavailable();
    const files = message.attachments?.filter(file => file.id === choice.attachmentId && file.kind === 'file') ?? [];
    if (files.length !== 1 || !files[0].dataUrl || files[0].id.startsWith('lib1:') || !FORMATS.has(documentFilenameExtension(files[0].name))) throw unavailable();
    const { bytes, extension, sha256 } = validateDocumentPayload(files[0])!;
    return { chat: chats[0], bytes, name: files[0].name, extension, sha256 };
  }
  if (message.role !== 'assistant' || message.provenanceOrigin !== 'server-recorded' || !message.generatedDocument) throw unavailable();
  const document = parseGeneratedDocumentEntry(message.generatedDocument);
  return { chat: chats[0], document, name: document.name, extension: `.${document.format}`, sha256: document.sha256 };
}
async function currentSource(choice: Selector, guard: () => void) {
  guard();
  const { workspace, conversations: rows } = await conversations.servingConversations(choice.access, 'active');
  const source = findSource(rows, choice);
  guard();
  return { ...source, revision: workspace.revision };
}

function singleLineCell(value: string | number | boolean | null) {
  const text = String(value ?? '');
  if (/[\r\n\t]/.test(text)) throw new Error('The source has multiline or tabbed cells the Workbench cannot preserve.');
  return text;
}

function markdownTable(rows: string[][]): string {
  const escape = (value: string) => value.replaceAll('\\', '\\\\').replaceAll('|', '\\|')
    .replace(/^:?-+:?$/, separator => separator.replaceAll('-', '\\-'));
  return rows.map(row => `| ${row.map(escape).join(' | ')} |`).join('\n');
}

function workbookText(json: string): string {
  const sheets = JSON.parse(json) as { name: string; rows: (string | number | boolean | null)[][] }[];
  if (sheets.length !== 1) rejectLossyWorkbenchSource('multiple spreadsheet sheets');
  const [sheet] = sheets;
  const width = Math.max(0, ...sheet.rows.map(row => row.length));
  const rows = sheet.rows.map(row => Array.from({ length: width }, (_, i) => singleLineCell(row[i] ?? null)));
  if (!width || width > 6 || rows.length < 2 || rows.length > 25 ||
      rows[0].some(cell => !cell.trim() || cell.trim().length > 70)) rejectLossyWorkbenchSource('this spreadsheet table layout');
  return '## ' + sheet.name + '\n' + markdownTable(rows);
}
function presentationText(json: string): string {
  return (JSON.parse(json) as { slide: number; text: string }[])
    .map(record => `## Slide ${record.slide}${record.text ? `\n${record.text}` : ''}`).join('\n\n');
}

const WORD_NAMESPACES = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);
const WORD_TYPES = new Set(['application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml']);
const WORD_PARTS = new Set(['[Content_Types].xml', 'word/document.xml', 'word/styles.xml']);
const WORD_FOOTER_PART = 'word/footer1.xml';
const WORD_DOCUMENT_RELS = 'word/_rels/document.xml.rels';
const WORD_FOOTER_RELATIONSHIP = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer';
// Exact PAGE-only footer from the pinned DOCX renderer. Requalify this pin if its layout or dependency changes.
const WORD_PAGE_FOOTER_SHA256 = '022738adff559135e3baa8f1fecb74354b35683677306c11c01049956c0c495f';

async function wordText(bytes: Buffer, issued: boolean, signal: AbortSignal | undefined, deadline: number) {
  const parts = issued ? new Set([...WORD_PARTS, WORD_FOOTER_PART, WORD_DOCUMENT_RELS]) : WORD_PARTS;
  const { files, names } = await readOfficeAttachmentParts(bytes, part => parts.has(part), parts.size, signal, deadline);
  assertOfficeMainType(files, '/word/document.xml', WORD_TYPES, 'DOCX');
  if (names.some(name => /^word\/(?:media|embeddings)\//i.test(name))) rejectLossyWorkbenchSource('Word images or embedded objects');
  if (names.some(name => /^word\/header[^/]*\.xml$/i.test(name))) rejectLossyWorkbenchSource('Word headers or footers');
  const footerNames = names.filter(name => /^word\/footer[^/]*\.xml$/i.test(name));
  let standardFooterId: string | undefined;
  if (footerNames.length) {
    const footer = files.get(WORD_FOOTER_PART);
    if (!issued || footerNames.length !== 1 || footerNames[0] !== WORD_FOOTER_PART || !footer ||
        createHash('sha256').update(footer).digest('hex') !== WORD_PAGE_FOOTER_SHA256)
      rejectLossyWorkbenchSource('Word headers or footers');
    const relationships = parseOfficeXml(files.get(WORD_DOCUMENT_RELS), 'Relationships', PACKAGE_RELATIONSHIP_NAMESPACES);
    const relationshipsById = officeXmlChildren(relationships, 'Relationship');
    const footers = relationshipsById.filter(node => node.attributes.get('Type')?.endsWith('/footer'));
    const attrs = footers[0]?.attributes;
    const footerId = attrs?.get('Id');
    if (!footerId || footers.length !== 1 || attrs?.get('Type') !== WORD_FOOTER_RELATIONSHIP ||
        attrs.get('Target') !== 'footer1.xml' || attrs.has('TargetMode') ||
        relationshipsById.filter(node => node.attributes.get('Id') === footerId).length !== 1 ||
        names.filter(name => name === WORD_DOCUMENT_RELS).length !== 1)
      rejectLossyWorkbenchSource('Word headers or footers');
    standardFooterId = footerId;
  }
  const document = parseOfficeXml(files.get('word/document.xml'), 'document', WORD_NAMESPACES);
  const body = officeXmlChildren(document, 'body')[0];
  const local = (element: OfficeXmlElement) => element.name.split(':').at(-1);
  const property = (element: OfficeXmlElement, name: string) =>
    [...element.attributes].find(([key]) => key.split(':').at(-1) === name)?.[1];
  const styleFile = files.get('word/styles.xml');
  const styles = new Map<string, { parent?: string; list: boolean }>();
  if (styleFile) for (const style of officeXmlChildren(parseOfficeXml(styleFile, 'styles', WORD_NAMESPACES), 'style')) {
    const id = property(style, 'styleId');
    if (id) {
      const basedOn = officeXmlChildren(style, 'basedOn')[0];
      styles.set(id, { parent: basedOn && property(basedOn, 'val'),
        list: officeXmlChildren(officeXmlChildren(style, 'pPr')[0], 'numPr').length > 0 });
    }
  }
  function usesListStyle(name: string) {
    const seen = new Set<string>();
    let current: string | undefined = name;
    while (current) {
      if (/^List(?:Paragraph|Bullet|Number)/i.test(current)) return true;
      if (seen.has(current) || seen.size >= 64) rejectLossyWorkbenchSource('this Word style hierarchy');
      seen.add(current);
      const style = styles.get(current);
      if (!style && seen.size > 1 && !/^(?:Normal|DefaultParagraphFont)$/i.test(current))
        rejectLossyWorkbenchSource('this Word style hierarchy');
      if (style?.list) return true;
      current = style?.parent;
    }
    return false;
  }
  let standardFooterReferences = 0;
  checkWorkbenchOfficeMarkup(document, element => {
    const name = local(element);
    if (name === 'AlternateContent' || name === 'oMath' || name === 'oMathPara') return 'Word alternate or mathematical content';
    if (!WORD_NAMESPACES.has(element.namespace)) return;
    if (name === 'drawing' || name === 'pict' || name === 'object') return 'Word images or embedded objects';
    if (name === 'numPr') return 'Word lists';
    if (name === 'pStyle') {
      const style = property(element, 'val') ?? '';
      if (usesListStyle(style)) return 'Word lists';
    }
    if (name === 'headerReference') return 'Word headers or footers';
    if (name === 'footerReference') {
      standardFooterReferences += 1;
      if (!standardFooterId || element.relationshipId !== standardFooterId ||
          element.attributes.get('w:type') !== 'default' || standardFooterReferences !== 1) return 'Word headers or footers';
    }
    if (name === 'fldSimple' || name === 'fldChar' || name === 'instrText') return 'Word fields or formulas';
  });
  if (standardFooterId && standardFooterReferences !== 1) rejectLossyWorkbenchSource('Word headers or footers');
  function paragraphText(paragraph: OfficeXmlElement) {
    const parts: string[] = [];
    const add = (element: OfficeXmlElement) => {
      for (const child of element.content) {
        if (typeof child === 'string' || child.namespace !== paragraph.namespace) continue;
        switch (local(child)) {
          case 't': parts.push(officeXmlText(child)); break;
          case 'br': case 'cr': parts.push('\n'); break;
          case 'tab': parts.push('\t'); break;
          case 'r': case 'hyperlink': case 'fldSimple': case 'ins': case 'smartTag': case 'sdt': case 'sdtContent': add(child); break;
        }
      }
    };
    add(paragraph);
    return parts.join('');
  }
  const blocks: string[] = [];
  for (const element of body?.content ?? []) {
    if (typeof element === 'string' || element.namespace !== body!.namespace) continue;
    if (local(element) === 'p') {
      const style = officeXmlChildren(officeXmlChildren(element, 'pPr')[0], 'pStyle')[0];
      const prefix = style?.name.includes(':') ? style.name.split(':')[0] : 'w';
      const heading = /^Heading([1-6])$/i.exec(style?.attributes.get(`${prefix}:val`) ?? '');
      const text = paragraphText(element);
      if (text.trim()) blocks.push((heading ? `${'#'.repeat(Number(heading[1]))} ` : '') + text);
    } else if (local(element) === 'tbl') {
      const rows = officeXmlChildren(element, 'tr').map(row => officeXmlChildren(row, 'tc').map(cell => {
        if (officeXmlChildren(cell, 'tbl').length) throw new Error('The source layout is too complex to edit in the Workbench without changing it.');
        return singleLineCell(officeXmlChildren(cell, 'p').map(paragraphText).filter(value => value.length).join('\n'));
      }));
      if (rows.length < 2) rejectLossyWorkbenchSource('this Word table layout');
      blocks.push(markdownTable(rows));
    }
  }
  return blocks.join('\n\n');
}

export async function inspectWorkbenchSource(input: Record<string, unknown>, guard: () => void, signal?: AbortSignal) {
  const choice = selector(input);
  const source = await currentSource(choice, guard);
  const bytes = source.document ? Buffer.from((await readGeneratedDocument(source.document, guard)).data, 'base64') : source.bytes;
  const deadline = Date.now() + CHAT_DOCUMENT_LIMITS.documentMs;
  let text: string;
  if (source.extension === '.xlsx') text = workbookText(await extractChatSpreadsheet(bytes, signal, deadline, true));
  else if (source.extension === '.pptx') text = presentationText(await extractChatPresentation(bytes, signal, deadline, true));
  else if (source.extension === '.docx') text = await wordText(bytes, !!source.document, signal, deadline);
  else if (source.extension === '.pdf') throw new Error('The Workbench cannot safely preserve images, lists or headers in PDFs. Choose a Word or text source.');
  else text = await extractDocument(bytes, source.extension, { bytes: CHAT_DOCUMENT_LIMITS.itemBytes,
    chars: EDIT_LIMIT, timeoutMs: CHAT_DOCUMENT_LIMITS.documentMs, chat: true }, signal, deadline);
  if (source.extension === '.md' && /!\[[^\]\n]*\]|\b<img[\s>]/i.test(text)) rejectLossyWorkbenchSource('Markdown images');
  if (source.extension === '.md' && /^\s{0,3}(?:[-*+]|\d{1,9}[.)])\s+\S/m.test(text)) rejectLossyWorkbenchSource('Markdown lists');
  if (!text.trim() || text.length > EDIT_LIMIT) throw new Error('The source is empty or too large to edit in the Workbench.');
  const title = Array.from(source.name.slice(0, -source.extension.length).replace(/[-_]+/g, ' ').trim()).slice(0, 100).join('') || 'Document';
  try {
    workbenchDescription(title, text);
  } catch (error) {
    if (!(error instanceof StyledDocumentError)) throw error;
    throw new Error('The source layout is too complex to edit in the Workbench without changing it.');
  }
  const again = await currentSource(choice, guard);
  if (again.sha256 !== source.sha256 || again.revision !== source.revision) throw changed();
  return { name: source.name, title, text, sha256: source.sha256, revision: source.revision };
}

function cells(line: string): string[] {
  const result: string[] = [];
  let current = '';
  for (let i = 1; i < line.length; i++) {
    if (line[i] === '\\' && ['|', '\\', '-'].includes(line[i + 1])) current += line[++i];
    else if (line[i] === '|') { result.push(current.trim()); current = ''; }
    else current += line[i];
  }
  return result;
}
function workbenchBlocks(value: string): StyledDocumentBlock[] {
  const blocks: StyledDocumentBlock[] = [];
  let paragraph: string[] = [];
  let table: string[][] = [];
  const flushText = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', text: paragraph.join('\n') });
    paragraph = [];
  };
  const flushTable = () => {
    if (table.length > 1) blocks.push({ kind: 'table', headers: table[0], rows: table.slice(1) });
    else if (table.length) paragraph.push(table[0].join(' / '));
    table = [];
  };
  for (const line of value.replace(/\r\n?/g, '\n').split('\n').map(line => line.trim())) {
    if (line.startsWith('|') && line.endsWith('|')) {
      flushText();
      const divider = table.length === 1 && line.slice(1, -1).split('|').every(cell => /^\s*:?-+:?\s*$/.test(cell));
      if (!divider) table.push(cells(line));
      continue;
    }
    flushTable();
    const heading = /^#{1,6}\s+(\S.*)$/.exec(line)?.[1];
    if (heading || !line) flushText();
    if (heading) blocks.push({ kind: 'heading', text: heading });
    else if (line) {
      const length = paragraph.reduce((n, item) => n + item.length + 1, 0);
      if (paragraph.length === 32 || length + line.length > 1800) flushText();
      for (let offset = 0, chars = Array.from(line); offset < chars.length; offset += 900) {
        if (offset) flushText();
        paragraph.push(chars.slice(offset, offset + 900).join(''));
      }
    }
  }
  flushTable();
  flushText();
  return blocks;
}

function workbenchDescription(title: string, text: string) {
  const description = JSON.stringify(parseStyledDocument({ title, blocks: workbenchBlocks(text) }));
  if (description.length > 24_000) throw new StyledDocumentError('The edited document exceeds its description limit.');
  return description;
}

export async function saveWorkbenchVersion(input: Record<string, unknown>, guard: () => void,
  checkDocumentText: (text: string) => void, signal?: AbortSignal) {
  const draft = request(input);
  const selection = { access: draft.access, conversationId: draft.conversationId, messageId: draft.messageId,
    ...(draft.attachmentId === undefined ? {} : { attachmentId: draft.attachmentId }) };
  const source = await inspectWorkbenchSource(selection, guard, signal);
  if (source.sha256 !== draft.sha256 || source.revision !== draft.expectedRevision) throw changed();
  signal?.throwIfAborted();
  const description = workbenchDescription(draft.title, draft.text);
  let checkedText = '';
  const generated = await createGeneratedDocument(draft.format, description, signal, text => {
    checkDocumentText(text);
    checkedText = text;
  });
  const stem = generated.name.slice(0, -(draft.format.length + 1)).slice(0, 44).replace(/-+$/, '');
  const file = parseGeneratedDocument({ ...generated, name: `${stem}-v${draft.expectedRevision + 1}.${draft.format}` });
  const now = Date.now();
  const user: conversations.StoredMessage = { id: `workbench_${randomUUID()}`, role: 'user', content: `Save a new version of ${source.name}.`, createdAt: now };
  const fence = () => { signal?.throwIfAborted(); guard(); checkDocumentText(checkedText); };
  fence();
  const messageId = `reply_${randomUUID()}`;
  const committed = await conversations.publishWorkbenchVersion({
    access: draft.access, conversationId: draft.conversationId, expectedRevision: draft.expectedRevision, user, file, check: fence,
    assistant: { id: messageId, role: 'assistant', capability: 'chat', content: `Saved a new version of ${source.name}.`, createdAt: now },
    verifySource: async current => {
      const observed = findSource(current.conversations, draft);
      if (observed.sha256 !== draft.sha256) throw changed();
      if (observed.document) await readGeneratedDocument(observed.document, fence);
    },
  });
  return { file: generatedDocumentReference(file), location: { experience: 'zeroos' as const, conversationId: draft.conversationId, messageId }, revision: committed.revision };
}
