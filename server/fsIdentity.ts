import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { VOLUME_UUID, type RootDataVolume } from '../shared/contracts/fsIdentity.js';

/** Single owner of restart-stable directory identity capture and comparison.
 * Observations (rootIdentity, lstat) stay boot-scoped v1. Only a persisted record captured
 * through stable*() may carry `volume`; only same*() compares a record with an observation.
 * Same-operation dev/ino effect fences elsewhere are unchanged. */
export type VolumeFacts = { dev: number; ino: string; owner: number; flags: number; flagsExt: number; apfs: boolean; systemDataMount: boolean; uuid: string };
export type VolumeSource = { facts(path: string): VolumeFacts | null };
type Identity = { dev: number; ino: number; volume?: RootDataVolume };
type RepositoryIdentity = { path: string; device: number; inode: number; commonPath: string; commonDevice: number; commonInode: number; volume?: RootDataVolume };

export const SYSTEM_DATA_MOUNT = '/System/Volumes/Data';
const MNT_RDONLY = 0x1, MNT_REMOVABLE = 0x200, MNT_LOCAL = 0x1000, MNT_SNAPSHOT = 0x40000000, MNT_EXT_ROOT_DATA_VOL = 0x1;
const HELPER_PATH = 'ZEROOS_VOLUME_IDENTITY_PATH', HELPER_SHA = 'ZEROOS_VOLUME_IDENTITY_SHA256';

/** Kernel facts of the Mac's system Data volume, mounted by the system. Anything else stays v1. */
export function rootDataFacts(f: VolumeFacts) {
  return f.owner === 0 && (f.flagsExt & MNT_EXT_ROOT_DATA_VOL) !== 0 && (f.flags & (MNT_RDONLY | MNT_SNAPSHOT | MNT_REMOVABLE)) === 0
    && (f.flags & MNT_LOCAL) !== 0 && f.apfs && f.systemDataMount && VOLUME_UUID.test(f.uuid);
}
function parseFacts(text: string): VolumeFacts | null {
  const v = JSON.parse(text) as Record<string, unknown>;
  if (v.available === false && Object.keys(v).length === 1) return null;
  const keys = ['available', 'dev', 'ino', 'owner', 'flags', 'flagsExt', 'apfs', 'systemDataMount', 'uuid'];
  if (Object.keys(v).length !== keys.length || !keys.every(k => Object.hasOwn(v, k)) || v.available !== true) throw new Error('Volume identity output invalid.');
  for (const k of ['dev', 'owner', 'flags', 'flagsExt']) if (!Number.isSafeInteger(v[k])) throw new Error('Volume identity output invalid.');
  if (typeof v.ino !== 'string' || !/^[0-9]{1,20}$/.test(v.ino) || typeof v.apfs !== 'boolean' || typeof v.systemDataMount !== 'boolean' || typeof v.uuid !== 'string') throw new Error('Volume identity output invalid.');
  return { dev: v.dev as number, ino: v.ino, owner: v.owner as number, flags: v.flags as number, flagsExt: v.flagsExt as number, apfs: v.apfs, systemDataMount: v.systemDataMount, uuid: v.uuid };
}
/** Trusted launcher binding only (same pattern as the Build RUN gate). Absent or mismatched → v1. */
function nativeSource(): VolumeSource | null {
  const file = process.env[HELPER_PATH], sha = process.env[HELPER_SHA];
  if (!file || !sha || !/^[a-f0-9]{64}$/.test(sha) || !file.startsWith('/')) return null;
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || (st.mode & 0o022) !== 0 || (st.mode & 0o100) === 0) return null;
    if (createHash('sha256').update(readFileSync(file)).digest('hex') !== sha) return null;
  } catch { return null; }
  // Resolved at call time: the helper runs only when the launcher bound it.
  const run = (target: string) => process.getBuiltinModule('node:child_process').execFileSync(file, [target], { encoding: 'utf8', timeout: 5000, maxBuffer: 4096, env: {} });
  return { facts: target => { try { return parseFacts(run(target)); } catch { return null; } } };
}

let injected: VolumeSource | null | undefined;
let cache: { key: string; source: VolumeSource | null; root?: { dev: number; uuid: string } | null; seen: Map<string, RootDataVolume | null> } | undefined;
function state() {
  const key = injected !== undefined ? 'injected' : JSON.stringify([process.env[HELPER_PATH] ?? null, process.env[HELPER_SHA] ?? null]);
  if (cache?.key !== key) cache = { key, source: injected !== undefined ? injected : nativeSource(), seen: new Map() };
  return cache;
}
/** S4 integrity cache (APFS check): the launcher-bound helper's facts for `path`, or null without a trusted helper.
 * Read-only accessor over the existing source; no new reader. */
export function volumeFactsOf(path: string): VolumeFacts | null { const s = state(); return s.source ? s.source.facts(path) : null; }
/** Tests only: inject facts (null = no helper); undefined restores the launcher binding. */
export function setVolumeSourceForTesting(source: VolumeSource | null | undefined) { injected = source; cache = undefined; }

