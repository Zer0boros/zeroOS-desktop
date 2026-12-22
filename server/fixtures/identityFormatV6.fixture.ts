// TEST ONLY. Frozen v6 format gate from 5adedf4; import path adjusted. Original SHA256 0d246700e274a7f6f382acd86c75a8db5c293d10055a24c1cfc4b1ac90286f80.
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
import {isPasskeyCredential,isDeviceCredential,isDeviceInvitation,type RemoteIdentityStore} from '../identityRemoteStore.js';

export const IDENTITY_FORMAT_VERSION = 6 as const;
export type IdentitySchemaVersion = 2 | 3 | 4 | 5 | typeof IDENTITY_FORMAT_VERSION;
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

type Shape = {schemaVersion: number; remote?: RemoteIdentityStore; management?: unknown; accounts: ReadonlyArray<object>};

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
  const device = envelopes(next).some(e=>e.version===4||e.credentials.some(isDeviceCredential)||e.invitations.some(isDeviceInvitation));
  const event = device ? IDENTITY_FORMAT_VERSION : commitsPerCredentialHandle(prior, next) ? 5 : 0;
  return Math.max(read, shapeRequiredVersion(next), event) as IdentitySchemaVersion;
}
