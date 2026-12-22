import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { RootDataVolume } from '../shared/contracts/fsIdentity.js';
import { parseRootDataVolume } from '../shared/contracts/fsIdentity.js';
import { qualificationConfigurationDirectory } from './qualification.js';
import { healthFile } from './appleHealthGeneration.js';
import { sameRoot, stableIdentity, volumeFactsOf } from './fsIdentity.js';
import { observeReferencedHash, type ReferencedDigest } from './lifecycleIntegrity.js';
import { activeSessionIdentity, appendRecoveryLog, firstObservedPreviousSession } from './stateIntegrity.js';

/* S4 start/stop integrity stat cache (docs/architecture-gates/2026-12-06-205-start-stop-speed.md).
 * A derived, rebuildable hint owned by the Supervisor process alone: only Supervisor Start and Stop use it, and only
 * supervisor.ts imports this module. Any doubt means the full check. It never changes what is checked, Recovery, a
 * canonical store or the Update route. */

const FORMAT_VERSION = 1;
const CACHE_NAME = 'integrity-cache.json';
const FLAG_NAME = 'integrity-full-check-required';
/** Checked with fstat before reading; a writer keeps a bounded subset under it. */
export const CACHE_CAP_BYTES = 64 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Lead S4-1: every entry is rehashed within 7 days or 10 Starts, whichever comes first (enforced at Start). */
const MAX_AGE_MS = 7 * DAY_MS;
const SWEEP_STARTS = 10;
/** The background pass begins once any entry is older than this, so Start rarely pays the 7-day rule. */
const BACKGROUND_AGE_MS = 3 * DAY_MS;
const BACKGROUND_RECHECK_MS = 6 * 60 * 60 * 1000;
/** A file whose ctime is this close to recording is "racily clean" and is not recorded. */
const RACY_MS = 2_000;
const STORES = ['assets', 'biovault'] as const;

type Key = { size: string; ino: string; mtimeNs: string; ctimeNs: string };
type Entry = Key & { store: typeof STORES[number]; relative: string; sha256: string; bytes?: number; hashedAt: number };
type RootRecord = { path: string; dev: number; ino: number; volume?: RootDataVolume };
type CacheFile = { formatVersion: typeof FORMAT_VERSION; sessionId: string; startsSinceSweep: number; root: RootRecord; entries: Entry[] };
export type IntegrityCacheRun = { digest?: ReferencedDigest; full: boolean; commit(sessionId: string): Promise<void> };

const stateDirectory = () => qualificationConfigurationDirectory();
const cachePath = () => path.join(stateDirectory(), CACHE_NAME);
const flagPath = () => path.join(stateDirectory(), FLAG_NAME);
const warn = (text: string) => console.warn(`[integrity-cache] ${text}`);

// Trust (S4-4). `base` is fixed from this process's first marker read (a clean marker's id, else none) and replaced
// only by this process's own clean Stop seal. `own` is the running session this process bound the cache to at Start.
let base: string | null | undefined;
let own: { sessionId: string; root: string } | null = null;
let flagInMemory = false;
function trustedBase(): string | null {
  if (base === undefined) {
    const first = firstObservedPreviousSession();
    if (first) base = first.kind === 'clean' ? first.marker.sessionId : null;
  }
  return base ?? null;
}
function trusted(cache: CacheFile) {
  const fixed = trustedBase();
  return (fixed !== null && cache.sessionId === fixed) || (own !== null && cache.sessionId === own.sessionId && activeSessionIdentity() === own.sessionId);
}
/** A data-root transition, any Recovery or a failed Stop: the cache is not trusted again until this process's own
 * full validation binds a new one. */
export function dropIntegrityCacheTrust() { base = null; own = null; }
/** After this process's clean Stop seal: the sealed id is what a fresh process would observe. */
export function noteCleanSeal(sessionId: string) { base = sessionId; own = null; }

const decimal = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, required: string[], optional: string[] = []) =>
  required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
