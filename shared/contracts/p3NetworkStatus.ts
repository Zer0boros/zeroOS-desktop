/** 69169 N1: read-only network status for the Network page (v5.1). Mac admin only (same guard as /identity/p3-setup).
 *  Closed schema: fixed tokens, counts and ISO times only. Never a secret, key, auth key, tailnet name or ID, account,
 *  e-mail, node name, IP address or phone-side ZP code. The invite client is shown at most as ••••XXXX of its saved
 *  fingerprint (a hash, not the secret). Counters reset when zeroOS restarts. */
export const P3_NETWORK_STATUS_ENDPOINT = '/identity/p3-network-status';
export const P3_NETWORK_STATUS_SCHEMA = 1;
export const P3_PHONE_CONNECTION_STATES = ['not-set-up', 'off', 'starting', 'ready', 'not-working'] as const;
export const P3_STOP_REASONS = ['needs-sign-in', 'took-too-long', 'stopped', 'other'] as const;
export const P3_STOP_STAGES = ['clean-stop', 'parent-channel', 'config', 'state-lock', 'start', 'wait-deadline', 'needs-login', 'needs-machine-auth',
  'stopped', 'err-message', 'watch', 'baseline-refused', 'listen', 'post-ready-refusal', 'retirement-unconfirmed', 'unknown'] as const;
export const P3_TURNED_AWAY_CLASSES = ['not-approved', 'wrong-group', 'connection', 'other'] as const;
export const P3_TURNED_AWAY_REASONS = ['capacity', 'unavailable', 'timeout', 'whois', 'shape', 'not-authorized', 'expired', 'tag-mismatch', 'peer-missing',
  'key-mismatch', 'id-mismatch', 'peer-changed', 'lease', 'dial', 'internal', 'admission', 'tls-protocol', 'sni', 'alpn', 'resource'] as const;
