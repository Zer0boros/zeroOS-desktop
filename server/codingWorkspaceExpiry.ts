import {nativeEffects,effectDescriptor,type EffectConfirmation} from './nativeEffects.js';
import {callerHistoryInert} from './codingCallerSettlementForms.js';
import { parseWorkspaceCheckSnapshot } from './codingDjobForms.js';
import { callerContentReferences, assertCallerExpiry } from './codingCallerForms.js';
import { isCallerSession } from './codingCallerRuntimeForms.js';
/** Explicit internal Owner expiry. No route, model tool, startup mutation or archive. */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as coding from './codingAgent.js';
import * as supervisor from './supervisor.js';
import * as permissions from './permissions.js';
import * as workspace from './codingWorkspace.js';
import { openCodingAgentSessions, validateCallerAgentSessions } from './agentSessions.js';
import { isWorkspaceSession, encodeAgentSessionStore } from './agentSessionContracts.js';
import { read, rootIdentity } from './lifecycleStoreIO.js';
import { sameRoot, stableIdentity } from './fsIdentity.js';
import { expiryRuntimePost } from './codingWorkspaceExpiryRuntime.js';
import { expiryCodingDigest, expiryBytesDigest, assertNoThreadExpiry, type ThreadExpiry } from './codingWorkspaceExpiryForms.js';
import { workspaceHash, workspaceWriteSettled, workspaceWriteNotStarted, WORKSPACE_LIMITS, type WorkspaceWrite, type WorkspaceFields, type WorkspaceRecoveryFields, type WorkspaceFixedProfile } from './codingWorkspaceForms.js';
import { verifyWorkspaceHelper } from './codingWorkspaceWrite.js';
import { observeWorkspaceIdentities, workspaceKernelAbsent } from './codingWorkspaceRecoveryObservation.js';
const exec = promisify(execFile);
type Store = coding.CodingStore & WorkspaceFields & WorkspaceRecoveryFields;
let helper: WorkspaceFixedProfile | null = null;
/** Trusted release/control setup only; never a caller/model body field. */
export function initializeExpiryHelper(profile: WorkspaceFixedProfile) { if (helper && !isDeepStrictEqual(helper, profile))
    throw new Error('THREAD_EXPIRY_HELPER_CHANGED'); helper = structuredClone(profile); }
type Ticket = {
    secret: string;
    root: string;
    generation: string;
    plan: ThreadExpiry;
    expires: number;
};
const tickets = new Map<string, Ticket>();
function reject(why: string): never { throw new Error('THREAD_EXPIRY_' + why); }
async function owner<T>(action: (root: string, owner: Awaited<ReturnType<typeof openCodingAgentSessions>>) => Promise<T>) {
    return supervisor.withThreadExpiryControl(async (root) => { const runtime = await openCodingAgentSessions(root); return runtime.withExpiryMaintenance(() => action(root, runtime)); });
}
async function noTemps(root: string, store: Store) {
    for (const dir of ['coding', 'agent-sessions'])
        for (const n of await fs.readdir(path.join(root, dir)).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT')
            return []; throw e; }))
            if (n.startsWith('store.json.tmp-'))
                reject('TEMP_EVIDENCE');
    const known = new Set(store.artifacts.map(a => a.sha256));
    for (const n of await fs.readdir(path.join(root, 'coding/tasks/workspace-artifacts')).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT')
        return []; throw e; })) {
        const hash = n.split('.tmp-')[0];
        if (!known.has(hash))
            reject('UNCLASSIFIED_ARTIFACT');
    }
}
/** Stable regular-file observation. Absence differs from unsupported/changed state. */
async function fileIdentity(file: string) {
    try {
        let ancestor = path.parse(file).root;
        for (const part of file.slice(ancestor.length).split('/')) {
            ancestor = path.join(ancestor, part);
            if ((await fs.lstat(ancestor)).isSymbolicLink())
                reject('UNCLASSIFIED_FILE');
        }
        const st = await fs.lstat(file);
        if (!st.isFile() || st.nlink !== 1 || st.size > WORKSPACE_LIMITS.fileBytes || await fs.realpath(file) !== file)
            reject('UNCLASSIFIED_FILE');
        const fd = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const before = await fd.stat(), bytes = await fd.readFile(), after = await fd.stat();
            if (before.ino !== st.ino || before.dev !== st.dev || before.size !== bytes.length || before.nlink !== 1 || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs)
                reject('FILE_CHANGED');
            return { dev: st.dev, ino: st.ino, bytes: bytes.length, sha256: workspaceHash(bytes) };
        }
        finally {
            await fd.close();
        }
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT')
            return null;
        throw e;
    }
}
function writesFor(s: Store, threadId: string) { const t = s.threads.find(t => t.id === threadId); if (!t)
    reject('UNAVAILABLE'); return s.writes.filter(w => t.turns.some(u => u.id === w.turnId)); }