function parseRoot(value: unknown): RootRecord | null {
  if (!record(value) || !exactKeys(value, ['path', 'dev', 'ino'], ['volume'])) return null;
  if (typeof value.path !== 'string' || !path.isAbsolute(value.path) || !Number.isSafeInteger(value.dev) || !Number.isSafeInteger(value.ino)) return null;
  const root: RootRecord = { path: value.path, dev: value.dev as number, ino: value.ino as number };
  if (Object.hasOwn(value, 'volume')) { try { root.volume = parseRootDataVolume(value.volume); } catch { return null; } }
  return root;
}
function parseEntry(value: unknown): Entry | null {
  if (!record(value) || !exactKeys(value, ['store', 'relative', 'sha256', 'size', 'ino', 'mtimeNs', 'ctimeNs', 'hashedAt'], ['bytes'])) return null;
  const { store, relative, sha256, bytes, hashedAt } = value;
  if (!STORES.includes(store as Entry['store']) || typeof relative !== 'string' || !relative.startsWith(`${store as string}/`)) return null;
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) || !Number.isSafeInteger(hashedAt) || (hashedAt as number) < 0) return null;
  if (bytes !== undefined && (!Number.isSafeInteger(bytes) || (bytes as number) < 0)) return null;
  if (![value.size, value.ino, value.mtimeNs, value.ctimeNs].every(decimal)) return null;
  return value as Entry;
}
/** Closed schema; any other formatVersion (older, unknown or forward) is ignored, never migrated. */
function parseCache(value: unknown): CacheFile | null {
  if (!record(value) || !exactKeys(value, ['formatVersion', 'sessionId', 'startsSinceSweep', 'root', 'entries'])) return null;
  if (value.formatVersion !== FORMAT_VERSION || typeof value.sessionId !== 'string' || !value.sessionId) return null;
  if (!Number.isSafeInteger(value.startsSinceSweep) || (value.startsSinceSweep as number) < 0 || !Array.isArray(value.entries)) return null;
  const root = parseRoot(value.root);
  if (!root) return null;
  const entries: Entry[] = [], seen = new Set<string>();
  for (const item of value.entries) {
    const entry = parseEntry(item);
    if (!entry || seen.has(entry.relative)) return null;
    seen.add(entry.relative); entries.push(entry);
  }
  return { formatVersion: FORMAT_VERSION, sessionId: value.sessionId, startsSinceSweep: value.startsSinceSweep as number, root, entries };
}
/** S4c-1: only this account's private, single-link file is trusted (0600 as written): owner, mode and link count. */
export const privateCacheFile = (stat: { uid: number; mode: number; nlink: number }, uid = process.getuid?.()) =>
  stat.uid === uid && (stat.mode & 0o077) === 0 && stat.nlink === 1;
/** Missing, unreadable, malformed, oversized, wrong version, or not private to this account: null (full check), never
 * Recovery by itself. */
