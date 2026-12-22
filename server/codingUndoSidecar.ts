/**
 * B16 follow-up (R-1): Undo custody lives beside the Coding store, not inside it.
 *
 * The main store stays on its existing wire (v6 or legacy), so an older build starts normally and simply has no
 * Undo. Each task with Undo custody or an imported pre-Apply snapshot has one sidecar file,
 * `<coding dir>/undo/<taskId>.json`, in the same per-person data root as the store (same owner, 0700/0600).
 *
 * Writes are atomic and durable before the store is published: temp file (`wx`, 0600) → write → fsync → re-parse →
 * rename → fsync of the directory. A failed write removes its temp file. Reads never write. A missing, oversize or
 * unreadable sidecar makes only that task's Undo unavailable (reported, never thrown at the store reader).
 */
import {validAppliedPaths} from './codingUndoPaths.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const UNDO_SIDECAR_DIR = 'undo';
export const UNDO_SIDECAR_MAX_BYTES = 64 * 1024;
// The original 64 KiB remains the ceiling for all fields except the fixed-width
// path commitments. Reserve at most 60 bytes per bound entry plus the envelope.
const MAX_PINS = 10_000;
const MAX_RECORD = UNDO_SIDECAR_MAX_BYTES + 128 + 60 * MAX_PINS;
const TASK_ID = /^[A-Za-z0-9_-]{1,200}$/;
const DIGEST = /^[a-f0-9]{64}$/;

export type UndoSidecar = { version: 1; taskId: string; candidateDigest: string; undo?: unknown; appliedPaths?: unknown; preApplySnapshot?: unknown };
export type UndoSidecarRead = { entries: Map<string, UndoSidecar>; issues: Map<string, string> };

export function undoSidecarDirectory(codingDirectory: string) { return path.join(codingDirectory, UNDO_SIDECAR_DIR); }
export function undoSidecarFile(codingDirectory: string, taskId: string) {
  if (!TASK_ID.test(taskId)) throw new Error('Undo record task id is not a safe file name.');
  return path.join(undoSidecarDirectory(codingDirectory), `${taskId}.json`);
}
export function undoSidecarBytes(entry: UndoSidecar) { return `${JSON.stringify(entry, null, 2)}\n`; }

/** Shape check only; the caller binds the entry to its task (status, binding digest, record rules). */
export function parseUndoSidecar(text: string, expectedTaskId: string): UndoSidecar {
  if (Buffer.byteLength(text) > MAX_RECORD) throw new Error('Undo record exceeds its size bound.');
  const value = JSON.parse(text) as unknown;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Undo record is invalid.');
  const v = value as Record<string, unknown>, allowed = ['version', 'taskId', 'candidateDigest', 'undo', 'preApplySnapshot', 'appliedPaths'];
  if (Object.keys(v).some(k => !allowed.includes(k)) || v.version !== 1 || v.taskId !== expectedTaskId
    || typeof v.candidateDigest !== 'string' || !DIGEST.test(v.candidateDigest) || (v.undo === undefined && v.preApplySnapshot === undefined && v.appliedPaths === undefined))
    throw new Error('Undo record is invalid.');
  const pins = (v.appliedPaths as {pins?:unknown})?.pins;
  if (v.appliedPaths !== undefined && (!Array.isArray(pins) || pins.length > MAX_PINS
    || !validAppliedPaths(v.appliedPaths,pins.length))) throw new Error('Invalid applied paths.');
  const allowance = Array.isArray(pins) ? 128 + 60 * pins.length : 0;
  if (Buffer.byteLength(text) > UNDO_SIDECAR_MAX_BYTES + allowance ||
      Buffer.byteLength(JSON.stringify({...v,appliedPaths:undefined},null,2)) > UNDO_SIDECAR_MAX_BYTES)
    throw new Error('Undo record exceeds its size bound.');
  return v as UndoSidecar;
}

function idFromName(name: string) { return name.endsWith('.json') && TASK_ID.test(name.slice(0, -5)) ? name.slice(0, -5) : null; }

/** Reads every sidecar. Temp files (`*.tmp-*`) of an interrupted writer are ignored. Never writes. */
export async function readUndoSidecars(codingDirectory: string): Promise<UndoSidecarRead> {
  const out: UndoSidecarRead = { entries: new Map(), issues: new Map() }, dir = undoSidecarDirectory(codingDirectory);
  let names: string[];
  try { names = await fs.readdir(dir); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return out;
    out.issues.set('*', 'Undo records are unreadable.'); return out;
  }
  for (const name of names.sort()) {
    const id = idFromName(name); if (!id) continue;
    try {
      const file = path.join(dir, name), st = await fs.lstat(file);
      if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_RECORD) throw new Error('Undo record is not a bounded regular file.');
      out.entries.set(id, parseUndoSidecar(await fs.readFile(file, 'utf8'), id));
    } catch { out.issues.set(id, 'The Undo record for this task is unreadable.'); }
  }
  return out;
}
async function syncDirectory(dir: string) {
  const handle = await fs.open(dir, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

/** Durable atomic replace of one sidecar; skipped when the bytes are already current. Removes its temp on failure. */
export async function writeUndoSidecar(codingDirectory: string, entry: UndoSidecar, fence?: () => void) {
  const file = undoSidecarFile(codingDirectory, entry.taskId), payload = undoSidecarBytes(entry);
  parseUndoSidecar(payload, entry.taskId);
  const current = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
  if (current === payload) return false;
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.tmp-${randomUUID()}`;
  let published = false;
  try {
    fence?.();
    const handle = await fs.open(temp, 'wx', 0o600);
    try { await handle.writeFile(payload, 'utf8'); await handle.sync(); } finally { await handle.close(); }
    parseUndoSidecar(await fs.readFile(temp, 'utf8'), entry.taskId);
    fence?.();
    await fs.rename(temp, file); published = true;
    await syncDirectory(path.dirname(file));
  } finally { if (!published) await fs.rm(temp, { force: true }).catch(() => undefined); }
  return true;
}
