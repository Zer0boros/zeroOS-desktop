/** Bounded fixed-helper transport and read-only identity reconciliation. No grants. */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { WORKSPACE_LIMITS, workspaceHash, workspaceWriteNotStarted, type WorkspaceNotStarted, type WorkspaceWrite, type WorkspaceObserved } from './codingWorkspaceForms.js';
export type WorkspaceHelper = { path: string; sha256: string };
export type NativeMessage = Record<string, unknown>;
/** Only transport paths positively known not to have spawned may create this. */
export class WorkspaceHelperNotStarted extends Error {
 readonly evidence: WorkspaceNotStarted;
 constructor(stage: WorkspaceNotStarted['stage'], cause: unknown) {
  const reason = String(cause instanceof Error ? cause.message : cause).replace(/\0/g, '').slice(0, 500) || 'Dispatch refused';
  super(`Workspace helper not started (${stage}): ${reason}`, { cause }); this.evidence = { stage, reason };
 }
}
export async function verifyWorkspaceHelper(helper: WorkspaceHelper) {
 const st = await fs.lstat(helper.path);
 if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || await fs.realpath(helper.path) !== helper.path || !(st.mode & 0o111) || workspaceHash(await fs.readFile(helper.path)) !== helper.sha256) throw new Error('Unqualified fixed workspace helper.');
}
export async function runWorkspaceHelper(helper: WorkspaceHelper, args: string[], fence: () => void, observe: (message: NativeMessage, child: ChildProcessWithoutNullStreams) => Promise<void>) {
 try { await verifyWorkspaceHelper(helper); } catch (error) { throw new WorkspaceHelperNotStarted('verification', error); }
 try { fence(); } catch (error) { throw new WorkspaceHelperNotStarted('fence', error); }
 // No await between synchronous pending-authority/cancellation fence and spawn.
 let child: ChildProcessWithoutNullStreams;
 try { child = spawn(helper.path, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } }); } catch (error) { throw new WorkspaceHelperNotStarted('spawn', error); }
 let bytes = 0, stderr = '', failure: unknown, spawnError: unknown, spawned = false, tail = Promise.resolve(); const messages: NativeMessage[] = [];
 child.once('spawn', () => { spawned = true; });
 child.once('error', error => { spawnError = error; failure = error; });
 child.stdin.on('error', error => { failure = error; });
 child.stderr.on('data', (b: Buffer) => { if (stderr.length < 8192) stderr += b.toString('utf8').slice(0, 8192 - stderr.length); });
 createInterface({ input: child.stdout }).on('line', line => {
  bytes += Buffer.byteLength(line); if (bytes > 1048576) { failure = new Error('Workspace helper output bound exceeded.'); child.kill('SIGKILL'); return; }
  tail = tail.then(async () => { const value: unknown = JSON.parse(line); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid helper protocol.'); const message = value as NativeMessage; messages.push(message); await observe(message, child); }).catch(error => { failure = error; child.stdin.end(); });
 });
 const timer = setTimeout(() => { failure = new Error('Workspace helper timeout; settlement observed separately.'); child.stdin.end(); child.kill('SIGKILL'); }, 45000);
 const exit = await new Promise<{ code: number | null; signal: string | null }>(resolve => { child.once('close', (code, signal) => resolve({ code, signal })); }).finally(() => clearTimeout(timer));
 await tail;
 if (!spawned && child.pid === undefined && spawnError) throw new WorkspaceHelperNotStarted('spawn', spawnError);
 if (!spawned || child.pid === undefined) throw new Error('Workspace dispatch lacks positive spawn/settlement evidence.');
 return { pid: child.pid!, exit, messages, failure, stderr };
}
async function identityAt(file: string) {
 try { const st = await fs.lstat(file); if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > WORKSPACE_LIMITS.fileBytes || await fs.realpath(file) !== file) return null;
  const fd = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); try { const before = await fd.stat(); if (!before.isFile() || before.nlink !== 1 || before.size > WORKSPACE_LIMITS.fileBytes || before.ino !== st.ino || before.dev !== st.dev) return null;
   const bytes = await fd.readFile(), after = await fd.stat(); if (before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || bytes.length > WORKSPACE_LIMITS.fileBytes || await fs.realpath(file) !== file) return null; return { dev: st.dev, ino: st.ino, sha: workspaceHash(bytes) }; } finally { await fd.close(); }
 } catch (error) { if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) return null; throw error; }
}
/** Observation only; never starts/kills a process or mutates an external entry. */
export async function reconcileWorkspaceWrite(write: WorkspaceWrite): Promise<WorkspaceObserved['state']> {
 if (workspaceWriteNotStarted(write)) return 'not_applied';
 if (!write.helper?.settled) return 'unknown';
 const visible = await identityAt(path.join(write.root.path, write.relative)), displaced = await identityAt(write.handoff), p = write.prepared;
 if (!p) return write.state === 'no_change' ? 'no_change' : write.state === 'not_applied' ? 'not_applied' : 'unknown';
 const owns = (v: Awaited<ReturnType<typeof identityAt>>, dev: number, ino: number, sha: string) => v?.dev === dev && v.ino === ino && v.sha === sha;
 if ('absent' in write.expected) return owns(visible, p.dev, p.ino, write.newSha256) && !displaced ? 'applied' : !visible && owns(displaced, p.dev, p.ino, write.newSha256) ? 'not_applied' : 'unknown';
 if (owns(visible, p.dev, p.ino, write.newSha256) && owns(displaced, write.expected.dev, write.expected.ino, write.expected.sha256)) return 'applied';
 if (owns(visible, write.expected.dev, write.expected.ino, write.expected.sha256) && owns(displaced, p.dev, p.ino, write.newSha256)) return 'not_applied';
 return visible && displaced && (visible.dev === p.dev && visible.ino === p.ino || displaced.dev === write.expected.dev && displaced.ino === write.expected.ino) ? 'conflict' : 'unknown';
}
