// Users & Access client boundary. The production adapter speaks only the six closed
// Identity endpoints (shared/contracts/identity.ts) with the browser's HttpOnly
// credentials; it never holds a token, never guesses another endpoint and never turns
// the local launcher session into an identity. When the Supervisor composes Identity
// disabled (current builds) every area shows the same unavailable text as before. The
// current local transport/PE status keeps using sessionStatusApi/permissionsApi in
// users.tsx; the views do not change.
import { IDENTITY_ENDPOINTS, type IdentityContextView } from "../../../shared/contracts/identity";
import type {
  AccessActivity,
  AccessOperation,
  AccessPerson,
  AccessSession,
  Delegation,
  ExactEffect,
  HoldNotice,
  OperationOutcome,
  Unavailable,
} from "./usersAccess";

export type { HoldNotice, IdentityContextView };

export type DirectoryResult = Unavailable | { status: "ready"; people: AccessPerson[]; holdNotice: HoldNotice | null };
export type SessionsResult = Unavailable | { status: "ready"; sessions: AccessSession[] };
export type ReviewResult = Unavailable | { status: "ready"; effect: ExactEffect };
export type ActivityListResult = Unavailable | { status: "ready"; events: AccessActivity[] };
export type DelegationsResult = Unavailable | { status: "ready"; delegations: Delegation[] };
export type ContextResult = Unavailable | { status: "ready"; context: IdentityContextView };

export interface UsersAccessAdapter {
  readonly kind: "production" | "synthetic-preview";
  /** Server-owned account and independent subcontext validity. A host displays Studio Admin; remote is inert. */
  loadContext(signal?: AbortSignal): Promise<ContextResult>;
  loadDirectory(signal?: AbortSignal): Promise<DirectoryResult>;
  loadSessions(scope: { own: true } | { personId: string }, signal?: AbortSignal): Promise<SessionsResult>;
  /** Metadata-only access history (who changed access, what, and whether it completed). */
  loadActivity(signal?: AbortSignal): Promise<ActivityListResult>;
  loadDelegations(signal?: AbortSignal): Promise<DelegationsResult>;
  /** Asks the server for the exact effect of an operation; never commits. */
  review(operation: AccessOperation): Promise<ReviewResult>;
  /** Commits a reviewed operation. Only a server read-back may return `confirmed`. */
  commit(operation: AccessOperation, operationId: string): Promise<OperationOutcome>;
}

export const UNAVAILABLE = {
  context: "Not signed in to an account. The local launcher session is not an account.",
  directory: "The account directory is not available in this view.",
  sessions: "Account sessions are not implemented. The local launcher session is not an account session and is not listed here.",
  operation: "Account administration is not implemented in this build. Nothing was sent and nothing changed.",
  activity: "Access activity is not recorded in this build. There is no account history to show.",
  delegation: "Delegation is not implemented. No one can act on another person's account.",
} as const;

const API = "http://127.0.0.1:8787";

type Area = Exclude<keyof typeof UNAVAILABLE, "delegation">;
type Envelope = { ok?: boolean; data?: unknown; error?: { message?: string } };

const unavailable = (reason: string): Unavailable => ({ status: "unavailable", reason });

/** Builds the Identity adapter over one API origin; tests pass a disposable server. */
export function createHttpUsersAccessAdapter(base: string, request: typeof fetch = (...args) => fetch(...args)): UsersAccessAdapter {
  async function call<T>(area: Area, path: string, init: RequestInit = {}): Promise<T | Unavailable> {
    const response = await request(`${base}${path}`, { cache: "no-store", credentials: "include", ...init });
    const body = await response.json() as Envelope;
    if (!response.ok || !body.ok) return unavailable(body.error?.message ?? `Local API returned ${response.status}`);
    const data = body.data as { status?: string; state?: string } | undefined;
    // Identity composed disabled: keep the established per-area wording.
    if (data?.status === "unavailable" && data.state === "disabled") return unavailable(UNAVAILABLE[area]);
    return data as T;
  }
  const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return Object.freeze({
    kind: "production" as const,
    loadContext: (signal?: AbortSignal) => call<ContextResult>("context", IDENTITY_ENDPOINTS.context, { signal }),
    loadDirectory: (signal?: AbortSignal) => call<DirectoryResult>("directory", IDENTITY_ENDPOINTS.directory, { signal }),
    loadSessions: (scope: { own: true } | { personId: string }, signal?: AbortSignal) => call<SessionsResult>("sessions",
      `${IDENTITY_ENDPOINTS.sessions}?${"own" in scope ? "scope=own" : `personId=${encodeURIComponent(scope.personId)}`}`, { signal }),
    loadActivity: (signal?: AbortSignal) => call<ActivityListResult>("activity", IDENTITY_ENDPOINTS.activity, { signal }),
    loadDelegations: async () => unavailable(UNAVAILABLE.delegation),
    review: (operation: AccessOperation) => call<ReviewResult>("operation", IDENTITY_ENDPOINTS.review, post({ operation })),
    commit: (operation: AccessOperation, operationId: string) => call<OperationOutcome>("operation", IDENTITY_ENDPOINTS.commit, post({ operation, operationId })),
  });
}

export const productionUsersAccessAdapter: UsersAccessAdapter = createHttpUsersAccessAdapter(API);

// Narrow Personal management uses the same browser-proof transport, never the local Admin adapter.
export {createPersonalUsersAccessApi} from './personalUsersAccessApi';
export type {PersonalUsersAccessApi} from '../../../shared/contracts/personalManagement';
