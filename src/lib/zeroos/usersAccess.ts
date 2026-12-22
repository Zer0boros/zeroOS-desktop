// Users & Access presentation model. Pure mappings only: no storage, no network and no
// authority. A future Identity owner supplies data through usersAccessApi's adapter;
// these rules decide only what the UI may offer and how results are described.
// Semantics follow the A0 Run4 R1–R7 contracts (lifecycle vs hold, pending is never
// active, failed/unknown never shown as success).

export type AccountLifecycle = "invited" | "pending-confirmation" | "active" | "blocked" | "rejected" | "retired";
/** Ruling 1: people are User or Super; Mac admin is the Mac, not an account template. */
export type AccountTemplate = "User" | "Super";
export type AccountHold = { kind: "restore" | "recovery"; reason: string };
export type FeatureId = "chat" | "library" | "memory" | "research" | "health" | "images";
/** granted = recorded by the server; pending = awaiting activation; unqualified = cannot be granted yet. */
export type GrantState = "granted" | "pending" | "off" | "unqualified";

export type AccessPerson = {
  id: string;
  displayName: string;
  template: AccountTemplate;
  lifecycle: AccountLifecycle;
  hold: AccountHold | null;
  /** Server-recorded reason for blocked/rejected/retired, metadata only. */
  reason?: string;
  passkeys: number;
  grants: Record<FeatureId, GrantState>;
  revision: number;
  /** Server-issued comparison code for an enrolled person; never a poll secret. */
  enrollment?: { readBackCode: string };
};

/** Edits belong to one person at one server revision; a new key discards the draft. */
export function permissionDraftKey(person: Pick<AccessPerson, "id" | "revision">) {
  return `${person.id}:${person.revision}`;
}

export type SessionState = "active" | "expired" | "revoked" | "sign-out-unconfirmed";
export type AccessSession = {
  id: string;
  description: string;
  audience: "private-personal" | "host-local";
  state: SessionState;
  lastActivity: string;
  /** A home-screen app copied from a browser can share the same server session. */
  sharedWithHomeScreenCopy?: boolean;
};

/**
 * Capabilities with no server backend in this build. Each listed one renders as
 * visibly unavailable; none has a local stand-in, sample person or client-side toggle.
 */
export type UnavailableFeatureId = "grants" | "power-helper" | "delegation";
export const UNAVAILABLE_FEATURES: readonly { id: UnavailableFeatureId; label: string; reason: string }[] = [
  { id: "grants", label: "Per-person feature grants", reason: "The server stores no per-person grants, so feature switches cannot be applied." },
  { id: "power-helper", label: "Power and helper for other people", reason: "Power and the native helper stay with the Mac admin on this Mac." },
  { id: "delegation", label: "Delegations", reason: "Delegation is not implemented. No one can act on another person's account." },
];
export function featureBackendAvailable(id: UnavailableFeatureId): boolean {
  return !UNAVAILABLE_FEATURES.some((feature) => feature.id === id);
}
export function unavailableReason(id: UnavailableFeatureId): string | null {
  return UNAVAILABLE_FEATURES.find((feature) => feature.id === id)?.reason ?? null;
}

export const FEATURES: { id: FeatureId; label: string; scope: string }[] = [
  { id: "chat", label: "Chat", scope: "Own conversations and selected sources" },
  { id: "library", label: "Library", scope: "Own uploads, previews and downloads" },
  { id: "memory", label: "Memory", scope: "Own notes, retrieval and derived results" },
  { id: "research", label: "Research", scope: "Own research requests and results" },
  { id: "health", label: "BioVault", scope: "Private-only · includes health-derived context" },
  { id: "images", label: "Images", scope: "Unavailable until isolation is qualified" },
];

export const TERMINAL: ReadonlySet<AccountLifecycle> = new Set(["rejected", "retired"]);

export function isTerminal(person: Pick<AccessPerson, "lifecycle">) {
  return TERMINAL.has(person.lifecycle);
}

/** Only an active account with no hold can use anything. A hold never changes lifecycle. */
export function isEffective(person: Pick<AccessPerson, "lifecycle" | "hold">) {
  return person.lifecycle === "active" && person.hold === null;
}

/** Pending or unqualified grants never count, and nothing counts for a non-effective account. */
export function effectiveFeatures(person: AccessPerson): FeatureId[] {
  if (!isEffective(person)) return [];
  return FEATURES.filter((feature) => person.grants[feature.id] === "granted").map((feature) => feature.id);
}

export type StatusTone = "ready" | "warn" | "fail" | "recovery" | "default";

export function lifecycleLabel(lifecycle: AccountLifecycle) {
  return {
    invited: "Invited",
    "pending-confirmation": "Needs confirmation",
    active: "Active",
    blocked: "Blocked",
    rejected: "Rejected",
    retired: "Retired",
  }[lifecycle];
}

