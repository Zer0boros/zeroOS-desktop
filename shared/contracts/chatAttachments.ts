/** Small conversation documents. These are data, never instruction authority. */
export const CHAT_DOCUMENT_LIMITS = Object.freeze({ count: 4, itemBytes: 1024 * 1024, totalBytes: 2 * 1024 * 1024,
  saveBytes: 47 * 1024 * 1024, textChars: 65_536, totalTextChars: 131_072, documentMs: 10_000, selectionMs: 20_000,
  envelopeTokens: 24_576 });
/** Filename routing hints for bounded, untrusted Chat text; never executable inputs. */
export const CHAT_SOURCE_TEXT_EXTENSIONS: readonly string[] = Object.freeze([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rb', '.php',
  '.sh', '.bash', '.zsh', '.fish', '.ps1', '.c', '.h', '.cc', '.cpp', '.cxx', '.hpp',
  '.cs', '.java', '.kt', '.kts', '.go', '.rs', '.swift', '.css', '.scss', '.sass', '.less',
  '.xml', '.svg', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.env.example',
  '.sql', '.graphql', '.gql', '.vue', '.svelte',
]);
const sourceMimes = ['text/plain', 'application/javascript', 'application/x-javascript', 'application/ecmascript',
  'application/typescript', 'application/x-typescript', 'application/x-python-code', 'application/x-python',
  'application/x-ruby', 'application/x-php', 'application/x-sh', 'application/x-shellscript',
  'application/xml', 'image/svg+xml', 'application/yaml', 'application/x-yaml', 'application/toml',
  'application/sql', 'application/graphql'];
