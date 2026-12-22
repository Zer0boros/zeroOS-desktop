/** Inactive P3 primitive. Only real fixed-fd native queries; no injected trust-success callback. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn, type ChildProcess} from 'node:child_process';
import type {Stream} from 'node:stream';

export type P3Executable = Readonly<{path: string; sha256: string}>;
export type P3KernelPeer = Readonly<{uid: number; pid: number; pidversion: number}>;
export class P3PeerUnavailable extends Error { constructor() { super('P3 peer unavailable.'); } }
/** 69169 ZP-101 split: the same refusal, only marked so the admission log can say the 500 ms query deadline passed. */
export class P3PeerTimeout extends P3PeerUnavailable {}
export class P3ArtifactUnavailable extends Error { constructor() { super('P3 artifact unavailable.'); } }
export class P3RetirementUnavailable extends Error { constructor() { super('P3 child retirement unconfirmed.'); } }
export const P3_PROBE_LIMIT = 8;
export const P3_PROBE_MS = 1_250;
export function p3ChildAlive(child: ChildProcess): boolean {
  return child.pid !== undefined && child.exitCode === null && child.signalCode === null;
}
export function p3Executable(value: P3Executable): P3Executable {
  if (!value || typeof value.path !== 'string' || !path.isAbsolute(value.path) ||
      path.normalize(value.path) !== value.path || !/^[a-f0-9]{64}$/.test(value.sha256)) throw new P3ArtifactUnavailable();
  return Object.freeze({path: value.path, sha256: value.sha256});
}
export async function verifyP3Executable(pin: P3Executable): Promise<void> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    const before = await fs.lstat(pin.path);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 ||
        before.uid !== process.getuid?.() || (before.mode & 0o022) !== 0 || (before.mode & 0o100) === 0 ||
        before.size === 0 || before.size > 256 * 1024 * 1024 || await fs.realpath(pin.path) !== pin.path)
      throw new P3ArtifactUnavailable();
    handle = await fs.open(pin.path, 'r');
    const opened = await handle.stat();
    if (opened.dev !== before.dev || opened.ino !== before.ino) throw new P3ArtifactUnavailable();
    const bytes = await handle.readFile(), after = await fs.lstat(pin.path), current = await handle.stat();
    if (after.dev !== before.dev || after.ino !== before.ino || current.size !== before.size ||
        current.mtimeMs !== before.mtimeMs || current.ctimeMs !== before.ctimeMs ||
        createHash('sha256').update(bytes).digest('hex') !== pin.sha256) throw new P3ArtifactUnavailable();
  } catch { throw new P3ArtifactUnavailable(); }
  finally { await handle?.close(); }
}
export function parseP3KernelPeer(raw: string): P3KernelPeer {
  if (Buffer.byteLength(raw) > 1024 || !/^\{"uid":(?:0|[1-9][0-9]*),"pid":[1-9][0-9]*,"pidversion":[1-9][0-9]*\}\n?$/.test(raw)) throw new P3PeerUnavailable();
  let v: Record<string, unknown>;
  try { v = JSON.parse(raw); } catch { throw new P3PeerUnavailable(); }
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'pid,pidversion,uid' ||
      ![v.uid, v.pid, v.pidversion].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 0xffff_ffff) ||
      Number(v.pid) === 0 || Number(v.pid) > 0x7fff_ffff || Number(v.pidversion) === 0) throw new P3PeerUnavailable();
  return Object.freeze({uid: v.uid as number, pid: v.pid as number, pidversion: v.pidversion as number});
}
async function waitExit(child: ChildProcess, ms: number): Promise<boolean> {
  if (!p3ChildAlive(child)) return true;
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); child.off('exit', exited); resolve(!p3ChildAlive(child)); };
    const exited = () => done(), timer = setTimeout(done, ms);
    child.once('exit', exited);
    if (!p3ChildAlive(child)) done();
  });
}
export async function retireP3Child(child: ChildProcess): Promise<void> {
  if (!p3ChildAlive(child)) return;
  child.kill('SIGTERM');
  if (await waitExit(child, 5000)) return;
  child.kill('SIGKILL');
  if (!await waitExit(child, 2000)) throw new P3RetirementUnavailable();
}
export function createP3PeerQueries(selected: P3Executable, lostCustody: () => void) {
  const pin = p3Executable(selected);
  const pending = new Set<AbortController>(), tasks = new Set<Promise<unknown>>();
  let closed = false;
  const query = (socket: Stream, external?: AbortSignal): Promise<P3KernelPeer> => {
    if (closed || external?.aborted || pending.size >= P3_PROBE_LIMIT) return Promise.reject(new P3PeerUnavailable());
    const control = new AbortController(); pending.add(control);
    const cancel = () => control.abort(); external?.addEventListener('abort', cancel, {once: true});
    let timedOut = false;
    const timer = setTimeout(() => {timedOut = true; cancel();}, P3_PROBE_MS);
    const task = (async () => {
      let child: ChildProcess | undefined, result: P3KernelPeer | undefined, failure: unknown;
      try {
        try { await verifyP3Executable(pin); } catch { lostCustody(); throw new P3ArtifactUnavailable(); }
        if (closed || control.signal.aborted) throw new P3PeerUnavailable();
        const raw = await new Promise<string>((resolve, reject) => {
          let output = '', errorBytes = 0, failed = false;
          let retirementTimer: ReturnType<typeof setTimeout> | undefined;
          child = spawn(pin.path, [], {stdio: ['ignore', 'pipe', 'pipe', socket], env: {PATH: '/usr/bin:/bin'}});
          const kill = () => {
            failed = true;
            if (child && p3ChildAlive(child)) child.kill('SIGKILL');
            if (!retirementTimer) retirementTimer = setTimeout(() => {
              if (child && p3ChildAlive(child)) {lostCustody(); reject(new P3RetirementUnavailable());}
              else reject(new P3PeerUnavailable());
            }, 2000);
          };
          control.signal.addEventListener('abort', kill, {once: true});
          child.stdout!.on('data', (bytes: Buffer) => {
            if (Buffer.byteLength(output) + bytes.length > 1024) {kill(); return;}
            output += bytes.toString('utf8');
          });
          child.stderr!.on('data', (bytes: Buffer) => {errorBytes += bytes.length; if (errorBytes > 512) kill();});
          child.once('error', () => {failed = true;});
          child.once('close', code => {
            clearTimeout(retirementTimer); control.signal.removeEventListener('abort', kill);
            if (failed || code !== 0 || errorBytes !== 0 || control.signal.aborted) reject(new P3PeerUnavailable());
            else resolve(output);
          });
          if (control.signal.aborted) kill();
        });
        if (closed || control.signal.aborted) throw new P3PeerUnavailable();
        result = parseP3KernelPeer(raw);
      } catch (error) { failure = error; } finally {
        clearTimeout(timer); external?.removeEventListener('abort', cancel);
        if (child && p3ChildAlive(child)) {
          try { await retireP3Child(child); } catch {lostCustody(); failure = new P3RetirementUnavailable();}
        }
        pending.delete(control);
      }
      if (failure !== undefined) throw failure;
      if (!result) throw new P3PeerUnavailable();
      return result;
    })();
    tasks.add(task); void task.then(() => tasks.delete(task), () => tasks.delete(task));
    return new Promise<P3KernelPeer>((resolve, reject) => {
      const abort = () => reject(timedOut ? new P3PeerTimeout() : new P3PeerUnavailable());
      control.signal.addEventListener('abort', abort, {once: true});
      void task.then(resolve, reject).finally(() => control.signal.removeEventListener('abort', abort));
      if (control.signal.aborted) abort();
    });
  };
  return Object.freeze({
    query,
    active: () => pending.size,
    async stop() {
      closed = true; for (const control of pending) control.abort();
      const results = await Promise.allSettled([...tasks]);
      if (results.some(r => r.status === 'rejected' && r.reason instanceof P3RetirementUnavailable)) throw new P3RetirementUnavailable();
    },
  });
}
