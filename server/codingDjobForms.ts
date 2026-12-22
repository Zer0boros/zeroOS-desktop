/** Closed Run33 CHECK custody. Parsing history never admits or resumes execution. */
import { isDeepStrictEqual as equal } from 'node:util';
import { callerObject as obj, callerRequire as must, callerInteger as num, callerDigest as digest, callerText as text, parseCallerId, parseCallerRef, callerHash, type CallerRef } from './callerContracts.js';
import { parseWorkspaceRoot, workspaceRelative, type WorkspaceRoot } from './codingWorkspaceForms.js';
export type Image = {
    path: string;
    sha256: string;
};
export type KernelIdentity = {
    pid: number;
    sec: number;
    usec: number;
};
export type CheckJob = {
    kind: 'check-job';
    version: 1;
    id: string;
    turnId: string;
    executionId: string;
    sessionId: string;
    incarnation: string;
    workspaceId: string;
    snapshotRef: CallerRef;
    profileRef: CallerRef;
    authorityRef: CallerRef;
    reservationId: string;
    producer: KernelIdentity & {
        pgid: number;
        incarnation: string;
        helper: Image;
        observer: Image;
    };
    bootstrap: (KernelIdentity & {
        initialPgid: number;
        helperSha: string;
        ackRevision: number;
    }) | null;
    custody: (KernelIdentity & {
        pgid: number;
        watchdogSha: string;
        nodeSha: string;
        observerSha: string;
        groupAckRevision: number;
    }) | null;
    release: {
        id: string;
        jobDigest: string;
        snapshotSha: string;
        authorityDigest: string;
        peRevision: number;
        runtimeCallId: string;
        at: number;
        codingRevision: number;
    } | null;
    resultRef: CallerRef | null;
    resourceRef: CallerRef;
    state: 'reserved' | 'bootstrap_bound' | 'custody_bound' | 'release_armed' | 'settled' | 'unknown';
    revision: number;
};
export type CheckResource = {
    kind: 'caller-resource';
    version: 1;
    id: string;
    turnId: string;
    jobId: string;
    purpose: 'check';
    parentIdentity: WorkspaceRoot;
    relativeNames: [
        'job',
        'control'
    ];
    rootIdentities: Array<{
        relative: 'job' | 'control';
        identity: WorkspaceRoot;
    }>;
    inputBytes: number;
    generatedThreshold: number;
    retainedBytes: number;
    state: 'reserved' | 'present' | 'cleanup_pending' | 'released' | 'unknown';
    cleanupProofRef: CallerRef | null;
};
export function parseImage(v: unknown): Image {
    const p = obj(v, ['path', 'sha256']);
    text(p.path, 4096);
    must(String(p.path).startsWith('/') && !String(p.path).includes('/../'), 'IMAGE');
    digest(p.sha256);
    return p as Image;
}
export function kernel(v: Record<string, unknown>) {
    for (const k of ['pid', 'sec', 'usec'])
        num(v[k]);
    must(Number(v.pid) > 1 && Number(v.sec) > 0 && Number(v.usec) < 1000000, 'KERNEL');
}
export function checkJobSourceDigest(j: CheckJob) {
    const { bootstrap, custody, release, resultRef, state, revision, ...source } = j;
    void bootstrap;
    void custody;
    void release;
    void resultRef;
    void state;
    void revision;
    return callerHash(source);
}
export function parseCheckJob(v: unknown): CheckJob {
    const j = obj(v, ['kind', 'version', 'id', 'turnId', 'executionId', 'sessionId', 'incarnation', 'workspaceId', 'snapshotRef', 'profileRef', 'authorityRef', 'reservationId', 'producer', 'bootstrap', 'custody', 'release', 'resultRef', 'resourceRef', 'state', 'revision']);
    must(j.kind === 'check-job' && j.version === 1);
    for (const k of ['id', 'turnId', 'executionId', 'sessionId', 'incarnation', 'workspaceId', 'reservationId'])
        parseCallerId(j[k]);
    for (const k of ['snapshotRef', 'resourceRef'])
        parseCallerRef(j[k], 'coding');
    parseCallerRef(j.profileRef, 'pe');
    parseCallerRef(j.authorityRef, 'runtime');
    if (j.resultRef !== null)
        parseCallerRef(j.resultRef, 'coding');
    const p = obj(j.producer, ['pid', 'sec', 'usec', 'pgid', 'incarnation', 'helper', 'observer']);
    kernel(p);
    num(p.pgid);
    must(Number(p.pgid) > 0);
    parseCallerId(p.incarnation);
    parseImage(p.helper);
    parseImage(p.observer);
    num(j.revision);
    must(Number(j.revision) > 0);
    const states = ['reserved', 'bootstrap_bound', 'custody_bound', 'release_armed', 'settled', 'unknown'];
    must(states.includes(String(j.state)));
    const n = states.indexOf(String(j.state));
    if (j.bootstrap !== null) {
        const b = obj(j.bootstrap, ['pid', 'sec', 'usec', 'initialPgid', 'helperSha', 'ackRevision']);
        kernel(b);
        digest(b.helperSha);
        num(b.ackRevision);
        must(b.initialPgid === p.pgid && b.helperSha === (p.helper as Image).sha256 && b.ackRevision === 2 && Number(j.revision) >= 2, 'BOOTSTRAP');
    }
    if (j.custody !== null) {
        const c = obj(j.custody, ['pid', 'sec', 'usec', 'pgid', 'watchdogSha', 'nodeSha', 'observerSha', 'groupAckRevision']);
        kernel(c);
        for (const k of ['watchdogSha', 'nodeSha', 'observerSha'])
            digest(c[k]);
        must(j.bootstrap !== null, 'PREDECESSOR');
        const b = j.bootstrap as CheckJob['bootstrap'];
        must(c.pid === b!.pid && c.sec === b!.sec && c.usec === b!.usec && c.pgid === c.pid && c.observerSha === (p.observer as Image).sha256 && c.groupAckRevision === 3 && Number(j.revision) >= 3, 'CUSTODY');
    }
    if (j.release !== null) {
        must(j.custody !== null, 'PREDECESSOR');
        const r = obj(j.release, ['id', 'jobDigest', 'snapshotSha', 'authorityDigest', 'peRevision', 'runtimeCallId', 'at', 'codingRevision']);
        parseCallerId(r.id);
        parseCallerId(r.runtimeCallId);
        for (const k of ['jobDigest', 'snapshotSha', 'authorityDigest'])
            digest(r[k]);
        for (const k of ['peRevision', 'at', 'codingRevision'])
            num(r[k]);
        must(r.jobDigest === checkJobSourceDigest(j as unknown as CheckJob) && r.authorityDigest === (j.authorityRef as CallerRef).sha256 && r.codingRevision === 4 && Number(j.revision) >= 4, 'RELEASE');
    }
    if (n < 4) {
        must((j.bootstrap !== null) === (n >= 1) && (j.custody !== null) === (n >= 2) && (j.release !== null) === (n >= 3), 'FRONTIER');
        must(j.resultRef !== null ? Number(j.revision) >= n + 2 : n === 3 ? Number(j.revision) >= 4 : j.revision === n + 1, 'REVISION');
    }
    if (j.state === 'settled')
        must(j.resultRef !== null && Number(j.revision) >= 2, 'RESULT');
    must(Buffer.byteLength(JSON.stringify(j)) <= 32768, 'JOB_CAPACITY');
    return structuredClone(j) as CheckJob;
}
export function transitionCheckJob(before: CheckJob, after: CheckJob) {
    parseCheckJob(before);
    parseCheckJob(after);
    must(checkJobSourceDigest(before) === checkJobSourceDigest(after), 'SOURCE');
    must(!['settled', 'unknown'].includes(before.state) && after.revision === before.revision + 1, 'TRANSITION');
    for (const k of ['bootstrap', 'custody', 'release', 'resultRef'] as const)
        if (before[k] !== null)
            must(equal(before[k], after[k]), 'IMMUTABLE_FRONTIER');
    const seq = ['reserved', 'bootstrap_bound', 'custody_bound', 'release_armed'];
    must(['unknown', 'settled'].includes(after.state) || before.state === 'release_armed' && after.state === before.state && before.resultRef === null && after.resultRef !== null || seq.indexOf(after.state) === seq.indexOf(before.state) + 1, 'TRANSITION');
}
export function parseCheckResource(v: unknown): CheckResource {
    const r = obj(v, ['kind', 'version', 'id', 'turnId', 'jobId', 'purpose', 'parentIdentity', 'relativeNames', 'rootIdentities', 'inputBytes', 'generatedThreshold', 'retainedBytes', 'state', 'cleanupProofRef']);
    must(r.kind === 'caller-resource' && r.version === 1 && r.purpose === 'check');
    for (const k of ['id', 'turnId', 'jobId'])
        parseCallerId(r[k]);
    const parent = parseWorkspaceRoot(r.parentIdentity);
    must(equal(r.relativeNames, ['job', 'control']) && Array.isArray(r.rootIdentities) && r.rootIdentities.length <= 2, 'ROOTS');
    for (const x of r.rootIdentities) {
        const a = obj(x, ['relative', 'identity']);
        must(['job', 'control'].includes(String(a.relative)));
        const i = parseWorkspaceRoot(a.identity);
        must(i.path === parent.path + '/' + a.relative, 'ROOT_PATH');
    }
    must(new Set(r.rootIdentities.map(x => (x as {
        relative: string;
    }).relative)).size === r.rootIdentities.length, 'ROOTS');
    for (const k of ['inputBytes', 'retainedBytes'])
        num(r[k], 1073741824 + 268435456 + 1048576);
    num(r.generatedThreshold, 268435456);
    must(['reserved', 'present', 'cleanup_pending', 'released', 'unknown'].includes(String(r.state)));
    if (r.cleanupProofRef !== null)
        parseCallerRef(r.cleanupProofRef, 'coding');
    if (r.state === 'present' || r.state === 'cleanup_pending')
        must(r.rootIdentities.length === 2, 'ROOTS');
    if (r.state === 'released')
        must(r.cleanupProofRef !== null && r.retainedBytes === 0, 'CLEANUP');
    must(Buffer.byteLength(JSON.stringify(r)) <= 16384, 'RESOURCE_CAPACITY');
    return structuredClone(r) as CheckResource;
}
export function checkResourceDigest(r: CheckResource) {
    return callerHash({
        id: r.id, turnId: r.turnId, jobId: r.jobId, purpose: r.purpose, parentIdentity: r.parentIdentity, relativeNames: r.relativeNames
    });
}
export type WorkspaceCheckSnapshot = {
    kind: 'workspace-check-snapshot';
    version: 1;
    id: string;
    workspace: WorkspaceRoot & {
        id: string;
    };
    origin: {
        threadId: string;
        turnId: string;
        executionId: string;
        sessionId: string;
        incarnation: string;
    };
    authority: {
        grants: Array<{
            ref: CallerRef;
            revision: number;
        }>;
        profile: {
            ref: CallerRef;
            revision: number;
        };
        frozenSha: string;
        peRevision: number;
    };
    selection: {
        scopeIds: string[];
        recipe: 'authorized-source/v1';
    };
    configChain: Array<{
        relative: string;
        sha256: string;
    }>;
    packageLock: Array<{
        relative: string;
        sha256: string;
    }>;
    dependencies: {
        approvalRefs: CallerRef[];
        installation: WorkspaceRoot;
        graphSha: string;
        inventorySha: string;
    };
    toolchain: {
        images: Record<'node' | 'compiler' | 'gate' | 'watchdog' | 'helper' | 'observer' | 'sandbox', Image>;
        tsxSha: string | null;
        esbuildSha: string | null;
        platform: {
            os: string;
            arch: string;
            release: string;
        };
        argvSha: string;
        environmentSha: string;
        profileSha: string;
    };
    exclusions: string[];
    generatedInputs: never[];
    manifestRef: CallerRef[];
    manifestSha: string;
    snapshotSha: string;
    createdAt: number;
};
export function snapshotDigest(s: WorkspaceCheckSnapshot) {
    const { snapshotSha, ...body } = s;
    void snapshotSha;
    return callerHash(body);
}
export function parseWorkspaceCheckSnapshot(v: unknown): WorkspaceCheckSnapshot {
    const s = obj(v, ['kind', 'version', 'id', 'workspace', 'origin', 'authority', 'selection', 'configChain', 'packageLock', 'dependencies', 'toolchain', 'exclusions', 'generatedInputs', 'manifestRef', 'manifestSha', 'snapshotSha', 'createdAt']);
    must(s.kind === 'workspace-check-snapshot' && s.version === 1);
    parseCallerId(s.id);
    const w = obj(s.workspace, ['path', 'dev', 'ino', 'id']);
    parseCallerId(w.id);
    parseWorkspaceRoot({
        path: w.path, dev: w.dev, ino: w.ino
    });
    const o = obj(s.origin, ['threadId', 'turnId', 'executionId', 'sessionId', 'incarnation']);
    Object.values(o).forEach(parseCallerId);
    const a = obj(s.authority, ['grants', 'profile', 'frozenSha', 'peRevision']);
    digest(a.frozenSha);
    num(a.peRevision);
    must(Array.isArray(a.grants) && a.grants.length > 0 && a.grants.length <= 8);
    for (const g of [...a.grants, a.profile]) {
        const p = obj(g, ['ref', 'revision']);
        parseCallerRef(p.ref, 'pe');
        num(p.revision);
        must(Number(p.revision) > 0);
    }
    const sel = obj(s.selection, ['scopeIds', 'recipe']);
    must(sel.recipe === 'authorized-source/v1' && Array.isArray(sel.scopeIds) && sel.scopeIds.length > 0 && sel.scopeIds.length <= 32 && new Set(sel.scopeIds).size === sel.scopeIds.length);
    sel.scopeIds.forEach(x => text(x));
    for (const k of ['configChain', 'packageLock']) {
        must(Array.isArray(s[k]) && (s[k] as unknown[]).length > 0 && (s[k] as unknown[]).length <= 32);
        for (const x of s[k] as unknown[]) {
            const p = obj(x, ['relative', 'sha256']);
            workspaceRelative(p.relative);
            digest(p.sha256);
        }
    }
    must((s.packageLock as Array<{
        relative: string;
    }>).map(x => x.relative).join(',') === 'package.json,package-lock.json', 'LOCK');
    const d = obj(s.dependencies, ['approvalRefs', 'installation', 'graphSha', 'inventorySha']);
    parseWorkspaceRoot(d.installation);
    digest(d.graphSha);
    digest(d.inventorySha);
    must(Array.isArray(d.approvalRefs) && d.approvalRefs.length > 0 && d.approvalRefs.length <= 64);
    d.approvalRefs.forEach(x => parseCallerRef(x, 'pe'));
    const t = obj(s.toolchain, ['images', 'tsxSha', 'esbuildSha', 'platform', 'argvSha', 'environmentSha', 'profileSha']);
    const images = obj(t.images, ['node', 'compiler', 'gate', 'watchdog', 'helper', 'observer', 'sandbox']);
    Object.values(images).forEach(parseImage);
    for (const k of ['argvSha', 'environmentSha', 'profileSha'])
        digest(t[k]);
    for (const k of ['tsxSha', 'esbuildSha'])
        if (t[k] !== null)
            digest(t[k]);
    const pl = obj(t.platform, ['os', 'arch', 'release']);
    Object.values(pl).forEach(x => text(x));
    must(Array.isArray(s.exclusions) && s.exclusions.length <= 32);
    s.exclusions.forEach(x => text(x));
    must(Array.isArray(s.generatedInputs) && s.generatedInputs.length === 0);
    must(Array.isArray(s.manifestRef) && s.manifestRef.length > 0 && s.manifestRef.length <= 4);
    s.manifestRef.forEach(x => parseCallerRef(x, 'coding'));
    digest(s.manifestSha);
    digest(s.snapshotSha);
    num(s.createdAt);
    must(s.snapshotSha === snapshotDigest(s as unknown as WorkspaceCheckSnapshot), 'SNAPSHOT_DIGEST');
    must(Buffer.byteLength(JSON.stringify(s)) <= 32768, 'SNAPSHOT_CAPACITY');
    return structuredClone(s) as WorkspaceCheckSnapshot;
}
