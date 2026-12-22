/** RB3 L4 (Helper2): device details per person, from data a browser sends without any permission prompt.
 *  Source: the request User-Agent only (reduced to a closed name/kind/client set, never echoed). No network address is
 *  taken or shown on any view, Mac included (A, 22:17: the client address is a claimed source, never echoed). No GPS,
 *  no fingerprinting, no new prompts.
 *  Last-seen persists across restarts (A coordinator decision 20:55) in this lane's own file,
 *  <dataRoot>/devices/last-seen.json (atomic write, 0600), without addresses (A decision 3, 22:06). Sessions do not persist: after a restart signedInAt is null, so online is false. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import type {IdentityStore, RegisteredAccount} from './identity.js';
import {isRemovedAccount} from './accountDeletion.js';
import type {RemoteIdentityStore} from './identityRemoteStore.js';
import type {DeviceKind, DeviceSummary, DevicesView, PersonDevice, PersonDevices, PhoneDevice, SuperDevicesView, OwnDevicesView} from '../shared/contracts/helper2Rb3.js';
import type {HandleOf} from './deviceHandle.js';

export const ONLINE_WINDOW_MS = 120_000;
import {describeUserAgent, deviceDisplayName} from '../shared/contracts/clientDevice.js';
export {describeUserAgent} from '../shared/contracts/clientDevice.js';

type Observation = DeviceSummary & { account: string; credentialId: string; lastSeenAt: number | null; signedInAt: number | null };
/** No address field: callers pass no client address (A, 22:17). */
export type ObserveInput = { account: string; credentialId: string; userAgent?: string; at: number; signedIn?: boolean };

/** Where last-seen is kept. `store` (or attachStore) gives the live identity snapshot used to prune on write. */
export type LastSeenFile = { file: () => Promise<string>; delayMs?: number; store?: () => IdentityStore | null | undefined };
/** A decision 3 (22:06): the file keeps last-seen only; no address is ever written. */
type Persisted = { account: string; credentialId: string; name: string; kind: DeviceKind; client: string; lastSeenAt: number };
const KINDS: readonly DeviceKind[] = ['phone', 'tablet', 'laptop', 'desktop', 'unknown'];
const NAMES = ['iPhone', 'iPad', 'Android phone', 'Android tablet', 'Mac', 'Windows PC', 'Chromebook', 'Linux computer', 'Unknown device'];
const CLIENTS = ['zeroOS app', 'Edge', 'Firefox', 'Chrome', 'Safari', 'Browser', 'Unknown'];
const ID = /^[A-Za-z0-9_.:-]{1,200}$/;
/** Our own temporary files only: `<file>.<12 hex>.tmp`. */
const OWN_TMP = /^last-seen\.json\.[0-9a-f]{12}\.tmp$/;
/** Older files may carry tailnetAddress: it is ignored and dropped on the next write (migration, A decision 3). */
function parsePersisted(v: unknown): Persisted | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.account !== 'string' || !ID.test(o.account) || typeof o.credentialId !== 'string' || !ID.test(o.credentialId)) return null;
  if (!NAMES.includes(o.name as string) || !KINDS.includes(o.kind as DeviceKind) || !CLIENTS.includes(o.client as string)) return null;
  if (!Number.isSafeInteger(o.lastSeenAt) || (o.lastSeenAt as number) <= 0) return null;
  return { account: o.account, credentialId: o.credentialId, name: o.name as string, kind: o.kind as DeviceKind, client: o.client as string, lastSeenAt: o.lastSeenAt as number };
}
/** Review N-3a: a device is kept only while its person exists and its passkey is still active or pending. */
function stillKnown(store: IdentityStore, account: string, credentialId: string): boolean {
  const row = store.accounts.find(a => a.id === account);
  if (!row) return false;
  const env = (row as Partial<RegisteredAccount>).remote; // ruling 16: only registered people have devices
  return !!env?.credentials?.some(c => c.id === credentialId && (c.state === 'active' || c.state === 'pending'));
}
/** Thrown by flush when the file could not be read for a reason other than "missing" or "damaged" (review N-3d). */
export class LastSeenUnreadable extends Error {}

