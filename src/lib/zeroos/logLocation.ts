/**
 * RB3 phone (the lead's call, AppArchitect, 21:57 CET): where the Supervisor log files live, for display only.
 * Shows the absolute path the local server reports (on a schema-3 install that is the bound
 * <home>/<identity.workspace>/.zeroos folder) or a neutral "not set up yet". It never guesses a fixed home folder.
 */
export const LOG_LOCATION_NOT_SET_UP = "not set up yet";

type LogLocationKind = "recoveryLogPath" | "lifecycleAuditPath";
const known: Record<LogLocationKind, string | null> = { recoveryLogPath: null, lifecycleAuditPath: null };

/** Only an absolute path reported by the server counts; a "~" guess, a relative or empty value does not. */
function reported(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("/") && value.trim() === value && value.length > 1;
}

export function logLocationLabel(value: unknown): string {
  return reported(value) ? value : LOG_LOCATION_NOT_SET_UP;
}

/** Called with each Supervisor status read; remembers the reported locations for views that do not read status. */
export function rememberLogLocations(status: unknown): void {
  if (!status || typeof status !== "object") return;
  for (const kind of ["recoveryLogPath", "lifecycleAuditPath"] as const) {
    const value = (status as Record<string, unknown>)[kind];
    if (reported(value)) known[kind] = value;
  }
}

export function knownLogLocation(kind: LogLocationKind): string {
  return logLocationLabel(known[kind]);
}