const mimes: Readonly<Record<string, readonly string[]>> = Object.freeze({
  ...Object.fromEntries(CHAT_SOURCE_TEXT_EXTENSIONS.map(extension => [extension, sourceMimes])),
  '.rar': ['application/vnd.rar', 'application/x-rar-compressed', 'application/x-rar'], '.zip': ['application/zip', 'application/x-zip-compressed'], '.pdf': ['application/pdf'], '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  '.xlsx': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  '.pptx': ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  '.txt': ['text/plain'], '.md': ['text/markdown', 'text/plain'], '.markdown': ['text/markdown', 'text/plain'],
  '.csv': ['text/csv', 'application/csv'], '.json': ['application/json', 'text/json'], '.html': ['text/html'], '.htm': ['text/html'],
});
export const CHAT_DOCUMENT_EXTENSIONS = Object.freeze(Object.keys(mimes));
/** Callers supply a plain filename or an already-normalized archive basename. */
export function documentFilenameExtension(name: string): string {
  if (name === 'Makefile' || name === 'Dockerfile') return '.txt';
  const lower = name.toLowerCase();
  if (lower.endsWith('.env.example')) return '.env.example';
  const dot = lower.lastIndexOf('.');
  return dot < 0 ? '' : lower.slice(dot);
}
export type DocumentAttachment = { id: string; name: string; kind: 'image' | 'file'; dataUrl?: string };
export type LibraryReference = { sourceId: string; sha256: string };
export type AttachmentSelectionDescriptor = { messageId: string; attachmentId: string; transportSha256: string };
export type DocumentSelection = { messageId: string; current: boolean; attachments: DocumentAttachment[] };
export function parseLibraryReference(id: string): LibraryReference | null {
  if (!id.startsWith('lib1:')) return null;
  const match = /^lib1:([A-Za-z0-9_-]{1,128}):([a-f0-9]{64})$/.exec(id);
  if (!match) throw new Error('The selected Library reference is malformed. Select it again.');
  return { sourceId: match[1], sha256: match[2] };
}
export function libraryAttachmentId(sourceId: string, sha256: string): string {
  const id = `lib1:${sourceId}:${sha256}`; parseLibraryReference(id); return id;
}
export function documentExtension(name: string, mime = ''): string {
  if (!name || name.length > 240 || /[\u0000-\u001f\u007f/\\]/.test(name) || name === '.' || name === '..') throw new Error('Document filename must be a plain name of 1–240 characters.');
  const extension = documentFilenameExtension(name);
  if (!mimes[extension]) throw new Error('Unsupported document format. Use a supported document, source/config text file or ZIP/RAR archive.');
  const normalized = mime.toLowerCase();
  const sourceText = CHAT_SOURCE_TEXT_EXTENSIONS.includes(extension) || name === 'Makefile' || name === 'Dockerfile';
  // Browsers can label TypeScript as MPEG transport stream; bytes still pass the text detector.
  const sourceMime = sourceText && (normalized.startsWith('text/') || sourceMimes.includes(normalized)
    || (extension === '.ts' && normalized === 'video/mp2t'));
  if (normalized && normalized !== 'application/octet-stream' && !mimes[extension].includes(normalized) && !sourceMime) throw new Error('Document filename and media type do not match.');
  return extension;
}
export function validateDocumentFile(name: string, mime: string, size: number): string {
  const extension = documentExtension(name, mime);
  if (!Number.isSafeInteger(size) || size < 1 || size > CHAT_DOCUMENT_LIMITS.itemBytes) throw new Error('Documents must contain 1 byte to 1 MiB each.');
  return extension;
}
/** Inspect length before any decoded allocation. Decoding/content validation is server-owned. */
export function documentDataUrl(value: string): { mime: string; encoded: string; bytes: number } {
  const comma = value.indexOf(',');
  if (comma < 0 || comma > 255) throw new Error('Document data URL is invalid.');
  const header = /^data:([A-Za-z0-9.+/-]+);base64$/.exec(value.slice(0, comma));
  if (!header) throw new Error('Document data URL must contain base64 file bytes.');
  const encoded = value.slice(comma + 1);
  if (!encoded.length || encoded.length > 4 * Math.ceil(CHAT_DOCUMENT_LIMITS.itemBytes / 3)
    || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new Error('Document base64 is malformed or exceeds 1 MiB.');
  const bytes = encoded.length / 4 * 3 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
  if (bytes < 1 || bytes > CHAT_DOCUMENT_LIMITS.itemBytes) throw new Error('Document exceeds the 1 MiB byte limit.');
  return { mime: header[1], encoded, bytes };
}
export function validateCurrentDocuments(files: readonly DocumentAttachment[]): number {
  if (files.length > CHAT_DOCUMENT_LIMITS.count) throw new Error('Select at most four attachments.');
  if (files.some(file => file.kind === 'file' && !file.id.startsWith('lib1:') && /\.(zip|rar)$/i.test(file.name)) && files.length !== 1) throw new Error('An archive must be the sole attachment. Send other files separately.');
  let bytes = 0; const ids = new Set<string>();
  for (const file of files) {
    if (ids.has(file.id)) throw new Error('Attachment identities must be unique.'); ids.add(file.id);
    if (file.kind !== 'file') continue;
    const reference = parseLibraryReference(file.id);
    if (reference) { if (file.dataUrl !== undefined) throw new Error('A Library reference cannot contain copied file bytes.'); continue; }
    if (!file.dataUrl) throw new Error('This file has no retained bytes. Select the document or Library source again.');
    const data = documentDataUrl(file.dataUrl); validateDocumentFile(file.name, data.mime, data.bytes); bytes += data.bytes;
  }
  if (bytes > CHAT_DOCUMENT_LIMITS.totalBytes) throw new Error('Selected documents exceed the 2 MiB total limit.');
  return bytes;
}
export function selectDocuments(messages: readonly { id: string; role: string; attachments?: DocumentAttachment[] }[]): DocumentSelection | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]; if (message.role !== 'user') continue;
    const files = message.attachments?.filter(a => a.kind === 'file') ?? [];
    const current = i === messages.length - 1;
    const selected = current ? files : files.filter(a => a.dataUrl !== undefined || a.id.startsWith('lib1:'));
    if (selected.length) return { messageId: message.id, current, attachments: selected };
  }
  return null;
}
export function attachmentTransport(attachment: DocumentAttachment): string { return attachment.dataUrl ?? attachment.id; }
