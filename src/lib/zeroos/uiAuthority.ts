import type { AIRuntimeStatus, SupervisorStatus } from "./lifecycleApi";
import type { RamPoliceStatus } from "./ramPoliceApi";
import { residencyFromRuntime } from "./runtimeResidency";
import type { Residency } from "./types";

export type AuthorityResidency = Residency | "unknown";
export type OptionalRuntimeCapability = "reasoning" | "vision" | "image";
export type SharedRuntimeCapability = "main" | "coding";

export function diagnosticsSharedRuntimeStatus(
  runtime: AIRuntimeStatus | null,
  capability: SharedRuntimeCapability,
) {
  if (!runtime) {
    return { state: "unknown" as const, hint: "Waiting for Supervisor · Unknown", ok: false, warn: true };
  }
  if (!runtime.loaded) {
    return {
      state: "unavailable" as const,
      hint: capability === "main" ? "Not resident" : "Unavailable",
      ok: false,
      warn: false,
    };
  }
  return {
    state: "resident" as const,
    hint: capability === "main" ? `Resident · ${runtime.model}` : "Shares Main Assistant runtime",
    ok: true,
    warn: false,
  };
}

export function diagnosticsCapabilityStatus(
  runtime: AIRuntimeStatus | null,
  capability: OptionalRuntimeCapability,
) {
  const available = runtime?.[`${capability}Available`];
  if (typeof available !== "boolean") {
    return { state: "unknown" as const, hint: "Waiting for Supervisor · Unknown", ok: false, warn: true };
  }
  if (!available) {
    return { state: "unavailable" as const, hint: "Unavailable", ok: false, warn: false };
  }
  const loaded = capability !== "reasoning" && runtime?.[`${capability}Loaded`] === true;
  return {
    state: loaded ? "loaded" as const : "available" as const,
    hint: loaded ? "Loaded" : "Available on demand",
    ok: true,
    warn: false,
  };
}

const unknownResidency = (): Record<"main" | "reasoning" | "coding" | "image" | "vision" | "video", AuthorityResidency> => ({
  main: "unknown",
  reasoning: "unknown",
  coding: "unknown",
  image: "unknown",
  vision: "unknown",
  video: "unknown",
});

export function runtimeAuthority(status: SupervisorStatus | null) {
  if (!status) {
    return {
      known: false as const,
      lifecycle: null,
      running: null,
      runtime: null,
      residency: unknownResidency(),
      imageAvailable: null,
      visionAvailable: null,
    };
  }

  const running = status.lifecycle === "ready" || status.lifecycle === "active";
  const runtimeReady = running && status.runtime.state === "ready";
  const runtime = {
    ...status.runtime,
    loaded: runtimeReady && status.runtime.loaded,
    visionLoaded: runtimeReady && Boolean(status.runtime.visionLoaded),
    imageLoaded: runtimeReady && Boolean(status.runtime.imageLoaded),
  };
  return {
    known: true as const,
    lifecycle: status.lifecycle,
    running,
    runtime,
    residency: residencyFromRuntime(runtime),
    imageAvailable: typeof status.runtime.imageAvailable === "boolean" ? status.runtime.imageAvailable : null,
    visionAvailable: typeof status.runtime.visionAvailable === "boolean" ? status.runtime.visionAvailable : null,
  };
}

function errorMessage(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason.message : fallback;
}

export function resolveSystemAuthorityPoll(
  ramResult: PromiseSettledResult<RamPoliceStatus>,
  supervisorResult: PromiseSettledResult<SupervisorStatus>,
) {
  return {
    ram: ramResult.status === "fulfilled" ? ramResult.value : null,
    supervisor: supervisorResult.status === "fulfilled" ? supervisorResult.value : null,
    errors: [
      ...(ramResult.status === "rejected" ? [errorMessage(ramResult.reason, "RAM Police unavailable")] : []),
      ...(supervisorResult.status === "rejected" ? [errorMessage(supervisorResult.reason, "Runtime status unavailable")] : []),
    ],
  };
}
