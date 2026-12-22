import fs from 'node:fs/promises';
import { constants, type Stats } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export const IMPORT_DIRECTORY = '.document-imports';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MAX_BYTES = 20 * 1024 * 1024;
export type ImportDocument = { id: string; title: string; originalName: string; importedAt: string; source: string; hash: string; bytes: number; importRequestId?: string };
export type ImportIntent = { version: 1; transactionId: string; document: ImportDocument; canonicalExisted: boolean; stage: 'payload'; final: string };
export type PendingImport = { id: string; intent: ImportIntent | null; state: 'pending' | 'incomplete' | 'published' | 'retiring' };
export function custodyError(detail: string): Error { return new Error(`BioVault import recovery required: ${detail}`); }
export function validImportRequestId(value: unknown): value is string { return typeof value === 'string' && UUID.test(value); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw custodyError('invalid intent record');
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw custodyError('unknown intent fields');
}
export function parseImportIntent(value: unknown, id: string): ImportIntent {
  const v = object(value), d = object(v.document);
  keys(v, ['version', 'transactionId', 'document', 'canonicalExisted', 'stage', 'final']);
  keys(d, ['id', 'title', 'originalName', 'importedAt', 'source', 'hash', 'bytes', 'importRequestId']);
  if (!UUID.test(id) || v.version !== 1 || v.transactionId !== id || d.id !== id || v.final !== id || v.stage !== 'payload' || typeof v.canonicalExisted !== 'boolean') throw custodyError('invalid import identity or version');
  for (const key of ['title', 'originalName', 'source']) {
    const text = d[key];
    if (typeof text !== 'string' || !text.trim() || text !== text.trim() || text.length > 240 || /[\x00-\x1f]/.test(text)) throw custodyError('invalid import metadata');
  }
  if (typeof d.importedAt !== 'string' || !Number.isFinite(Date.parse(d.importedAt)) || typeof d.hash !== 'string' || !/^[a-f0-9]{64}$/.test(d.hash)
    || !Number.isInteger(d.bytes) || (d.bytes as number) < 1 || (d.bytes as number) > MAX_BYTES
    || (d.importRequestId !== undefined && !validImportRequestId(d.importRequestId))) throw custodyError('invalid import proof');
  return v as unknown as ImportIntent;
}
export function sameImportDocument(a: ImportDocument, b: ImportDocument) { return isDeepStrictEqual(a, b); }
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
async function stat(file: string) {
  try { return await fs.lstat(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
function owned(value: Stats) { return process.getuid === undefined || value.uid === process.getuid(); }
function sameEntry(a: Stats, b: Stats) { return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.nlink === b.nlink && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs; }
async function directoryBinding(file: string, privateMode = false) {
  const before = await fs.lstat(file);
  if (!before.isDirectory() || before.isSymbolicLink() || !owned(before) || (privateMode && (before.mode & 0o077))) throw custodyError('unsafe import directory');
  return async () => {
    const after = await fs.lstat(file);
    if (!after.isDirectory() || after.isSymbolicLink() || after.dev !== before.dev || after.ino !== before.ino || !owned(after) || (privateMode && (after.mode & 0o077))) throw custodyError('import directory identity changed');
  };
}
async function binding(vault: string, id?: string) {
  const checks = [await directoryBinding(path.dirname(vault)), await directoryBinding(vault), await directoryBinding(path.join(vault, IMPORT_DIRECTORY), true)];
  if (id) checks.push(await directoryBinding(path.join(vault, IMPORT_DIRECTORY, id), true));
  return async () => { for (const check of checks) await check(); };
}
// Volatile bindings supplement the persistent proof while one operation is in progress.
// Restart binds afresh only after parsing/validating the retained intent.
const intentOwners = new WeakMap<ImportIntent, { vault: string; check: () => Promise<void> }>();
async function rememberIntent(vault: string, intent: ImportIntent, check: () => Promise<void>) {
  const file = path.join(vault, IMPORT_DIRECTORY, intent.transactionId, 'intent.json');
  const identity = await fs.lstat(file);
  if (identity.mode & 0o077) throw custodyError('intent must be private');
  const verify = async () => {
    await check();
    if (!sameEntry(identity, await fs.lstat(file))) throw custodyError('intent identity changed');
    const current = parseImportIntent(JSON.parse((await readImportFile(file, 8192)).toString('utf8')), intent.transactionId);
    if (!isDeepStrictEqual(current, intent)) throw custodyError('intent content changed');
    await check();
  };
  await verify();
  intentOwners.set(intent, { vault, check: verify });
}
function ownedIntent(vault: string, intent: ImportIntent) {
  const owner = intentOwners.get(intent);
  if (!owner || owner.vault !== vault) throw custodyError('import has no bound custody');
  return owner.check;
}
export async function syncImportDirectory(file: string) {
  const before = await fs.lstat(file);
  if (!before.isDirectory() || before.isSymbolicLink()) throw custodyError('unsafe directory sync');
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const current = await handle.stat();
    if (current.dev !== before.dev || current.ino !== before.ino) throw custodyError('directory changed before sync');
    await handle.sync();
  } finally { await handle.close(); }
}
/** Bounded, no-follow reads; never open a FIFO/device or accept a shared hardlink. */
export async function readImportFile(file: string, limit: number): Promise<Buffer> {
  const before = await fs.lstat(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || !owned(before) || before.size > limit) throw custodyError('unsafe or oversized import file');
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameEntry(before, await handle.stat())) throw custodyError('file changed before reading');
    const buffer = Buffer.alloc(before.size + 1);
    let count = 0;
    while (count < buffer.length) {
      const result = await handle.read(buffer, count, buffer.length - count, count);
      if (!result.bytesRead) break;
      count += result.bytesRead;
    }
    if (count !== before.size || !sameEntry(before, await handle.stat()) || !sameEntry(before, await fs.lstat(file))) throw custodyError('file changed during reading');
    return buffer.subarray(0, count);
  } finally { await handle.close(); }
}
export async function verifyImportPayload(file: string, doc: ImportDocument) {
  const bytes = await readImportFile(file, MAX_BYTES);
  if (bytes.length !== doc.bytes || hash(bytes) !== doc.hash) throw custodyError('payload identity/hash/length mismatch');
  return bytes;
}
async function writeOwned(file: string, bytes: Buffer | string, check: () => Promise<void>, replace = false) {
  await check();
  const previous = await stat(file);
  if (previous && !replace) throw custodyError('import destination already exists');
  if (previous && (!previous.isFile() || previous.isSymbolicLink() || previous.nlink !== 1 || !owned(previous))) throw custodyError('unsafe import write target');
  // Open without truncation first, so a changed entry cannot be truncated before identity validation.
  const handle = await fs.open(file, constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (previous ? 0 : constants.O_CREAT | constants.O_EXCL), 0o600);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1 || !owned(opened) || (previous && !sameEntry(previous, opened))) throw custodyError('import write identity changed');
    await check();
    if (previous) await handle.truncate(0);
    await handle.writeFile(bytes); await handle.sync();
    const after = await handle.stat();
    if (after.nlink !== 1 || !sameEntry(after, await fs.lstat(file))) throw custodyError('import write target changed');
    await check();
  } finally { await handle.close(); }
}
export async function inspectBioVaultImports(vault: string, documents: ImportDocument[], canonicalPresent: boolean): Promise<PendingImport[]> {
  if (!await stat(vault)) return [];
  await directoryBinding(vault);
  const parent = path.join(vault, IMPORT_DIRECTORY);
  if (!await stat(parent)) return [];
  const parentCheck = await binding(vault);
  const names = await fs.readdir(parent);
  if (names.length > 128) throw custodyError('too many import records; manual review required');
  const result: PendingImport[] = [];
  const requestIds = new Set<string>();
  for (const id of names.sort()) {
    if (!UUID.test(id)) throw custodyError('unexpected import entry');
    const check = await binding(vault, id), dir = path.join(parent, id);
    const children = await fs.readdir(dir);
    if (children.some(name => !['intent.json', 'payload', 'vault-next'].includes(name))) throw custodyError('unexpected import material');
    const canonical = documents.find(doc => doc.id === id);
    if (!children.includes('intent.json')) {
      if (children.length || !canonical) throw custodyError('missing import intent');
      await verifyImportPayload(path.join(vault, id), canonical);
      result.push({ id, intent: null, state: 'retiring' });
    } else {
      const intent = parseImportIntent(JSON.parse((await readImportFile(path.join(dir, 'intent.json'), 8192)).toString('utf8')), id);
      await rememberIntent(vault, intent, check);
      if (intent.canonicalExisted && !canonicalPresent) throw custodyError('previous canonical vault is missing');
      if (intent.document.importRequestId) {
        if (requestIds.has(intent.document.importRequestId) || documents.some(doc => doc.importRequestId === intent.document.importRequestId && doc.id !== id)) throw custodyError('conflicting retry identity');
        requestIds.add(intent.document.importRequestId);
      }
      if (canonical && !sameImportDocument(canonical, intent.document)) throw custodyError('conflicting canonical document identity');
      let complete = false;
      for (const file of [path.join(dir, 'payload'), path.join(vault, id)]) {
        if (await stat(file)) { await verifyImportPayload(file, intent.document); complete = true; }
      }
      if (children.includes('vault-next')) await readImportFile(path.join(dir, 'vault-next'), 64 * 1024 * 1024);
      if (canonical) await verifyImportPayload(path.join(vault, id), canonical);
      result.push({ id, intent, state: canonical ? 'published' : complete ? 'pending' : 'incomplete' });
    }
    await check();
  }
  await parentCheck();
  return result;
}
export async function assertBioVaultImportsSettled(vault: string, documents: ImportDocument[], canonicalPresent: boolean) {
  if ((await inspectBioVaultImports(vault, documents, canonicalPresent)).length) throw custodyError('pending custody must be recovered before readiness or finalization');
}
export async function createBioVaultImport(vault: string, doc: ImportDocument, canonicalExisted: boolean) {
  const intent = parseImportIntent({ version: 1, transactionId: doc.id, document: doc, canonicalExisted, stage: 'payload', final: doc.id }, doc.id);
  if (await stat(path.join(vault, doc.id))) throw custodyError('document destination already exists');
  const parent = path.join(vault, IMPORT_DIRECTORY);
  await fs.mkdir(parent, { recursive: true, mode: 0o700 });
  const parentCheck = await binding(vault);
  await syncImportDirectory(path.dirname(vault)); await syncImportDirectory(vault);
  const dir = path.join(parent, doc.id);
  await fs.mkdir(dir, { mode: 0o700 });
  await parentCheck(); await syncImportDirectory(parent);
  const check = await binding(vault, doc.id);
  await writeOwned(path.join(dir, 'intent.json'), JSON.stringify(intent), check);
  await syncImportDirectory(dir); await check();
  await rememberIntent(vault, intent, check);
  return intent;
}
export async function stageBioVaultImport(vault: string, intent: ImportIntent, bytes: Buffer) {
  const dir = path.join(vault, IMPORT_DIRECTORY, intent.transactionId), check = ownedIntent(vault, intent);
  await check();
  await writeOwned(path.join(dir, 'payload'), bytes, check);
  await verifyImportPayload(path.join(dir, 'payload'), intent.document);
  await syncImportDirectory(dir); await check();
}
export async function promoteBioVaultImport(vault: string, intent: ImportIntent) {
  const check = ownedIntent(vault, intent), final = path.join(vault, intent.final);
  await check();
  if (!await stat(final)) {
    const bytes = await verifyImportPayload(path.join(vault, IMPORT_DIRECTORY, intent.transactionId, intent.stage), intent.document);
    // Exclusive destination creation keeps both copies intent-owned until publication; never replace an existing entry.
    await writeOwned(final, bytes, check);
  }
  await verifyImportPayload(final, intent.document);
  await syncImportDirectory(vault); await check();
}
export async function publishBioVaultImport(vault: string, intent: ImportIntent, json: string) {
  const check = ownedIntent(vault, intent), dir = path.join(vault, IMPORT_DIRECTORY, intent.transactionId);
  await check();
  const temporary = path.join(dir, 'vault-next');
  await writeOwned(temporary, json, check, true);
  await check();
  const existing = await stat(path.join(vault, 'vault.json'));
  if (existing && (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1 || !owned(existing))) throw custodyError('unsafe canonical publication target');
  await fs.rename(temporary, path.join(vault, 'vault.json'));
  await syncImportDirectory(vault); await syncImportDirectory(dir); await check();
}
export async function retireBioVaultImport(vault: string, pending: PendingImport) {
  if (pending.intent) await ownedIntent(vault, pending.intent)();
  const check = await binding(vault, pending.id), dir = path.join(vault, IMPORT_DIRECTORY, pending.id);
  for (const name of ['payload', 'vault-next', 'intent.json']) {
    const file = path.join(dir, name);
    if (!await stat(file)) continue;
    const before = await fs.lstat(file);
    if (name === 'payload' && pending.intent) await verifyImportPayload(file, pending.intent.document);
    else await readImportFile(file, name === 'intent.json' ? 8192 : 64 * 1024 * 1024);
    await check();
    if (!sameEntry(before, await fs.lstat(file))) throw custodyError('owned cleanup identity changed');
    await fs.unlink(file);
    await syncImportDirectory(dir);
  }
  await check(); await fs.rmdir(dir);
  await syncImportDirectory(path.dirname(dir));
}
