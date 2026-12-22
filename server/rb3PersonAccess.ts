/** RB3 L4 (Helper2): the per-person access gate for the new phone routes (Helper1 review, relayed by A 21:04).
 *  Read live from the identity snapshot on every request; no locked file is touched.
 *  - approved: lifecycle 'active' with no hold (same rule as identity.ts accountEffective);
 *  - not blocked: lifecycle is not 'blocked' and the person's remote envelope is not blocked; the session's own
 *    phone credential (when the session carries one) is still 'active';
 *  - feature switches: Helper1's `features` row field (api-contract L3) when present, else the contract defaults;
 *  - Super: the management-proof stub (rb3SuperGate) and, when Helper1's `super` row field is present, `super === true`. */
import type {IdentityStore, IdentityTicket} from './identity.js';

export type FeatureKey = 'chat' | 'projects' | 'library' | 'memory' | 'imagine' | 'biovault';
const FEATURE_KEYS: readonly FeatureKey[] = ['chat', 'projects', 'library', 'memory', 'imagine', 'biovault'];
/** api-contract L3 (Helper1): default {chat:true, projects:true, library:false, memory:false, imagine:false, biovault:false}. */
export const DEFAULT_FEATURES: Readonly<Record<FeatureKey, boolean>> = Object.freeze({chat: true, projects: true, library: false, memory: false, imagine: false, biovault: false});
export type PersonAccess = {approved: boolean; blocked: boolean; features: Record<FeatureKey, boolean>; superFlag: boolean | null};
export type RoutePolicy = {super: boolean; feature: FeatureKey | null};
export type GateRefusal = 'unknown' | 'not-approved' | 'blocked' | 'feature-off' | 'not-super';

type Envelope = {blocked?: unknown; credentials?: {id?: unknown; state?: unknown}[]};
type Row = {id: string; lifecycle?: unknown; hold?: unknown; remote?: Envelope; features?: unknown; super?: unknown};

function featuresOf(raw: unknown): Record<FeatureKey, boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {...DEFAULT_FEATURES};
  const out = {...DEFAULT_FEATURES};
  for (const k of FEATURE_KEYS) { const v = (raw as Record<string, unknown>)[k]; if (typeof v === 'boolean') out[k] = v; }
  return out;
}

export function personAccess(store: IdentityStore, ticket: IdentityTicket): PersonAccess | null {
  const account = ticket.session.account;
  const row = (store.accounts as unknown as Row[]).find(a => a.id === account);
  if (!row) return null;
  const envelope: Envelope | undefined = row.remote; // ruling 16: only registered people have an envelope
  const credentialId = (ticket.session as {remoteCredential?: {id?: unknown}}).remoteCredential?.id;
  const credentialOk = credentialId === undefined || !!envelope?.credentials?.some(c => c.id === credentialId && c.state === 'active');
  return {
    approved: row.lifecycle === 'active' && row.hold === null && credentialOk,
    blocked: row.lifecycle === 'blocked' || envelope?.blocked === true,
    features: featuresOf(row.features),
    superFlag: typeof row.super === 'boolean' ? row.super : null,
  };
}

/** Order: unknown → blocked → not approved → feature → Super. Returns null when allowed. */
export function gateRefusal(access: PersonAccess | null, policy: RoutePolicy, isSuperByProof: boolean): GateRefusal | null {
  if (!access) return 'unknown';
  if (access.blocked) return 'blocked';
  if (!access.approved) return 'not-approved';
  if (policy.feature && access.features[policy.feature] !== true) return 'feature-off';
  if (policy.super && !(isSuperByProof && access.superFlag !== false)) return 'not-super';
  return null;
}
