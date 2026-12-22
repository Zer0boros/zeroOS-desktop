/**
 * W35: how long the startup splash keeps retrying an unreachable local Supervisor before it
 * shows "Supervisor unavailable". Measured on a monotonic clock (performance.now) from the
 * first failed attempt, not by attempt count, so a slow (timed-out) attempt, an effect
 * restart or a wall-clock jump cannot stretch or shorten it.
 *
 * This is the ONE place the threshold lives. It is deliberately below the launcher's 30 s
 * startup timeout (scripts/launcher.py, STARTUP_TIMEOUT = 30) so the page explains the
 * problem before the launcher gives up. Provisional: re-check it on real hardware.
 */
export const SUPERVISOR_UNAVAILABLE_AFTER_MS = 20_000;

/** Delay between connection attempts while still inside the deadline. */
export const SUPERVISOR_RETRY_DELAY_MS = 250;

/** Per-run attempt cap kept from the original loop (the deadline normally ends it first). */
export const SUPERVISOR_MAX_RETRIES_PER_RUN = 120;

export type SupervisorFailure = { kind: "retry"; delayMs: number } | { kind: "show"; message: string };

export type SupervisorDeadline = {
  /** A connection attempt failed. `retriesThisRun` counts retries already scheduled by the current effect run. */
  fail(error: unknown, retriesThisRun: number): SupervisorFailure;
  /** The service answered (or refused us on purpose): the next failure starts a fresh deadline. */
  reached(): void;
};

/** One deadline per mounted page. Keep it outside the restartable sync effect (AppShell holds it in a ref). */
export function createSupervisorDeadline(now: () => number = () => performance.now()): SupervisorDeadline {
  let failingSince: number | null = null;
  return {
    fail(error, retriesThisRun) {
      const at = now();
      if (failingSince === null) failingSince = at;
      if (retriesThisRun < SUPERVISOR_MAX_RETRIES_PER_RUN && at - failingSince < SUPERVISOR_UNAVAILABLE_AFTER_MS) {
        return { kind: "retry", delayMs: SUPERVISOR_RETRY_DELAY_MS };
      }
      return { kind: "show", message: error instanceof Error ? error.message : "Supervisor unavailable" };
    },
    reached() {
      failingSince = null;
    },
  };
}

/** The detail line when the runtime read failed but the service answered the connection check. */
export const RUNTIME_STATUS_UNAVAILABLE_DETAIL = "Runtime status is unavailable; the zeroOS service answered the connection check.";

/**
 * What AppShell shows about the local Supervisor (its startup gate). `reconnecting`: the runtime
 * card was showing and the service then stopped answering; the connecting splash covers the
 * retries (Low-1) while `checked`, which also gates content hydration, stays as it was.
 */
export type SupervisorView = { checked: boolean; error: string; runtimeUnavailable: boolean; reconnecting: boolean };

export const SUPERVISOR_VIEW_START: SupervisorView = { checked: false, error: "", runtimeUnavailable: false, reconnecting: false };

/** One step of AppShell's Supervisor sync (or access revalidation) that changes the view. */
export type SupervisorOutcome =
  | { kind: "content-not-allowed" }
  | { kind: "auth-refused" }
  | { kind: "runtime-status-unavailable" }
  | { kind: "status-read" }
  | { kind: "connected" }
  | { kind: "content-checked" }
  | { kind: "access-revalidation-failed"; message: string }
  | { kind: "connection-failed"; failure: SupervisorFailure };

function withView(view: SupervisorView, patch: Partial<SupervisorView>): SupervisorView {
  const next = { ...view, ...patch };
  return next.checked === view.checked && next.error === view.error && next.runtimeUnavailable === view.runtimeUnavailable
    && next.reconnecting === view.reconnecting ? view : next;
}

/**
 * The view after one sync outcome. Pure; AppShell applies it with a functional state update.
 * M-2: every outcome that decides the card sets runtimeUnavailable explicitly, so a later real
 * outage never keeps saying the service is reachable.
 */
export function nextSupervisorView(view: SupervisorView, outcome: SupervisorOutcome): SupervisorView {
  switch (outcome.kind) {
    case "content-not-allowed":
    case "auth-refused":
      return withView(view, { runtimeUnavailable: false, error: "", checked: true, reconnecting: false });
    case "runtime-status-unavailable":
      return withView(view, { runtimeUnavailable: true, error: RUNTIME_STATUS_UNAVAILABLE_DETAIL, checked: true, reconnecting: false });
    case "status-read":
      return withView(view, { runtimeUnavailable: false, reconnecting: false });
    case "connected":
      return withView(view, { error: "" });
    case "content-checked":
      return withView(view, { checked: true });
    case "access-revalidation-failed":
      return withView(view, { error: outcome.message });
    case "connection-failed":
      // Low-1: the service no longer answers, so the runtime card's "reachable" line must go.
      if (outcome.failure.kind === "retry") return supervisorScreen(view) === "runtime-unavailable" ? withView(view, { reconnecting: true }) : view;
      return withView(view, { runtimeUnavailable: false, error: outcome.failure.message, checked: true, reconnecting: false });
  }
}

/** Applies one outcome to the latest view held in `latest`; calls `apply` only when the view changed. */
export function reportSupervisorOutcome(latest: { current: SupervisorView }, outcome: SupervisorOutcome, apply: (view: SupervisorView) => void): void {
  const next = nextSupervisorView(latest.current, outcome);
  if (next === latest.current) return;
  latest.current = next;
  apply(next);
}

export type SupervisorScreen = "starting" | "runtime-unavailable" | "not-running" | "app";

/** Which screen the view shows. */
export function supervisorScreen(view: SupervisorView): SupervisorScreen {
  if (!view.checked || view.reconnecting) return "starting";
  if (view.error) return view.runtimeUnavailable ? "runtime-unavailable" : "not-running";
  return "app";
}
