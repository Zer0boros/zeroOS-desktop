/* One temporary ordinary-history authority. No IO, archive or expiry ledger. */
import path from 'node:path';
import { workspaceObject, workspaceId, workspaceHash, parseWorkspaceRoot, type WorkspaceFields, type WorkspaceRecoveryFields, type WorkspaceRoot, type WorkspaceFixedProfile } from './codingWorkspaceForms.js';
import { parseRootDataVolume, type RootDataVolume } from '../shared/contracts/fsIdentity.js';
export type ThreadExpiry = {
    operationId: string;
    principal: 'local-owner';
    at: number;
    threadId: string;
    revision: number;
    root: WorkspaceRoot & { volume?: RootDataVolume };
    codeSha: string;
    runtimeBefore: string | null;
    runtimeAfter: string | null;
    peSha: string;
    artifacts: {
        sha256: string;
        dev: number;
        ino: number;
    }[];
    handoffs: {
        writeId: string;
        disposition: 'absent' | 'leave' | 'remove';
    }[];
    helper: WorkspaceFixedProfile | null;
};
type Source = WorkspaceFields & WorkspaceRecoveryFields & {
    projects: unknown[];
    tasks: unknown[];
    caller?: import('./codingCallerForms.js').CallerFields;
};
export function expiryCodingDigest(s: Source) { return workspaceHash(JSON.stringify({ projects: s.projects, tasks: s.tasks, workspaces: s.workspaces, threads: s.threads, writes: s.writes, artifacts: s.artifacts, reservations: s.reservations, recoverySlots: s.recoverySlots, resolutions: s.resolutions, ...(s.caller?{caller:s.caller}:{}) })); }
export const expiryBytesDigest = (bytes: string | null) => bytes === null ? null : workspaceHash(bytes);
function fail(): never { throw new Error('Invalid closed thread expiry authority.'); }
function integer(n: unknown) { if (!Number.isSafeInteger(n) || Number(n) < 0)
    fail(); }
function digest(n: unknown) { if (typeof n !== 'string' || !/^[a-f0-9]{64}$/.test(n))
    fail(); }
export function parseThreadExpiry(v: unknown, s: Source): ThreadExpiry | null {
    if (v === null)
        return null;
    const o = workspaceObject(v, ['operationId', 'principal', 'at', 'threadId', 'revision', 'root', 'codeSha', 'runtimeBefore', 'runtimeAfter', 'peSha', 'artifacts', 'handoffs', 'helper']) as unknown as ThreadExpiry;
    if (typeof o.operationId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(o.operationId) || o.principal !== 'local-owner')
        fail();
    integer(o.at);
    workspaceId(o.threadId);
    integer(o.revision);
    // The data root may carry the restart-stable volume; workspace roots themselves stay v1.
    { const { volume, ...plain } = (o.root ?? {}) as WorkspaceRoot & { volume?: unknown }; parseWorkspaceRoot(plain); if (volume !== undefined) try { parseRootDataVolume(volume); } catch { fail(); } }
    digest(o.codeSha);
    digest(o.peSha);
    for (const d of [o.runtimeBefore, o.runtimeAfter])
        if (d !== null)
            digest(d);
    const t = s.threads.find(t => t.id === o.threadId);
    if (!t || t.revision !== o.revision || o.codeSha !== expiryCodingDigest(s))
        fail();
    if (!Array.isArray(o.artifacts) || o.artifacts.length > 10000 || new Set(o.artifacts.map(a => a.sha256)).size !== o.artifacts.length)
        fail();
    for (const a of o.artifacts) {
        workspaceObject(a, ['sha256', 'dev', 'ino']);
        digest(a.sha256);
        integer(a.dev);
        integer(a.ino);
        if (!s.artifacts.some(x => x.sha256 === a.sha256 && x.allocation?.state !== 'reserved'))
            fail();
    }
    if (!Array.isArray(o.handoffs) || o.handoffs.length > 10000 || new Set(o.handoffs.map(h => h.writeId)).size !== o.handoffs.length)
        fail();
    for (const h of o.handoffs) {
        workspaceObject(h, ['writeId', 'disposition']);
        workspaceId(h.writeId);
        if (!['absent', 'leave', 'remove'].includes(h.disposition) || !s.writes.some(w => w.id === h.writeId && t.turns.some(u => u.id === w.turnId)))
            fail();
    }
    if (o.helper !== null) {
        workspaceObject(o.helper, ['path', 'sha256']);
        digest(o.helper.sha256);
        if (typeof o.helper.path !== 'string' || !path.isAbsolute(o.helper.path) || path.resolve(o.helper.path) !== o.helper.path || o.helper.path.length > 4096)
            fail();
    }
    return structuredClone(o);
}
export function assertNoThreadExpiry(s: {
    threadExpiry?: ThreadExpiry | null;
}) { if (s.threadExpiry)
    throw new Error('THREAD_EXPIRY_PENDING'); }
