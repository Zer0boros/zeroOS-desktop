import type { PerformanceMetricId } from "../../../shared/contracts/helper2Rb3";

export type RamPressureLevel = "normal" | "elevated" | "high" | "critical";

export type RamSample = {
  performance?: { at: number; values: Partial<Record<PerformanceMetricId, number>> };
  at: string;
  totalGb: number;
  headroomGb: number;
  usedGb: number;
  policyPressurePct: number;
  swapUsedGb: number | null;
  swapDeltaGb: number | null;
  swapRisingFast: boolean;
  level: RamPressureLevel;
};

export type RamPoliceStatus = {
  sampledAt: string;
  platform: string;
  totalGb: number;
  headroomGb: number;
  usedGb: number;
  headroomPct: number;
  policyPressurePct: number;
  pressureLevel: RamPressureLevel;
  swapDeltaGb: number | null;
  swapRisingFast: boolean;
  swap: {
    totalGb: number | null;
    usedGb: number | null;
    freeGb: number | null;
    source: "sysctl" | "unavailable";
  };
  temperature: {
    cpuC: number | null;
    gpuC: number | null;
    source: "macmon" | "unavailable";
  };
  policy: {
    adaptive: boolean;
    emergencyReserveGb: number;
    optionalLoadHeadroomGb: number;
    highHeadroomGb: number;
    sustainedSwapThresholdGb: number;
    swapRiseThresholdGb: number;
    swapRisingFast: boolean;
    trigger: "none" | "headroom" | "swap" | "swap-trend" | "telemetry";
    admissionState: "allow" | "caution" | "wait";
    heavyWorkAllowed: boolean;
    reason: string;
  };
  runtime: {
    loaded: boolean;
    model: string;
    activeMode: string | null;
    mainResidency: "hot" | "off";
    reasoningResidency: "shared-hot" | "off";
    lastInferencePeakGb: number | null;
    lastGenerationTps: number | null;
  };
  sources: {
    headroom: "memory_pressure" | "os.freemem";
  };
  history: RamSample[];
};

const API = "http://127.0.0.1:8787";

export async function getRamPoliceStatus(): Promise<RamPoliceStatus> {
  const response = await fetch(`${API}/ram-police/status`, { cache: "no-store", credentials: "include" });
  const body = (await response.json()) as {
    ok?: boolean;
    data?: RamPoliceStatus;
    error?: { message?: string };
  };
  if (!response.ok || !body.data) {
    throw new Error(body.error?.message || `RAM Police status failed (${response.status})`);
  }
  return body.data;
}