/** This boot's verified system Data volume, or null (then v2 records refuse). */
export function verifiedRootData(): { dev: number; uuid: string } | null {
  const s = state();
  if (!s.source) return null;
  if (s.root === undefined) { const f = s.source.facts(SYSTEM_DATA_MOUNT); s.root = f && rootDataFacts(f) ? { dev: f.dev, uuid: f.uuid } : null; }
  if (!s.root) return null;
  try { if (lstatSync(SYSTEM_DATA_MOUNT).dev !== s.root.dev) return null; } catch { return null; }
  return s.root;
}
function volumeOf(path: string, dev: number, ino: number): RootDataVolume | null {
  const root = verifiedRootData(), s = state();
  if (!root || !s.source || dev !== root.dev || !Number.isSafeInteger(ino)) return null;
  const key = `${path}\0${dev}\0${ino}`;
  if (!s.seen.has(key)) {
    const f = s.source.facts(path);
    s.seen.set(key, f && rootDataFacts(f) && f.dev === dev && f.ino === String(ino) && f.uuid === root.uuid ? { kind: 'root-data', uuid: root.uuid } : null);
  }
  return s.seen.get(key) ?? null;
}

/** Persisted capture from a fresh observation: v2 only on the verified system Data volume. */
export function stableIdentity<T extends { path: string; dev: number; ino: number }>(observed: T): T & { volume?: RootDataVolume } {
  const { volume: _ignored, ...plain } = observed as T & { volume?: unknown };
  const volume = volumeOf(observed.path, observed.dev, observed.ino);
  return (volume ? { ...plain, volume } : plain) as T & { volume?: RootDataVolume };
}
export function stableRepository<T extends RepositoryIdentity>(observed: T): T & { volume?: RootDataVolume } {
  const { volume: _ignored, ...plain } = observed;
  const a = volumeOf(observed.path, observed.device, observed.inode), b = volumeOf(observed.commonPath, observed.commonDevice, observed.commonInode);
  return (a && b ? { ...plain, volume: a } : plain) as T & { volume?: RootDataVolume };
}

/* A native file reference requires this boot's device number. Legacy records have only their recorded device. */
export function currentDirectoryDevice(recorded: Pick<Identity, 'dev' | 'volume'>): number | null {
  if (recorded.volume === undefined) return recorded.dev;
  const root = verifiedRootData();
  return root && recorded.volume?.kind === 'root-data' && recorded.volume.uuid === root.uuid ? root.dev : null;
}

/** Record vs current observation. v1: exact dev+ino (unchanged). v2: same volume UUID,
 * current device equal to THIS boot's verified Data volume, same inode. */
export function sameDirectory(recorded: Identity, current: { dev: number; ino: number }) {
  return current.ino === recorded.ino && current.dev === currentDirectoryDevice(recorded);
}
/** Two persisted records name the same directory. v2: the boot-scoped dev is ignored. */
export function sameRecorded(a: Identity & { path: string }, b: Identity & { path: string }) {
  if (a.volume === undefined || b.volume === undefined) return a.volume === b.volume && a.path === b.path && a.dev === b.dev && a.ino === b.ino;
  return a.path === b.path && a.ino === b.ino && a.volume.kind === b.volume.kind && a.volume.uuid === b.volume.uuid;
}
/** Two persisted repository records name the same repository. v1 pair: exact (unchanged);
 * v2 pair: same paths, inodes and volume, boot-scoped devices ignored; a mixed pair refuses. */
export function sameRecordedRepository(a: RepositoryIdentity, b: RepositoryIdentity) {
  const exact = a.path === b.path && a.inode === b.inode && a.commonPath === b.commonPath && a.commonInode === b.commonInode;
  if (a.volume === undefined || b.volume === undefined) return a.volume === b.volume && exact && a.device === b.device && a.commonDevice === b.commonDevice;
  return exact && a.volume.kind === b.volume.kind && a.volume.uuid === b.volume.uuid;
}
export function sameRoot(recorded: Identity & { path: string }, current: { path: string; dev: number; ino: number }) {
  return recorded.path === current.path && sameDirectory(recorded, current);
}
/** Recorded repository vs a fresh codingRepositoryIdentity observation. */
export function sameRepositoryObserved(recorded: RepositoryIdentity, o: { path: string; device: number; inode: number; commonPath: string; commonDevice: number; commonInode: number }) {
  return sameRepository(recorded, { path: o.path, dev: o.device, ino: o.inode }, { path: o.commonPath, dev: o.commonDevice, ino: o.commonInode });
}
export function sameRepository(recorded: RepositoryIdentity, current: { path: string; dev: number; ino: number }, common: { path: string; dev: number; ino: number }) {
  return recorded.path === current.path && recorded.commonPath === common.path
    && sameDirectory({ dev: recorded.device, ino: recorded.inode, volume: recorded.volume }, current)
    && sameDirectory({ dev: recorded.commonDevice, ino: recorded.commonInode, volume: recorded.volume }, common);
}
