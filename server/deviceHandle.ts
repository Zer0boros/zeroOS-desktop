/** RB3 L4 (Helper2), review M-1: opaque device handles for phone views.
 *  A phone never sees a passkey credential id. Each device it is shown carries a handle that is an HMAC-SHA256,
 *  under a random key that lives only in this process, of (viewing session id, account, credential id).
 *  So a handle cannot be derived from the credential id, differs per viewing session, and stops resolving after a
 *  restart. resolve() maps a handle back to its device for the same session, for revoke-device (Helper1 0009). */
import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import type {IdentityStore, RegisteredAccount} from './identity.js';

export type DeviceRef = {account: string; credentialId: string};
/** Who is asking, as re-checked at resolve time: the caller's account and whether they are a Super right now. */
export type HandleScope = {caller: string; superLive: boolean};
export const DEVICE_HANDLE = /^dh_[A-Za-z0-9_-]{32}$/;
/** A call 3 (delta 4): the only person lifecycles whose devices resolve (allow-list; identity.ts Lifecycle names). */
const RESOLVABLE_LIFECYCLES: ReadonlySet<unknown> = new Set(['active']);

export function createDeviceHandles(key: Buffer = randomBytes(32)) {
  if (key.length < 32) throw new Error('device handle key too short');
  const handle = (sessionId: string, account: string, credentialId: string) =>
    'dh_' + createHmac('sha256', key).update(JSON.stringify(['zeroos-rb3-device-handle-v1', sessionId, account, credentialId])).digest('base64url').slice(0, 32);
  return {
    handle,
    /** The handle function bound to one viewing session. */
    forSession: (sessionId: string) => (account: string, credentialId: string) => handle(sessionId, account, credentialId),
    /** Back to the device for the same session, or null. Looks only at credentials in the current store, and only at
     *  devices the caller may act on (review N-2): a live Super, registered people (User accounts); anyone else, their
     *  own account if it is a User. The owner's devices never resolve from a phone. A missing or malformed scope
     *  resolves nothing (fail closed). Callers re-check the caller's role live: use resolvePhoneDeviceHandle in
     *  routes/helper2Rb3.ts rather than passing a remembered role.
     *  Review D2-5: the credential state is checked too. Only an active or pending passkey resolves; a revoked one,
     *  one whose person was deleted (no longer in the store), or any device of a blocked person (lifecycle 'blocked'
     *  or a blocked remote envelope, as in rb3PersonAccess) resolves to null.
     *  A call 3 (22:57, delta 4): fail closed on the person too. Allow-list: only lifecycle 'active' (shown as
     *  "approved" in the people list) resolves; 'pending-confirmation', 'rejected', 'retired', 'blocked', a missing
     *  lifecycle and any other or unknown value resolve to null. */
    resolve(store: IdentityStore, sessionId: string, value: unknown, scope: HandleScope): DeviceRef | null {
      if (typeof value !== 'string' || !DEVICE_HANDLE.test(value)) return null;
      if (!scope || typeof scope !== 'object' || typeof scope.caller !== 'string' || !scope.caller || typeof scope.superLive !== 'boolean') return null;
      const want = Buffer.from(value);
      const scan: [string, {id: string; state?: unknown}[] | undefined][] = [];
      for (const a of store.accounts) {
        if (a.template !== 'User') continue;
        const remote = (a as RegisteredAccount).remote as {blocked?: unknown; credentials?: {id: string; state?: unknown}[]} | undefined;
        if (!RESOLVABLE_LIFECYCLES.has((a as {lifecycle?: unknown}).lifecycle) || remote?.blocked === true) continue;
        if (scope.superLive || a.id === scope.caller) scan.push([a.id, remote?.credentials]);
      }
      let hit: DeviceRef | null = null;
      for (const [account, creds] of scan) for (const c of creds ?? []) {
        if (c.state !== 'active' && c.state !== 'pending') continue;
        const got = Buffer.from(handle(sessionId, account, c.id));
        if (got.length === want.length && timingSafeEqual(got, want)) hit ??= {account, credentialId: c.id};
      }
      return hit;
    },
  };
}
export type DeviceHandles = ReturnType<typeof createDeviceHandles>;
export type HandleOf = (account: string, credentialId: string) => string;
/** Process key: random per start, never persisted, logged or returned. */
export const deviceHandles = createDeviceHandles();