export class DeviceRegistry {
  private readonly seen = new Map<string, Observation>();
  private readonly deletedAccounts = new Set<string>();
  private loading: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writes: Promise<void> = Promise.resolve();
  /** Bumped by cancelPending/forget: a write that started under an older generation does not land (review N-3b). */
  private generation = 0;
  /** Review N-3d: set when the file exists but could not be read; persistence then stops so history is never overwritten. */
  private unreadable = false;
  private storeOf: (() => IdentityStore | null | undefined) | undefined;
  constructor(private readonly limit = 4096, private readonly persist?: LastSeenFile) { this.storeOf = persist?.store; }
  private key(account: string, credentialId: string) { return JSON.stringify([account, credentialId]); }
  private put(k: string, o: Observation) { if(this.deletedAccounts.has(o.account))return;this.seen.delete(k); this.seen.set(k, o); while (this.seen.size > this.limit) this.seen.delete(this.seen.keys().next().value!); }
  /** The live identity snapshot used to prune on write. Without one, nothing is written (fail closed). */
  attachStore(store: () => IdentityStore | null | undefined) { this.storeOf = store; }
  /** Loads persisted last-seen once (later calls reuse it). Damaged or hostile entries are dropped.
   *  Review N-3d: a missing file (ENOENT) or one that is not valid JSON starts empty; any other read error (permission,
   *  a directory in the way, I/O) keeps the file untouched and turns persistence off for this registry. Leftover temporary
   *  files of ours (`last-seen.json.<12 hex>.tmp`) are removed (review N-3c). */
  ready(): Promise<void> {
    if (!this.persist) return Promise.resolve();
    return this.loading ??= (async () => {
      let f: string, text: string;
      try { f = await this.persist!.file(); } catch { this.unreadable = true; return; }
      await this.sweepTmp(f);
      try { text = await fs.readFile(f, 'utf8'); }
      catch (e) { if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') this.unreadable = true; return; }
      let raw: unknown;
      try { raw = JSON.parse(text); } catch { return; }
      const list = raw && typeof raw === 'object' && Array.isArray((raw as {devices?: unknown}).devices) ? (raw as {devices: unknown[]}).devices.slice(0, this.limit) : [];
      for (const v of list) {
        const p = parsePersisted(v); if (!p || this.deletedAccounts.has(p.account)) continue;
        const k = this.key(p.account, p.credentialId), cur = this.seen.get(k);
        if (cur) { if ((cur.lastSeenAt ?? 0) < p.lastSeenAt) cur.lastSeenAt = p.lastSeenAt; continue; }
        this.put(k, { ...p, signedInAt: null });
      }
    })();
  }
  private async sweepTmp(f: string) {
    let names: string[];
    try { names = await fs.readdir(path.dirname(f)); } catch { return; }
    for (const n of names) if (OWN_TMP.test(n)) await fs.rm(path.join(path.dirname(f), n), { force: true }).catch(() => undefined);
  }
  private schedule() {
    if (!this.persist || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; void this.flush().catch(() => undefined); }, this.persist.delayMs ?? 5000);
    this.timer.unref?.();
  }
  /** Review N-3b: drop a pending write and any write already queued. Call when the data is purged or the data root moves. */
  cancelPending() { this.generation++; if (this.timer) { clearTimeout(this.timer); this.timer = null; } }
  /** Review N-3b: cancelPending, then forget everything in memory and load again from the (new) file next time.
   *  Review D2-4: returns the write queue so a purge or data-root move can await it; once it settles, no write that
   *  started before forget() can still land or leave a temporary file behind. */
  forget(): Promise<void> { this.cancelPending(); this.seen.clear(); this.loading = null; this.unreadable = false; return this.writes; }
  /** Deletion owns the canonical write fence: settle any load/write before erasing history. */
  async drainForDeletion() { this.cancelPending(); await this.ready(); await this.writes; this.cancelPending(); if(this.unreadable)throw new LastSeenUnreadable('Device history unavailable.'); }
  async purgeAccount(account:string) { this.deletedAccounts.add(account); await this.drainForDeletion(); for(const [key,row] of this.seen)if(row.account===account)this.seen.delete(key); }
  /** Writes last-seen now (serialized, atomic tmp+rename, mode 0600). Only seen devices still in the identity store
   *  (review N-3a); never session state, never addresses (A decision 3). */
  flush(): Promise<void> {
    if (!this.persist) return Promise.resolve();
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const gen = this.generation;
    const run = this.writes.then(async () => {
      if (gen !== this.generation) return;
      await this.ready();
      if (this.unreadable) throw new LastSeenUnreadable('Last-seen file could not be read; it is kept and not overwritten.');
      const store = this.storeOf?.();
      if (!store) return;
      for (const [k, o] of [...this.seen]) if (!stillKnown(store, o.account, o.credentialId)) this.seen.delete(k);
      const devices: Persisted[] = [];
      for (const o of this.seen.values()) if (o.lastSeenAt !== null)
        devices.push({ account: o.account, credentialId: o.credentialId, name: o.name, kind: o.kind, client: o.client, lastSeenAt: o.lastSeenAt });
      const f = await this.persist!.file();
      if (gen !== this.generation) return;
      const tmp = `${f}.${randomBytes(6).toString('hex')}.tmp`;
      await fs.mkdir(path.dirname(f), { recursive: true, mode: 0o700 });
      try {
        await fs.writeFile(tmp, JSON.stringify({ version: 1, devices }), { mode: 0o600 });
        if (gen !== this.generation) throw new Error('cancelled');
        await fs.rename(tmp, f);
      } catch (e) {
        await fs.rm(tmp, { force: true }).catch(() => undefined);
        if (gen !== this.generation) return;
        throw e;
      }
    });
    this.writes = run.catch(() => undefined);
    return run;
  }
/** Call after an admitted request or a completed sign-in (signedIn:true). */
  observe(i: ObserveInput) {
    if(this.deletedAccounts.has(i.account))return;
    const k = this.key(i.account, i.credentialId), prior = this.seen.get(k);
    const ua = i.userAgent === undefined && prior ? { name: prior.name, kind: prior.kind, client: prior.client } : describeUserAgent(i.userAgent);
    this.put(k, { ...ua, account: i.account, credentialId: i.credentialId,
      lastSeenAt: Math.max(prior?.lastSeenAt ?? 0, i.at), signedInAt: i.signedIn ? i.at : prior?.signedInAt ?? null });
    this.schedule();
  }
  /** Call at /enroll/finish so a pending request can show which device asked. */
  observeEnrollment(i: { account: string; credentialId: string; userAgent?: string }) {
    if(this.deletedAccounts.has(i.account))return;
    const k = this.key(i.account, i.credentialId);
    this.put(k, { ...describeUserAgent(i.userAgent), account: i.account, credentialId: i.credentialId, lastSeenAt: null, signedInAt: null });
  }
  /** Call when the device's session ends (sign-out, revoke, block). */
  signedOut(i: { account: string; credentialId: string }) { const o = this.seen.get(this.key(i.account, i.credentialId)); if (o) o.signedInAt = null; }
  get(account: string, credentialId: string) { const o = this.seen.get(this.key(account, credentialId)); return o ? { ...o } : undefined; }
  size() { return this.seen.size; }
}
export const deviceRegistry = new DeviceRegistry(4096, {
  file: async () => path.join((await (await import('./config.js')).readConfig()).dataRoot, 'devices', 'last-seen.json') });

