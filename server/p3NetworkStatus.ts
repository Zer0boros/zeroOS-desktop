/** 69169 N1: builds the closed read-only network status (shared/contracts/p3NetworkStatus.ts) from observation-only
 *  sources. Never starts, stops, polls TLS custody or touches the network; every value is a fixed token, count or time. */
import {assertP3NetworkStatus, BROWSER_SAVE_UNCONFIRMED, P3_NETWORK_STATUS_SCHEMA, type P3NetworkStatus} from '../shared/contracts/p3NetworkStatus.js';
import type {P3LinkHealthView, P3LinkLogEntry} from './p3LinkHealth.js';
import type {P3CustodyView} from './p3Custody.js';
import type {P3ProviderView} from './p3InvitationCustody.js';
import type {P3PhoneLinkControl} from './p3PhoneLink.js';
import {hostRunState} from './hostRunState.js';
import type {P3LeafRenewalState} from './p3LeafRenewal.js';

export type P3NetworkResource = Readonly<{readiness(): string; linkHealth(): P3LinkHealthView; recentLog(limit?: number): P3LinkLogEntry[]}>;
export type P3NetworkSource = Readonly<{
  resource(): P3NetworkResource | undefined; custody(): P3CustodyView | undefined; provider(): P3ProviderView | undefined;
  invitesReady(): boolean; removalCleanup(): boolean;
  /** 69169 C1: the phone-link controls (absent without a phone link) and the zeroOS run state (default: the Supervisor probe). */
  control?(): P3PhoneLinkControl | undefined; runState?(): ReturnType<typeof hostRunState>;
  /** Option A: the leaf-renewal check (absent without phone custody). */
  certificateRenewal?(): P3LeafRenewalState | undefined;
}>;
/** The composition attaches the source to its own Identity runtime, so the identity route reads it without a new
 *  handler parameter or composition return field (both are pinned by review tests). One source per runtime. */
const sources = new WeakMap<object, P3NetworkSource>();
export function attachP3NetworkSource(runtime: object, source: P3NetworkSource): void {
  if (sources.has(runtime)) throw Error('P3 network status source already attached.');
  sources.set(runtime, source);
}
export const p3NetworkSourceFor = (runtime: object): P3NetworkSource | undefined => sources.get(runtime);
const stopReason = (stage: string | null): P3NetworkStatus['phoneConnection']['stopReason'] =>
  stage === null ? null : stage === 'needs-login' || stage === 'needs-machine-auth' ? 'needs-sign-in' : stage === 'wait-deadline' ? 'took-too-long' :
    stage === 'clean-stop' || stage === 'stopped' ? 'stopped' : 'other';
const safe = <T>(f: () => T, fallback: T): T => {try {return f();} catch {return fallback;}};

const configured0 = (source: P3NetworkSource) => safe(() => source.custody()?.state === 'configured', false);
export function p3NetworkStatus(source: P3NetworkSource, browserFailureAt?: string): P3NetworkStatus {
  const resource = safe(() => source.resource(), undefined), custody = safe(() => source.custody(), undefined), provider = safe(() => source.provider(), undefined);
  const readiness = resource ? safe(() => resource.readiness(), 'failed') : undefined;
  const control = safe(() => source.control?.(), undefined);
  const renewal = configured0(source) ? safe(() => source.certificateRenewal?.(), undefined) : undefined;
  const settingsState: 'editable' | 'locked' = safe(() => (source.runState ?? hostRunState)(), 'unknown') === 'off' ? 'editable' : 'locked';
  const link = resource ? safe(() => resource.linkHealth(), undefined) : undefined;
  const configured = custody?.state === 'configured', serverId = custody && 'serverId' in custody ? custody.serverId : null;
  const state: P3NetworkStatus['phoneConnection']['state'] = !configured ? 'not-set-up' : readiness === undefined || readiness === 'configured' ? 'off' :
    readiness === 'starting' ? 'starting' : readiness === 'ready' ? 'ready' : 'not-working';
  const stage = state === 'not-working' || state === 'off' ? link?.lastStop?.stage ?? null : null;
  const view: P3NetworkStatus = {
    schema: P3_NETWORK_STATUS_SCHEMA, control: 'hosted',
    network: {type: 'private-phone-network', control: 'hosted', selfHosted: 'disabled'},
    phoneConnection: {state, stopReason: state === 'not-working' ? stopReason(stage) ?? 'other' : null, stopStage: state === 'not-working' ? stage : null},
    readiness: {started: readiness !== undefined && readiness !== 'configured', setupDone: configured, listening: readiness === 'ready', phonesReached15m: link?.reached15m ?? 0, networkRules: 'not-checked'},
    health: state === 'ready' && link?.health ? {...link.health, at: link.healthAt} : null,
    phoneLink: {
      readyAt: link?.readyAt ?? null, lastStop: link?.lastStop ? {...link.lastStop} : null, joined: link?.joined ?? 0, lastJoinAt: link?.lastJoinAt ?? null,
      turnedAwaySinceLastJoin: link?.turnedAwaySinceLastJoin ?? 0, lastTurnedAway: link?.lastTurnedAway ? {at: link.lastTurnedAway.at, class: link.lastTurnedAway.class, reason: link.lastTurnedAway.reason} : null,
      // A renewal moves the served end date; the custody view keeps the startup value.
      certificateExpiresAt: renewal?.expiresAt ? new Date(Date.parse(renewal.expiresAt)).toISOString() :
        custody && 'expiresAt' in custody && typeof custody.expiresAt === 'string' ? new Date(Date.parse(custody.expiresAt)).toISOString() : null,
      certificateRenewal: renewal ? renewal.state : null,
    },
    turnedAway: {drops: {...(link?.drops ?? {})}, refusals: {...(link?.refusals ?? {})}},
    keys: {
      serverJoinKey: configured ? 'used-at-setup' : 'not-set',
      inviteClient: provider?.state === 'configured' ? {state: 'saved', masked: '••••' + provider.fingerprint.slice(-4)} : {state: provider?.state === 'absent' ? 'not-saved' : 'unavailable', masked: null},
    },
    identity: {hostname: 'zeroos.home.arpa', serverTag: serverId ? 'tag:zeroos-server-' + serverId : null, phoneTag: serverId ? 'tag:zeroos-phone-' + serverId : null},
    homeNetwork: {reachable: 'not-checked'},
    invitesCanBeMade: state === 'ready' && provider?.state === 'configured' && safe(() => source.invitesReady(), false),
    removalCleanup: {enabled: safe(() => source.removalCleanup(), false)},
    phoneAccess: control ? {setting: safe(() => control.access(), 'on'), change: safe(() => control.change(), 'idle'),
      controls: safe(() => control.available(), false) ? 'available' : 'unavailable',
      lastChange: safe(() => {const c = control.lastChange(); return c ? {action: c.action, result: c.result, at: c.at} : null;}, null)} : null,
    settings: {homeNetwork: settingsState, expert: settingsState},
    log: resource ? safe(() => resource.recentLog(20).map(e => ({at: e.at, line: e.line})), []) : [],
  };
  // The Mac event never travels through or writes to the phone link.
  if (browserFailureAt) {
    view.log.push({at:browserFailureAt,line:BROWSER_SAVE_UNCONFIRMED});
    view.log.sort((a,b)=>a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
    if (view.log.length > 20) view.log.shift();
  }
  assertP3NetworkStatus(view); // fail closed: never deliver anything outside the closed schema
  return view;
}
