/** Closed shared caller values; no IO, dispatch, grant issuer or activation. */
import { randomUUID } from 'node:crypto';
import { workspaceHash, parseWorkspaceRoot, workspaceRelative, type WorkspaceRoot } from './codingWorkspaceForms.js';
export function callerRequire(ok: unknown, why = 'form'): asserts ok {
    if (!ok)
        throw new Error(`CALLER_INVALID_${why}`);
}
export function callerObject(v: unknown, keys: string[]): Record<string, unknown> { callerRequire(v && typeof v === 'object' && !Array.isArray(v), 'OBJECT'); const o = v as Record<string, unknown>; callerRequire(Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k)), 'KEYS'); return o; }
export function callerText(v: unknown, max = 128): asserts v is string { callerRequire(typeof v === 'string' && v.length > 0 && Buffer.byteLength(v) <= max && !/[\x00-\x1f\x7f]/.test(v), 'TEXT'); }
export function callerInteger(v: unknown, max = Number.MAX_SAFE_INTEGER): asserts v is number { callerRequire(Number.isSafeInteger(v) && Number(v) >= 0 && Number(v) <= max, 'INTEGER'); }
/** B1: optional per-request sampling seed; an integer with 0 <= seed < 2^32. */
export const CALLER_SEED_LIMIT = 2 ** 32;
export function parseCallerSeed(v: unknown): number { callerRequire(typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < CALLER_SEED_LIMIT, 'SEED'); return v; }
export function parseCodingPromptCacheId(value: unknown): string {
    callerRequire(typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value), 'CODING_CACHE_ID');
    return value;
}
export type CodingPromptCacheLease = Readonly<{ id: string; close(): Promise<void> }>;
export type BenchPromptCache = Readonly<{ id: string; mode: 'fresh' | 'reuse' }>;
export function parseBenchPromptCache(value: unknown): BenchPromptCache {
    const options = callerObject(value, ['id', 'mode']);
    const { id, mode } = options;
    callerRequire(typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id), 'BENCH_CACHE_ID');
    callerRequire(mode === 'fresh' || mode === 'reuse', 'BENCH_CACHE_MODE');
    return { id, mode };
}
export type BenchPromptMetrics = Readonly<{ fullTokens: number; reusedTokens: number; prefillMs: number; retainedBytes: number }>;
export function readBenchPromptMetrics(value: unknown): BenchPromptMetrics | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const { fullTokens, reusedTokens, prefillMs, retainedBytes } = value as BenchPromptMetrics;
    if (Object.keys(value).length !== 4 || !Number.isSafeInteger(fullTokens) || fullTokens < 1
        || !Number.isSafeInteger(reusedTokens) || reusedTokens < 0 || reusedTokens >= fullTokens || reusedTokens % 2048 !== 0
        || !Number.isSafeInteger(prefillMs) || prefillMs < 0 || prefillMs > 300_000
        || !Number.isSafeInteger(retainedBytes) || retainedBytes < 0 || retainedBytes > 384 * 1024 * 1024) return undefined;
    return { fullTokens, reusedTokens, prefillMs, retainedBytes };
}
export function callerDigest(v: unknown): asserts v is string { callerRequire(typeof v === 'string' && /^[a-f0-9]{64}$/.test(v), 'DIGEST'); }
export function callerId(prefix = 'ce') { return `${prefix}_${randomUUID()}`; }
export function parseCallerId(v: unknown) { callerText(v); callerRequire(/^[a-z]{2,3}_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v), 'ID'); return v; }
export type CallerRef = {
    owner: 'coding' | 'runtime' | 'pe';
    id: string;
    sha256: string;
};
export function parseCallerRef(v: unknown, owner?: CallerRef['owner']): CallerRef { const o = callerObject(v, ['owner', 'id', 'sha256']); callerRequire(['coding', 'runtime', 'pe'].includes(String(o.owner)) && (!owner || o.owner === owner), 'REF_OWNER'); callerText(o.id); callerDigest(o.sha256); return structuredClone(o) as CallerRef; }
export function callerRefs(v: unknown, max = 64, owner?: CallerRef['owner']): CallerRef[] { callerRequire(Array.isArray(v) && v.length <= max, 'REFS'); const refs = v.map(r => parseCallerRef(r, owner)); callerRequire(new Set(refs.map(r => r.owner + ':' + r.id)).size === refs.length, 'DUPLICATE_REF'); return refs; }
export const callerHash = (v: unknown) => workspaceHash(JSON.stringify(v));
export type CallerConfig = {
    mode: 'chat' | 'coding';
    maxTokens: number;
    temperature: number;
};
export type CallerSelection = {
    provider: string;
    model: string;
    runtime: string;
} & CallerConfig;
export function parseCallerConfig(v: unknown): CallerConfig { const o = callerObject(v, ['mode', 'maxTokens', 'temperature']); callerRequire(['chat', 'coding'].includes(String(o.mode)), 'MODE'); callerInteger(o.maxTokens, 4096); callerRequire(Number(o.maxTokens) > 0 && typeof o.temperature === 'number' && Number.isFinite(o.temperature) && o.temperature >= 0 && o.temperature <= 2, 'CONFIG'); return structuredClone(o) as CallerConfig; }
export function parseCallerSelection(v: unknown): CallerSelection {
    const o = callerObject(v, ['provider', 'model', 'runtime', 'mode', 'maxTokens', 'temperature']);
    for (const k of ['provider', 'model', 'runtime'])
        callerText(o[k], 256);
    parseCallerConfig({ mode: o.mode, maxTokens: o.maxTokens, temperature: o.temperature });
    return structuredClone(o) as CallerSelection;
}
export const CALLER_OUTCOMES = ['completed', 'failed', 'stopped', 'interrupted_uncertain', 'budget_exhausted', 'context_limit', 'awaiting_access', 'unavailable'] as const;
export type CallerOutcome = typeof CALLER_OUTCOMES[number];
export type CallerBudget = {
    generations: number;
    tools: number;
    checks: number;
    pendingAccess: number;
    dispatchDeadline: number;
};
export function parseCallerBudget(v: unknown): CallerBudget {
    const o = callerObject(v, ['generations', 'tools', 'checks', 'pendingAccess', 'dispatchDeadline']);
    for (const [k, n] of Object.entries({ generations: 16, tools: 15, checks: 3, pendingAccess: 1, dispatchDeadline: Number.MAX_SAFE_INTEGER }))
        callerInteger(o[k], n);
    callerRequire(Number(o.checks) <= Number(o.tools), 'COUNTERS');
    return structuredClone(o) as CallerBudget;
}
export type CallerReservation = {
    artifactBytes: number;
    metadataBytes: number;
    artifactSlots: number;
    handoffSlots: number;
    checkRecoveryBytes: number;
    terminalArtifactBytes: number;
    terminalArtifactSlots: number;
    terminalMetadataBytes: number;
    runtimeBytes: number;
    released: boolean;
};
export const CALLER_RESERVATION: Readonly<CallerReservation> = Object.freeze({ artifactBytes: 8 * 1048576, metadataBytes: 2 * 1048576, artifactSlots: 64, handoffSlots: 15, checkRecoveryBytes: 3 * 65536, terminalArtifactBytes: 81920, terminalArtifactSlots: 2, terminalMetadataBytes: 65536, runtimeBytes: 1048576, released: false });
export function parseCallerReservation(v: unknown): CallerReservation {
    const o = callerObject(v, Object.keys(CALLER_RESERVATION));
    for (const [k, max] of Object.entries(CALLER_RESERVATION))
        if (k !== 'released')
            callerInteger(o[k], Number(max));
    callerRequire(typeof o.released === 'boolean', 'RESERVATION');
    callerRequire(Number(o.terminalArtifactBytes) <= Number(o.artifactBytes) && Number(o.terminalMetadataBytes) <= Number(o.metadataBytes) && Number(o.terminalArtifactSlots) <= Number(o.artifactSlots), 'TAIL');
    return structuredClone(o) as CallerReservation;
}
export function consumeCallerReservation(r: CallerReservation, bytes: number, slots: number, terminal = false) {
    parseCallerReservation(r);
    callerInteger(bytes);
    callerInteger(slots);
    callerRequire(!r.released && bytes <= r.artifactBytes - (terminal ? 0 : r.terminalArtifactBytes) && slots <= r.artifactSlots - (terminal ? 0 : r.terminalArtifactSlots), 'CAPACITY');
    r.artifactBytes -= bytes;
    r.artifactSlots -= slots;
    if (terminal) {
        r.terminalArtifactBytes = Math.min(r.terminalArtifactBytes, r.artifactBytes);
        r.terminalArtifactSlots = Math.min(r.terminalArtifactSlots, r.artifactSlots);
    }
}
export type CallerTarget = {
    rootIdentity: WorkspaceRoot;
    relative: string;
    existingIdentity: {
        dev: number;
        ino: number;
    } | null;
    prospectiveParentIdentity: {
        dev: number;
        ino: number;
    } | null;
};
export function parseCallerTarget(v: unknown): CallerTarget {
    const o = callerObject(v, ['rootIdentity', 'relative', 'existingIdentity', 'prospectiveParentIdentity']);
    parseWorkspaceRoot(o.rootIdentity);
    workspaceRelative(o.relative);
    callerRequire((o.existingIdentity === null) !== (o.prospectiveParentIdentity === null), 'TARGET');
    for (const k of ['existingIdentity', 'prospectiveParentIdentity'])
        if (o[k] !== null) {
            const t = callerObject(o[k], ['dev', 'ino']);
            callerInteger(t.dev);
            callerInteger(t.ino);
        }
    return structuredClone(o) as CallerTarget;
}
export function consumeCallerMetadata(r: CallerReservation, bytes: number, terminal = false) {
    parseCallerReservation(r);
    callerInteger(bytes);
    callerRequire(!r.released && bytes <= r.metadataBytes - (terminal ? 0 : r.terminalMetadataBytes), 'METADATA_CAPACITY');
    r.metadataBytes -= bytes;
    if (terminal)
        r.terminalMetadataBytes = Math.min(r.terminalMetadataBytes, r.metadataBytes);
}
