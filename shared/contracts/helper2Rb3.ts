/** RB3 L4 (Helper2) server data shapes for the web UI. See incoming/api-contract.md, Helper2 section. */
export const USERS_ACCESS_INVITES_ENDPOINT = '/identity/users-access/invites';
export const USERS_ACCESS_DEVICES_ENDPOINT = '/identity/users-access/devices';
export const USERS_ACCESS_ACTIVITY_ENDPOINT = '/identity/users-access/activity';
export const ORDINARY_SETTINGS_ENDPOINT = '/identity/users-access/settings';

export type OpenInvite = {
  id: string; kind: 'person' | 'super'; targetId: string | null; name: string | null;
  phase: 'open' | 'review'; state: 'prepared' | 'spent';
  createdAt: number; openBy: number; reviewBy: number | null;
  /** The deadline that matters now: openBy in 'open', reviewBy in 'review'. Epoch ms. */
  expiresAt: number; expiresAtIso: string; secondsLeft: number;
  credentialId: string | null;
};
export type OpenInviteList = { version: 1; serverNow: number; openWindowSeconds: number; reviewWindowSeconds: number;
  limit: number; count: number; truncated: boolean; invites: OpenInvite[] };
/** Review M-1: a phone (Super) sees an opaque per-session device handle instead of the passkey credential id. */
export type PhoneOpenInvite = Omit<OpenInvite, 'credentialId'> & { handle: string | null };
export type PhoneOpenInviteList = Omit<OpenInviteList, 'invites'> & { invites: PhoneOpenInvite[] };

export type DeviceKind = 'phone' | 'tablet' | 'laptop' | 'desktop' | 'unknown';
export type DeviceSummary = { name: string; kind: DeviceKind; client: string };
/** No network address on any device view, Mac included (A, 22:17). */
export type PersonDevice = DeviceSummary & { id: string; online: boolean; lastSeenAt: number | null; signedInAt: number | null };
export type PersonDevices = { id: string; lastSeenAt: number | null; devices: PersonDevice[] };
export type DevicesView = { version: 1; serverNow: number; onlineWindowSeconds: number;
  people: PersonDevices[]; pending: { targetId: string; credentialId: string; device: DeviceSummary }[] };
/** Review M-1: phone views. `handle` is opaque, per viewing session, not derivable from the credential id; it is what
 *  revoke-device takes. No credential id and no signedInAt on a phone. */
/** No network address on any phone view (A decision 4, 22:06; and none on the Mac either, A 22:17). */
export type PhoneDevice = DeviceSummary & { handle: string; online: boolean; lastSeenAt: number | null };
export type SuperDevicesView = { version: 1; serverNow: number; onlineWindowSeconds: number;
  people: { id: string; lastSeenAt: number | null; devices: PhoneDevice[] }[]; pending: { targetId: string; handle: string; device: DeviceSummary }[] };
export type OwnDevicesView = { version: 1; serverNow: number; onlineWindowSeconds: number; lastSeenAt: number | null; devices: PhoneDevice[] };

export type ActivityKind = 'signed-in' | 'signed-out' | 'approved' | 'declined' | 'blocked' | 'unblocked' | 'invite-created' | 'invite-cancelled'
  | 'sessions-ended' | 'sign-in-refused' | 'super-on' | 'super-off' | 'power-on' | 'power-off' | 'feature-on' | 'feature-off' | 'other'; // no 'device-disconnected': disconnect-device is not in RB3 (A decision 5, 20:55)
export type ActivityEntry = { id: string; at: number; kind: ActivityKind; title: string; detail: string; result: 'confirmed' | 'failed' | 'unknown' | 'refused' };
export type ActivityPage = { version: 1; entries: ActivityEntry[]; nextCursor: string | null };

/** RB3 r5 A6: launchOnStartup is a Start setting of this Mac, not a Super-editable ordinary setting. */
export type OrdinarySettings = { displayName: string; workspaceName: string; autosave: boolean };
export type OrdinarySettingsView = { version: 1; revision: number; settings: OrdinarySettings; editableBy: ('mac-admin' | 'super')[];
  macAdminOnly: readonly string[] };
/** Additive read-only monitor v1. Values are sampled, not continuous maxima.
 * GiB = 2^30 bytes. CPU/GPU % = active residency, not frequency-scaled utilization.
 * Power is the sensor's reported system watts, not a wall-outlet or energy meter. */
export type PerformanceMetricId = 'cpuActivityPct' | 'gpuActivityPct' | 'cpuTemperatureC' | 'gpuTemperatureC'
  | 'ramTotalGiB' | 'ramUsedGiB' | 'ramUsedPct' | 'systemPowerWatts';
export type PerformanceTelemetry = {
  version: 1; source: 'macmon'; nominalIntervalMs: 5000; staleAfterMs: 15000;
  window: { maxSamples: 120; maxAgeMs: 600000; scope: 'process' };
  metrics: Partial<Record<PerformanceMetricId, {value: number; unit: '%' | '°C' | 'GiB' | 'W';
    observedAt: number; stale: boolean; minimum: number; peak: number; from: number; samples: number}>>;
};
export type RuntimeWorkloads = { at: number; activeMode: 'chat' | 'reasoning' | 'coding' | 'vision' | 'image' | null;
  models: {capability: 'chat' | 'vision' | 'image'; loaded: boolean; model: string | null}[] };

export type SuperTelemetry = { version: 1; at: number;
  /** Optional for compatibility with earlier v1 producers. */ workloads?: RuntimeWorkloads;
  status: { lifecycle: string; acceptingAIRequests: boolean; recovery: string; health: 'ok' | 'degraded' | 'stopped' };
  model: { state: string; loaded: boolean; /** Last path segment only (review L-6). */ model: string | null; contextWindowTokens: number | null; lastGenerationTps: number | null; lastInferencePeakGb: number | null } | null;
  system: { performance?: PerformanceTelemetry; ram: { totalGb: number; usedGb: number; headroomPct: number; pressureLevel: string } | null;
    storage: { devices: number; health: ('verified' | 'reported' | 'unavailable')[]; peakTemperatureC: number | null } | null };
  logs: { id: string; at: string; source: string; level: 'INFO' | 'WARN' | 'ERROR'; message: string }[];
  /** Review M-2: true when the logs were withheld because the Knowledge source list could not be read (fail closed). */
  logsWithheld: boolean;
  activity: ActivityEntry[] };

/** Personal (phone/remote) targets. Reachable only once Helper1 applies helper1-hunks/privateRequestGuard.diff and privateListener.diff. */
export const PERSONAL_RB3_TARGETS = Object.freeze({
  invites: '/users/invites', devices: '/users/devices', activity: '/users/activity', telemetry: '/status/telemetry', settings: '/settings/ordinary',
} as const);
export type Rb3Error = { ok: false; code: string; error: { message: string } };