export function lifecycleTone(lifecycle: AccountLifecycle): StatusTone {
  if (lifecycle === "active") return "ready";
  if (lifecycle === "blocked") return "fail";
  if (lifecycle === "invited" || lifecycle === "pending-confirmation") return "warn";
  return "default";
}

export function holdLabel(hold: AccountHold) {
  return hold.kind === "restore" ? "Restore hold" : "Recovery hold";
}

export type OperationKind =
  | "invite"
  | "cancel-invite"
  | "approve"
  | "reject"
  | "block"
  | "unblock"
  | "retire"
  | "review-hold"
  | "change-grants"
  | "revoke-session"
  | "sign-out"
  | "sign-out-everywhere"
  | "review-delegation"
  | "revoke-delegation";

export type AccessOperation = {
  kind: OperationKind;
  targetId?: string;
  /** The revision the operator was looking at; a different server revision is stale. */
  expectedRevision?: number;
  sessionId?: string;
  delegationId?: string;
  grants?: Partial<Record<FeatureId, GrantState>>;
  invitee?: { displayName: string; template: AccountTemplate };
};

export const OPERATION_LABEL: Record<OperationKind, string> = {
  invite: "Invite someone",
  "cancel-invite": "Cancel invitation",
  approve: "Review approval",
  reject: "Reject",
  block: "Block access",
  unblock: "Unblock",
  retire: "Retire account",
  "review-hold": "Review hold",
  "change-grants": "Review permission changes",
  "revoke-session": "Revoke",
  "sign-out": "Sign out",
  "sign-out-everywhere": "Sign out everywhere",
  "review-delegation": "Review emergency-block delegation",
  "revoke-delegation": "Revoke delegation",
};

/**
 * Account operations a Local Admin could request for this person, before any adapter
 * check. Terminal accounts have none (no reconfirm-to-active). A hold is reviewed
 * separately and never unblocks; blocked+hold needs both decisions. The server rechecks
 * every operation; this list only decides what the UI offers.
 */
export function personOperations(person: AccessPerson): OperationKind[] {
  if (isTerminal(person)) return [];
  const ops: OperationKind[] = [];
  if (person.hold) ops.push("review-hold");
  switch (person.lifecycle) {
    case "invited":
      ops.push("cancel-invite");
      break;
    case "pending-confirmation":
      // Approval compares a server read-back code; without one there is nothing to confirm.
      if (!person.hold && person.enrollment) ops.push("approve");
      ops.push("reject");
      break;
    case "active":
      ops.push("block", "retire");
      break;
    case "blocked":
      ops.push("unblock", "retire");
      break;
  }
  return ops;
}

export type RosterFilter = "all" | "attention" | "active" | "blocked" | "terminal";

export const ROSTER_FILTERS: { id: RosterFilter; label: string }[] = [
  { id: "all", label: "Everyone" },
  { id: "attention", label: "Needs attention" },
  { id: "active", label: "Active" },
  { id: "blocked", label: "Blocked" },
  { id: "terminal", label: "Retired / rejected" },
];

export function filterRoster(people: AccessPerson[], query: string, filter: RosterFilter) {
  const needle = query.trim().toLocaleLowerCase();
  return people.filter((person) => {
    if (needle && !person.displayName.toLocaleLowerCase().includes(needle)) return false;
    switch (filter) {
      case "attention": return person.lifecycle === "invited" || person.lifecycle === "pending-confirmation" || person.hold !== null;
      case "active": return isEffective(person);
      case "blocked": return person.lifecycle === "blocked";
      case "terminal": return isTerminal(person);
      default: return true;
    }
  });
}

export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).map((part) => part[0]).slice(0, 2).join("").toUpperCase();
}

/** Server-produced exact effect, shown before any confirmation. */
export type ExactEffect = {
  operationId: string;
  title: string;
  target: string;
  context: string;
  revision: number;
  will: string[];
  willNot: string[];
  expiresInSeconds: number;
};

export type Unavailable = { status: "unavailable"; reason: string };

/** Commit outcomes. Only `confirmed` with a server read-back may be presented as done. */
export type OperationOutcome =
  | Unavailable
  | { status: "refused"; reason: string }
  | { status: "failed"; reason: string }
  | { status: "unknown"; reason: string }
  | { status: "confirmed"; readBack: string };

export function outcomePresentation(outcome: OperationOutcome): { tone: StatusTone; title: string; detail: string; done: boolean } {
  switch (outcome.status) {
    case "confirmed":
      return { tone: "ready", title: "Confirmed by zeroOS", detail: outcome.readBack, done: true };
    case "refused":
      return { tone: "fail", title: "Refused — nothing changed", detail: outcome.reason, done: false };
    case "failed":
      return { tone: "fail", title: "Not completed", detail: outcome.reason, done: false };
    case "unknown":
      return { tone: "warn", title: "Result not confirmed", detail: `${outcome.reason} Check the current state before trying again.`, done: false };
    default:
      return { tone: "default", title: "Unavailable in this build", detail: outcome.reason, done: false };
  }
}

