/** RB3 L4 (Helper2): server data routes. Exported handlers return {status, body}; transport stays with the callers
 *  (routes/identity.ts for this Mac; privateListener via Helper1's hunk for the phone). */
import type {IdentityRuntime, IdentityTicket, IdentityStore} from '../identity.js';
import type {RequiredRootBinding} from '../identitySelection.js';
import {USERS_ACCESS_ACTIVITY_ENDPOINT, USERS_ACCESS_DEVICES_ENDPOINT, USERS_ACCESS_INVITES_ENDPOINT, ORDINARY_SETTINGS_ENDPOINT, PERSONAL_RB3_TARGETS, type SuperTelemetry} from '../../shared/contracts/helper2Rb3.js';
import {listOpenInvites, superInviteView} from '../openInvites.js';
import {deviceRegistry, devicesView, ownDevicesView, superDevicesView, type DeviceRegistry} from '../deviceDetails.js';
import {activityPage, superActivityPage, productionTelemetry} from '../superTelemetry.js';
import {ordinarySettings, SettingsRefusal} from '../ordinarySettings.js';
import {rb3SuperGate, type SuperGate} from '../rb3SuperGate.js';
import {deviceHandles, type DeviceHandles, type DeviceRef} from '../deviceHandle.js';
import {gateRefusal, personAccess, type RoutePolicy} from '../rb3PersonAccess.js';

export type Rb3Result = {status: number; body: unknown};
/** Review D3-6 (delta 5): phone routes serve only a valid personal session of the remote listener's audience. A personal
 *  session on this Mac's host-local listener (a desktop browser) has no remote credential, so the per-person gate alone
 *  would let it through; any other or unknown audience is refused too (fail closed). */
// Review delta 5 I-5: a ticket without a session is refused (401), not a TypeError.
const phoneTicket = (ticket: IdentityTicket) => ticket.session?.context === 'personal' && ticket.session?.audience === 'private-personal' && ticket.valid();
type Settings = {read(): Promise<unknown>; update(body: unknown, checkAuthority: () => void): Promise<unknown>};
export type Rb3Deps = {now(): number; registry: DeviceRegistry; settings: Settings; telemetry(identity: () => IdentityStore | null): Promise<SuperTelemetry>; isSuper: SuperGate;
  /** Review M-1: opaque device handles (process key). Defaults to the process instance. */ handles?: DeviceHandles;
  /** Tests only: override a route's policy to exercise the feature-switch branch. */ policy?: Partial<Record<Rb3PhoneRoute, RoutePolicy>>};
export type Rb3PhoneRoute = keyof typeof PERSONAL_RB3_TARGETS;
/** Per-route gate, from ROLES-ACCESS-MATRIX.md rows: own devices = any approved person (no S switch in the matrix);
 *  invites (People rows), Activity / telemetry (Telemetry rows) and ordinary settings = Super (no S switch in the matrix). */
export const RB3_PHONE_POLICY: Readonly<Record<Rb3PhoneRoute, RoutePolicy>> = Object.freeze({
  devices: {super: false, feature: null}, invites: {super: true, feature: null}, activity: {super: true, feature: null},
  telemetry: {super: true, feature: null}, settings: {super: true, feature: null},
});
export const rb3Deps: Rb3Deps = {now: () => Date.now(), registry: deviceRegistry, settings: ordinarySettings, telemetry: productionTelemetry, isSuper: rb3SuperGate};

