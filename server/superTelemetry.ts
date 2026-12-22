/** RB3 L4 (Helper2): read-only telemetry for a Super, and the metadata-only access activity feed.
 *  Every field is picked from a closed list (projection by construction); free text is never copied
 *  except log messages, which pass redactLogMessage. Others' messages, files, health text and
 *  knowledge source names/paths never leave this module. */
import {buildPerformanceTelemetry, type PerformanceSample} from './performanceTelemetry.js';
import type {IdentityStore} from './identity.js';
import {sanitizeAuditMessage} from './auditMessage.js';
import type {ActivityEntry, ActivityKind, ActivityPage, SuperTelemetry, RuntimeWorkloads} from '../shared/contracts/helper2Rb3.js';

export const ACTIVITY_PAGE_SIZE = 50;
const TITLES: Record<ActivityKind, string> = {
  'signed-in': 'Signed in', 'signed-out': 'Signed out', approved: 'Device approved', declined: 'Device declined', blocked: 'Blocked', unblocked: 'Unblocked',
  'invite-created': 'Invite created', 'invite-cancelled': 'Invite cancelled', 'sessions-ended': 'Signed out of all devices', 'sign-in-refused': 'Sign-in refused',
  'super-on': 'Super turned on', 'super-off': 'Super turned off', 'power-on': 'Restart and shut down allowed', 'power-off': 'Restart and shut down removed',
  'feature-on': 'Feature turned on', 'feature-off': 'Feature turned off', other: 'Access changed',
};

type Rec = IdentityStore['activity'][number];
function accountOf(store: IdentityStore, rec: Rec) {
  const id = /^([A-Za-z0-9_-]{1,64})(?::|$)/.exec(rec.target)?.[1];
  return id ? store.accounts.find(a => a.id === id) : undefined;
}
function kindOf(rec: Rec): ActivityKind {
  switch (rec.kind) {
    case 'signed-out': return 'signed-out';
    case 'signed-out-everywhere': case 'session-revoked': return 'sessions-ended';
    case 'remote-sign-in-refused': return 'sign-in-refused';
    case 'remote-access-changed': {
      const action = rec.target.includes(': ') ? rec.target.slice(rec.target.indexOf(': ') + 2) : rec.target;
      if (/^unblock\b/.test(action)) return 'unblocked';
      if (/^(?:super-)?block\b/.test(action)) return 'blocked';
      if (/^revoke-sessions$|^disconnect-all$/.test(action)) return 'sessions-ended';
      if (/^(?:super-)?cancel\b/.test(action)) return 'invite-cancelled';
      if (/^(?:super-)?invite\b/.test(action)) return 'invite-created';
      if (/^(?:super-)?approve\b/.test(action)) return 'approved';
      if (/^(?:super-)?decline\b/.test(action)) return 'declined';
      return 'other';
    }
    default: return 'other';
  }
}
function entry(store: IdentityStore, rec: Rec): ActivityEntry {
  const kind = kindOf(rec), who = accountOf(store, rec);
  const at = Date.parse(rec.at);
  return { id: rec.id, at: Number.isFinite(at) ? at : 0, kind, title: TITLES[kind], detail: who ? who.displayName : rec.actor === 'system' ? 'zeroOS' : 'Someone', result: rec.result };
}
function page(store: IdentityStore, records: Rec[], cursor: string | undefined, size: number): ActivityPage {
  if (cursor !== undefined && !/^(?:0|[1-9]\d{0,5})$/.test(cursor)) throw Object.assign(new Error('Invalid activity cursor.'), { status: 400 });
  const start = cursor === undefined ? 0 : Number(cursor), all = [...records].reverse();
  const entries = all.slice(start, start + size).map(r => entry(store, r));
  return { version: 1, entries, nextCursor: start + size < all.length ? String(start + size) : null };
}
/** Mac admin: all access activity, metadata only. */
export function activityPage(store: IdentityStore, cursor?: string, size = ACTIVITY_PAGE_SIZE) { return page(store, store.activity, cursor, size); }
/** Super: registered people's access activity only. */
export function superActivityPage(store: IdentityStore, cursor?: string, size = ACTIVITY_PAGE_SIZE) {
  return page(store, store.activity.filter(r => r.kind!=='prompt-filter-changed'&&accountOf(store, r)?.template === 'User'), cursor, size);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Redacts a log line for a Super: local paths, quoted text, emails, links, and any sensitive term (knowledge source names/paths). */
export function redactLogMessage(message: string, sensitive: readonly string[]): string {
  let m = sanitizeAuditMessage(String(message).slice(0, 2000));
  const terms = [...new Set(sensitive.flatMap(t => [t, t.split('/').pop() ?? t]).filter(t => t.trim().length >= 3))].sort((a, b) => b.length - a.length);
  for (const t of terms) m = m.replace(new RegExp(escape(t), 'gi'), '[redacted]');
  return m
    .replace(/"[^"\n]*"|'[^'\n]*'|“[^”\n]*”|‘[^’\n]*’|«[^»\n]*»/g, '"[redacted]"')
    .replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, '[email]')
    .replace(/\b[a-z][a-z\d+.-]*:\/\/\S+/gi, '[link]');
}

