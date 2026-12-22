// PREVIEW ONLY. Synthetic people, sessions and failure injection for the excluded
// Users & Access preview entry. Not imported by any production module. Nothing here is
// an identity, passkey, session or permission implementation; every "confirmed" result
// is a read-back from this in-memory synthetic store and resets on reload.
import type {
  AccessActivity,
  AccessOperation,
  AccessPerson,
  AccessSession,
  Delegation,
  ExactEffect,
  FeatureId,
  GrantState,
  OperationOutcome,
} from "../../src/lib/zeroos/usersAccess";
import { OPERATION_LABEL, lifecycleLabel } from "../../src/lib/zeroos/usersAccess";
import type { HoldNotice, UsersAccessAdapter } from "../../src/lib/zeroos/usersAccessApi";

export type PreviewControls = {
  directory: "ready" | "unavailable" | "offline";
  hold: "none" | "unknown-targets" | "proved-targets";
  outcome: "confirmed" | "failed" | "unknown" | "refused";
  reviewSeconds: number;
  latencyMs: number;
};

export const DEFAULT_CONTROLS: PreviewControls = {
  directory: "ready", hold: "none", outcome: "confirmed", reviewSeconds: 120, latencyMs: 350,
};

const grants = (on: FeatureId[], pending: FeatureId[] = []): Record<FeatureId, GrantState> => ({
  chat: "off", library: "off", memory: "off", research: "off", health: "off", images: "unqualified",
  ...Object.fromEntries(on.map((id) => [id, "granted"])),
  ...Object.fromEntries(pending.map((id) => [id, "pending"])),
});

export function syntheticPeople(): AccessPerson[] {
  return [
    { id: "owner", displayName: "Ada Lind", template: "Super", lifecycle: "active", hold: null, passkeys: 2, grants: grants(["chat", "library", "memory", "research", "health"]), revision: 7 },
    { id: "mira", displayName: "Mira Okafor (synthetic)", template: "Super", lifecycle: "active", hold: null, passkeys: 1, grants: grants(["chat", "library", "memory"]), revision: 4 },
    { id: "theo", displayName: "Theo Lindqvist (synthetic)", template: "User", lifecycle: "pending-confirmation", hold: null, passkeys: 1, grants: grants([], ["chat", "library"]), revision: 2, enrollment: { readBackCode: "amber · river · 42" } },
    { id: "sana", displayName: "Sana Reyes (synthetic)", template: "User", lifecycle: "invited", hold: null, passkeys: 0, grants: grants([], ["chat"]), revision: 1 },
    { id: "jonah", displayName: "Jonah Pratt (synthetic)", template: "User", lifecycle: "blocked", hold: null, reason: "Reported lost phone · 12 Oct (synthetic)", passkeys: 1, grants: grants(["chat"]), revision: 5 },
    { id: "ada", displayName: "Ada Voss (synthetic)", template: "User", lifecycle: "rejected", hold: null, reason: "Read-back code did not match · 9 Oct (synthetic)", passkeys: 0, grants: grants([]), revision: 3 },
    { id: "leo", displayName: "Leo Brandt (synthetic)", template: "User", lifecycle: "retired", hold: null, reason: "Moved out · 2 Sep (synthetic)", passkeys: 0, grants: grants([]), revision: 6 },
    { id: "a-very-long-name", displayName: "Maximiliana Theodora Featherstonehaugh-Wolfeschlegel (synthetic)", template: "User", lifecycle: "active", hold: null, passkeys: 1, grants: grants(["chat"]), revision: 1 },
  ];
}