/** 69169 C1: Mac-admin phone-link controls (POST, Mac admin only, same guard as the status read). */
export const P3_NETWORK_CONTROL_ENDPOINT = '/identity/p3-network-control';
export const P3_NETWORK_CONTROL_ACTIONS = ['phone-access-on', 'phone-access-off', 'restart'] as const;
export type P3NetworkControlAction = typeof P3_NETWORK_CONTROL_ACTIONS[number];
/** 69169 lane-3 FU1: admin-only wording (what happened, why, what to do). Codes and HTTP statuses are unchanged. */
export const P3_NETWORK_COPY = Object.freeze({
  badRequest: "Phone access didn't change. The request wasn't in the expected form. Reload this page and try again.",
  unavailable: "Phone access didn't change. The phone link isn't responding to controls right now. Stop and start zeroOS, then try again.",
  busy: 'Phone access is changing. Try again in a minute.',
  off: 'Turn on phone access first.',
  statusUnavailable: "Network status can't be shown. Its details couldn't be read right now. Reload this page. If it keeps happening, stop and start zeroOS.",
  inviteKeyNotReplaced: "The invite key change couldn't be confirmed. Reopen zeroOS and check Network before trying again.",
  /** Phone invitation route (ZEROOS-P3-NOT-READY, 503): an admin makes invites. */
  invitePhoneLinkNotReady: "No invitation was made. The phone link isn't ready yet. Wait until it shows Ready, then try again. If it stays this way, use Restart phone link.",
  /** Phone access setup route (403). Truthful: this step never joins the phone network. */
  setupNotConfirmed: "Phone access setup didn't finish. The setup couldn't be confirmed, so nothing joined the phone network. Turn zeroOS off and try again. If it keeps happening, restart zeroOS.",
} as const);
export const P3_PHONE_ACCESS_CHANGES = ['idle', 'turning-on', 'turning-off', 'restarting'] as const;
export type P3NetworkStatus = {
  schema: 1;
  control: 'hosted';
  network: {type: 'private-phone-network'; control: 'hosted'; selfHosted: 'disabled'};
  phoneConnection: {state: typeof P3_PHONE_CONNECTION_STATES[number]; stopReason: typeof P3_STOP_REASONS[number] | null; stopStage: typeof P3_STOP_STAGES[number] | null};
  readiness: {started: boolean; setupDone: boolean; listening: boolean; phonesReached15m: number; networkRules: 'not-checked'};
  health: {control: 'ok' | 'unreachable'; derp: 'ok' | 'degraded' | 'unknown'; net: 'up' | 'down'; at: string | null} | null;
  phoneLink: {
    readyAt: string | null; lastStop: {stage: typeof P3_STOP_STAGES[number]; at: string} | null; joined: number; lastJoinAt: string | null;
    turnedAwaySinceLastJoin: number; lastTurnedAway: {at: string; class: typeof P3_TURNED_AWAY_CLASSES[number]; reason: typeof P3_TURNED_AWAY_REASONS[number]} | null;
    certificateExpiresAt: string | null;
    /** Option A: 'failed' = renewal was due and did not succeed; the current certificate is still served (Mac warning). */
    certificateRenewal: 'ok' | 'failed' | null;
  };
  turnedAway: {drops: Record<string, number>; refusals: Record<string, number>};
  keys: {serverJoinKey: 'used-at-setup' | 'not-set'; inviteClient: {state: 'saved' | 'not-saved' | 'unavailable'; masked: string | null}};
  identity: {hostname: string; serverTag: string | null; phoneTag: string | null};
  homeNetwork: {reachable: 'not-checked'};
  invitesCanBeMade: boolean;
  removalCleanup: {enabled: boolean};
  /** C1: the saved Phone access choice (used at next start too), a running change, the last finished change. null = no phone link. */
  phoneAccess: {setting: 'on' | 'off'; change: typeof P3_PHONE_ACCESS_CHANGES[number]; controls: 'available' | 'unavailable';
    lastChange: {action: P3NetworkControlAction; result: 'done' | 'not-working'; at: string} | null} | null;
  /** C1 / A5.1-1: Home network and Expert (Browser address) settings are editable only while zeroOS is off. */
  settings: {homeNetwork: 'editable' | 'locked'; expert: 'editable' | 'locked'};
  log: {at: string; line: string}[];
};

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const keys = (v: unknown, k: readonly string[]) => object(v) && Object.keys(v).sort().join(',') === [...k].sort().join(',');
const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
const time = (v: unknown, nullable = true) => nullable && v === null || typeof v === 'string' && ISO.test(v);
const one = (v: unknown, list: readonly unknown[], nullable = false) => nullable && v === null || list.includes(v);
/** Allowlisted link/drop/refusal lines only use these characters: no dots or colons, so no host, node or address can pass. */
export const BROWSER_SAVE_UNCONFIRMED = '[private] Browser address save not confirmed';
const LOG_LINE = /^\[private\] (?:phone link|p3-dropped|p3-refused) [A-Za-z0-9 =-]{1,180}$/;
/** Exact shape check (contract test and any client). Throws on anything outside the closed schema. */
export function assertP3NetworkStatus(v: unknown): asserts v is P3NetworkStatus {
  const ok = keys(v, ['schema', 'control', 'network', 'phoneConnection', 'readiness', 'health', 'phoneLink', 'turnedAway', 'keys', 'identity', 'homeNetwork', 'invitesCanBeMade', 'removalCleanup', 'phoneAccess', 'settings', 'log']) && (() => {
    const s = v as Record<string, any>;
    return s.schema === 1 && s.control === 'hosted' &&
      keys(s.network, ['type', 'control', 'selfHosted']) && s.network.type === 'private-phone-network' && s.network.control === 'hosted' && s.network.selfHosted === 'disabled' &&
      keys(s.phoneConnection, ['state', 'stopReason', 'stopStage']) && one(s.phoneConnection.state, P3_PHONE_CONNECTION_STATES) && one(s.phoneConnection.stopReason, P3_STOP_REASONS, true) && one(s.phoneConnection.stopStage, P3_STOP_STAGES, true) &&
      keys(s.readiness, ['started', 'setupDone', 'listening', 'phonesReached15m', 'networkRules']) && typeof s.readiness.started === 'boolean' && typeof s.readiness.setupDone === 'boolean' && typeof s.readiness.listening === 'boolean' && count(s.readiness.phonesReached15m) && s.readiness.networkRules === 'not-checked' &&
      (s.health === null || keys(s.health, ['control', 'derp', 'net', 'at']) && one(s.health.control, ['ok', 'unreachable']) && one(s.health.derp, ['ok', 'degraded', 'unknown']) && one(s.health.net, ['up', 'down']) && time(s.health.at)) &&
      keys(s.phoneLink, ['readyAt', 'lastStop', 'joined', 'lastJoinAt', 'turnedAwaySinceLastJoin', 'lastTurnedAway', 'certificateExpiresAt', 'certificateRenewal']) && one(s.phoneLink.certificateRenewal, ['ok', 'failed'], true) && time(s.phoneLink.readyAt) && count(s.phoneLink.joined) && time(s.phoneLink.lastJoinAt) && count(s.phoneLink.turnedAwaySinceLastJoin) && time(s.phoneLink.certificateExpiresAt) &&
      (s.phoneLink.lastStop === null || keys(s.phoneLink.lastStop, ['stage', 'at']) && one(s.phoneLink.lastStop.stage, P3_STOP_STAGES) && time(s.phoneLink.lastStop.at, false)) &&
      (s.phoneLink.lastTurnedAway === null || keys(s.phoneLink.lastTurnedAway, ['at', 'class', 'reason']) && time(s.phoneLink.lastTurnedAway.at, false) && one(s.phoneLink.lastTurnedAway.class, P3_TURNED_AWAY_CLASSES) && one(s.phoneLink.lastTurnedAway.reason, P3_TURNED_AWAY_REASONS)) &&
      keys(s.turnedAway, ['drops', 'refusals']) && object(s.turnedAway.drops) && object(s.turnedAway.refusals) &&
      Object.entries({...s.turnedAway.drops, ...s.turnedAway.refusals}).every(([k, n]) => (P3_TURNED_AWAY_REASONS as readonly string[]).includes(k) && count(n)) &&
      keys(s.keys, ['serverJoinKey', 'inviteClient']) && one(s.keys.serverJoinKey, ['used-at-setup', 'not-set']) && keys(s.keys.inviteClient, ['state', 'masked']) && one(s.keys.inviteClient.state, ['saved', 'not-saved', 'unavailable']) &&
      (s.keys.inviteClient.masked === null || typeof s.keys.inviteClient.masked === 'string' && /^••••[a-f0-9]{4}$/.test(s.keys.inviteClient.masked)) &&
      keys(s.identity, ['hostname', 'serverTag', 'phoneTag']) && s.identity.hostname === 'zeroos.home.arpa' &&
      (s.identity.serverTag === null || /^tag:zeroos-server-srv[a-z2-7]{16}$/.test(s.identity.serverTag)) && (s.identity.phoneTag === null || /^tag:zeroos-phone-srv[a-z2-7]{16}$/.test(s.identity.phoneTag)) &&
      keys(s.homeNetwork, ['reachable']) && s.homeNetwork.reachable === 'not-checked' && typeof s.invitesCanBeMade === 'boolean' &&
      keys(s.removalCleanup, ['enabled']) && typeof s.removalCleanup.enabled === 'boolean' &&
      (s.phoneAccess === null || keys(s.phoneAccess, ['setting', 'change', 'controls', 'lastChange']) && one(s.phoneAccess.setting, ['on', 'off']) &&
        one(s.phoneAccess.change, P3_PHONE_ACCESS_CHANGES) && one(s.phoneAccess.controls, ['available', 'unavailable']) &&
        (s.phoneAccess.lastChange === null || keys(s.phoneAccess.lastChange, ['action', 'result', 'at']) && one(s.phoneAccess.lastChange.action, P3_NETWORK_CONTROL_ACTIONS) &&
          one(s.phoneAccess.lastChange.result, ['done', 'not-working']) && time(s.phoneAccess.lastChange.at, false))) &&
      keys(s.settings, ['homeNetwork', 'expert']) && one(s.settings.homeNetwork, ['editable', 'locked']) && one(s.settings.expert, ['editable', 'locked']) &&
      Array.isArray(s.log) && s.log.length <= 20 && s.log.every((e: unknown) => keys(e, ['at', 'line']) && time((e as {at: unknown}).at, false) && typeof (e as {line: unknown}).line === 'string' && ((e as {line: string}).line === BROWSER_SAVE_UNCONFIRMED || LOG_LINE.test((e as {line: string}).line)));
  })();
  if (!ok) throw Error('P3 network status outside the closed schema.');
}
