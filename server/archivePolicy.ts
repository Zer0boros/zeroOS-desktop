import { CHAT_DOCUMENT_EXTENSIONS, documentFilenameExtension } from '../shared/contracts/chatAttachments.js';
/** Product limits, independent of the native archive format implementation. */
export const ARCHIVE_LIMITS = Object.freeze({ bytes: 1_048_576, entries: 1000, declaredBytes: 67_108_864,
  memberBytes: 1_048_576, selectedBytes: 8_388_608, metadataBytes: 2_097_152, pathBytes: 1024, depth: 32, timeoutMs: 20_000 });
export type ArchiveEntry = { ordinal: number; normalizedDisplayName: string; type: 'file'|'directory'|'symlink'|'hardlink'|'special';
  size: number | null; encrypted: boolean; status: 'readable'|'directory'|'unsupported'|'omitted'; reason?: string };
export type ArchiveInventory = { archiveSha256: string; format: 'zip'|'rar4'|'rar5'; entries: ArchiveEntry[] };
const readable = new Set(CHAT_DOCUMENT_EXTENSIONS.filter(extension => !['.zip', '.rar', '.xlsx', '.pptx'].includes(extension)));
export function archiveExtension(name: string): string { return documentFilenameExtension(name.slice(name.lastIndexOf('/') + 1)); }
export function applyArchivePolicy(entries: ArchiveEntry[]): ArchiveEntry[] {
  if (entries.length > ARCHIVE_LIMITS.entries) throw new Error('Archive exceeds 1,000 entries.');
  const names = new Map<string, ArchiveEntry>(); let declared = 0; let selected = 0;
  for (const entry of entries) {
    const name = entry.normalizedDisplayName.normalize('NFC');
    if (!name || Buffer.byteLength(name) > ARCHIVE_LIMITS.pathBytes || /[\u0000-\u001f\u007f\\]/.test(name) || name.startsWith('/') || /^[A-Za-z]:/.test(name)) throw new Error('Archive has an unsafe normalized filename.');
    const clean = entry.type === 'directory' && name.endsWith('/') ? name.slice(0,-1) : name;
    const parts = clean.split('/');
    if (parts.length > ARCHIVE_LIMITS.depth || parts.some(p => !p || p === '.' || p === '..')) throw new Error('Archive has an unsafe normalized path.');
    const key = clean.toLowerCase().toUpperCase().toLowerCase().normalize('NFC');
    if (names.has(key)) throw new Error('Archive has a normalized filename collision.');
    names.set(key, entry); entry.normalizedDisplayName = name;
    if (entry.encrypted) throw new Error('Archive is password protected and cannot currently be read.');
    if (entry.size !== null && (!Number.isSafeInteger(entry.size) || entry.size < 0)) throw new Error('Archive has an invalid member size.');
    if (entry.type === 'directory') { entry.status='directory'; continue; }
    if (entry.type !== 'file') { entry.status='unsupported'; entry.reason='Link or special entry; never read or followed.'; continue; }
    declared += entry.size ?? 0;
    if (declared > ARCHIVE_LIMITS.declaredBytes) throw new Error('Archive exceeds 64 MiB declared expansion.');
    const ext = archiveExtension(name);
    if (parts[0].toLowerCase() === '__macosx' || parts.at(-1)!.startsWith('._') || !readable.has(ext)) {
      entry.status='unsupported'; entry.reason=/^\.(zip|rar|7z|tar|gz|bz2|xz|tgz)$/.test(ext)?'Nested archive; recursion is not supported.':'Unsupported member; content not read.';
    } else if (entry.size === null || entry.size > ARCHIVE_LIMITS.memberBytes || selected + entry.size > ARCHIVE_LIMITS.selectedBytes) {
      entry.status='omitted';entry.reason='Member omitted by the extraction byte budget.';
    } else { entry.status='readable'; selected+=entry.size; }
  }
  for (const key of names.keys()) {
    const parts=key.split('/');for(let n=1;n<parts.length;n++) if(names.get(parts.slice(0,n).join('/'))?.type==='file') throw new Error('Archive has a file/directory path collision.');
  }
  return entries;
}
