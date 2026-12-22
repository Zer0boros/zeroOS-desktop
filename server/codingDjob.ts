import { checkRecoveredReleased } from './codingDjobRecoveryForms.js';
/** Internal Run33 CHECK entry. Canonical owners admit every effect; private
 * native evidence cannot complete a call. No model loop or restart entry. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { isDeepStrictEqual as equal } from 'node:util';
import { callerHash, callerId, callerObject, callerRequire as must, type CallerRef } from './callerContracts.js';
import { readCodingWorkspaceStore, mutateCodingWorkspaceStore, assertWorkspaceDataRoot } from './codingAgent.js';
import { allocateCallerContent, validateCallerFoundation } from './codingCallerFoundation.js';
import { projectAuthoritySignal, callerAuthorityAtRoot, readCallerPermissions } from './permissions.js';
import { openCodingAgentSessions, validateCallerAgentSessions } from './agentSessions.js';
import { isCallerSession } from './codingCallerRuntimeForms.js';
import { prepareWorkspaceCheck, resolveWorkspaceCheckProfile, snapshotFreshness, type WorkspaceCheckTools, type CheckKind, type PreparedWorkspaceCheck, type WorkspaceCheckReservation } from './codingWorkspaceCheckSnapshot.js';
import { checkJobSourceDigest, checkResourceDigest, transitionCheckJob, parseCheckJob, parseCheckResource, type CheckJob, type CheckResource, type KernelIdentity } from './codingDjobForms.js';
import { initializeWorkspaceRecoveryObserver, workspaceRecoveryProducer, observeWorkspaceIdentities, workspaceKernelAbsent } from './codingWorkspaceRecoveryObservation.js';
import { assertWorkspaceRootAllowed } from './codingWorkspaceAuthority.js';
import { parseWorkspaceCheckSnapshot } from './codingDjobForms.js';
import { workspaceHash, workspaceScopeIsolated } from './codingWorkspaceForms.js';
import { codingCheckProfile } from './codingCheckRunner.js';
import { callerAuthorityAllows } from './callerAuthorityForms.js';
import { rootIdentity, durableWrite, read } from './lifecycleStoreIO.js';
import { verifySealedJob, emptyReceipt, type CheckReceipt, type ProcessIdentity } from './codingCheckRunner.js';
import { DjobFrames, sendDjobFrame } from './codingDjobPipe.js';
import { ordinaryOperations } from './ordinaryOperations.js';
import { acquireDataRootMutation } from './dataRoot.js';
import { verifyWorkspaceHelper } from './codingWorkspaceWrite.js';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
const exec = promisify(execFile), pause = (ms: number) => new Promise(r => setTimeout(r, ms));
export type DjobStage = 'PREPARED' | 'RESERVATION_WRITE' | 'RESERVED' | 'SPAWNED' | 'BOOTSTRAP' | 'BOOTSTRAP_WRITE' | 'BOOTSTRAP_BOUND' | 'BIND_SENT' | 'GROUP' | 'CUSTODY_WRITE' | 'CUSTODY_BOUND' | 'READY' | 'ATTEMPT_WRITE' | 'ATTEMPTED' | 'RELEASE_WRITE' | 'RELEASE_ARMED' | 'RUN_SENT' | 'RUN_ACCEPTED' | 'PROJECT_EXEC' | 'PRIVATE_RESULT' | 'IMPORT_WRITE' | 'IMPORTED' | 'RUNTIME_SETTLE_WRITE' | 'RUNTIME_SETTLED' | 'CLEANUP' | 'RELEASED';
/** Trusted qualification seam. Cannot be supplied by a tool/model or route. */
export type DjobQualification = {
    stage?: (stage: DjobStage, detail: Record<string, unknown>) => Promise<void>;
};
export type CallerCheckRequest = {
    executionId: string;
    generationId: string;
    profileId: string;
    checkKind: CheckKind;
};
export type CanonicalCheckEvidence = {
    kind: 'check-evidence';
    version: 1;
    jobId: string;
    sourceSha: string;
    profileRef: CallerRef;
    snapshotRef: CallerRef;
    resourceRef: CallerRef;
    custody: CheckJob['custody'];
    release: CheckJob['release'];
    status: 'CONFIRMED_PASSED' | 'CONFIRMED_FAILED' | 'CANCELLED_CONFIRMED' | 'NOT_STARTED' | 'UNAVAILABLE' | 'UNKNOWN';
    attempted: boolean;
    runSent:boolean;
    freshness: 'current' | 'stale' | 'unverified';
    receipt: CheckReceipt;
    retirement: {
        custodian: boolean;
        group: boolean;
        observedIdentities: number;
    };
};
function same(a: KernelIdentity, b: KernelIdentity) {
    return a.pid === b.pid && a.sec === b.sec && a.usec === b.usec;
}
async function retainedSize(parent: string) {
    let bytes = 0, entries = 0;
    async function walk(p: string) {
        if (++entries > 110000)
            throw new Error('Resource inventory unavailable');
        const st = await fs.lstat(p);
        if (st.isSymbolicLink() || !st.isDirectory() && !st.isFile() || st.isFile() && st.nlink !== 1)
            throw new Error('Unverifiable private resource');
        if (st.isDirectory())
            for (const n of await fs.readdir(p))
                await walk(path.join(p, n));
        else
            bytes += st.size;
        if (bytes > 1073741824 + 268435456 + 1048576)
            throw new Error('Resource byte overflow');
    }
    await walk(parent);
    return bytes;
}
export async function cleanupCheckResource(r: CheckResource) {
    must(equal(await rootIdentity(r.parentIdentity.path), r.parentIdentity), 'CLEANUP_PARENT');
    for (const root of r.rootIdentities) {
        try {
            must(equal(await rootIdentity(root.identity.path), root.identity), 'CLEANUP_ROOT');
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
                throw e;
        }
    }
    async function remove(dir: string) {
        const st = await fs.lstat(dir);
        must(st.isDirectory() && !st.isSymbolicLink(), 'CLEANUP_DIRECTORY');
        const identity = await rootIdentity(dir);
        await fs.chmod(dir, 0o700);
        for (const name of await fs.readdir(dir)) {
            const file = path.join(dir, name), s = await fs.lstat(file);
            if (s.isDirectory() && !s.isSymbolicLink())
                await remove(file);
            else {
                must(s.isFile() || s.isSymbolicLink(), 'CLEANUP_ENTRY');
                await fs.unlink(file);
            }
        }
        must(equal(await rootIdentity(dir), identity), 'CLEANUP_REPLACED');
        await fs.rmdir(dir);
    }
    for (const relative of r.relativeNames) {
        const target = path.join(r.parentIdentity.path, relative);
        try {
            await remove(target);
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
                throw e;
        }
    }
    must((await fs.readdir(r.parentIdentity.path)).length === 0, 'CLEANUP_ABSENCE');
    return {
        kind: 'check-cleanup', version: 1, resourceId: r.id, parent: r.parentIdentity, roots: r.rootIdentities, absent: r.relativeNames, at: Date.now()
    };
}
export async function runWorkspaceCallerCheck(root: string, request: CallerCheckRequest, tools: WorkspaceCheckTools, options: {
    signal?: AbortSignal;
    qualification?: DjobQualification;
    limits?: import('./codingCheckRunner.js').CheckJob['limits'];
} = {}) {
    callerObject(request, ['executionId', 'generationId', 'profileId', 'checkKind']);
    must(['typecheck', 'tests'].includes(request.checkKind), 'CHECK_REQUEST');
    const lease = ordinaryOperations.acquire(), releaseRoot = acquireDataRootMutation();
    if (!lease || !releaseRoot) {
        lease?.release();
        releaseRoot?.();
        throw new Error('CHECK_LIFECYCLE_CLOSED');
    }
    const dataRoot = await rootIdentity(root);
    let partial: WorkspaceCheckReservation | undefined;
    let p: PreparedWorkspaceCheck | undefined, j: CheckJob | undefined, r: CheckResource | undefined, child: ChildProcessWithoutNullStreams | undefined, pipe: DjobFrames | undefined, callId: string | undefined;
    let volatileBootstrap: ProcessIdentity | undefined, privateGroup: number | undefined;
    let executionDeadline=0;let bindSent = false, runSent = false, projectExecs = 0, retired = false, runtimeSettled = false, canonical: CallerRef | null = null;
    const trace: Array<{
        stage: string;
        at: number;
        detail: Record<string, unknown>;
    }> = [];
    const stage = async (s: DjobStage, detail: Record<string, unknown> = {}) => {
        trace.push({
            stage: s, at: Date.now(), detail
        });
        await options.qualification?.stage?.(s, detail);
    };
    let finishTracked: (()=>void)|undefined;
    let owner: Awaited<ReturnType<typeof openCodingAgentSessions>> | undefined;
    let signal: AbortSignal | undefined;
    let permissionSignal: AbortSignal | undefined;
    async function fence() {
        options.signal?.throwIfAborted();
        signal?.throwIfAborted();
        permissionSignal?.throwIfAborted();
        must(owner && !owner.isClosing, 'CHECK_OWNER');
        assertWorkspaceDataRoot(dataRoot);
        must(equal(await rootIdentity(root), dataRoot), 'CHECK_ROOT');
        const code = await readCodingWorkspaceStore(root), e = code.caller?.executions.find(e => e.id === request.executionId);
        must(code.schemaVersion === 5 && e && e.phase === 'running' && Date.now() < e.budget.dispatchDeadline, 'CHECK_EXECUTION');
        if (j) {
            const current = code.caller!.checkJobs.find(x => x.id === j!.id);
            must(current && equal(current, j) && code.caller!.resources.filter(r => r.state !== 'released'&&!checkRecoveredReleased(code.caller,r.jobId)).length === 1, 'CHECK_FRONTIER');
        }
        must(p, 'CHECK_SNAPSHOT');
        must(!workspaceScopeIsolated(code, {path:p.snapshot.workspace.path,dev:p.snapshot.workspace.dev,ino:p.snapshot.workspace.ino}), 'WORKSPACE_BLOCKED');
        if(j){const artifact=code.artifacts.find(a=>a.sha256===j!.snapshotRef.sha256);must(artifact,'CHECK_SNAPSHOT_CONTENT');const bytes=await read(root,artifact.relative);must(bytes!==null&&workspaceHash(bytes)===artifact.sha256&&equal(parseWorkspaceCheckSnapshot(JSON.parse(bytes)),p.snapshot),'CHECK_SNAPSHOT_BYTES');const resource=code.caller!.resources.find(x=>x.id===j!.resourceRef.id);must(resource&&resource.state==='present'&&equal(await rootIdentity(resource.parentIdentity.path),resource.parentIdentity),'CHECK_RESOURCE_IDENTITY');for(const child of resource.rootIdentities)must(equal(await rootIdentity(child.identity.path),child.identity),'CHECK_RESOURCE_ROOT');must(p.snapshot.toolchain.argvSha===callerHash(p.job.argv)&&p.snapshot.toolchain.environmentSha===callerHash(p.job.environment)&&p.snapshot.toolchain.profileSha===callerHash(codingCheckProfile(p.job)),'CHECK_RECIPE');}

        const pe = await readCallerPermissions(root);
        must(pe.schemaVersion === 3 && callerAuthorityAllows((await owner!.callerCheckFence(e.sessionId)).envelope.capabilities[0].maximum, pe, {
            workspaceId: p.snapshot.workspace.id, root: {
                path: p.snapshot.workspace.path, dev: p.snapshot.workspace.dev, ino: p.snapshot.workspace.ino
            }, operation: 'check', relative: 'tsconfig.json', profile: p.profile, requiredInputs: p.manifest.map(x => x.relative)
        }), 'CHECK_CURRENT_AUTHORITY');
        must(equal(p.descriptor, await resolveWorkspaceCheckProfile(tools, request.checkKind)), 'CHECK_TOOLCHAIN');
        // Reserve the maximum encoded normal result before any RUN. Escaped
        // stream excerpts are bounded separately by the foreground monitor.
        const maximum=emptyReceipt(p.job),identity={pid:2147483647,ppid:2147483647,group:2147483647,status:2147483647,sec:Number.MAX_SAFE_INTEGER,usec:999999},maximumSignal={pid:identity.pid,sec:identity.sec,usec:identity.usec,signal:15};
        maximum.observed=Array.from({length:128},()=>({...identity}));maximum.signals=Array.from({length:256},()=>({...maximumSignal}));maximum.cleanup.helperAttempts=Array.from({length:256},()=>({...maximumSignal,outcome:'identity_mismatch' as const}));for(const name of ['stdout','stderr'] as const){maximum[name].text='x'.repeat(16384);maximum[name].bytes=Number.MAX_SAFE_INTEGER;maximum[name].omittedBytes=Number.MAX_SAFE_INTEGER;maximum[name].retainedBytes=16384;}maximum.peakProcesses=2147483647;maximum.peakGeneratedBytes=Number.MAX_SAFE_INTEGER;maximum.custodyObservation={successfulSamples:Number.MAX_SAFE_INTEGER,emptySamples:2,retainedIdentities:128,overflowSample:null};
        must(Buffer.byteLength(JSON.stringify(maximum))+8192<=131072,'CHECK_EVIDENCE_CAPACITY');
        await verifySealedJob(p.job);
        return pe.revision!;
    }
    async function publishJob(next: CheckJob) {
        must(j, 'CHECK_JOB');
        transitionCheckJob(j, next);
        await mutateCodingWorkspaceStore(root, s => {
            const i = s.caller!.checkJobs.findIndex(x => x.id === j!.id);
            must(equal(s.caller!.checkJobs[i], j), 'CHECK_CHANGED');
            s.caller!.checkJobs[i] = next;
        });
        j = next;
    }
    async function observe(identity: KernelIdentity, group: number) {
        const sample = await observeWorkspaceIdentities(tools.observer, group, [identity.pid]);
        const got = sample.identities.find(p => p.pid === identity.pid);
        must(got && same(got, identity) && got.group === group && got.status !== 5, 'CHECK_NATIVE_IDENTITY');
        return got;
    }
    async function retirement() {
        if (!child?.pid)
            return true;
        const identity = j?.bootstrap ?? volatileBootstrap;
        if (!identity) {
            if (bindSent || !child.pid)
                return false;
            for (let n = 0; n < 40; n++) {
                const sample = await observeWorkspaceIdentities(tools.observer, j!.producer.pgid, [child.pid]);
                if ((child.exitCode !== null || child.signalCode !== null) && workspaceKernelAbsent(child.pid) && !sample.identities.some(p => p.pid === child!.pid)) {
                    const second = await observeWorkspaceIdentities(tools.observer, j!.producer.pgid, [child.pid]);
                    if (workspaceKernelAbsent(child.pid) && !second.identities.some(p => p.pid === child!.pid))
                        return true;
                }
                await pause(25);
            }
            return false;
        }
        for (let n = 0; n < 80; n++) {
            const sample = await observeWorkspaceIdentities(tools.observer, privateGroup ?? j?.custody?.pgid ?? j!.producer.pgid, [identity.pid]);
            const live = sample.identities.some(p => same(p, identity) && p.status !== 5);
            const group = privateGroup || j?.custody ? sample.members.filter(p => p.pid !== sample.observerPid && p.status !== 5) : [];
            if (!live && !group.length && child.exitCode !== null || !live && !group.length && child.signalCode !== null) {
                const second = await observeWorkspaceIdentities(tools.observer, privateGroup ?? j?.custody?.pgid ?? j!.producer.pgid, [identity.pid]);
                if (!second.identities.some(p => same(p, identity) && p.status !== 5) && (!privateGroup && !j?.custody || !second.members.some(p => p.pid !== second.observerPid && p.status !== 5)))
                    return true;
            }
            await pause(25);
        }
        return false;
    }
    async function cancelOwned() {
        child?.stdin.end();
        let b: KernelIdentity | undefined = j?.bootstrap ?? volatileBootstrap;
        if (!b && child?.pid && j) {
            try {
                const sample = await observeWorkspaceIdentities(tools.observer, j.producer.pgid, [child.pid]);
                const got = sample.identities.find(p => p.pid === child!.pid && p.ppid === process.pid && p.group === j!.producer.pgid && p.status !== 5);
                if (got) {
                    volatileBootstrap = got;
                    b = got;
                    trace.push({
                        stage: 'BOOTSTRAP_REOBSERVED', at: Date.now(), detail: got
                    });
                }
            }
            catch { /* Unverified bootstrap remains retained; no bare PID signal. */ }
        }
        if (b) {
            for (const sig of [15, 9]) {
                try {
                    const sample = await observeWorkspaceIdentities(tools.observer, privateGroup ?? j?.custody?.pgid ?? j!.producer.pgid, [b.pid]);
                    const got = sample.identities.find(p => same(p, b!) && p.status !== 5);
                    if (got?.group === b.pid)
                        privateGroup = b.pid;
                    if (!got)
                        break;
                    await verifyWorkspaceHelper(tools.helper);
                    await exec(tools.helper.path, ['signal', String(b.pid), String(b.sec), String(b.usec), String(sig)], {
                        timeout: 1000, env: {
                            PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C'
                        }
                    });
                    trace.push({
                        stage: 'OWNED_SIGNAL', at: Date.now(), detail: {
                            ...b, signal: sig
                        }
                    });
                    await pause(sig === 15 ? 2000 : 200);
                }
                catch {
                    return false;
                }
            }
        }
        return retirement();
    }
    try {
        await lease.prepare();
        assertWorkspaceDataRoot(dataRoot);
        const code = await readCodingWorkspaceStore(root), e = code.caller?.executions.find(e => e.id === request.executionId);
        must(code.schemaVersion === 5 && e && e.phase === 'running' && !e.reservedCapacity.released && e.jobIds.length < 3 && code.caller!.resources.every(r => r.state === 'released'||checkRecoveredReleased(code.caller,r.jobId)), 'CHECK_ADMISSION');
        const workspace = code.workspaces.find(w => code.threads.some(t => t.id === e.threadId && t.workspaceId === w.id));
        must(workspace && !workspaceScopeIsolated(code, workspace.root), 'WORKSPACE_BLOCKED');
        await validateCallerFoundation(root);
        const rs = await validateCallerAgentSessions(root), session = rs?.sessions.find(s => s.id === e.sessionId);
        must(isCallerSession(session) && session.lifecycle === 'running' && !session.cancelFence && session.generations.some(g => g.id === request.generationId && g.responseKind === 'CALL' && g.settlement === 'returned') && session.calls.every(c => c.settlement === 'confirmed'), 'CHECK_GENERATION');
        owner = await openCodingAgentSessions(root);
        signal = owner.executionSignal(e.sessionId);
        options.signal?.throwIfAborted();
        signal.throwIfAborted();
        const producer = await initializeWorkspaceRecoveryObserver(tools.observer);
        must(equal(producer, await workspaceRecoveryProducer())&&equal(code.recoverySlots?.find(slot=>slot.turnId===e.turnId)?.producer,producer),'LIVE_EXECUTION_PRODUCER');executionDeadline=e.budget.dispatchDeadline;
        const pe = await readCallerPermissions(root);
        await assertWorkspaceRootAllowed(root,session.envelope.capabilities[0].maximum.root.path);
        const descriptor = await resolveWorkspaceCheckProfile(tools, request.checkKind);
        must(request.profileId === descriptor.id, 'UNSUPPORTED_PROFILE');
        must(e.reservedCapacity.artifactBytes >= 524288 + 131072 + 32768 + 16384 && e.reservedCapacity.artifactSlots >= 7 && e.reservedCapacity.metadataBytes >= 49152 && e.reservedCapacity.checkRecoveryBytes >= 65536 && session.reservedBytes >= 131072, 'CHECK_CAPACITY');
        permissionSignal = projectAuthoritySignal(`workspace:${root}:${session.origin.workspaceId}`);
        permissionSignal.throwIfAborted();
        must(await callerAuthorityAtRoot(root, session.envelope.capabilities[0].maximum, {
            workspaceId: session.origin.workspaceId, root: session.envelope.capabilities[0].maximum.root, operation: 'check', relative: 'tsconfig.json', profile: session.envelope.capabilities[0].maximum.grants.flatMap(f => 'checkProfiles' in f.grant ? f.grant.checkProfiles : []).find(p => p.id === descriptor.id) ?? null, requiredInputs: session.envelope.capabilities[0].maximum.grants.flatMap(f => 'checkProfiles' in f.grant ? f.grant.scopes : []).map(s => s.path)
        }), 'CHECK_PREPARATION_AUTHORITY');
        p = await prepareWorkspaceCheck({
            tools, kind: request.checkKind, workspaceId: session.origin.workspaceId, frozen: session.envelope.capabilities[0].maximum, current: {
                ...pe, revision: pe.revision!
            }, origin: {
                threadId: e.threadId, turnId: e.turnId, executionId: e.id, sessionId: e.sessionId, incarnation: e.incarnation
            }, signal: AbortSignal.any([signal, permissionSignal, ...(options.signal ? [options.signal] : [])]), limits: options.limits, storeManifest: piece => allocateCallerContent(root, e.id, piece, 'check-evidence'), reserve: async (reserved) => {
                partial = reserved;
                const snapshotRef = await allocateCallerContent(root, e.id, JSON.stringify(reserved.snapshot), 'check-evidence');
                r = {
                    kind: 'caller-resource', version: 1, id: callerId('cr'), turnId: e.turnId, jobId: reserved.job.jobId, purpose: 'check', parentIdentity: await rootIdentity(reserved.bundle), relativeNames: ['job', 'control'], rootIdentities: [{
                            relative: 'job', identity: await rootIdentity(reserved.job.jobRoot)
                        }, {
                            relative: 'control', identity: await rootIdentity(reserved.job.control)
                        }], inputBytes: reserved.inputBytes, generatedThreshold: 268435456, retainedBytes: await retainedSize(reserved.bundle), state: 'reserved', cleanupProofRef: null
                };
                j = {
                    kind: 'check-job', version: 1, id: reserved.job.jobId, turnId: e.turnId, executionId: e.id, sessionId: e.sessionId, incarnation: e.incarnation, workspaceId: reserved.snapshot.workspace.id, snapshotRef, profileRef: reserved.snapshot.authority.profile.ref, authorityRef: e.frozenAuthorityRef, reservationId: e.id, producer: {
                        ...producer, helper: tools.gate, observer: tools.observer
                    }, bootstrap: null, custody: null, release: null, resultRef: null, resourceRef: {
                        owner: 'coding', id: r.id, sha256: checkResourceDigest(r)
                    }, state: 'reserved', revision: 1
                };
                parseCheckJob(j);
                parseCheckResource(r);
                await stage('RESERVATION_WRITE');
                await mutateCodingWorkspaceStore(root, s => {
                    must(s.caller!.resources.every(r => r.state === 'released'||checkRecoveredReleased(s.caller,r.jobId)), 'CHECK_SLOT');
                    s.caller!.checkJobs.push(j!);
                    s.caller!.resources.push(r!);
                    const current = s.caller!.executions.find(x => x.id === e.id)!;
                    current.jobIds.push(j!.id);
                    current.resourceIds.push(r!.id);
                }, 'required');
                await stage('RESERVED', {
                    job: j, resource: r
                });
                await owner!.claimCallerCheck(e.sessionId, j.id);const completion=new Promise<void>(resolve=>{finishTracked=resolve;});void owner!.trackCallerCheck(e.sessionId,()=>completion).catch(()=>{});
                const call = await owner!.requestCallerCheck(e.sessionId, {
                    jobId: j.id, generationId: request.generationId, requestSha: checkJobSourceDigest(j), authorityRef: e.frozenAuthorityRef
                });
                callId = call.id;
                await mutateCodingWorkspaceStore(root, s => {
                    const current = s.caller!.executions.find(x => x.id === e.id)!;
                    current.budget.tools++;
                    current.budget.checks++;
                });
            }
        });
        await stage('PREPARED', {
            bundle: p.bundle, snapshotSha: p.snapshot.snapshotSha
        });
        await mutateCodingWorkspaceStore(root, s => {
            const resource = s.caller!.resources.find(x => x.id === r!.id)!;
            resource.state = 'present';
            resource.inputBytes = p!.inputBytes;
            resource.retainedBytes = p!.inputBytes;
            r = parseCheckResource(resource);
        });
        // Identity roots are captured before the serialized resource publication.
    }
    catch (error) {
        try {
            return await failed(error);
        }
        finally {
            finishTracked?.();releaseRoot();
            lease.release();
        }
    }
    // The native lifetime and every required completion write are Runtime-owned.
    const activeOwner = owner!;
    return activeOwner.trackCallerCheck(j!.sessionId, async () => {
        try {
            return await execute();
        }
        catch (error) {
            return await failed(error);
        }
        finally {
            finishTracked?.();releaseRoot();
            lease.release();
        }
    });
    async function execute() {
        const job = j!, prepared = p!;
        const source = checkJobSourceDigest(job);
        const peRevision = await fence();
        const releaseId = callerId('rl');
        const run = {
            stage: 'RUN', jobId: job.id, releaseId, sourceSha: source, snapshotSha: prepared.snapshot.snapshotSha, authoritySha: job.authorityRef.sha256, profileSha: job.profileRef.sha256, peRevision, runtimeCallId: callId, codingRevision: 4
        };
        const bind = {
            stage: 'BIND_GROUP', jobId: job.id, sourceSha: source, codingRevision: 2
        }, execFrame = {
            stage: 'EXEC_WATCHDOG', jobId: job.id, sourceSha: source, codingRevision: 3
        };
        const config = {
            jobId: job.id, sourceSha: source, nodeSha: tools.node.sha256, watchdogSha: prepared.descriptor.images['codingDjobWatchdog.ts'], job: prepared.job, run
        };
        const configFile = path.join(prepared.job.control, 'djob-config.json');
        await durableWrite(prepared.job.control, 'djob-config.json', JSON.stringify(config));
        // Reserved canonical producer ownership is the launch claim before spawn.
        await fence();
        child = spawn(tools.gate.path, [job.id, source, JSON.stringify(bind), JSON.stringify(execFrame), prepared.job.executable, prepared.snapshot.toolchain.images.watchdog.path, configFile], {
            detached: false, stdio: ['pipe', 'pipe', 'pipe'], env: {
                PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C'
            }
        });
        child.stdin.on('error', () => { });
        let stderr = '';
        child.stderr.on('data', b => {
            stderr = (stderr + String(b)).slice(0, 4096);
        });
        child.on('error', () => { });
        pipe = new DjobFrames(child.stdout);
        pipe.on('frame', f => {
            if ((f as {
                stage: string;
            }).stage === 'PROJECT_EXEC') {
                projectExecs++;
                void stage('PROJECT_EXEC', {
                    scratch: prepared.job.scratch, jobId: job.id, releaseId
                }).catch(() => { });
            }
        });
        const onStop = () => {
            if (child && pipe && !pipe.ended)
                void sendDjobFrame(child.stdin, {
                    stage: 'STOP', jobId: job.id, sourceSha: source
                }).catch(() => { });
        };
        signal!.addEventListener('abort', onStop, {
            once: true
        });
        options.signal?.addEventListener('abort', onStop, {
            once: true
        });
        permissionSignal?.addEventListener('abort', onStop, {
            once: true
        });
        await stage('SPAWNED', {
            pid: child.pid, producer: job.producer
        });
        const b = await pipe.next();
        must(b.stage === 'BOOTSTRAP' && b.jobId === job.id && b.sourceSha === source && b.pid === child.pid && b.ppid === process.pid && b.group === job.producer.pgid, 'BOOTSTRAP_ACK');
        const bootstrap = await observe(b as unknown as KernelIdentity, job.producer.pgid);
        volatileBootstrap = bootstrap;
        await stage('BOOTSTRAP', {
            identity: bootstrap
        });
        await stage('BOOTSTRAP_WRITE');
        await publishJob({
            ...j!, bootstrap: {
                pid: bootstrap.pid, sec: bootstrap.sec, usec: bootstrap.usec, initialPgid: bootstrap.group, helperSha: tools.gate.sha256, ackRevision: 2
            }, state: 'bootstrap_bound', revision: 2
        });
        await stage('BOOTSTRAP_BOUND', {
            job: j
        });
        signal!.throwIfAborted();
        options.signal?.throwIfAborted();
        bindSent = true;
        await sendDjobFrame(child.stdin, bind);
        await stage('BIND_SENT', {
            identity: bootstrap
        });
        const group = await pipe.next();
        must(group.stage === 'GROUP' && group.jobId === job.id && group.sourceSha === source && same(group as unknown as KernelIdentity, bootstrap) && group.group === bootstrap.pid, 'GROUP_ACK');
        await observe(bootstrap, bootstrap.pid);
        privateGroup = bootstrap.pid;
        await stage('GROUP', {
            group
        });
        await stage('CUSTODY_WRITE');
        await publishJob({
            ...j!, custody: {
                pid: bootstrap.pid, sec: bootstrap.sec, usec: bootstrap.usec, pgid: bootstrap.pid, watchdogSha: config.watchdogSha, nodeSha: tools.node.sha256, observerSha: tools.observer.sha256, groupAckRevision: 3
            }, state: 'custody_bound', revision: 3
        });
        await stage('CUSTODY_BOUND', {
            job: j
        });
        signal!.throwIfAborted();
        options.signal?.throwIfAborted();
        await sendDjobFrame(child.stdin, execFrame);
        const ready = await pipe.next();
        must(ready.stage === 'READY' && ready.jobId === job.id && ready.sourceSha === source && same(ready as unknown as KernelIdentity, bootstrap) && ready.group === bootstrap.pid && ready.nodeSha === tools.node.sha256 && ready.watchdogSha === config.watchdogSha, 'READY');
        await observe(bootstrap, bootstrap.pid);
        await stage('READY', {
            ready
        });
        must(await fence() === peRevision, 'PE_REVISION');
        await stage('ATTEMPT_WRITE');
        await activeOwner.attemptCallerCheck(job.sessionId, callId!);
        await stage('ATTEMPTED');
        signal!.throwIfAborted();
        options.signal?.throwIfAborted();
        await stage('RELEASE_WRITE');
        await publishJob({
            ...j!, release: {
                id: releaseId, jobDigest: source, snapshotSha: prepared.snapshot.snapshotSha, authorityDigest: job.authorityRef.sha256, peRevision, runtimeCallId: callId!, at: Date.now(), codingRevision: 4
            }, state: 'release_armed', revision: 4
        });
        await stage('RELEASE_ARMED', {
            job: j
        });
        await fence();
        signal!.throwIfAborted();
        options.signal?.throwIfAborted();
        permissionSignal?.throwIfAborted();
        must(Date.now()<executionDeadline,'CHECK_DEADLINE');
        runSent = true;
        await sendDjobFrame(child.stdin, run);
        await stage('RUN_SENT');
        const accepted = await pipe.next();
        must(accepted.stage === 'RUN_ACCEPTED' && accepted.jobId === job.id && accepted.releaseId === releaseId, 'RUN_ACK');
        await stage('RUN_ACCEPTED');
        let done;
        do {
            done = await pipe.next(95000);
        } while (done.stage === 'PROJECT_EXEC');
        must(done.stage === 'RESULT' && done.jobId === job.id && done.releaseId === releaseId, 'RESULT_ACK');
        const privateBytes = await read(prepared.job.control, 'djob-result.json');
        must(privateBytes !== null && Buffer.byteLength(privateBytes) <= 262144, 'PRIVATE_RESULT');
        const evidence = callerObject(JSON.parse(privateBytes), ['kind', 'version', 'jobId', 'sourceSha', 'run', 'custody', 'receipt']);
        must(evidence.kind === 'private-check-result' && evidence.version === 1 && evidence.jobId === job.id && evidence.sourceSha === source && equal(evidence.run, run) && equal(evidence.custody, {
            pid: bootstrap.pid, sec: bootstrap.sec, usec: bootstrap.usec, pgid: bootstrap.pid
        }), 'RESULT_BINDING');
        const receipt = evidence.receipt as CheckReceipt;
        must(receipt.version === 1 && receipt.binding.jobSha256 === prepared.job.jobSha256, 'RESULT_JOB');

        await stage('PRIVATE_RESULT', {
            receipt, projectExecs
        });
        retired = await retirement();
        if (receipt.settlement === 'unknown' || receipt.status === 'unknown' || !retired)
            throw new Error('CHECK_SETTLEMENT_UNKNOWN');
        return settle(receipt);
    }
    async function settle(receipt: CheckReceipt) {
        must(j && r && p && owner && callId, 'CHECK_SETTLE');
        const known = receipt.settlement !== 'unknown' && retired;
        const result: CanonicalCheckEvidence = {
            kind: 'check-evidence', version: 1, jobId: j.id, sourceSha: checkJobSourceDigest(j), profileRef: j.profileRef, snapshotRef: j.snapshotRef, resourceRef: j.resourceRef, custody: j.custody, release: j.release, status: !known ? 'UNKNOWN' : receipt.settlement === 'not_started' ? 'NOT_STARTED' : receipt.status === 'unavailable' ? 'UNAVAILABLE' : receipt.status === 'passed' ? 'CONFIRMED_PASSED' : receipt.status === 'cancelled' ? 'CANCELLED_CONFIRMED' : 'CONFIRMED_FAILED', attempted: (await validateCallerAgentSessions(root))?.sessions.flatMap(s=>isCallerSession(s)?s.calls:[]).find(c=>c.id===callId)?.dispatch==='attempted', runSent, freshness: permissionSignal?.aborted ? 'unverified' : await snapshotFreshness(p.snapshot, p.manifest, p.scopes), receipt, retirement: {
                custodian: retired, group: retired, observedIdentities: receipt.observed.length
            }
        };
        must(Buffer.byteLength(JSON.stringify(result)) <= 131072, 'CHECK_EVIDENCE_CAPACITY');
        await stage('IMPORT_WRITE');
        canonical = await allocateCallerContent(root, j.executionId, JSON.stringify(result), 'check-evidence');
        const next = {
            ...j, resultRef: canonical, revision: j.revision + 1
        };
        if (j.state === 'release_armed')
            await publishJob(next);
        else
            await mutateCodingWorkspaceStore(root, s => {
                const current = s.caller!.checkJobs.find(x => x.id === j!.id)!;
                must(equal(current, j), 'CHECK_CHANGED');
                current.resultRef = canonical;
                current.revision++;
                j = structuredClone(current);
            });
        await stage('IMPORTED', {
            canonical
        });
        await stage('RUNTIME_SETTLE_WRITE');
        await owner.settleCallerCheck(j!.sessionId, callId, canonical);
        runtimeSettled = true;
        await stage('RUNTIME_SETTLED');retired=await retirement();must(retired,'CHECK_RETIREMENT_BEFORE_CLEANUP');
        r.retainedBytes = await retainedSize(p.bundle);
        r.state = 'cleanup_pending';
        await mutateCodingWorkspaceStore(root, s => {
            s.caller!.resources[s.caller!.resources.findIndex(x => x.id === r!.id)] = r!;
        });
        await stage('CLEANUP', {
            resource: r
        });
        const proof = await cleanupCheckResource(r);
        const proofRef = await allocateCallerContent(root, j!.executionId, JSON.stringify(proof), 'check-evidence');
        await mutateCodingWorkspaceStore(root, s => {
            const resource = s.caller!.resources.find(x => x.id === r!.id)!, job = s.caller!.checkJobs.find(x => x.id === j!.id)!;
            must(equal(job, j) && resource.state === 'cleanup_pending', 'CLEANUP_FRONTIER');
            resource.state = 'released';
            resource.retainedBytes = 0;
            resource.cleanupProofRef = proofRef;
            job.state = 'settled';
            job.revision++;
            const e = s.caller!.executions.find(e => e.id === job.executionId)!;
            must(e.reservedCapacity.checkRecoveryBytes >= 65536, 'CHECK_RECOVERY_RESERVE');
            e.reservedCapacity.checkRecoveryBytes -= 65536;
            j = structuredClone(job);
            r = parseCheckResource(resource);
        });
        await stage('RELEASED', {
            job: j, resource: r
        });
        return {
            status: result.status, resultRef: canonical, evidence: result, job: j, resource: r, trace, projectExecs
        };
    }
    async function failed(error: unknown) {
        let reason = String(error);
        if (r && partial) {
            try {
                r.retainedBytes = await retainedSize(partial.bundle);
            }
            catch (e) {
                reason += '; retained size unverified ' + String(e);
            }
        }
        try {
            retired = await cancelOwned();
        }
        catch {
            retired = false;
        }
        if (j && r && callId && owner) {
            const attempted = (await validateCallerAgentSessions(root))?.sessions.find(s => isCallerSession(s) && s.id === j!.sessionId);
            const attemptedDispatch = isCallerSession(attempted) ? attempted.calls.find(c => c.id === callId)?.dispatch : undefined;
            const wasAttempted = attemptedDispatch === 'attempted';
            if (p && !runSent && retired && !canonical) {
                const receipt = emptyReceipt(p!.job);
                receipt.status = 'cancelled';
                receipt.reason = 'known_no_run:' + reason;
                receipt.settlement = 'not_started';
                try {
                    return await settle(receipt);
                }
                catch (e) {
                    reason += '; required settlement ' + String(e);
                }
            }
            if (!runtimeSettled) {
                try {
                    await mutateCodingWorkspaceStore(root, s => {
                        const job = s.caller!.checkJobs.find(x => x.id === j!.id)!, resource = s.caller!.resources.find(x => x.id === r!.id)!;
                        job.state = 'unknown';
                        job.revision++;
                        resource.state = 'unknown';
                        resource.retainedBytes = r!.retainedBytes;
                        j = structuredClone(job);
                        r = parseCheckResource(resource);
                    });
                }
                catch (e) {
                    reason += '; Coding publication ' + String(e);
                }
                if (wasAttempted && !canonical)
                    try {
                        await owner.settleCallerCheck(j.sessionId, callId, null);
                    }
                    catch (e) {
                        reason += '; Runtime publication ' + String(e);
                    }
            }
        }
        return {
            status: j ? 'UNKNOWN' as const : 'UNAVAILABLE' as const, reason, resultRef: canonical, job: j, resource: r, trace, projectExecs, retired, runtimeSettled, bundle: p?.bundle ?? partial?.bundle
        };
    }
}
