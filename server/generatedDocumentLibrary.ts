import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { GeneratedDocument, GeneratedDocumentEntry, GeneratedDocumentReference } from '../shared/contracts/generatedDocument.js';
import { readConfig } from './config.js';
import { generatedDocumentReference, parseGeneratedDocument, parseGeneratedDocumentEntry } from './generatedChatDocument.js';
import { discardOwnedStage } from './lifecycleStoreIO.js';

const invalid = () => new Error('The Library document is unavailable.');
const fileFlags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
const same = (a: fs.BigIntStats, b: fs.BigIntStats) => a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
const unchanged = (a: fs.BigIntStats, b: fs.BigIntStats) => same(a, b) && a.ctimeNs === b.ctimeNs && a.size === b.size;

function syncDirectory(folder: string) {
  const fd = fs.openSync(folder, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function custody(root: string, create = false) {
  const canonical = fs.realpathSync.native(root);
  if (canonical !== root || !fs.lstatSync(root).isDirectory()) throw invalid();
  const assets = path.join(root, 'assets'), folder = path.join(assets, 'documents');
  for (const location of [assets, folder]) {
    if (create && !fs.lstatSync(location, { throwIfNoEntry: false })) {
      fs.mkdirSync(location, { mode: 0o700 });
      syncDirectory(path.dirname(location));
    }
    const info = fs.lstatSync(location);
    if (!info.isDirectory() || fs.realpathSync.native(location) !== location ||
        (info.mode & 0o022) !== 0 || info.uid !== process.getuid?.()) throw invalid();
  }
  return { folder, identity: fs.lstatSync(folder, { bigint: true }) };
}

/** Keys derive only from a schema-checked canonical receipt, never request paths. */
export function generatedDocumentLibraryPath(entry: GeneratedDocumentReference) {
  return 'assets/documents/' + entry.sha256 + '.' + entry.format;
}

export function isGeneratedDocumentStagePath(relative: string) {
  return /^assets\/documents\/\.generated-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(relative);
}

function readAt(root: string, entry: GeneratedDocumentReference): GeneratedDocument {
  const { identity } = custody(root);
  const file = path.join(root, generatedDocumentLibraryPath(entry));
  const fd = fs.openSync(file, fileFlags);
  try {
    const info = fs.fstatSync(fd, { bigint: true });
    if (!info.isFile() || info.nlink !== 1n || info.size !== BigInt(entry.sizeBytes) ||
        info.uid !== BigInt(process.getuid?.() ?? -1) || (info.mode & 0o077n) !== 0n) throw invalid();
    const bytes = Buffer.alloc(entry.sizeBytes + 1);
    let size = 0;
    while (size < bytes.length) {
      const count = fs.readSync(fd, bytes, size, bytes.length - size, size);
      if (count === 0) break;
      size += count;
    }
    if (size !== entry.sizeBytes || !unchanged(info, fs.fstatSync(fd, { bigint: true })) ||
        !unchanged(info, fs.lstatSync(file, { bigint: true })) || !same(identity, custody(root).identity)) throw invalid();
    const { storage: _storage, ...metadata } = entry;
    return parseGeneratedDocument({ ...metadata, data: bytes.subarray(0, size).toString('base64') });
  } finally { fs.closeSync(fd); }
}

export async function readGeneratedDocument(entry: GeneratedDocumentEntry, check: () => void = () => {},
  root?: string): Promise<GeneratedDocument> {
  check();
  const parsed = parseGeneratedDocumentEntry(entry);
  try {
    const result = 'data' in parsed ? parsed : readAt(root ?? (await readConfig()).dataRoot, parsed);
    check();
    return result;
  } catch { throw invalid(); }
}

/** Caller holds the existing asset/conversation mutation fence. The reference is issued only after durable bytes. */
export async function storeGeneratedDocument(input: GeneratedDocument, check: () => void): Promise<GeneratedDocumentReference> {
  const document = parseGeneratedDocument(input);
  const entry = generatedDocumentReference(document);
  const root = (await readConfig()).dataRoot;
  check();
  try {
    const { folder, identity } = custody(root, true);
    const file = path.join(root, generatedDocumentLibraryPath(entry));
    if (fs.lstatSync(file, { throwIfNoEntry: false })) {
      readAt(root, entry);
      check();
      return entry;
    }
    const staged = path.join(folder, '.generated-' + randomUUID());
    const fd = fs.openSync(staged, 'wx', 0o600);
    let owned: fs.BigIntStats | undefined, committed = false;
    try {
      owned = fs.fstatSync(fd, { bigint: true });
      fs.writeFileSync(fd, Buffer.from(document.data, 'base64'));
      fs.fsyncSync(fd);
      const sealed = fs.fstatSync(fd, { bigint: true });
      check();
      if (!unchanged(sealed, fs.lstatSync(staged, { bigint: true })) || sealed.nlink !== 1n ||
          !same(identity, custody(root).identity) || fs.lstatSync(file, { throwIfNoEntry: false })) throw invalid();
      fs.renameSync(staged, file);
      committed = true;
      syncDirectory(folder);
      readAt(root, entry);
    } finally {
      fs.closeSync(fd);
      if (owned && !committed && same(identity, custody(root).identity)) discardOwnedStage(staged, owned);
    }
    check();
    return entry;
  } catch { throw invalid(); }
}