export const RB3_MAC_GETS = Object.freeze([USERS_ACCESS_INVITES_ENDPOINT, USERS_ACCESS_DEVICES_ENDPOINT, USERS_ACCESS_ACTIVITY_ENDPOINT, ORDINARY_SETTINGS_ENDPOINT]);
export const RB3_MAC_POSTS = Object.freeze([ORDINARY_SETTINGS_ENDPOINT]);
const ok = (data: unknown): Rb3Result => ({status: 200, body: {ok: true, data}});
const fail = (status: number, code: string, message: string): Rb3Result => ({status, body: {ok: false, code, error: {message}}});
const macOnly = () => fail(403, 'ZEROOS-IDENTITY-003', 'Admin access on this computer is required. Open zeroOS on this computer.');
const superOnly = () => fail(403, 'ZEROOS-RB3-403', 'Only a Super can see this.');
/** Text reused from Helper1's listener refusal ('Personal request unavailable.', api-contract L3 feature switches). */
const personUnavailable = () => fail(403, 'ZEROOS-RB3-403', 'Personal request unavailable.');
const unavailable = () => fail(503, 'ZEROOS-RB3-503', 'Access data is not available right now.');
const badCursor = () => fail(400, 'ZEROOS-RB3-400', 'Invalid activity cursor.');
const cursorOf = (search: string): string | undefined | null => { if (!search) return undefined; const m = /^\?cursor=(0|[1-9]\d{0,5})$/.exec(search); return m ? m[1] : null; };
async function settingsCall(s: Settings, method: string, readBody: () => Promise<unknown>, checkAuthority: () => void): Promise<Rb3Result> {
  try { return ok(method === 'GET' ? await s.read() : await s.update(await readBody(), checkAuthority)); }
  catch (e) { if (e instanceof SettingsRefusal) return fail(e.status, e.code, e.message); if (e instanceof SyntaxError) return fail(400, 'ZEROOS-SETTINGS-400', 'Invalid JSON.'); throw e; }
}

/** This Mac (Local Admin, host-local). Authority: runtime.hostUsersView(ticket, binding) must succeed, the same proof as /identity/users-access. */
export async function macRb3(runtime: IdentityRuntime, ticket: IdentityTicket, binding: RequiredRootBinding | undefined,
  req: {method: string; pathname: string; search: string; origin?: string; contentOrigin: string; signal?: AbortSignal; readBody: () => Promise<unknown>}, deps: Rb3Deps = rb3Deps): Promise<Rb3Result> {
  const allowed = req.method === 'GET' ? RB3_MAC_GETS.includes(req.pathname) : req.method === 'POST' && RB3_MAC_POSTS.includes(req.pathname);
  if (!allowed) return fail(404, 'ZEROOS-RB3-404', 'Not found');
  if (!binding || req.origin === req.contentOrigin || ticket.session?.context !== 'admin' || ticket.session?.audience !== 'host-local') return macOnly();
  const cursor = req.pathname === USERS_ACCESS_ACTIVITY_ENDPOINT ? cursorOf(req.search) : (req.search ? null : undefined);
  if (cursor === null) return req.pathname === USERS_ACCESS_ACTIVITY_ENDPOINT ? badCursor() : macOnly();
  try { runtime.hostUsersView(ticket, binding); } catch { return macOnly(); }
  if (req.pathname === ORDINARY_SETTINGS_ENDPOINT) return settingsCall(deps.settings, req.method, req.readBody, () => {
    req.signal?.throwIfAborted();
    try { runtime.hostUsersView(ticket, binding); }
    catch { throw new SettingsRefusal(403, 'ZEROOS-IDENTITY-003', 'Admin access on this computer is required. Open zeroOS on this computer.'); }
  });
  const store = runtime.snapshot(); if (!store) return unavailable();
  const now = deps.now();
  if (req.pathname === USERS_ACCESS_INVITES_ENDPOINT) return ok(listOpenInvites(store, now));
  if (req.pathname === USERS_ACCESS_DEVICES_ENDPOINT) { deps.registry.attachStore(() => runtime.snapshot()); await deps.registry.ready().catch(() => undefined); return ok(devicesView(store, deps.registry, now)); }
  return ok(activityPage(store, cursor));
}

/** Phone / remote (personal ticket). Plugs into privateListener once Helper1 applies the hunks.
 *  Super: registered people's invites, devices, activity; telemetry; ordinary settings. Everyone else: own devices only. */
