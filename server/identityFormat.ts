/**
 * Connection08 (C08-D-COMPAT): the Identity store format marker and the single write-version rule.
 * SOURCE-ONLY, INACTIVE: no release carries this as an activation.
 *
 * - Readers: an unversioned file is never accepted; 2/3/4 keep their existing meaning (C08-Q4);
 *   IDENTITY_FORMAT_VERSION is the first version an older build cannot read; anything newer is
 *   refused with a distinct machine reason and nothing is written.
 * - Writers (every path, r4 rule): schemaVersion = max(read, shapeRequired, eventRequired).
 *   shapeRequired is 2, 3 with `remote`, 4 with `management`. eventRequired is
 *   IDENTITY_FORMAT_VERSION only when this write commits a NEW credential whose userHandle differs
 *   from its envelope handle (C08-Q4b); pending credentials count. Invitations never move the
 *   version (C08-Q5). New stores start at the older version (C08-Q7). The version never downgrades.
 *
 * PROVISIONAL (Owner questions C08-Q1 and C08-Q3 are open): one top-level schemaVersion and one
 * number for the new reader. Changing either touches only this module and its call sites.
 */
import {isPasskeyCredential,isDeviceCredential,isDeviceInvitation,type RemoteIdentityStore} from './identityRemoteStore.js';

/** Version 12 permits a remote-enabled host to reserve its first invitation before provisioning a person. */
// v13 is required only once confirmed cleanup is recorded for a prepared phone key.
export const IDENTITY_FORMAT_VERSION = 13 as const;
export type IdentitySchemaVersion = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | typeof IDENTITY_FORMAT_VERSION;
/** Machine reason only. User-facing wording belongs to open Owner question C08-Q8. */
export const IDENTITY_FORMAT_NEWER = 'identity-format-newer';

export class IdentityFormatNewer extends Error {
  constructor(readonly observed: number) { super(IDENTITY_FORMAT_NEWER); }
}

/** Refuses a safe-integer schemaVersion above this build's reader before any other check. */
export function assertIdentityFormatSupported(value: unknown) {
  const version = (value as {schemaVersion?: unknown} | null)?.schemaVersion;
  if (typeof version === 'number' && Number.isSafeInteger(version) && version > IDENTITY_FORMAT_VERSION) throw new IdentityFormatNewer(version);
}

type Shape = {schemaVersion: number; remote?: RemoteIdentityStore; management?: unknown; mobileApprovals?:unknown; mobileInvitations?:unknown; roles?:ReadonlyArray<{storageLimitMb?:number|null}>; personalStorageVersion?:number; selfDeletions?:unknown; promptFilters?:unknown; deviceKeyMints?:unknown; rememberedHost?:unknown; badResponses?:unknown; accounts: ReadonlyArray<object>};

export function shapeRequiredVersion(store: Shape): 2 | 3 | 4 {
  return store.management !== undefined ? 4 : store.remote !== undefined ? 3 : 2;
}

const envelopes = (store: Shape) => [store.remote, ...store.accounts.map(a => (a as {remote?: RemoteIdentityStore}).remote)].filter((e): e is RemoteIdentityStore => e !== undefined);

/** True when `next` holds a credential absent from `prior` whose handle differs from its envelope handle. */
export function commitsPerCredentialHandle(prior: Shape | null, next: Shape): boolean {
  const before = new Set(prior ? envelopes(prior).flatMap(e => e.credentials.map(c => c.id)) : []);
  return envelopes(next).some(e => e.credentials.some(c => isPasskeyCredential(c) && !before.has(c.id) && c.userHandle !== e.userHandle));
}

/** The one write-version rule. `prior` is the store as read (null for a fresh store). */
export function selectIdentityWriteVersion(prior: Shape | null, next: Shape): IdentitySchemaVersion {
  const read = prior?.schemaVersion ?? 2;
  // Neither a later account purge nor a return to first-invitation state may
  // make this store appear safe to an older reader.
  const confirmed = (rows:unknown) => Array.isArray(rows) &&
    rows.some(row => row?.stage === 'prepared' && row.cleanup === 'revoked');
  if (read === 13 || confirmed(next.mobileInvitations) || confirmed(next.deviceKeyMints)) return 13;
  if (next.management === undefined && next.mobileInvitations !== undefined) return 12;
  const mobile = next.mobileApprovals!==undefined||next.mobileInvitations!==undefined||envelopes(next).some(e=>e.version===5);
  const device = envelopes(next).some(e=>e.version===4||e.credentials.some(isDeviceCredential)||e.invitations.some(isDeviceInvitation));
  const quota = next.personalStorageVersion===1||next.roles?.some(role=>Object.hasOwn(role,'storageLimitMb'))===true;
  // Build 205 host pairing and Add iPhone records require the build 205 format.
  const event = next.deviceKeyMints !== undefined || next.rememberedHost !== undefined ? 11 : next.promptFilters !== undefined || next.badResponses !== undefined ? 10 : next.selfDeletions !== undefined ? 9 : quota ? 8 : mobile ? 7 : device ? 6 : commitsPerCredentialHandle(prior, next) ? 5 : 0;
  return Math.max(read, shapeRequiredVersion(next), event) as IdentitySchemaVersion;
}