/**
 * Exact-effect dialog state machine. Each review/commit carries a token; a result for
 * a closed dialog or an older token is discarded, so a stale completion can never
 * publish over a newer context.
 */
export type FlowState =
  | { step: "idle"; token: number }
  | { step: "reviewing"; token: number; operation: AccessOperation }
  | { step: "review-unavailable"; token: number; operation: AccessOperation; reason: string }
  | { step: "confirm"; token: number; operation: AccessOperation; effect: ExactEffect }
  | { step: "committing"; token: number; operation: AccessOperation; effect: ExactEffect }
  | { step: "result"; token: number; operation: AccessOperation; outcome: OperationOutcome };

export type FlowEvent =
  | { type: "open"; operation: AccessOperation }
  | { type: "reviewed"; token: number; result: Unavailable | { status: "ready"; effect: ExactEffect } }
  | { type: "confirm" }
  | { type: "committed"; token: number; outcome: OperationOutcome }
  | { type: "close" };

export function flowReducer(state: FlowState, event: FlowEvent): FlowState {
  switch (event.type) {
    case "open":
      return { step: "reviewing", token: state.token + 1, operation: event.operation };
    case "close":
      return { step: "idle", token: state.token + 1 };
    case "reviewed":
      if (state.step !== "reviewing" || event.token !== state.token) return state;
      return event.result.status === "ready"
        ? { step: "confirm", token: state.token, operation: state.operation, effect: event.result.effect }
        : { step: "review-unavailable", token: state.token, operation: state.operation, reason: event.result.reason };
    case "confirm":
      if (state.step !== "confirm") return state;
      return { step: "committing", token: state.token, operation: state.operation, effect: state.effect };
    case "committed":
      if (state.step !== "committing" || event.token !== state.token) return state;
      return { step: "result", token: state.token, operation: state.operation, outcome: event.outcome };
  }
}

export type HoldNotice =
  | { kind: "unknown-targets" }
  | { kind: "proved-targets"; targets: string[] };

export type PageNotice = { key: string; tone: StatusTone; alert: boolean; title: string; detail: string };

/**
 * Directory-level notices shown above every Users & Access section, so an active hold
 * or pending decision is never hidden behind an unselected section.
 */
export function directoryNotices(people: AccessPerson[], holdNotice: HoldNotice | null): PageNotice[] {
  const notices: PageNotice[] = [];
  if (holdNotice) {
    notices.push(holdNotice.kind === "unknown-targets"
      ? { key: "hold", tone: "recovery", alert: true, title: "Recovery hold · affected accounts unknown", detail: "zeroOS cannot prove which accounts were affected — for example, it stopped without closing sign-in safely, or a block was not saved. Every Personal account stays held until it is reviewed one by one. There is no acknowledge-all." }
      : { key: "hold", tone: "recovery", alert: true, title: "Recovery hold · proved targets", detail: `The failed block is recorded for: ${holdNotice.targets.join(", ")}. Review each account before access reopens.` });
  }
  const awaiting = people.filter((person) => person.lifecycle === "pending-confirmation" && !person.hold).length;
  if (awaiting) {
    notices.push({ key: "awaiting", tone: "warn", alert: false, title: `${awaiting} ${awaiting === 1 ? "person is" : "people are"} waiting for your confirmation`, detail: "They have enrolled. Compare their read-back code before granting access." });
  }
  return notices;
}

/** Access activity: metadata about access changes only, never content. */
export type ActivityResult = "confirmed" | "failed" | "unknown" | "refused";
export type AccessActivity = { id: string; at: string; actor: string; summary: string; result: ActivityResult };

export function activityPresentation(result: ActivityResult): { tone: StatusTone; label: string } {
  switch (result) {
    case "confirmed": return { tone: "ready", label: "Confirmed" };
    case "failed": return { tone: "fail", label: "Not completed" };
    case "unknown": return { tone: "warn", label: "Outcome unknown" };
    default: return { tone: "default", label: "Refused" };
  }
}

/**
 * Bounded delegation (A0 R1): a named Super may hold one emergency-block permission
 * over User-template accounts on a qualified private session. The type admits nothing
 * broader; lifetime and state come only from the server.
 */
export type DelegationState = "active" | "pending" | "expired" | "revoked";
export type Delegation = {
  id: string;
  delegateId: string;
  delegateName: string;
  operation: "emergency-block";
  state: DelegationState;
  /** Server-provided expiry text; no lifetime is chosen in the client. */
  expires: string;
  revision: number;
};

export function canDelegate(person: AccessPerson) {
  return person.template === "Super" && isEffective(person);
}

export function delegationPresentation(state: DelegationState): { tone: StatusTone; label: string } {
  switch (state) {
    case "active": return { tone: "ready", label: "Active" };
    case "pending": return { tone: "warn", label: "Pending confirmation" };
    case "expired": return { tone: "default", label: "Expired" };
    default: return { tone: "default", label: "Revoked" };
  }
}