export async function personalRb3(runtime: IdentityRuntime, ticket: IdentityTicket, req: {method: string; target: string; signal?: AbortSignal; readBody: () => Promise<unknown>}, deps: Rb3Deps = rb3Deps): Promise<Rb3Result> {
  const [pathname, search = ''] = req.target.split(/(?=\?)/);
  const known = req.method === 'GET' ? (Object.values(PERSONAL_RB3_TARGETS) as string[]).includes(pathname) : req.method === 'POST' && pathname === PERSONAL_RB3_TARGETS.settings;
  if (!known) return fail(404, 'ZEROOS-RB3-404', 'Not found');
  if (!phoneTicket(ticket)) return fail(401, 'ZEROOS-IDENTITY-001', 'Sign in again.');
  const cursor = pathname === PERSONAL_RB3_TARGETS.activity ? cursorOf(search) : (search ? null : undefined);
  if (cursor === null) return badCursor();
  const store = runtime.snapshot(); if (!store) return unavailable();
  const route = (Object.keys(PERSONAL_RB3_TARGETS) as Rb3PhoneRoute[]).find(k => PERSONAL_RB3_TARGETS[k] === pathname)!;
  const access = personAccess(store, ticket);
  const refusal = gateRefusal(access, deps.policy?.[route] ?? RB3_PHONE_POLICY[route], deps.isSuper(ticket));
  const isSuper = deps.isSuper(ticket) && access?.superFlag !== false;
  if (refusal === 'not-super') return superOnly();
  if (refusal) return personUnavailable();
  if (pathname === PERSONAL_RB3_TARGETS.settings) return settingsCall(deps.settings, req.method, req.readBody, () => {
    req.signal?.throwIfAborted();
    if (!phoneTicket(ticket) || !deps.isSuper(ticket)) throw new SettingsRefusal(403, 'ZEROOS-RB3-403', 'Personal request unavailable.');
  });
  const now = deps.now(), h = (deps.handles ?? deviceHandles).forSession(ticket.session.id);
  if (pathname === PERSONAL_RB3_TARGETS.devices) { deps.registry.attachStore(() => runtime.snapshot()); await deps.registry.ready().catch(() => undefined); const v = devicesView(store, deps.registry, now); return ok(isSuper ? superDevicesView(v, h) : ownDevicesView(v, ticket.session.account, h)); }
  if (pathname === PERSONAL_RB3_TARGETS.invites) return ok(superInviteView(store, now, h));
  if (pathname === PERSONAL_RB3_TARGETS.activity) return ok(superActivityPage(store, cursor));
  return ok(await deps.telemetry(() => runtime.snapshot()));
}

/** Review N-2: the one sanctioned way for a phone action (for example Helper1's revoke-device) to turn a device handle
 *  into {account, credentialId}. Everything is re-checked live, now: a valid personal ticket, a known, approved,
 *  not-blocked person, and Super status (proof plus Helper1's row flag). A Super reaches registered people's devices;
 *  anyone else only their own (ruling 16: there is no second Owner account). A person who stopped being a Super during the session can no
 *  longer use handles for other people's devices. Returns null for every refusal (the caller answers 404/403). */
export function resolvePhoneDeviceHandle(runtime: IdentityRuntime, ticket: IdentityTicket, handle: unknown, deps: Rb3Deps = rb3Deps): DeviceRef | null {
  if (!phoneTicket(ticket)) return null;
  const store = runtime.snapshot(); if (!store) return null;
  const access = personAccess(store, ticket);
  if (gateRefusal(access, RB3_PHONE_POLICY.devices, false) !== null) return null;
  const superLive = deps.isSuper(ticket) && access!.superFlag !== false;
  return (deps.handles ?? deviceHandles).resolve(store, ticket.session.id, handle, {caller: ticket.session.account, superLive});
}