function syntheticSessions(): Record<string, AccessSession[]> {
  return {
    owner: [
      { id: "s-phone", description: "iPhone (synthetic) · Safari + Home-screen app", audience: "private-personal", state: "active", lastActivity: "Active 4 min ago", sharedWithHomeScreenCopy: true },
      { id: "s-mac", description: "MacBook (synthetic) · Safari", audience: "private-personal", state: "expired", lastActivity: "Ended yesterday" },
      { id: "s-host", description: "Mac admin (synthetic) · this Mac", audience: "host-local", state: "active", lastActivity: "Active now" },
    ],
    mira: [{ id: "m-phone", description: "Phone (synthetic) · browser", audience: "private-personal", state: "active", lastActivity: "Active 2 h ago" }],
  };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function syntheticDelegations(): Delegation[] {
  return [
    { id: "d-mira", delegateId: "mira", delegateName: "Mira Okafor (synthetic)", operation: "emergency-block", state: "active", expires: "25 Oct 2026 (synthetic)", revision: 1 },
  ];
}

function syntheticActivity(): AccessActivity[] {
  return [
    { id: "a1", at: "18 Oct 09:12", actor: "Local Admin (synthetic)", summary: "Invited Sana Reyes (synthetic) as User", result: "confirmed" },
    { id: "a3", at: "17 Oct 21:41", actor: "Local Admin (synthetic)", summary: "Blocked Jonah Pratt (synthetic) after restart review", result: "confirmed" },
    { id: "a2", at: "17 Oct 21:40", actor: "Local Admin (synthetic)", summary: "Block Jonah Pratt (synthetic) — write not confirmed", result: "unknown" },
    { id: "a4", at: "12 Oct 08:03", actor: "Mira Okafor (synthetic)", summary: "Emergency block refused: target is not a User account", result: "refused" },
    { id: "a5", at: "9 Oct 18:30", actor: "Local Admin (synthetic)", summary: "Rejected Ada Voss (synthetic): read-back code did not match", result: "confirmed" },
  ];
}

export function createSyntheticStore() {
  return { people: syntheticPeople(), sessions: syntheticSessions(), delegations: syntheticDelegations(), activity: syntheticActivity(), reviewedHolds: new Set<string>(), operationSeq: 0 };
}
export type SyntheticStore = ReturnType<typeof createSyntheticStore>;

function apply(store: SyntheticStore, op: AccessOperation): string {
  const person = op.targetId ? store.people.find((p) => p.id === op.targetId) : undefined;
  const bump = (p: AccessPerson, patch: Partial<AccessPerson>) => Object.assign(p, patch, { revision: p.revision + 1 });
  switch (op.kind) {
    case "invite": {
      const id = `invitee-${store.people.length + 1}`;
      store.people.push({ id, displayName: `${op.invitee!.displayName} (synthetic)`, template: op.invitee!.template, lifecycle: "invited", hold: null, passkeys: 0, grants: grants([], ["chat"]), revision: 1 });
      return `${op.invitee!.displayName} is invited. Access is not active until enrollment and your confirmation.`;
    }
    case "cancel-invite": store.people = store.people.filter((p) => p.id !== person!.id); return `Invitation for ${person!.displayName} was cancelled.`;
    case "approve": {
      const next = Object.fromEntries(Object.entries(person!.grants).map(([k, v]) => [k, v === "pending" ? "granted" : v])) as Record<FeatureId, GrantState>;
      bump(person!, { lifecycle: "active", grants: next });
      break;
    }
    case "reject": bump(person!, { lifecycle: "rejected", reason: "Rejected at confirmation (synthetic)" }); break;
    case "block": bump(person!, { lifecycle: "blocked", reason: "Blocked by Local Admin (synthetic)" }); (store.sessions[person!.id] ?? []).forEach((s) => { s.state = "revoked"; }); break;
    case "unblock": bump(person!, { lifecycle: "active", reason: undefined }); break;
    case "retire": bump(person!, { lifecycle: "retired", reason: "Retired by Local Admin (synthetic)" }); break;
    case "review-hold": store.reviewedHolds.add(person!.id); bump(person!, { hold: null }); break;
    case "change-grants": bump(person!, { grants: { ...person!.grants, ...op.grants } }); break;
    case "revoke-session": {
      const list = op.targetId ? store.sessions[op.targetId] ?? [] : store.sessions.owner;
      list.forEach((s) => { if (s.id === op.sessionId) s.state = "revoked"; });
      return "Session revoked. Read back: the session is no longer valid.";
    }
    case "sign-out": store.sessions.owner.forEach((s) => { if (s.id === "s-phone") s.state = "revoked"; }); return "Signed out of this device. Read back: session ended.";
    case "sign-out-everywhere": store.sessions.owner.forEach((s) => { if (s.audience === "private-personal") s.state = "revoked"; }); return "Every browser session for this account ended. Read back: 0 active private sessions.";
    case "review-delegation":
      store.delegations.push({ id: `d-${person!.id}-${store.delegations.length + 1}`, delegateId: person!.id, delegateName: person!.displayName, operation: "emergency-block", state: "pending", expires: "Set by Owner policy (synthetic)", revision: 1 });
      return `Read back: emergency-block delegation for ${person!.displayName} is pending their confirmation.`;
    case "revoke-delegation":
      store.delegations.forEach((d) => { if (d.id === op.delegationId) { d.state = "revoked"; d.revision += 1; } });
      return "Read back: the delegation is revoked.";
  }
  return `Read back: ${person!.displayName} is ${lifecycleLabel(person!.lifecycle)}${person!.hold ? " (hold remains)" : ""} · revision ${person!.revision}.`;
}

function effectFor(store: SyntheticStore, op: AccessOperation, seconds: number): ExactEffect {
  const person = op.targetId ? store.people.find((p) => p.id === op.targetId) : undefined;
  const target = person?.displayName ?? op.invitee?.displayName ?? "Ada Lind (you)";
  const will: Record<string, string[]> = {
    invite: ["Create a one-time invitation", "Leave all access inactive until you confirm them"],
    "cancel-invite": ["Void the invitation and its enrollment code"],
    approve: ["Make this account active", "Turn pending permissions into active ones"],
    reject: ["Mark this account rejected (final)"],
    block: ["Block this account now", "End all its sessions"],
    unblock: ["Make this account active again", "Keep any hold in place"],
    retire: ["Retire this account (final)", "End all its sessions"],
    "review-hold": ["Clear the hold for this account only", "Keep its lifecycle unchanged"],
    "change-grants": Object.entries(op.grants ?? {}).map(([k, v]) => `${k}: ${v}`),
    "revoke-session": ["End the selected session"],
    "sign-out": ["End this device's session"],
    "sign-out-everywhere": ["End every browser session for this account"],
    "review-delegation": ["Allow emergency block of User accounts only", "Require this person's confirmation first"],
    "revoke-delegation": ["End this delegation now"],
  };
  const willNot: Record<string, string[]> = {
    block: ["Delete any content", "Clear a hold or change other accounts"],
    "review-hold": ["Unblock a blocked account", "Reactivate a final account"],
    "sign-out-everywhere": ["Erase what devices already displayed"],
  };
  store.operationSeq += 1;
  return {
    operationId: `syn-op-${String(store.operationSeq).padStart(4, "0")}`,
    title: `${OPERATION_LABEL[op.kind]} · ${target}`,
    target,
    context: op.kind.startsWith("sign-out") || (op.kind === "revoke-session" && !op.targetId) ? "Ada Lind (synthetic)" : "Local Admin (synthetic)",
    revision: person?.revision ?? 0,
    will: will[op.kind] ?? [],
    willNot: willNot[op.kind] ?? ["Read or change anyone's content"],
    expiresInSeconds: seconds,
  };
}

export function createSyntheticAdapter(store: SyntheticStore, controls: PreviewControls): UsersAccessAdapter {
  const holdNotice = (): HoldNotice | null => controls.hold === "unknown-targets" ? { kind: "unknown-targets" }
    : controls.hold === "proved-targets" ? { kind: "proved-targets", targets: ["Jonah Pratt (synthetic)"] } : null;
  const people = () => store.people.map((person) => ({
    ...person,
    hold: person.hold ?? (store.reviewedHolds.has(person.id) ? null : controls.hold === "unknown-targets" && person.lifecycle !== "rejected" && person.lifecycle !== "retired"
      ? { kind: "recovery" as const, reason: "Affected accounts unknown after a failed block (synthetic)." }
      : controls.hold === "proved-targets" && person.id === "jonah" ? { kind: "recovery" as const, reason: "Proved target of a failed block (synthetic)." } : null),
    grants: { ...person.grants },
  }));
  return {
    kind: "synthetic-preview",
    async loadContext() {
      await wait(controls.latencyMs);
      if (controls.directory === "offline") throw new TypeError("offline (synthetic)");
      return { status: "ready", context: { account: "studio", subcontexts: { content: controls.hold === "none", admin: true }, principal: "local-admin", context: "admin", displayName: "Local Admin (synthetic)", audience: "host-local", sessionId: "s-host", trustedLocalConfirmation: true, recoveryRequired: controls.hold !== "none", writer: "ok" } };
    },
    async loadDirectory() {
      await wait(controls.latencyMs);
      if (controls.directory === "offline") throw new TypeError("offline (synthetic)");
      if (controls.directory === "unavailable") return { status: "unavailable", reason: "Synthetic: directory reported unavailable." };
      return { status: "ready", people: people(), holdNotice: holdNotice() };
    },
    async loadSessions(scope) {
      await wait(controls.latencyMs);
      if (controls.directory === "offline") throw new TypeError("offline (synthetic)");
      const id = "own" in scope ? "owner" : scope.personId;
      return { status: "ready", sessions: (store.sessions[id] ?? []).map((s) => ({ ...s })) };
    },
    async loadActivity() {
      await wait(controls.latencyMs);
      if (controls.directory === "offline") throw new TypeError("offline (synthetic)");
      if (controls.directory === "unavailable") return { status: "unavailable", reason: "Synthetic: activity reported unavailable." };
      return { status: "ready", events: store.activity.map((e) => ({ ...e })) };
    },
    async loadDelegations() {
      await wait(controls.latencyMs);
      if (controls.directory === "offline") throw new TypeError("offline (synthetic)");
      if (controls.directory === "unavailable") return { status: "unavailable", reason: "Synthetic: delegation reported unavailable." };
      return { status: "ready", delegations: store.delegations.map((d) => ({ ...d })) };
    },
    async review(op) {
      await wait(controls.latencyMs);
      if (controls.directory === "offline") throw new TypeError("offline (synthetic)");
      return { status: "ready", effect: effectFor(store, op, controls.reviewSeconds) };
    },
    async commit(op) {
      await wait(controls.latencyMs * 2);
      if (controls.directory === "offline") throw new TypeError("offline (synthetic)");
      const person = op.targetId ? store.people.find((p) => p.id === op.targetId) : undefined;
      if (person && op.expectedRevision !== undefined && person.revision !== op.expectedRevision) {
        return { status: "refused", reason: `The account changed (revision ${op.expectedRevision} → ${person.revision}). Review again.` };
      }
      const outcomes: Record<Exclude<PreviewControls["outcome"], "confirmed">, OperationOutcome> = {
        failed: { status: "failed", reason: "Synthetic failure: the change was not recorded. Nothing changed." },
        unknown: { status: "unknown", reason: "Synthetic: zeroOS did not answer before the connection ended." },
        refused: { status: "refused", reason: "Synthetic refusal: the confirmation was cancelled on the Mac." },
      };
      const record = (result: AccessActivity["result"]) => store.activity.unshift({ id: `a${store.activity.length + 1}-${store.operationSeq}`, at: "Just now", actor: "This preview (synthetic)", summary: `${OPERATION_LABEL[op.kind]}${person ? ` · ${person.displayName}` : ""}`, result });
      if (controls.outcome !== "confirmed") { record(controls.outcome); return outcomes[controls.outcome]; }
      const readBack = apply(store, op);
      record("confirmed");
      return { status: "confirmed", readBack };
    },
  };
}
