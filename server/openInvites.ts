/** RB3 L4 (Helper2): open-invites list, a pure read over the identity store snapshot.
 *  The store keeps only secretHash/codeHash, so an invite's secret and code are shown once, at creation,
 *  and never again (this module never reads or returns either hash). */
import type {IdentityStore, RegisteredAccount} from './identity.js';
import {claimBound,invitationClaimMatches, type RemoteCredential, type RemoteInvitation, type RemoteIdentityStore} from './identityRemoteStore.js';
import {MANAGEMENT_POLICY} from '../shared/contracts/personalManagement.js';
import type {OpenInvite, OpenInviteList, PhoneOpenInvite, PhoneOpenInviteList} from '../shared/contracts/helper2Rb3.js';
import type {HandleOf} from './deviceHandle.js';

export const OPEN_WINDOW_MS = MANAGEMENT_POLICY.claimMs;      // 5 min to claim
export const REVIEW_WINDOW_MS = MANAGEMENT_POLICY.reviewMs;   // 15 min for the Mac admin to approve
/** The owner's Super-device invite (legacy policy) is created with a 15-min expiry (identity.ts superInvite). */
export const LEGACY_OPEN_WINDOW_MS = 15 * 60_000;
export const OPEN_INVITE_LIMIT = 32;

export class InviteCapacityError extends Error {
  readonly status = 409; readonly code = 'ZEROOS-INVITES-001';
  constructor() { super(`Open invite limit reached (${OPEN_INVITE_LIMIT}). Cancel one or wait for one to expire.`); }
}

const secondsLeft = (deadline: number, now: number) => Math.max(0, Math.ceil((deadline - now) / 1000));

function current(store: IdentityStore, i: RemoteInvitation, revision: number) {
  return i.epoch === store.epoch && i.generation === store.authRun.generation && i.accountRevision === revision;
}
/** Mirrors identity.ts remoteCredentialStatus === 'pending' (the read-only part; no clock owned here). */
function reviewable(store: IdentityStore, i: RemoteInvitation, c: RemoteCredential, revision: number, now: number) {
  if (c.state !== 'pending' || c.expiresAt <= now) return false;
  if (c.epoch !== store.epoch || c.generation !== store.authRun.generation) return false;
  if (i.state !== 'spent' || !current(store, i, revision)) return false;
  return claimBound(i)
    ? invitationClaimMatches(i,c.browserDigest)
    : i.expiresAt > now;
}

function rows(store: IdentityStore, envelope: RemoteIdentityStore, account: RegisteredAccount | null, revision: number, now: number, includeHostRecovery: boolean): OpenInvite[] {
  const out: OpenInvite[] = [];
  for (const i of envelope.invitations) {
    if (!includeHostRecovery && i.policy === 'host-recovery-v1') continue;
    const window = claimBound(i) ? OPEN_WINDOW_MS : LEGACY_OPEN_WINDOW_MS;
    const base = { id: i.id, kind: account ? 'person' as const : 'super' as const, targetId: account?.id ?? null, name: account?.displayName ?? null,
      createdAt: i.expiresAt - window, openBy: i.expiresAt };
    if (i.state === 'prepared' && i.expiresAt > now && current(store, i, revision)) {
      out.push({ ...base, phase: 'open', state: 'prepared', reviewBy: null, credentialId: null, expiresAt: i.expiresAt,
        expiresAtIso: new Date(i.expiresAt).toISOString(), secondsLeft: secondsLeft(i.expiresAt, now) });
      continue;
    }
    const c = envelope.credentials.find(x => x.invitationId === i.id && reviewable(store, i, x, revision, now));
    if (c) out.push({ ...base, phase: 'review', state: 'spent', reviewBy: c.expiresAt, credentialId: c.id, expiresAt: c.expiresAt,
      expiresAtIso: new Date(c.expiresAt).toISOString(), secondsLeft: secondsLeft(c.expiresAt, now) });
  }
  return out;
}

/** All open invites across the host, soonest first, uncapped. */
function allOpenInvites(store: IdentityStore, now: number, includeHostRecovery=true): OpenInvite[] {
  const all: OpenInvite[] = [];
  for (const a of store.accounts) if (a.template === 'User') all.push(...rows(store, (a as RegisteredAccount).remote, a as RegisteredAccount, a.revision, now, includeHostRecovery));
  all.sort((x, y) => x.expiresAt - y.expiresAt || (x.id < y.id ? -1 : 1));
  return all;
}
/** Review L-1: the view is filtered first, then capped at 32; count and truncated describe that view. */
function view(rowsInView: OpenInvite[], now: number): OpenInviteList {
  return { version: 1, serverNow: now, openWindowSeconds: OPEN_WINDOW_MS / 1000, reviewWindowSeconds: REVIEW_WINDOW_MS / 1000,
    limit: OPEN_INVITE_LIMIT, count: rowsInView.length, truncated: rowsInView.length > OPEN_INVITE_LIMIT, invites: rowsInView.slice(0, OPEN_INVITE_LIMIT) };
}

/** Every open invite across the host: registered people (5-min open, then 15-min review) and the owner's Super-device invite (Mac admin view). */
export function listOpenInvites(store: IdentityStore, now: number): OpenInviteList {
  return view(allOpenInvites(store, now), now);
}

/** Host-wide cap guard for invite creation: open plus in-review invites count toward 32. Plugged in by a Helper1 hunk. */
export function assertInviteCapacity(store: IdentityStore, now: number) {
  if (listOpenInvites(store, now).count >= OPEN_INVITE_LIMIT) throw new InviteCapacityError();
}

/** Super on a phone: registered people's invites only. The Super-device invite is Mac admin only.
 *  Filtered before the cap (review L-1), so owner rows sorted first never take places from people's invites. */
export function superInviteView(store: IdentityStore, now: number, h: HandleOf): PhoneOpenInviteList {
  const v = view(allOpenInvites(store, now, false).filter(i => i.kind === 'person'), now);
  // Review M-1: closed projection; the credential id becomes the same opaque handle the devices view uses.
  const invites = v.invites.map((i): PhoneOpenInvite => ({ id: i.id, kind: i.kind, targetId: i.targetId, name: i.name, phase: i.phase, state: i.state,
    createdAt: i.createdAt, openBy: i.openBy, reviewBy: i.reviewBy, expiresAt: i.expiresAt, expiresAtIso: i.expiresAtIso, secondsLeft: i.secondsLeft,
    handle: i.credentialId && i.targetId ? h(i.targetId, i.credentialId) : null }));
  return { ...v, invites };
}