/** Review L-4 (derived at view time): a session only counts while the person can still use it. A revoked credential
 *  is not listed; for a blocked, held or not-active person signedInAt is null and online is false, whatever the registry
 *  last recorded. (Session expiry: see NEEDS.md; online already needs a request in the last 2 min.) */
function device(r: DeviceRegistry, account: string, id: string, now: number, live: boolean): PersonDevice {
  const o = r.get(account, id);
  if (!o) return { id, name: 'Sign-in', kind: 'unknown', client: 'Unknown', online: false, lastSeenAt: null, signedInAt: null };
  const signedInAt = live ? o.signedInAt : null;
  const online = signedInAt !== null && o.lastSeenAt !== null && now - o.lastSeenAt <= ONLINE_WINDOW_MS;
  return { id, name: deviceDisplayName(o.name), kind: o.kind, client: o.client, online, lastSeenAt: o.lastSeenAt, signedInAt };
}
function person(r: DeviceRegistry, account: string, env: RemoteIdentityStore | undefined, now: number, live: boolean) {
  const devices = (env?.credentials ?? []).filter(c => c.state === 'active').map(c => device(r, account, c.id, now, live));
  const seen = devices.map(d => d.lastSeenAt).filter((x): x is number => x !== null);
  return { lastSeenAt: seen.length ? Math.max(...seen) : null, devices };
}
const liveAccount = (a: { lifecycle?: unknown; hold?: unknown } | undefined, env: RemoteIdentityStore | undefined) =>
  !!a && a.lifecycle === 'active' && (a.hold ?? null) === null && (env as { blocked?: unknown } | undefined)?.blocked !== true;

