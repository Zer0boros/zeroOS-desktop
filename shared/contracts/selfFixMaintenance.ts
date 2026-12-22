/** Closed, pathless presentation facts. An engine verifier must own the journal. */
const states = ["checking", "doors-opening", "committed", "aborted", "rolling-back", "rolled-back", "rollback-incomplete"] as const;
const failures = ["space", "stop", "retirement", "checkpoint", "publication", "migration", "startup", "attestation", "identity", "pairings",
  "configuration", "trust", "network", "schema", "routes", "opening", "interrupted", "recovery"] as const;
const recovery = ["data-restored", "apps-restored", "old-health"] as const;
const warningCodes = ["trust-changed", "vpn-changed", "witness-unavailable"] as const;
const keys = ["schema", "state", "failure", "stamped", "recovery", "warnings"] as const;
type State = typeof states[number];
type Failure = typeof failures[number];
type Recovery = typeof recovery[number];
type Warning = typeof warningCodes[number];
type MaintenanceFacts = Readonly<{schema: 1; state: State; failure: Failure | null; stamped: boolean;
  recovery: readonly Recovery[]; warnings: readonly Warning[] }>;
export type SelfFixMaintenanceView = Readonly<{
  title: string; detail: string; progress: readonly string[];
  restoration?: string; warning?: string; nextStep?: string;
}>;
const unavailable: SelfFixMaintenanceView = Object.freeze({
  title: "Update details are unavailable",
  detail: "The installer could not verify the recovery record.",
  progress: Object.freeze([]),
});

const why: Record<Failure, string> = {
  space: "There was not enough free disk space for the update.",
  stop: "The previous version could not shut down safely.",
  retirement: "Files were still in use.",
  checkpoint: "The installer could not verify the data checkpoint.",
  publication: "The installer could not put the new apps in place.",
  migration: "The data update did not finish.",
  startup: "The new version did not start.",
  attestation: "The installer could not verify the new process.",
  identity: "The server identity was different.",
  pairings: "The linked devices did not match.",
  configuration: "The settings check failed.",
  trust: "The trusted keys did not match.",
  network: "The connection settings did not match.",
  schema: "The data format check failed.",
  routes: "The access checks did not pass.",
  opening: "The new version could not open connections.",
  interrupted: "The update was interrupted.",
  recovery: "The installer could not finish recovery.",
};

const restoreFailure = "The new version of zeroOS didn’t start correctly.";
const dataAssurance = "Your chats, files and settings were not changed.";
const rollbackAssurance = dataAssurance + " The previous apps were put back and checked.";
const rollbackNextStep = "You can open zeroOS and keep working. To try this update again, shut down zeroOS first, then open the installer.";

function warningText(warnings: readonly Warning[]): string | undefined {
  if (warnings.length === 0) return undefined;
  const changed = warnings.includes("trust-changed") || warnings.includes("vpn-changed");
  const unchecked = warnings.includes("witness-unavailable");
  return [
    changed ? "Some security or network settings changed while updating." : "",
    unchecked ? "The installer couldn’t check trusted keys or connection settings." : "",
    "Check Settings → Network if zeroOS can’t connect.",
  ].filter(Boolean).join(" ");
}

function knownWarnings(value: unknown): value is Warning[] {
  if (!Array.isArray(value) || value.length > warningCodes.length) return false;
  let previous = -1;
  for (const warning of value) {
    const index = warningCodes.indexOf(warning);
    if (index <= previous) return false;
    previous = index;
  }
  return true;
}

function parseFacts(value: unknown): MaintenanceFacts | null {
  if (typeof value !== "object" || value === null || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) return null;
  const row = value as MaintenanceFacts;
  if (row.schema !== 1 || !states.includes(row.state) || !(row.failure === null || failures.includes(row.failure)) ||
      typeof row.stamped !== "boolean" || !Array.isArray(row.recovery) || row.recovery.length > recovery.length ||
      recovery.slice(0, row.recovery.length).some((step, index) => step !== row.recovery[index])
      || !knownWarnings(row.warnings)) return null;
  const withoutFailure = row.failure === null && row.recovery.length === 0 && row.warnings.length === 0;
  const reversing = row.failure !== null && !row.stamped;
  const coherent: Record<State, boolean> = {
    checking: withoutFailure && !row.stamped,
    "doors-opening": withoutFailure,
    committed: withoutFailure && row.stamped,
    aborted: reversing && row.recovery.length === 0,
    "rolling-back": reversing,
    "rolled-back": reversing && row.recovery.length === recovery.length,
    "rollback-incomplete": reversing && row.recovery.length < recovery.length,
  };
  return coherent[row.state] ? row : null;
}