function expectedSibling(w: WorkspaceWrite, s: Store) {
    if (w.state === 'applied' && w.op === 'edit' && 'sha256' in w.expected)
        return { dev: w.expected.dev, ino: w.expected.ino, sha256: w.expected.sha256, bytes: w.expected.size };
    if (w.state === 'not_applied' && w.prepared && !workspaceWriteNotStarted(w))
        return { dev: w.prepared.dev, ino: w.prepared.ino, sha256: w.newSha256, bytes: s.artifacts.find(a => a.sha256 === w.newSha256)!.bytes };
    return null;
}
async function references(root:string,s: Store, runtime: Awaited<ReturnType<typeof validateCallerAgentSessions>>, threadId: string) {
    const t = s.threads.find(t => t.id === threadId)!;
    const turns = new Set(t.turns.map(u => u.id)), sessions = new Set(t.turns.map(u => u.sessionId));
    assertCallerExpiry(s.caller,turns,s);
    const associated = new Set(s.artifacts.filter(a => a.allocation && turns.has(a.allocation.turnId)).map(a => a.sha256));
    for (const w of s.writes.filter(w => turns.has(w.turnId))) {
        associated.add(w.newSha256);
        if ('sha256' in w.expected)
            associated.add(w.expected.sha256);
    }
    const surviving = new Set<string>();
    for (const w of s.writes.filter(w => !turns.has(w.turnId))) {
        surviving.add(w.newSha256);
        if ('sha256' in w.expected)
            surviving.add(w.expected.sha256);
    }
    for (const a of s.artifacts)
        if (a.allocation && !turns.has(a.allocation.turnId) && s.threads.some(t => t.turns.some(u => u.id === a.allocation!.turnId)))
            surviving.add(a.sha256);
    for (const session of runtime?.sessions ?? [])
        if (isWorkspaceSession(session))
            for (const result of [...session.calls.map(c => c.result), ...session.events.map(e => e.result), session.terminalResult]) {
                if (result && 'kind' in result && result.kind === 'workspace-evidence' && s.artifacts.some(a => a.sha256 === result.referenceId && a.sha256 === result.sha256))
                    (sessions.has(session.id) ? associated : surviving).add(result.sha256);
            }
    const callerRefs=callerContentReferences(s.caller,turns);for(const hash of callerRefs.associated)associated.add(hash);for(const hash of callerRefs.surviving)surviving.add(hash);
    for(const j of s.caller?.checkJobs??[]){const artifact=s.artifacts.find(a=>a.sha256===j.snapshotRef.sha256);if(!artifact)reject('CHECK_SNAPSHOT');const bytes=await read(root,artifact.relative);if(bytes===null||workspaceHash(bytes)!==artifact.sha256)reject('CHECK_SNAPSHOT');const snapshot=parseWorkspaceCheckSnapshot(JSON.parse(bytes));for(const ref of snapshot.manifestRef)(turns.has(j.turnId)?associated:surviving).add(ref.sha256);}
    for(const session of runtime?.sessions??[])if(isCallerSession(session)&&!sessions.has(session.id)){for(const ref of [...session.calls.flatMap(c=>[c.requestRef,c.resultRef]),...session.generations.map(g=>g.responseRef)].filter(r=>r!==null))if(ref.owner==='coding')surviving.add(ref.sha256);}
    if (s.resolutions.some(d => {
        if (turns.has(d.turnId) || d.sources.writes.some(w => s.writes.some(x => x.id === w.id && turns.has(x.turnId))) || d.sources.artifacts.some(a => associated.has(a.sha256)))
            return true;
        // Owning parsers bind these indices/hashes to this decision's own turn.
        if (d.sources.writes.some(source => {
            const w = s.writes.find(w => w.id === source.id)!;
            return associated.has(w.newSha256) || 'sha256' in w.expected && associated.has(w.expected.sha256);
        }))
            return true;
        const turn = s.threads.flatMap(t => t.turns).find(t => t.id === d.turnId)!;
        const session = runtime?.sessions.find(session => session.id === turn.sessionId);
        if (!session || workspaceHash(JSON.stringify(session)) !== d.sources.runtime)
            return false; // Recovery binding validation rejects mismatched sources before this scan.
        if(isCallerSession(session)){const refs=callerContentReferences(s.caller,new Set([session.origin.turnId]));return [...refs.associated].some(sha=>associated.has(sha));}
        if(!isWorkspaceSession(session))return false;
        return [...session.calls.map(c => c.result), ...session.events.map(e => e.result), session.terminalResult].some(result =>
            result && 'kind' in result && result.kind === 'workspace-evidence' && associated.has(result.sha256) && s.artifacts.some(a => a.sha256 === result.referenceId && a.sha256 === result.sha256));
    }))
        reject('RECOVERY_LINKED');
    for (const slot of s.recoverySlots) {
        if (turns.has(slot.turnId) && slot.fulfilments.length)
            reject('RECOVERY_LINKED');
        for (const f of slot.fulfilments)
            if (turns.has(f.byTurnId) || associated.has(f.sha256))
                reject('RECOVERY_LINKED');
    }
    if (s.artifacts.some(a => associated.has(a.sha256) && a.allocation?.state === 'reserved'))
        reject('RESERVED_ARTIFACT');
    return { associated, surviving, candidates: [...associated].filter(h => !surviving.has(h)).sort() };
}
async function classifyHandoff(w: WorkspaceWrite, s: Store): Promise<'absent' | 'leave' | 'remove'> {
    let object: Awaited<ReturnType<typeof fileIdentity>>;
    try {
        object = await fileIdentity(w.handoff);
    }
    catch {
        return 'leave';
    }
    if (!object)
        return 'absent';
    const expected = expectedSibling(w, s);
    if (!helper || !expected || !isDeepStrictEqual(object, expected) || !w.prepared)
        return 'leave';
    try {
        await (await import('./codingWorkspaceAuthority.js')).assertWorkspaceRootAllowed(s.threadExpiry?.root.path ?? (await (await import('./config.js')).readConfig()).dataRoot, w.root.path);
        if (!isDeepStrictEqual(await rootIdentity(w.root.path), w.root))
            return 'leave';
        const parent = await rootIdentity(w.parent);
        if (parent.path !== w.prepared.parentPath || parent.dev !== w.prepared.parentDev || parent.ino !== w.prepared.parentIno)
            return 'leave';
        for (const other of s.writes) {
            const current = await fileIdentity(path.join(other.root.path, other.relative));
            if (current?.dev === object.dev && current.ino === object.ino)
                return 'leave';
            if (other.id !== w.id && ([other.prepared, 'dev' in other.expected ? other.expected : null].some(v => v?.dev === object.dev && v.ino === object.ino) || other.handoff === w.handoff))
                return 'leave';
        }
    }
    catch {
        return 'leave';
    }
    return 'remove';
}
async function build(root: string, threadId: string): Promise<ThreadExpiry> {
    const s = await coding.readCodingWorkspaceStore(root) as Store;
    assertNoThreadExpiry(s);
    if (s.schemaVersion < 3)
        reject('NOT_ACTIVATED');
    const t = s.threads.find(t => t.id === threadId);
    if (!t)
        reject('UNAVAILABLE');
    if (supervisor.status().lifecycle !== 'off')
        reject('OFF_REQUIRED');
    permissions.assertWorkspacePermissionQuiescent();
    const pe = await read(root, 'permissions/store.json');
    if (pe === null)
        reject('PE_MISSING');
    const p = permissions.parsePermissionStore(JSON.parse(pe));
    if (permissions.permissionVariant(p) !== 2 && permissions.permissionVariant(p) !== 3 || p.principal !== 'local-owner')
        reject('AUTHORITY_DENIED');
    await noTemps(root, s);
    await workspace.validateWorkspaceArtifacts(root);
    await workspace.assertWorkspaceQuiescent(root);
    const runtime = await validateCallerAgentSessions(root), raw = await read(root, 'agent-sessions/store.json');
    const writes = writesFor(s, t.id);
    for (const w of writes)
        if (!workspaceWriteSettled(w) || !['applied', 'no_change', 'not_applied'].includes(w.state))
            reject('UNSETTLED_EFFECT');
    for (const u of t.turns) {
        const execution=s.caller?.executions.find(e=>e.turnId===u.id),inert=!!execution&&callerHistoryInert(s.caller,execution.id,s);
        if (!inert&&(u.state !== 'completed' || s.reservations.find(r => r.turnId === u.id)?.state !== 'released') || !s.recoverySlots.some(r => r.turnId === u.id))
            reject('INELIGIBLE_TURN');
        if(!inert)await workspace.assertWorkspaceCompletionEvidence(root, s, t.id, u, true);
        const session = runtime?.sessions.find(r => r.id === u.sessionId);
        if(session&&isCallerSession(session)){if(!inert&&session.calls.some(c=>c.settlement!=='confirmed'))reject('UNCLASSIFIED_CALL');}else if (!session || !isWorkspaceSession(session))
            reject('RUNTIME_RELATIONSHIP');
        for (const c of isWorkspaceSession(session)?session.calls:[])
            if (c.outcome !== 'completed' && !(c.outcome === 'failed' && writes.some(w => w.callId === c.id && workspaceWriteNotStarted(w))))
                reject('UNCLASSIFIED_CALL');
        const slot = s.recoverySlots.find(r => r.turnId === u.id)!;
        const identities = [slot.producer, ...writes.filter(w => w.turnId === u.id && w.helper).map(w => w.helper!)];
        const observed = await observeWorkspaceIdentities(slot.observer, slot.producer.pgid, [...new Set(identities.map(p => p.pid))]);
        for (const identity of identities) {
            const found = observed.identities.find(p => p.pid === identity.pid);
            if (found) {
                if (found.sec !== identity.sec || found.usec !== identity.usec || found.status === 5)
                    continue;
                if (identity === slot.producer && identity.pid === process.pid)
                    continue;
                reject('LIVE_HELPER');
            }
            else if (!workspaceKernelAbsent(identity.pid))
                reject('PROCESS_UNVERIFIED');
        }
    }
    const refs = await references(root,s, runtime, t.id);
    for (const a of s.artifacts.filter(a => refs.associated.has(a.sha256)))
        for (const n of await fs.readdir(path.dirname(path.join(root, a.relative))))
            if (n.startsWith(a.sha256 + '.tmp-'))
                reject('TEMP_EVIDENCE');
    if (helper)
        await verifyWorkspaceHelper(helper);
    const post = expiryRuntimePost(runtime, t, writes, s.caller), postBytes = post === null ? null : encodeAgentSessionStore(post);
    const artifacts: ThreadExpiry['artifacts'] = [];
    for (const hash of refs.candidates) {
        const a = s.artifacts.find(a => a.sha256 === hash)!;
        const identity = await fileIdentity(path.join(root, a.relative));
        if (!identity || identity.sha256 !== hash || identity.bytes !== a.bytes)
            reject('ARTIFACT_CHANGED');
        artifacts.push({ sha256: hash, dev: identity.dev, ino: identity.ino });
    }
    const handoffs: ThreadExpiry['handoffs'] = [];
    for (const w of writes)
        handoffs.push({ writeId: w.id, disposition: await classifyHandoff(w, s) });
    const intent: ThreadExpiry = { operationId: randomUUID(), principal: 'local-owner', at: Date.now(), threadId: t.id, revision: t.revision, root: stableIdentity(await rootIdentity(root)), codeSha: expiryCodingDigest(s), runtimeBefore: expiryBytesDigest(raw), runtimeAfter: expiryBytesDigest(postBytes), peSha: workspaceHash(pe), artifacts, handoffs, helper: structuredClone(helper) };
    const pending = { ...structuredClone(s), schemaVersion: s.schemaVersion===5?5 as const:4 as const, threadExpiry: intent };
    await coding.preflightThreadExpiryPublication(root, s, pending);
    const final = structuredClone(pending);
    removeExpiryBundle(final, intent);
    await coding.preflightThreadExpiryPublication(root, pending, final);
    return intent;
}
export function removeExpiryBundle(s: coding.CodingStore & WorkspaceFields, intent: ThreadExpiry) {
    const turns = new Set(s.threads.find(t => t.id === intent.threadId)!.turns.map(u => u.id)), artifacts = new Set(intent.artifacts.map(a => a.sha256));
    s.threads = s.threads.filter(t => t.id !== intent.threadId);
    s.writes = s.writes.filter(w => !turns.has(w.turnId));
    s.reservations = s.reservations.filter(r => !turns.has(r.turnId));
    s.recoverySlots = s.recoverySlots!.filter(r => !turns.has(r.turnId));
    s.artifacts = s.artifacts.filter(a => !artifacts.has(a.sha256));
    if(s.caller){if(s.caller.settlements)s.caller.settlements=s.caller.settlements.filter(r=>!turns.has(r.turnId));s.caller.checkJobs=s.caller.checkJobs.filter(j=>!turns.has(j.turnId));s.caller.resources=s.caller.resources.filter(r=>!turns.has(r.turnId));s.caller.executions=s.caller.executions.filter(e=>!turns.has(e.turnId));s.caller.evidence=s.caller.evidence.filter(e=>!turns.has(e.turnId));s.caller.access=s.caller.access.filter(a=>!turns.has(a.turnId));}
    s.threadExpiry = null;
}
export async function previewThreadExpiry(threadId: string, sessionSecret: string) {
    if (!sessionSecret)
        reject('AUTHORITY_DENIED');
    return owner(async (root) => {
        for (const [key, t] of tickets)
            if (t.expires < Date.now())
                tickets.delete(key);
        if (tickets.size >= 128)
            reject('TICKET_CAPACITY');
        const plan = await build(root, threadId), generation = workspaceHash((await read(root, 'coding/store.json'))!), ticket = randomUUID();
        tickets.set(ticket, { secret: workspaceHash(sessionSecret), root, generation, plan, expires: Date.now() + 60000 });
        return { ticket, threadId, revision: plan.revision, artifacts: plan.artifacts.length, handoffs: plan.handoffs, warning: 'Irreversible live history expiry; project files/permissions unchanged; no archive or undo.' };
    });
}
export async function validatePendingExpiry(root: string, c: coding.CodingStore & WorkspaceFields, requirePost: boolean) {
    const s = c as Store, e = s.threadExpiry;
    if (!e || (s.schemaVersion !== 4 && s.schemaVersion !== 5) || expiryCodingDigest(s) !== e.codeSha || !sameRoot(e.root, await rootIdentity(root)))
        reject('SOURCE_CHANGED');
    await noTemps(root, s);
    permissions.assertWorkspacePermissionQuiescent();
    if (workspaceHash((await read(root, 'permissions/store.json')) ?? '') !== e.peSha)
        reject('PE_CHANGED');
    const digest = expiryBytesDigest(await read(root, 'agent-sessions/store.json'));
    if (requirePost ? digest !== e.runtimeAfter : digest !== e.runtimeBefore && digest !== e.runtimeAfter)
        reject('RUNTIME_CHANGED');
    const runtime = await validateCallerAgentSessions(root);
    const refs = await references(root,s, runtime, e.threadId);
    for (const a of e.artifacts) {
        if (refs.surviving.has(a.sha256))
            reject('OUTSIDE_REFERENCE');
        for (const n of await fs.readdir(path.join(root, 'coding/tasks/workspace-artifacts')))
            if (n.startsWith(a.sha256 + '.tmp-'))
                reject('TEMP_EVIDENCE');
        const record = s.artifacts.find(x => x.sha256 === a.sha256)!;
        const identity = await fileIdentity(path.join(root, record.relative));
        if (identity && (identity.dev !== a.dev || identity.ino !== a.ino || identity.sha256 !== a.sha256 || identity.bytes !== record.bytes))
            reject('ARTIFACT_CHANGED');
        if (!identity && digest !== e.runtimeAfter)
            reject('ARTIFACT_MISSING');
    }
    const removed = new Set(e.artifacts.map(a => a.sha256));
    for (const a of s.artifacts.filter(a => !removed.has(a.sha256))) {
        const content = await read(root, a.relative);
        if (content === null && a.allocation?.state === 'reserved')
            continue;
        if (content === null || workspaceHash(content) !== a.sha256 || Buffer.byteLength(content) !== a.bytes)
            reject('ARTIFACT_CHANGED');
    }
    await (await import('./codingWorkspaceRecovery.js')).validateWorkspaceRecoveryBindings(root, s, true);
}
async function syncDir(dir: string) { const fd = await fs.open(dir, 'r'); try {
    await fd.sync();
}
finally {
    await fd.close();
} }
async function finish(root: string, runtime: Awaited<ReturnType<typeof openCodingAgentSessions>>, e: ThreadExpiry) {
    const c = await coding.readCodingWorkspaceStore(root);
    await validatePendingExpiry(root, c, false);
    await runtime.retireThreadHistory(e);
    await validatePendingExpiry(root, c, true);
    for (const a of e.artifacts) {
        const record = c.artifacts.find(x => x.sha256 === a.sha256)!;
        const file = path.join(root, record.relative);
        const identity = await fileIdentity(file);
        if (identity) {
            if (identity.dev !== a.dev || identity.ino !== a.ino || identity.sha256 !== a.sha256)
                reject('ARTIFACT_CHANGED');
            await fs.unlink(file);
        }
        await syncDir(path.dirname(file));
        if (await fileIdentity(file))
            reject('ARTIFACT_NOT_ABSENT');
    }
    const left: string[] = [];
    for (const h of e.handoffs) {
        const w = c.writes.find(w => w.id === h.writeId)!;
        if (h.disposition !== 'remove') {
            if (h.disposition === 'leave')
                left.push(w.handoff);
            continue;
        }
        const now = await classifyHandoff(w, c as Store);
        if (now === 'leave') {
            left.push(w.handoff);
            continue;
        }
        if (now === 'absent') {
            await syncDir(w.parent);
            continue;
        }
        if (!e.helper || !isDeepStrictEqual(helper, e.helper))
            reject('HELPER_CHANGED');
        await verifyWorkspaceHelper(e.helper);
        const expected = expectedSibling(w, c as Store)!;
        const result = await exec(e.helper.path, [w.root.path, String(w.root.dev), String(w.root.ino), w.relative, path.basename(w.handoff), String(w.prepared!.parentDev), String(w.prepared!.parentIno), String(expected.dev), String(expected.ino), String(expected.bytes), expected.sha256], { timeout: 5000, maxBuffer: 8192, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
        if (result.stderr)
            reject('CLEANUP_UNKNOWN');
        const state = JSON.parse(result.stdout).state;
        if (state === 'leave')
            left.push(w.handoff);
        else if (state !== 'removed' && state !== 'absent')
            reject('CLEANUP_UNKNOWN');
    }
    await validatePendingExpiry(root, await coding.readCodingWorkspaceStore(root), true);
    await coding.publishThreadExpiry(root, e, true);
    await workspace.validateWorkspaceArtifacts(root);
    await workspace.assertWorkspaceQuiescent(root);
    return { status: 'expired' as const, threadId: e.threadId, leftUntouched: left };
}
type ExpiryInput={ticket:string;operationId:string;consent:boolean};
const comparableExpiry=(e:ThreadExpiry)=>({...e,operationId:'',at:0});
async function exactExpiry(root:string,input:ExpiryInput,sessionSecret:string){
 const ticket=tickets.get(input.ticket);
 if(!ticket||ticket.secret!==workspaceHash(sessionSecret)||ticket.root!==root||ticket.expires<Date.now())reject('STALE');
 const pending=(await coding.readCodingWorkspaceStore(root)).threadExpiry;
 if(pending){if(pending.operationId!==input.operationId||pending.threadId!==ticket.plan.threadId)reject('IDEMPOTENCY_CONFLICT');return {ticket,intent:pending,pending:true};}
 if(ticket.generation!==workspaceHash((await read(root,'coding/store.json'))!))reject('STALE');
 const plan=await build(root,ticket.plan.threadId);
 if(JSON.stringify(comparableExpiry(plan))!==JSON.stringify(comparableExpiry(ticket.plan)))reject('STALE');
 return {ticket,intent:{...plan,operationId:input.operationId},pending:false};
}
export async function confirmThreadExpiry(input:ExpiryInput,sessionSecret:string,confirmEffect?:EffectConfirmation){
 if(input.consent!==true||!sessionSecret)reject('AUTHORITY_DENIED');
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(input.operationId))reject('INVALID_OPERATION');
 const prepared=await owner(async root=>{const exact=await exactExpiry(root,input,sessionSecret);return {root,...exact};});
 const ttl=Math.min(120000,prepared.ticket.expires-Date.now());if(ttl<1)reject('STALE');
 const describe=(root:string,exact:typeof prepared)=>effectDescriptor('coding.expiry',`${root} / ${exact.intent.threadId}`,
   'Permanently expire this Coding thread and its exact eligible artifacts. Other Chat history is unchanged.',
   {root,input,generation:exact.ticket.generation,intent:comparableExpiry(exact.intent),pending:exact.pending},ttl);
 const permit=await nativeEffects.confirm(describe(prepared.root,prepared),confirmEffect);
 // Native wait is outside the Supervisor/Runtime maintenance boundaries.
 return owner(async(root,runtime)=>{
  const exact=await exactExpiry(root,input,sessionSecret);permit.consume(describe(root,{root,...exact}));
  if(!exact.pending)await coding.publishThreadExpiry(root,exact.intent);
  const result=await finish(root,runtime,exact.intent);tickets.delete(input.ticket);return result;
 });
}
export async function retryThreadExpiry(input:{threadId:string;operationId:string;consent:boolean},sessionSecret:string,confirmEffect?:EffectConfirmation){
 if(input.consent!==true||!sessionSecret)reject('AUTHORITY_DENIED');
 const pending=await owner(async root=>{
  const e=(await coding.readCodingWorkspaceStore(root)).threadExpiry;
  if(!e)return null;if(e.threadId!==input.threadId||e.operationId!==input.operationId)reject('IDEMPOTENCY_CONFLICT');return {root,e};
 });
 if(!pending)return {status:'unavailable' as const};
 const describe=(root:string,e:ThreadExpiry)=>effectDescriptor('coding.expiry-retry',`${root} / ${e.threadId}`,
  'Retry the recorded Coding expiry operation. Existing partial-effect and retained-file checks still apply.',{root,input,intent:e});
 const permit=await nativeEffects.confirm(describe(pending.root,pending.e),confirmEffect);
 return owner(async(root,runtime)=>{const e=(await coding.readCodingWorkspaceStore(root)).threadExpiry;if(!e)reject('STALE');
  permit.consume(describe(root,e));return finish(root,runtime,e);});
}