/** Mac admin view: every person and device info on pending requests (ruling 16: no second Owner account). Raw ids stay here (Mac only). */
export function devicesView(store: IdentityStore, r: DeviceRegistry, now: number): DevicesView {
  const people: PersonDevices[] = [], pending: DevicesView['pending'] = [];
  for (const a of store.accounts) {
    if (a.template !== 'User' || isRemovedAccount(a)) continue;
    const env = (a as RegisteredAccount).remote;
    people.push({ id: a.id, ...person(r, a.id, env, now, liveAccount(a as never, env)) });
    for (const c of env.credentials) if (c.state === 'pending') { const o = r.get(a.id, c.id); if (o) pending.push({ targetId: a.id, credentialId: c.id, device: { name: deviceDisplayName(o.name), kind: o.kind, client: o.client } }); }
  }
  return { version: 1, serverNow: now, onlineWindowSeconds: ONLINE_WINDOW_MS / 1000, people, pending };
}
/** Review M-1: phone views are closed projections. No credential id, no signedInAt; each device gets an opaque handle. */
const phoneDevice = (account: string, d: PersonDevice, h: HandleOf): PhoneDevice =>
  ({ handle: h(account, d.id), name: deviceDisplayName(d.name), kind: d.kind, client: d.client, online: d.online, lastSeenAt: d.lastSeenAt });
/** Super on a phone: registered people only; the Mac admin's own devices and the Mac stay with the Mac admin. */
export function superDevicesView(v: DevicesView, h: HandleOf): SuperDevicesView {
  return { version: 1, serverNow: v.serverNow, onlineWindowSeconds: v.onlineWindowSeconds,
    people: v.people.map(p => ({ id: p.id, lastSeenAt: p.lastSeenAt, devices: p.devices.map(d => phoneDevice(p.id, d, h)) })),
    pending: v.pending.map(x => ({ targetId: x.targetId, handle: h(x.targetId, x.credentialId), device: { name: deviceDisplayName(x.device.name), kind: x.device.kind, client: x.device.client } })) };
}
/** A person: their own devices only. */
export function ownDevicesView(v: DevicesView, account: string, h: HandleOf): OwnDevicesView {
  const own = v.people.find(p => p.id === account);
  return { version: 1, serverNow: v.serverNow, onlineWindowSeconds: v.onlineWindowSeconds, lastSeenAt: own?.lastSeenAt ?? null, devices: (own?.devices ?? []).map(d => phoneDevice(account, d, h)) };
}