export function projectSelfFixMaintenance(value: unknown): SelfFixMaintenanceView {
  const row = parseFacts(value);
  if (!row) return unavailable;
  const warning = warningText(row.warnings);
  const progress = Object.freeze([]);
  const warnings = warning ? {warning} : {};
  if (row.state === "rolling-back") {
    return Object.freeze({
      title: "Restoring the previous version",
      detail: restoreFailure,
      restoration: "Your chats, files and settings are not being changed. The previous apps are being put back.",
      ...warnings,
      nextStep: "Keep this window open until it finishes.",
      progress,
    });
  }
  if (row.state === "rollback-incomplete") {
    return Object.freeze({
      title: "Recovery needs attention",
      detail: "The previous version of zeroOS could not be fully put back.",
      // The verified recovery prefix includes this step only after both checkpoint slots pass their digest checks.
      ...(row.recovery[0] === "data-restored" ? {restoration: dataAssurance} : {}),
      ...warnings,
      nextStep: "Don’t open zeroOS yet. Open the installer and choose Recover interrupted update.",
      progress,
    });
  }
  if (row.state === "rolled-back") {
    return Object.freeze({
      title: "Previous version restored",
      detail: restoreFailure,
      restoration: rollbackAssurance,
      ...warnings,
      nextStep: rollbackNextStep,
      progress,
    });
  }
  const presentation: Record<typeof row.state, [string, string]> = {
    checking: ["Checking the new version", "The installer is checking the update before accepting requests."],
    "doors-opening": ["Finishing connections", row.stamped ? "The update keeps any data already saved." : "The update is finishing its connection checks."],
    committed: ["Update complete", "The new version passed the startup checks."],
    aborted: ["Update stopped", row.failure ? why[row.failure] : ""],
  };
  const [title, detail] = presentation[row.state];
  return Object.freeze({title, detail, progress, ...warnings,
    ...(row.state === "committed" ? {nextStep: "You can open zeroOS."} : {})});
}

const fixtureReasons: Readonly<Record<string, Failure>> = Object.freeze({
  space: "space", stop: "stop", quiet: "retirement", checkpoint: "checkpoint",
  publication: "publication", migration: "migration", start: "startup", attestation: "attestation",
  doors: "opening", interrupted: "interrupted", recovery: "recovery",
});

const fixtureForward = ["approved", "space-checked", "stopping", "old-stopped", "quiet-verified",
  "checkpoint-pending", "checkpointed", "apps-swapping", "apps-swapped", "migrated", "maintenance-armed",
  "maintenance-entered", "checks-passed", "doors-opening", "doors-open", "committed"] as const;
const fixtureReverse = ["rollback-started", "data-restored", "apps-restored", "old-verified", "rolled-back"] as const;

/** Consume a verified local fixture-engine report. Neither transaction IDs nor arbitrary log lines enter the result. */
export function projectSelfFixFixtureReport(value: unknown): SelfFixMaintenanceView {
  if (!value || typeof value !== "object" || Array.isArray(value)) return unavailable;
  const row = value as Record<string, unknown>;
  const fields = ["transaction", "state", "events", "reason", "stamped"];
  const hasWarnings = Object.hasOwn(row, "warnings");
  if (Object.keys(row).length !== fields.length + Number(hasWarnings) || !fields.every(key => Object.hasOwn(row, key))
      || (hasWarnings && !knownWarnings(row.warnings))
      || typeof row.transaction !== "string" || row.transaction.length !== 32 || !/^[a-f0-9]{32}$/.test(row.transaction)
      || !Array.isArray(row.events) || row.events.length < 1 || row.events.length > fixtureForward.length + fixtureReverse.length
      || row.events.at(-1) !== row.state || typeof row.stamped !== "boolean"
      || (row.reason !== null && (typeof row.reason !== "string" || !Object.hasOwn(fixtureReasons, row.reason)))) return unavailable;

  const failure = row.reason === null ? null : fixtureReasons[row.reason as string];
  const events: readonly unknown[] = row.events;
  const reverse = events.indexOf("rollback-started");
  if (reverse >= 0) {
    const onward = events.slice(reverse);
    if (reverse <= fixtureForward.indexOf("checkpointed") || reverse > fixtureForward.indexOf("doors-opening") + 1
        || !events.slice(0, reverse).every((phase, index) => phase === fixtureForward[index])
        || !onward.every((phase, index) => phase === fixtureReverse[index])) return unavailable;
    const state = row.state === "rolled-back" ? "rolled-back" : "rolling-back";
    const warnings = hasWarnings ? row.warnings : ["witness-unavailable"];
    return projectSelfFixMaintenance({schema:1, state, failure, warnings, stamped:row.stamped, recovery:recovery.slice(0, onward.length - 1)});
  }
  const aborted = row.state === "aborted";
  const forward = aborted ? events.slice(0,-1) : events;
  if ((aborted && (forward.length < 1 || forward.length > fixtureForward.indexOf("checkpoint-pending") + 1))
      || !forward.every((phase, index) => phase === fixtureForward[index])) return unavailable;
  const state = aborted ? "aborted" : row.state === "committed" ? "committed"
    : row.state === "doors-opening" || row.state === "doors-open" ? "doors-opening" : "checking";
  if (row.state === "doors-open" && !row.stamped) return unavailable;
  const warnings = hasWarnings ? row.warnings : [];
  return projectSelfFixMaintenance({schema:1, state, failure, warnings, stamped:row.stamped, recovery:[]});
}
