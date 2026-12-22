/** PE caller authority codecs and pure current-intersection. No execution. */
import { isDeepStrictEqual } from 'node:util';
import { parseWorkspaceGrant, parseWorkspaceRoot, workspaceRelative, type WorkspaceRoot, type WorkspaceGrant } from './codingWorkspaceForms.js';
import { callerObject as obj, callerRequire as must, callerInteger as num, callerText as text, callerDigest as digest, callerHash, callerRefs, parseCallerId, type CallerRef } from './callerContracts.js';
export type CallerScope = {
    id: string;
    kind: 'file' | 'subtree';
    path: string;
};
export type CallerProfile = {
    id: string;
    revision: number;
    sha256: string;
    inputScopeIds: string[];
    dependencyApprovalRefs: CallerRef[];
};
export type CallerGrant = {
    kind: 'caller-grant';
    version: 1;
    id: string;
    workspaceId: string;
    root: WorkspaceRoot;
    scopes: CallerScope[];
    operations: ('read' | 'create' | 'edit' | 'check')[];
    checkProfiles: CallerProfile[];
    revision: number;
    grantedAt: number;
    revokedAt: number | null;
};
export function parseCallerGrant(v: unknown): CallerGrant {
    const g = obj(v, ['kind', 'version', 'id', 'workspaceId', 'root', 'scopes', 'operations', 'checkProfiles', 'revision', 'grantedAt', 'revokedAt']);
    must(g.kind === 'caller-grant' && g.version === 1);
    parseCallerId(g.id);
    parseCallerId(g.workspaceId);
    parseWorkspaceRoot(g.root);
    num(g.revision);
    must(Number(g.revision) > 0);
    num(g.grantedAt);
    if (g.revokedAt !== null)
        num(g.revokedAt);
    must(Array.isArray(g.scopes) && g.scopes.length > 0 && g.scopes.length <= 32);
    for (const row of g.scopes) {
        const s = obj(row, ['id', 'kind', 'path']);
        text(s.id);
        must(['file', 'subtree'].includes(String(s.kind)));
        workspaceRelative(s.path);
    }
    must(new Set(g.scopes.map(s => s.id)).size === g.scopes.length);
    must(Array.isArray(g.operations) && g.operations.length > 0 && g.operations.length <= 4 && new Set(g.operations).size === g.operations.length && g.operations.every(o => ['read', 'create', 'edit', 'check'].includes(String(o))));
    must(Array.isArray(g.checkProfiles) && g.checkProfiles.length <= 2 && (g.operations.includes('check') ? g.checkProfiles.length > 0 : g.checkProfiles.length === 0));
    for (const row of g.checkProfiles) {
        const p = obj(row, ['id', 'revision', 'sha256', 'inputScopeIds', 'dependencyApprovalRefs']);
        text(p.id);
        num(p.revision);
        must(Number(p.revision) > 0);
        digest(p.sha256);
        must(Array.isArray(p.inputScopeIds) && p.inputScopeIds.length > 0 && p.inputScopeIds.length <= 32 && new Set(p.inputScopeIds).size === p.inputScopeIds.length && p.inputScopeIds.every(id => (g.scopes as CallerScope[]).some(s => s.id === id)));
        callerRefs(p.dependencyApprovalRefs, 64, 'pe');
    }
    must(new Set(g.checkProfiles.map(p => p.id)).size === g.checkProfiles.length);
    return structuredClone(g) as CallerGrant;
}
export type CallerDecision = {
    kind: 'caller-decision';
    version: 1;
    id: string;
    requestId: string;
    requestDigest: string;
    decision: 'accept' | 'decline';
    principal: 'local-owner';
    sourceRevision: number;
    resultRevision: number;
    targetDigest: string;
    grantRef: CallerRef | null;
    at: number;
};
export function parseCallerDecision(v: unknown): CallerDecision {
    const d = obj(v, ['kind', 'version', 'id', 'requestId', 'requestDigest', 'decision', 'principal', 'sourceRevision', 'resultRevision', 'targetDigest', 'grantRef', 'at']);
    must(d.kind === 'caller-decision' && d.version === 1 && d.principal === 'local-owner' && ['accept', 'decline'].includes(String(d.decision)));
    parseCallerId(d.id);
    parseCallerId(d.requestId);
    for (const k of ['requestDigest', 'targetDigest'])
        digest(d[k]);
    for (const k of ['sourceRevision', 'resultRevision', 'at'])
        num(d[k]);
    must(Number(d.resultRevision) === Number(d.sourceRevision) + 1);
    if (d.grantRef !== null)
        callerRefs([d.grantRef], 1, 'pe');
    must(d.decision === 'accept' ? d.grantRef !== null : d.grantRef === null);
    return structuredClone(d) as CallerDecision;
}
export function parseCallerAuthority(v: unknown, revision: number) {
    const o = obj(v, ['callerGrants', 'callerDecisions']);
    must(Array.isArray(o.callerGrants) && o.callerGrants.length <= 1024 && Array.isArray(o.callerDecisions) && o.callerDecisions.length <= 128, 'PE_CAPACITY');
    const grants = o.callerGrants.map(parseCallerGrant), decisions = o.callerDecisions.map(parseCallerDecision);
    must(Buffer.byteLength(JSON.stringify(decisions)) <= 1048576 && Buffer.byteLength(JSON.stringify({ callerGrants: grants, callerDecisions: decisions })) <= 4 * 1048576, 'PE_CAPACITY');
    must(new Set(grants.map(g => g.id)).size === grants.length && new Set(decisions.map(d => d.requestId)).size === decisions.length);
    must(grants.every(g => g.revision <= revision) && decisions.every(d => d.resultRevision <= revision));
    for (const d of decisions)
        if (d.grantRef !== null)
            must(grants.some(g => g.id === d.grantRef!.id), 'DECISION_GRANT');
    return { callerGrants: grants, callerDecisions: decisions };
}
export type FrozenCallerAuthority = {
    workspaceId: string;
    root: WorkspaceRoot;
    grants: Array<{
        source: 'caller' | 'workspace';
        grant: CallerGrant | WorkspaceGrant;
    }>;
};
export function parseFrozenCallerAuthority(v: unknown): FrozenCallerAuthority {
    const o = obj(v, ['workspaceId', 'root', 'grants']);
    parseCallerId(o.workspaceId);
    parseWorkspaceRoot(o.root);
    must(Array.isArray(o.grants) && o.grants.length > 0 && o.grants.length <= 8);
    const ids = new Set<string>();
    for (const row of o.grants) {
        const f = obj(row, ['source', 'grant']);
        must(f.source === 'caller' || f.source === 'workspace');
        const g = f.source === 'caller' ? parseCallerGrant(f.grant) : parseWorkspaceGrant(f.grant);
        must(g.workspaceId === o.workspaceId && isDeepStrictEqual(g.root, o.root) && g.revokedAt === null && !ids.has(g.id), 'AUTHORITY_ROOT');
        ids.add(g.id);
    }
    return structuredClone(o) as FrozenCallerAuthority;
}
const covers = (scopes: Array<{
    kind: string;
    path: string;
}>, relative: string) => scopes.some(s => s.kind === 'root' || s.path === relative || s.kind === 'subtree' && relative.startsWith(s.path + '/'));
export function callerAuthorityAllows(frozen: FrozenCallerAuthority, current: {
    callerGrants?: CallerGrant[];
    workspaceGrants?: WorkspaceGrant[];
}, request: {
    workspaceId: string;
    root: WorkspaceRoot;
    operation: 'read' | 'create' | 'edit' | 'check';
    relative: string;
    profile: CallerProfile | null;
    requiredInputs: string[];
}): boolean {
    parseFrozenCallerAuthority(frozen);
    workspaceRelative(request.relative);
    request.requiredInputs.forEach(workspaceRelative);
    if (request.workspaceId !== frozen.workspaceId || !isDeepStrictEqual(request.root, frozen.root))
        return false;
    const matched = frozen.grants.flatMap(f => {
        const c = f.source === 'caller' ? current.callerGrants?.find(g => g.id === f.grant.id) : current.workspaceGrants?.find(g => g.id === f.grant.id);
        if (!c || c.revokedAt !== null || c.revision < f.grant.revision || c.workspaceId !== frozen.workspaceId || !isDeepStrictEqual(c.root, frozen.root))
            return [];
        return [{ f, c }];
    });
    const allows = (op: string, relative: string) => matched.some(({ f, c }) => f.grant.operations.includes(op as never) && c.operations.includes(op as never) && covers(f.grant.scopes, relative) && covers(c.scopes, relative));
    if (!allows(request.operation, request.relative))
        return false;
    if (request.operation !== 'check')
        return request.profile === null;
    if (!request.profile)
        return false;
    const profile = request.profile;
    const authorized = matched.some(({ f, c }) => f.source === 'caller' && 'checkProfiles' in c && 'checkProfiles' in f.grant && f.grant.operations.includes('check') && c.operations.includes('check') && covers(f.grant.scopes, request.relative) && covers(c.scopes, request.relative) && f.grant.checkProfiles.some(p => callerHash(p) === callerHash(profile)) && c.checkProfiles.some(p => callerHash(p) === callerHash(profile)) && request.requiredInputs.every(input => covers(f.grant.scopes.filter(s => 'id' in s && profile.inputScopeIds.includes(String(s.id))), input) && covers(c.scopes.filter(s => 'id' in s && profile.inputScopeIds.includes(String(s.id))), input)));
    return authorized && request.requiredInputs.every(input => allows('read', input));
}
