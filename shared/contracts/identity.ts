import type {ContentPrincipal} from './registeredPrincipals.js';
// Identity P1 wire contract shared by the Supervisor routes and the Users & Access
// adapter. Closed endpoint list; the identity credential is an HttpOnly cookie that
// only a later pairing/passkey owner (P2/P4) may set. See
// docs/architecture-gates/2026-10-19-identity-p1-owner-core.md.

export const IDENTITY_COOKIE_NAME = 'zeroos_identity';

export const IDENTITY_ENDPOINTS = {
  context: '/identity/context',
  directory: '/identity/directory',
  sessions: '/identity/sessions',
  activity: '/identity/activity',
  review: '/identity/review',
  commit: '/identity/commit',
} as const;

export const IDENTITY_UNAVAILABLE = {
  disabled: 'Accounts are not enabled in this build. The Supervisor serves one local Admin session; it is not an account.',
  uninitialized: 'No identity store exists on this computer. Nothing was created.',
  unreadable: 'The identity store cannot be read safely. Recovery is required; nothing was reset.',
  closed: 'zeroOS is closing sign-in. Nothing was changed.',
  noSession: 'No identity session. The local launcher session is not an identity.',
  delegation: 'Delegation is not implemented. No one can act on another person\'s account.',
} as const;

export type IdentityContextView = {
  principal: 'local-admin' | ContentPrincipal;
  account: ContentPrincipal;
  subcontexts: { content: boolean; admin: boolean };
  context: 'admin' | 'personal';
  displayName: string;
  audience: 'host-local' | 'private-personal';
  sessionId: string;
  /** Always false: operation-specific confirmation is never a session-wide grant. */
  trustedLocalConfirmation: boolean;
  recoveryRequired: boolean;
  writer: 'ok' | 'latched';
};