type SupervisorView = { lifecycle: string; acceptingAIRequests: boolean; recovery: { state: string };
  runtime?: { state: string; model?: string; loaded?: boolean; contextWindowTokens?: number; lastGenerationTps?: number; lastInferencePeakGb?: number; activeMode?: string; imageLoaded?: boolean; imageModel?: string; visionLoaded?: boolean; visionModel?: string } };
type RamView = { totalGb: number; usedGb: number; headroomPct: number; pressureLevel: string; history?: {performance?: PerformanceSample}[] };
type StorageView = { devices: { health: 'verified' | 'reported' | 'unavailable'; summary?: { peakTemperatureC: number | null } }[] };
type LogView = { id: string; at: string; source: string; level: 'INFO' | 'WARN' | 'ERROR'; message: string };
export type TelemetryDeps = { now(): number; supervisor(): SupervisorView | null; ram(): RamView | null; storage(): Promise<StorageView | null>;
  logs(): Promise<LogView[]>; sensitiveTerms(): Promise<string[]>; identity(): IdentityStore | null };

const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x) ? x : null;
/** Review L-6 / N-4: only the last path segment of the model name, never a local path, a query or fragment, or a person's
 *  home-folder name. Closed character set; anything else is withheld (null). */
const MODEL_NAME = /^[A-Za-z0-9._+-]{1,128}$/;
// Review D2 N-4 leftover: Windows profile parents too ('C:\\Documents and Settings\\ann'); compared case- and space-insensitively.
const HOME_PARENTS = new Set(['users', 'home', 'documents and settings']);
export function modelBasename(x: unknown): string | null {
  if (typeof x !== 'string') return null;
  const parts = x.split(/[?#]/, 1)[0].trim().split(/[\\/]+/).map(s => s.trim()).filter(Boolean);
  const last = parts.pop();
  if (!last || /^\.+$/.test(last)) return null; // '~ann' is refused by the closed character set below
  if (HOME_PARENTS.has((parts.at(-1) ?? '').toLowerCase().replace(/\s+/g, ' '))) return null; // a bare home folder (/Users/ann, /home/ann, C:\\Users\\ann, C:\\Documents and Settings\\ann) names a person
  const name = last.slice(0, 128);
  return MODEL_NAME.test(name) ? name : null;
}
const safe = async <T>(f: () => Promise<T> | T, fallback: T): Promise<T> => { try { return await f(); } catch { return fallback; } };

export async function buildSuperTelemetry(d: TelemetryDeps): Promise<SuperTelemetry> {
  const runtimeObservedAt = d.now();
  const sup = await safe(() => d.supervisor(), null), ram = await safe(() => d.ram(), null), storage = await safe(() => d.storage(), null);
  // Review M-2: fail closed. Without the Knowledge source list the logs cannot be redacted, so they are withheld.
  const terms = await safe(async () => { const t = await d.sensitiveTerms(); if (!Array.isArray(t)) throw Error('terms'); return t as string[]; }, null);
  const logs = terms === null ? [] : await safe(() => d.logs(), [] as LogView[]), store = await safe(() => d.identity(), null);
  const rt = sup?.runtime, at = d.now();
  const performance = buildPerformanceTelemetry((ram?.history ?? []).flatMap(s => s.performance ? [s.performance] : []), at);
  const modes = ["chat", "reasoning", "coding", "vision", "image"];
  const workloads: RuntimeWorkloads | undefined = rt ? {at: runtimeObservedAt,
    activeMode: rt.activeMode && modes.includes(rt.activeMode) ? rt.activeMode as RuntimeWorkloads["activeMode"] : null,
    models: [{capability: "chat", loaded: rt.loaded === true, model: modelBasename(rt.model)},
      ...(typeof rt.visionLoaded === "boolean" ? [{capability: "vision" as const, loaded: rt.visionLoaded, model: modelBasename(rt.visionModel)}] : []),
      ...(typeof rt.imageLoaded === "boolean" ? [{capability: "image" as const, loaded: rt.imageLoaded, model: modelBasename(rt.imageModel)}] : [])]} : undefined;
  const health = !sup ? 'degraded' : sup.lifecycle === 'off' ? 'stopped' : (sup.lifecycle === 'active' || sup.lifecycle === 'ready') && (!rt || rt.state === 'ready') && sup.recovery.state !== 'required' && sup.recovery.state !== 'failed' ? 'ok' : 'degraded';
  const temps = (storage?.devices ?? []).map(x => num(x.summary?.peakTemperatureC)).filter((x): x is number => x !== null);
  return {
    version: 1, at, ...(workloads ? {workloads} : {}),
    status: { lifecycle: sup ? String(sup.lifecycle) : 'unknown', acceptingAIRequests: sup?.acceptingAIRequests === true, recovery: sup ? String(sup.recovery.state) : 'unknown', health },
    model: rt ? { state: String(rt.state), loaded: rt.loaded === true, model: modelBasename(rt.model), contextWindowTokens: num(rt.contextWindowTokens),
      lastGenerationTps: num(rt.lastGenerationTps), lastInferencePeakGb: num(rt.lastInferencePeakGb) } : null,
    system: {
      ...(performance ? {performance} : {}),
      ram: ram ? { totalGb: Number(ram.totalGb), usedGb: Number(ram.usedGb), headroomPct: Number(ram.headroomPct), pressureLevel: String(ram.pressureLevel) } : null,
      storage: storage ? { devices: storage.devices.length, health: storage.devices.map(x => x.health), peakTemperatureC: temps.length ? Math.max(...temps) : null } : null,
    },
    logs: logs.slice(0, 100).map(l => ({ id: String(l.id), at: String(l.at), source: String(l.source), level: l.level, message: redactLogMessage(l.message, terms ?? []) })),
    logsWithheld: terms === null,
    activity: store ? superActivityPage(store).entries : [],
  };
}

/** Production wiring; dynamic imports keep this module free of side effects in tests. */
export async function productionTelemetry(identity: () => IdentityStore | null): Promise<SuperTelemetry> {
  const [supervisor, ramPolice, storageTelemetry, systemLogs, knowledge] = await Promise.all([
    import('./supervisor.js'), import('./ramPolice.js'), import('./storageTelemetry.js'), import('./systemLogs.js'), import('./knowledge.js')]);
  return buildSuperTelemetry({
    now: () => Date.now(), identity,
    supervisor: () => supervisor.status(),
    ram: () => ramPolice.status(),
    storage: async () => storageTelemetry.storageTelemetry.status(),
    logs: () => systemLogs.systemLogs.list(100),
    sensitiveTerms: async () => (await knowledge.listSources()).sources.flatMap(s => [s.name, ...(s.relativePath ? [s.relativePath] : []), ...(s.originalPath ? [s.originalPath] : [])]),
  });
}
