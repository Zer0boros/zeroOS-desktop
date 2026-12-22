import { CHAT_DOCUMENT_LIMITS } from '../shared/contracts/chatAttachments.js';
import { inspectArchive, readArchiveMembers } from './archiveEngine.js';
import { ARCHIVE_LIMITS } from './archivePolicy.js';

// Bounded XML and local OOXML part selection, shared by existing Chat attachment readers.
// The XLSX parser's first-party origin is recorded in docs/architecture-gates/2026-11-22-chat-xlsx-read.md.
export const DOCUMENT_RELATIONSHIP_NAMESPACES = new Set([
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'http://purl.oclc.org/ooxml/officeDocument/relationships',
]);
export const PACKAGE_RELATIONSHIP_NAMESPACES = new Set(['http://schemas.openxmlformats.org/package/2006/relationships']);
const CONTENT_TYPE_NAMESPACES = new Set(['http://schemas.openxmlformats.org/package/2006/content-types']);
export const ILLEGAL_XML_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\uD800-\uDFFF\uFFFE\uFFFF]/u;
const OFFICE_PART_BYTES = 4 * 1024 * 1024;

export function officeAttachmentLimit(): never {
  throw new Error('The Office document exceeds its size limit.');
}
export type OfficeXmlElement = {
  name: string; namespace: string; relationshipId?: string;
  attributes: Map<string, string>; content: (OfficeXmlElement | string)[];
  declarations: Array<[string, string | undefined]>;
};
export function badOfficeAttachment(): never {
  throw new Error('The Office document is malformed or uses an unsupported layout.');
}
function decodeXml(value: string) {
  if (/&(?!amp;|lt;|gt;|quot;|apos;|#\d{1,7};|#x[\da-fA-F]{1,6};)/.test(value)) badOfficeAttachment();
  return value.replace(/&(amp|lt|gt|quot|apos|#\d{1,7}|#x[\da-fA-F]{1,6});/g, (_, entity: string) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    const hex = entity.startsWith('#x');
    const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (code > 0x10ffff) badOfficeAttachment();
    const text = String.fromCodePoint(code);
    if (ILLEGAL_XML_TEXT.test(text)) badOfficeAttachment();
    return text;
  });
}
export function parseOfficeXml(raw: Buffer | undefined, rootName: string, allowedNamespaces: ReadonlySet<string>): OfficeXmlElement {
  if (!raw?.length || raw.length > 1_048_576) badOfficeAttachment();
  let source: string;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(raw); }
  catch { return badOfficeAttachment(); }
  if (ILLEGAL_XML_TEXT.test(source)) badOfficeAttachment();
  const stack: OfficeXmlElement[] = [];
  const namespaces = new Map([['xml', 'http://www.w3.org/XML/1998/namespace']]);
  function restoreNamespaces(element: OfficeXmlElement) {
    for (const [prefix, previous] of element.declarations) {
      if (previous === undefined) namespaces.delete(prefix);
      else namespaces.set(prefix, previous);
    }
  }
  const token = /<!--[\s\S]*?-->|<\?xml\s[^?]*\?>|<\/?[A-Za-z_][\w.:-]*(?:[^<>"']|"[^"<]*"|'[^'<]*')*>|[^<]+/gy;
  let root: OfficeXmlElement | undefined;
  let count = 0;
  while (token.lastIndex < source.length) {
    const offset = token.lastIndex;
    const match = token.exec(source);
    if (!match) badOfficeAttachment();
    const part = match[0];
    if (part.startsWith('<!--')) continue;
    if (part.startsWith('<?xml')) { if (offset !== 0) badOfficeAttachment(); continue; }
    if (!part.startsWith('<')) {
      if (stack.length) stack.at(-1)!.content.push(decodeXml(part));
      else if (part.trim()) badOfficeAttachment();
      continue;
    }
    const closing = part.startsWith('</');
    const empty = part.endsWith('/>');
    const parsed = /^<\/?([A-Za-z_][\w.:-]*)([\s\S]*?)\/?>$/.exec(part);
    if (!parsed) badOfficeAttachment();
    const [, name, tail] = parsed;
    if (closing) {
      const element = stack.pop();
      if (tail.trim() || element?.name !== name) badOfficeAttachment();
      restoreNamespaces(element);
      continue;
    }
    if (++count > 45_000 || stack.length >= 64) officeAttachmentLimit();
    const element: OfficeXmlElement = { name, namespace: '', attributes: new Map(), content: [], declarations: [] };
    const attribute = /\s+([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gy;
    while (attribute.lastIndex < tail.length && tail.slice(attribute.lastIndex).trim()) {
      const field = attribute.exec(tail);
      if (!field || element.attributes.has(field[1]) || element.attributes.size === 64) badOfficeAttachment();
      const key = field[1];
      const value = decodeXml(field[2] ?? field[3]);
      element.attributes.set(key, value);
      if (key === 'xmlns' || key.startsWith('xmlns:')) {
        const prefix = key === 'xmlns' ? '' : key.slice(6);
        if (prefix === 'xmlns' || (prefix === 'xml' && value !== namespaces.get('xml'))) badOfficeAttachment();
        element.declarations.push([prefix, namespaces.get(prefix)]);
        namespaces.set(prefix, value);
      }
    }
    const [prefix, localName, extra] = name.split(':');
    if (extra !== undefined) badOfficeAttachment();
    element.namespace = namespaces.get(localName ? prefix : '') ?? '';
    if (localName && !element.namespace) badOfficeAttachment();
    for (const [key, value] of element.attributes) {
      const [attributePrefix, attributeName, remainder] = key.split(':');
      if (remainder !== undefined) badOfficeAttachment();
      if (attributeName !== 'id' || !DOCUMENT_RELATIONSHIP_NAMESPACES.has(namespaces.get(attributePrefix) ?? '')) continue;
      if (element.relationshipId !== undefined) badOfficeAttachment();
      element.relationshipId = value;
    }
    const parent = stack.at(-1);
    if (parent) parent.content.push(element);
    else if (!root) root = element;
    else badOfficeAttachment();
    if (!empty) stack.push(element);
    else restoreNamespaces(element);
  }
  if (stack.length || !root || root.name.split(':').at(-1) !== rootName || !allowedNamespaces.has(root.namespace)) badOfficeAttachment();
  return root;
}
export function officeXmlChildren(parent: OfficeXmlElement | undefined, name: string, namespace = parent?.namespace): OfficeXmlElement[] {
  return parent?.content.filter((item): item is OfficeXmlElement => typeof item !== 'string' && item.namespace === namespace && item.name.split(':').at(-1) === name) ?? [];
}
export function officeXmlText(element: OfficeXmlElement | undefined) {
  return element?.content.filter((item): item is string => typeof item === 'string').join('') ?? '';
}

export function assertOfficeMainType(parts: ReadonlyMap<string, Buffer>, path: string, allowed: ReadonlySet<string>, format: string) {
  const types = parseOfficeXml(parts.get('[Content_Types].xml'), 'Types', CONTENT_TYPE_NAMESPACES);
  const entries = officeXmlChildren(types, 'Override').filter(part => part.attributes.get('PartName') === path);
  if (entries.length !== 1 || !allowed.has(entries[0].attributes.get('ContentType') ?? '')) {
    throw new Error(`The file does not declare an ${format} document type.`);
  }
}

/** Read exact allowed XML parts by ordinal. Never extract members to disk or follow paths. */
export async function readOfficeAttachmentParts(bytes: Buffer, allow: (path: string) => boolean,
  maxParts: number, signal: AbortSignal | undefined, deadline: number) {
  const end = Math.min(deadline, Date.now() + CHAT_DOCUMENT_LIMITS.documentMs);
  const inventory = await inspectArchive(bytes, signal, end);
  if (inventory.format !== 'zip') badOfficeAttachment();
  let count = 0;
  let selectedBytes = 0;
  const entries = inventory.entries.map(entry => {
    if (!allow(entry.normalizedDisplayName)) return { ...entry, status: 'unsupported' as const };
    if (entry.type !== 'file' || entry.encrypted || entry.size === null) badOfficeAttachment();
    selectedBytes += entry.size;
    if (++count > maxParts || entry.size > ARCHIVE_LIMITS.memberBytes || selectedBytes > OFFICE_PART_BYTES) officeAttachmentLimit();
    return { ...entry, status: 'readable' as const };
  });
  const parts = await readArchiveMembers(bytes, { ...inventory, entries }, signal, end);
  return { files: new Map([...parts].map(([ordinal, data]) => [entries[ordinal].normalizedDisplayName, data])),
    names: entries.filter(entry => entry.type === 'file').map(entry => entry.normalizedDisplayName), end };
}

export function rejectLossyWorkbenchSource(feature: string): never {
  throw new Error('The Workbench cannot preserve ' + feature + ' in this source.');
}

export function checkWorkbenchOfficeMarkup(element: OfficeXmlElement, classify: (element: OfficeXmlElement) => string | undefined) {
  const feature = classify(element);
  if (feature) rejectLossyWorkbenchSource(feature);
  for (const child of element.content) if (typeof child !== 'string') checkWorkbenchOfficeMarkup(child, classify);
}
