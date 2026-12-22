import type { Residency } from "./types";

export type RuntimeResidencyStatus = {
  loaded: boolean;
  reasoningAvailable?: boolean;
  codingLoaded?: boolean;
  codingMatchesModel?: boolean;
  visionLoaded?: boolean;
  imageLoaded?: boolean;
};

export type RuntimeResidency = Record<"main" | "reasoning" | "coding" | "image" | "vision" | "video", Residency>;

/** Map Supervisor runtime truth to the UI capability badges.
 * Reasoning shares the resident Main Assistant model; it is not another model.
 */
export function residencyFromRuntime(runtime: RuntimeResidencyStatus): RuntimeResidency {
  const mainResident = runtime.loaded;
  return {
    main: mainResident ? "hot" : "off",
    reasoning: mainResident && runtime.reasoningAvailable !== false ? "warm" : "off",
    coding: runtime.codingLoaded ? runtime.codingMatchesModel ? "warm" : "hot" : "off",
    vision: runtime.visionLoaded ? "hot" : "off",
    image: runtime.imageLoaded ? "hot" : "off",
    video: "off",
  };
}

/** Count resident model processes, excluding the shared Reasoning capability. */
export function residentModelCount(runtime: RuntimeResidencyStatus): number {
  const separateCoding = runtime.codingLoaded && (!runtime.loaded || runtime.codingMatchesModel === false);
  return Number(runtime.loaded) + Number(Boolean(separateCoding)) + Number(Boolean(runtime.visionLoaded)) + Number(Boolean(runtime.imageLoaded));
}