async function readCacheFile(): Promise<CacheFile | null> {
  let handle;
  try { handle = await fs.open(cachePath(), constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') warn('cache unreadable; every file is checked.'); return null; }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > CACHE_CAP_BYTES) { warn('cache is not a regular file under the size cap; every file is checked.'); return null; }
    if (!privateCacheFile(stat)) { warn('cache is not a private file of this account; every file is checked.'); return null; }
    const text = await handle.readFile('utf8');
    return Buffer.byteLength(text) > CACHE_CAP_BYTES ? null : parseCache(JSON.parse(text));
  } catch { return null; } finally { await handle.close().catch(() => undefined); }
}
/** Over the cap, keep the most recently hashed entries; the oldest are left out first (they are due for a rehash). */
export function boundCacheEntries<T extends { hashedAt: number }>(entries: T[], cap: number, header: number): T[] {
  const size = (entry: T) => Buffer.byteLength(JSON.stringify(entry)) + 1;
  if (entries.reduce((total, entry) => total + size(entry), header) <= cap) return entries;
  const kept: T[] = [];
  let total = header;
  for (const entry of [...entries].sort((a, b) => b.hashedAt - a.hashedAt)) {
    if (total + size(entry) > cap) break;
    total += size(entry); kept.push(entry);
  }
  return kept;
}
/** The stateIntegrity writeAtomic pattern: 0700 folder, 0600 file, fsync, rename, folder fsync. */
async function writeStateFile(file: string, payload: string) {
  const directory = stateDirectory();
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`;
  const handle = await fs.open(temp, 'wx', 0o600);
  try {
    try { await handle.writeFile(payload, 'utf8'); await handle.sync(); } finally { await handle.close(); }
    await fs.rename(temp, file);
  } catch (error) { await fs.unlink(temp).catch(() => undefined); throw error; }
  const folder = await fs.open(directory, 'r');
  try { await folder.sync(); } finally { await folder.close(); }
}
async function writeCacheFile(cache: CacheFile) {
  const header = Buffer.byteLength(JSON.stringify({ ...cache, entries: [] }));
  const entries = boundCacheEntries(cache.entries, CACHE_CAP_BYTES, header);
  if (entries.length !== cache.entries.length) warn(`${cache.entries.length - entries.length} oldest entries left out to stay under the ${CACHE_CAP_BYTES} byte cap; those files are checked again next time.`);
  await writeStateFile(cachePath(), JSON.stringify({ ...cache, entries }));
}

/** Presence alone means set; an unreadable flag counts as set. */
export async function fullCheckRequired(): Promise<boolean> {
  if (flagInMemory) return true;
  try { await fs.lstat(flagPath()); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}
export function fullCheckRequiredInMemory() { return flagInMemory; }
/** Only after a successful full validation (Start without the cache, or Recovery stage 3). */
export async function clearFullCheckFlag() {
  try { await fs.unlink(flagPath()); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; flagInMemory = false; return; }
  const folder = await fs.open(stateDirectory(), 'r');
  try { await folder.sync(); } finally { await folder.close(); }
  flagInMemory = false;
}

const keyOf = (stat: { size: bigint; ino: bigint; mtimeNs: bigint; ctimeNs: bigint }): Key =>
  ({ size: String(stat.size), ino: String(stat.ino), mtimeNs: String(stat.mtimeNs), ctimeNs: String(stat.ctimeNs) });
const sameKey = (a: Key, b: Key) => a.size === b.size && a.ino === b.ino && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
async function hashOpen(handle: fs.FileHandle) {
  const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1 << 20);
  let size = 0;
  for (;;) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, size);
    if (bytesRead === 0) break;
    hash.update(buffer.subarray(0, bytesRead)); size += bytesRead;
  }
  return { sha256: hash.digest('hex'), size };
}
/** The root's binding: APFS only (S4-6), helper facts for this very directory, recorded with fsIdentity. */
async function observeRoot(root: string): Promise<{ path: string; dev: number; ino: number } | null> {
  try {
    const stat = await fs.lstat(root);
    if (!stat.isDirectory() || !Number.isSafeInteger(stat.ino)) return null;
    const facts = volumeFactsOf(root);
    if (!facts || facts.apfs !== true || facts.dev !== stat.dev || facts.ino !== String(stat.ino)) return null;
    return { path: root, dev: stat.dev, ino: stat.ino };
  } catch { return null; }
}

/** Start or Stop only. Stop with the full-check flag set throws at once (no hashing) into the existing
 * "Shutdown incomplete" path. Without APFS or a trusted helper the cache is neither read nor written. */
export async function prepareIntegrityCache(root: string, mode: 'start' | 'stop'): Promise<IntegrityCacheRun> {
  if (mode === 'stop' && await fullCheckRequired()) {
    throw new Error('A background integrity check found referenced bytes that failed validation; Recovery runs the full check.');
  }
  const binding = await observeRoot(root);
  if (!binding) return { full: true, commit: async () => undefined };
  const loaded = mode === 'start' && await fullCheckRequired() ? null : await readCacheFile();
  let usable = loaded !== null && sameRoot(loaded.root, binding) && trusted(loaded);
  if (usable && mode === 'start' && loaded!.startsSinceSweep + 1 >= SWEEP_STARTS) usable = false; // the 10th Start
  const previous = new Map(usable ? loaded!.entries.map(entry => [entry.relative, entry]) : []);
  const next = new Map<string, Entry>();
  const digest: ReferencedDigest = async (validatedRoot, relative, expected, bytes) => {
    const file = await healthFile(validatedRoot, relative); // custody still runs for every file
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const before = keyOf(await handle.stat({ bigint: true }));
      const entry = previous.get(relative), now = Date.now();
      if (entry && entry.sha256 === expected && entry.bytes === bytes && sameKey(entry, before)
        && (mode === 'stop' || (entry.hashedAt <= now && now - entry.hashedAt <= MAX_AGE_MS))) { next.set(relative, entry); return; }
      observeReferencedHash(relative);
      const { sha256, size } = await hashOpen(handle);
      if ((bytes !== undefined && size !== bytes) || sha256 !== expected) throw new Error(`${relative}: referenced bytes failed integrity validation.`);
      const after = keyOf(await handle.stat({ bigint: true })), recordedAt = Date.now();
      if (sameKey(before, after) && recordedAt - Number(BigInt(after.ctimeNs) / 1_000_000n) >= RACY_MS) {
        next.set(relative, { store: relative.startsWith('biovault/') ? 'biovault' : 'assets', relative, sha256, ...(bytes === undefined ? {} : { bytes }), ...after, hashedAt: recordedAt });
      }
    } finally { await handle.close(); }
  };
  return {
    digest, full: !usable,
    commit: async sessionId => {
      try {
        await writeCacheFile({ formatVersion: FORMAT_VERSION, sessionId, startsSinceSweep: usable ? loaded!.startsSinceSweep + (mode === 'start' ? 1 : 0) : 0,
          root: stableIdentity(binding), entries: [...next.values()] });
        if (mode === 'start') own = { sessionId, root };
      } catch { warn('cache write failed; the next Start or Stop checks every file.'); }
    },
  };
}

// Background pass (lead S4-1, S4-3; S4-2 for a mismatch).
type Pass = { cancelled: boolean; settled: Promise<void> };
let pass: Pass | null = null;
let recheck: NodeJS.Timeout | null = null;
async function verify(root: string, entry: Entry): Promise<'ok' | 'skip' | 'mismatch'> {
  let handle;
  try { handle = await fs.open(await healthFile(root, entry.relative), constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch { return 'skip'; } // vanished or replaced: a legitimate writer; Stop rehashes it by key
  try {
    const before = keyOf(await handle.stat({ bigint: true }));
    if (!sameKey(entry, before)) return 'skip';
    observeReferencedHash(entry.relative);
    let digest;
    try { digest = await hashOpen(handle); } catch { return 'mismatch'; } // a read error on an unchanged file is damage
    if (!sameKey(before, keyOf(await handle.stat({ bigint: true })))) return 'skip';
    return digest.sha256 === entry.sha256 && (entry.bytes === undefined || digest.size === entry.bytes) ? 'ok' : 'mismatch';
  } finally { await handle.close().catch(() => undefined); }
}
/** Not cancellable once begun: durable flag first, then memory, then the cache goes, then the audit line. */
async function recordMismatch(relative: string) {
  try { await writeStateFile(flagPath(), 'A full integrity check is required.\n'); }
  catch { warn('full-check flag could not be written; the in-memory flag still stops the next Stop.'); }
  flagInMemory = true;
  await fs.unlink(cachePath()).catch(() => undefined);
  await appendRecoveryLog(`Background integrity check · ${relative} · referenced bytes failed validation · the next Stop ends in Shutdown incomplete and Recovery runs the full check`).catch(() => undefined);
}
async function runPass(state: Pass, session: { sessionId: string; root: string }) {
  const current = () => own?.sessionId === session.sessionId && activeSessionIdentity() === session.sessionId;
  if (!current() || flagInMemory) return;
  const binding = await observeRoot(session.root);
  const cache = binding ? await readCacheFile() : null;
  if (!binding || !cache || cache.sessionId !== session.sessionId || !sameRoot(cache.root, binding)) return;
  const started = Date.now();
  if (!cache.entries.some(entry => started - entry.hashedAt > BACKGROUND_AGE_MS)) return;
  let complete = true, verified = 0;
  for (const entry of [...cache.entries].sort((a, b) => a.hashedAt - b.hashedAt)) {
    await new Promise(resolve => setImmediate(resolve)); // one file at a time, low priority
    if (state.cancelled || !current()) { complete = false; break; }
    const outcome = await verify(session.root, entry);
    if (outcome === 'mismatch') { await recordMismatch(entry.relative); return; }
    if (outcome === 'ok') { entry.hashedAt = Date.now(); verified++; } else complete = false;
  }
  // Verified entries keep their new hashedAt, also after a cancel; a complete pass is a full sweep.
  if (verified && current() && !flagInMemory) {
    await writeCacheFile({ ...cache, startsSinceSweep: complete ? 0 : cache.startsSinceSweep }).catch(() => warn('cache write failed after the background pass.'));
  }
}
/** After READY. Re-checks periodically while the session lasts; Stop cancels it. */
export function startBackgroundPass() {
  const session = own;
  if (!session || pass) return;
  if (recheck) { clearTimeout(recheck); recheck = null; }
  const state: Pass = { cancelled: false, settled: Promise.resolve() };
  pass = state;
  state.settled = runPass(state, session).catch(() => warn('background pass stopped.')).finally(() => {
    if (pass === state) pass = null;
    if (!state.cancelled && own?.sessionId === session.sessionId && !flagInMemory) {
      recheck = setTimeout(() => { recheck = null; startBackgroundPass(); }, BACKGROUND_RECHECK_MS);
      recheck.unref();
    }
  });
}
/** Stop's prepare: cancel before the next file and await settlement; a mismatch already begun completes. */
export async function cancelBackgroundPass() {
  if (recheck) { clearTimeout(recheck); recheck = null; }
  const current = pass;
  if (!current) return;
  current.cancelled = true;
  await current.settled;
}
export async function whenBackgroundPassSettles() { while (pass) await pass.settled; }
