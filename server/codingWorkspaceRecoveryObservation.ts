/** Fixed read-only observer and process-local custody cache. No HTTP, signals,
 * canonical writer, lifecycle transition or recovery disposition authority. */
import { execFile } from 'node:child_process';
import { promisify, isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { workspaceObject, type WorkspaceFixedProfile, type WorkspaceProcessIdentity, type WorkspaceRecoverySlot } from './codingWorkspaceForms.js';
import { verifyWorkspaceHelper } from './codingWorkspaceWrite.js';
const exec = promisify(execFile);
export type ObservedWorkspaceProcess = { pid: number; ppid: number; group: number; status: number; sec: number; usec: number };
export type CompleteWorkspaceObservation = { observerPid:number; complete: true; group: number; members: ObservedWorkspaceProcess[]; identities: ObservedWorkspaceProcess[] };
function positive(v: unknown, minimum = 1): v is number { return Number.isSafeInteger(v) && Number(v) >= minimum && Number(v) <= 2147483647; }
function processInfo(v: unknown): ObservedWorkspaceProcess {
 const o = workspaceObject(v, ['pid', 'ppid', 'group', 'status', 'sec', 'usec']);
 if (!positive(o.pid, 2) || !positive(o.ppid, 0) || !positive(o.group, 2) || !positive(o.status) || !Number.isSafeInteger(o.sec) || Number(o.sec) <= 0 || !positive(o.usec, 0) || Number(o.usec) > 999999) throw new Error('WORKER_UNVERIFIED: invalid observer identity.');
 return o as ObservedWorkspaceProcess;
}
export async function observeWorkspaceIdentities(profile: WorkspaceFixedProfile, group: number, pids: number[] = []): Promise<CompleteWorkspaceObservation> {
 if (!positive(group, 2) || pids.length > 128 || pids.some(p => !positive(p, 2))) throw new Error('WORKER_UNVERIFIED: invalid bound process query.');
 await verifyWorkspaceHelper(profile);
 const running = exec(profile.path, ['observe-complete', String(group), ...pids.map(String)], { timeout: 1000, maxBuffer: 1048576, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
 const result=await running;
 const o = workspaceObject(JSON.parse(result.stdout), ['complete', 'group', 'members', 'identities']);
 if (result.stderr || o.complete !== true || o.group !== group || !Array.isArray(o.members) || !Array.isArray(o.identities) || o.members.length >= 4096 || o.identities.length > pids.length) throw new Error('WORKER_UNVERIFIED: incomplete process coverage.');
 const members = o.members.map(processInfo), identities = o.identities.map(processInfo);
 if (members.some(p => p.group !== group) || identities.some(p => !pids.includes(p.pid)) || new Set(members.map(p => p.pid)).size !== members.length || new Set(identities.map(p => p.pid)).size !== identities.length) throw new Error('WORKER_UNVERIFIED: contradictory coverage.');
 return { complete: true, group, members, identities, observerPid:running.child.pid! };
}
/** Omission is not proof: only explicit kernel ESRCH establishes absence. */
export function workspaceKernelAbsent(pid: number) {
 if (!positive(pid, 2)) return false;
 try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}
let profile: WorkspaceFixedProfile | undefined;
let custody: Promise<WorkspaceProcessIdentity> | undefined;
/** Trusted control-plane setup, not a request/body field. Cache once per process.
 * An initialization failure stays unavailable; no replacement profile retry. */
export function initializeWorkspaceRecoveryObserver(observer: WorkspaceFixedProfile): Promise<WorkspaceProcessIdentity> {
 if (profile && !isDeepStrictEqual(profile, observer)) return Promise.reject(new Error('Recovery observer profile already bound.'));
 profile ??= structuredClone(observer);
 custody ??= (async () => {
  const observed = await observeWorkspaceIdentities(profile!, process.pid, [process.pid]);
  const self = observed.identities.find(p => p.pid === process.pid);
  if (!self || self.status === 5) throw new Error('CONTROL_PLANE_OWNER_UNVERIFIED');
  return { pid: self.pid, sec: self.sec, usec: self.usec, pgid: self.group, incarnation: `ai_${randomUUID()}` };
 })();
 return custody.then(identity => structuredClone(identity));
}
export async function workspaceRecoverySlot(turnId: string, helper: WorkspaceFixedProfile): Promise<WorkspaceRecoverySlot> {
 if (!custody || !profile) throw new Error('WORKER_UNVERIFIED: trusted recovery observer unavailable before admission.');
 await verifyWorkspaceHelper(helper);
 return { turnId, producer: structuredClone(await custody), observer: structuredClone(profile), helper: structuredClone(helper), allowance: 65536, claims: [], fulfilments: [] };
}
export async function workspaceRecoveryProducer() {
 if(!custody)throw new Error('WORKER_UNVERIFIED: recovery observer unavailable.');
 return structuredClone(await custody);
}

export function workspaceRecoveryObserverProfile() {if(!profile)throw new Error('WORKER_UNVERIFIED');return structuredClone(profile);}
