import os from "node:os";
import fs from "node:fs";
import { confirmedCommand as execFileAsync } from "./confirmedCommand.js";
import { ordinaryOperations } from "./ordinaryOperations.js";
import { observeParallelReplyMemory } from "./parallelReplies.js";
import { getCachedRuntimePreferences, getRuntimePreferences } from "./runtimePreferences.js";
import { defaultRamLimits, hasActiveSustainedSwap, type RamLimits } from "../shared/contracts/runtimePreferences.js";

import { localMlxProvider } from "./modelProvider.js";

import {parsePerformanceSample, type PerformanceSample} from "./performanceTelemetry.js";

let monitorGeneration = 0;

export type RamPressureLevel = "normal" | "elevated" | "high" | "critical";

export type RamSample = {
  performance?: PerformanceSample;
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
  policy: RamLimits & {
    /** Limits follow installed RAM (true) or the admin's Manual values (false). They are enforced either way. */
    adaptive: boolean;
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

const HISTORY_LIMIT = 120;
const SAMPLE_INTERVAL_MS = 5_000;
const SWAP_TREND_WINDOW_MS = 60_000;

let history: RamSample[] = [];
let lastStatus: RamPoliceStatus | null = null;
let monitor: NodeJS.Timeout | null = null;

function gb(bytes: number) {
  return Number((bytes / 1024 ** 3).toFixed(3));
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

async function memoryHeadroomPercent(): Promise<{
  percent: number;
  source: "memory_pressure" | "os.freemem";
}> {
  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync("/usr/bin/memory_pressure", ["-Q"], {
        timeout: 3_000,
        maxBuffer: 64 * 1024,
      });
      const match = stdout.match(/System-wide memory free percentage:\s*([0-9.]+)%/i);
      if (match) {
        return {
          percent: clamp(Number(match[1]), 0, 100),
          source: "memory_pressure",
        };
      }
    } catch {
      // Fall through to the portable Node metric. RAM Police reports the source.
    }
  }

  const total = Math.max(1, os.totalmem());
  return {
    percent: clamp((os.freemem() / total) * 100, 0, 100),
    source: "os.freemem",
  };
}

function parseGbToken(value: string | undefined): number | null {
  if (!value) return null;
  const match = value.trim().match(/^([0-9.]+)([KMGTP])?$/i);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = (match[2] || "B").toUpperCase();
  const factors: Record<string, number> = {
    B: 1 / 1024 ** 3,
    K: 1 / 1024 ** 2,
    M: 1 / 1024,
    G: 1,
    T: 1024,
    P: 1024 ** 2,
  };
  return Number((amount * (factors[unit] ?? 1)).toFixed(3));
}

async function swapUsage(): Promise<{
  totalGb: number | null;
  usedGb: number | null;
  freeGb: number | null;
  source: "sysctl" | "unavailable";
}> {
  if (process.platform !== "darwin") {
    return { totalGb: null, usedGb: null, freeGb: null, source: "unavailable" };
  }

  try {
    const { stdout } = await execFileAsync("/usr/sbin/sysctl", ["vm.swapusage"], {
      timeout: 3_000,
      maxBuffer: 64 * 1024,
    });
    const total = stdout.match(/total\s*=\s*([0-9.]+[KMGTP]?)/i)?.[1];
    const used = stdout.match(/used\s*=\s*([0-9.]+[KMGTP]?)/i)?.[1];
    const free = stdout.match(/free\s*=\s*([0-9.]+[KMGTP]?)/i)?.[1];
    return {
      totalGb: parseGbToken(total),
      usedGb: parseGbToken(used),
      freeGb: parseGbToken(free),
      source: "sysctl",
    };
  } catch {
    return { totalGb: null, usedGb: null, freeGb: null, source: "unavailable" };
  }
}

async function hardwareUsage(): Promise<{temperature: RamPoliceStatus["temperature"]; performance?: PerformanceSample}> {
  const candidates = ["/opt/homebrew/bin/macmon", "/usr/local/bin/macmon"];
  const command = candidates.find((candidate) => fs.existsSync(candidate));
  if (!command) return {temperature: {cpuC: null, gpuC: null, source: "unavailable"}};

  try {
    const observedAt = Date.now();
    const { stdout } = await execFileAsync(command, ["pipe", "-s", "1", "-i", "100"], {
      timeout: 1_500,
      maxBuffer: 256 * 1024,
    });
    const sample = JSON.parse(stdout.trim()) as {
      temp?: { cpu_temp_avg?: number; gpu_temp_avg?: number };
    };
    const cpuC = Number.isFinite(sample.temp?.cpu_temp_avg) ? Number(sample.temp?.cpu_temp_avg) : null;
    const gpuC = Number.isFinite(sample.temp?.gpu_temp_avg) ? Number(sample.temp?.gpu_temp_avg) : null;
    return {temperature: {cpuC, gpuC, source: cpuC !== null || gpuC !== null ? "macmon" : "unavailable"},
      performance: parsePerformanceSample(sample, observedAt)};
  } catch {
    return {temperature: {cpuC: null, gpuC: null, source: "unavailable"}};
  }
}

export function classifyRamPressure(
  headroomGb: number,
  totalGb: number,
  swapUsedGb: number | null,
  swapRisingFast: boolean,
  limits = defaultRamLimits(totalGb),
): RamPressureLevel {
  const rising = limits.swapRiseThresholdGb > 0 && swapRisingFast;
  if (headroomGb < limits.emergencyReserveGb || hasActiveSustainedSwap(headroomGb, swapUsedGb, rising, limits)) return "critical";
  if (headroomGb < limits.highHeadroomGb || rising) return "high";
  if (headroomGb < limits.optionalLoadHeadroomGb) return "elevated";
  return "normal";
}

function swapTrend(
  previous: RamSample[],
  nowMs: number,
  swapUsedGb: number | null,
  thresholdGb: number,
) {
  if (swapUsedGb === null) return { deltaGb: null, risingFast: false };
  const baseline = previous.find((sample) => {
    const sampleMs = Date.parse(sample.at);
    return Number.isFinite(sampleMs) && sampleMs <= nowMs && nowMs - sampleMs <= SWAP_TREND_WINDOW_MS;
  });
  if (!baseline || baseline.swapUsedGb === null) return { deltaGb: null, risingFast: false };
  const deltaGb = Number((swapUsedGb - baseline.swapUsedGb).toFixed(3));
  return { deltaGb, risingFast: thresholdGb > 0 && deltaGb >= thresholdGb };
}

export function evaluateRamAdmission(
  headroomGb: number,
  swapUsedGb: number | null,
  swapRisingFast: boolean,
  level: RamPressureLevel,
  limits: RamLimits,
) {
  // 69191: there is no policy-off bypass. A single limit set to 0 is skipped by the checks below.
  const rising = limits.swapRiseThresholdGb > 0 && swapRisingFast;
  const minimum = Math.max(limits.optionalLoadHeadroomGb, limits.highHeadroomGb, limits.emergencyReserveGb);
  if (swapUsedGb === null && (limits.sustainedSwapThresholdGb > 0 || limits.swapRiseThresholdGb > 0)) {
    return {
      heavyWorkAllowed: false,
      admissionState: "wait" as const,
      trigger: "telemetry" as const,
      reason: "Swap telemetry is unavailable; optional loads are waiting for a complete safety sample.",
    };
  }
  if (headroomGb < limits.highHeadroomGb || headroomGb < limits.emergencyReserveGb) {
    return {
      heavyWorkAllowed: false,
      admissionState: "wait" as const,
      trigger: "headroom" as const,
      reason: `Memory headroom is ${headroomGb.toFixed(2)} GB; optional loads require at least ${minimum.toFixed(2)} GB.`,
    };
  }
  if (swapUsedGb !== null && hasActiveSustainedSwap(headroomGb, swapUsedGb, rising, limits)) {
    const pressure = rising ? "rising quickly" : "accompanied by low memory headroom";
    return {
      heavyWorkAllowed: false,
      admissionState: "wait" as const,
      trigger: "swap" as const,
      reason: `Swap is ${swapUsedGb.toFixed(2)} GB and ${pressure}. Optional loads are waiting.`,
    };
  }
  if (rising) {
    return {
      heavyWorkAllowed: false,
      admissionState: "wait" as const,
      trigger: "swap-trend" as const,
      reason: `Swap is rising quickly; it increased by at least ${limits.swapRiseThresholdGb} GB in the last minute.`,
    };
  }
  if (headroomGb < limits.optionalLoadHeadroomGb) {
    return {
      heavyWorkAllowed: false,
      admissionState: "caution" as const,
      trigger: "headroom" as const,
      reason: `Memory headroom is ${headroomGb.toFixed(2)} GB; optional loads require at least ${minimum.toFixed(2)} GB.`,
    };
  }
  if (level === "high" || level === "critical") {
    return {
      heavyWorkAllowed: false,
      admissionState: "wait" as const,
      trigger: "telemetry" as const,
      reason: `Memory pressure is ${level}; optional loads are waiting for a safer sample.`,
    };
  }
  return {
    heavyWorkAllowed: true,
    admissionState: "allow" as const,
    trigger: "none" as const,
    reason: `Optional loads allowed: ${headroomGb.toFixed(2)} GB headroom and swap is not rising quickly.`,
  };
}

async function sampleOwned(): Promise<RamPoliceStatus> {
  const totalGb = gb(os.totalmem());
  const headroom = await memoryHeadroomPercent();
  const headroomPct = Number(headroom.percent.toFixed(1));
  const headroomGb = Number(((totalGb * headroomPct) / 100).toFixed(3));
  const usedGb = Number(Math.max(0, totalGb - headroomGb).toFixed(3));
  const policyPressurePct = Number((100 - headroomPct).toFixed(1));
  const swap = await swapUsage();
  const {temperature, performance} = await hardwareUsage();
  const {ram: {limits, adaptive}} = await getRuntimePreferences().catch(() => getCachedRuntimePreferences());
  const trend = swapTrend(history, Date.now(), swap.usedGb, limits.swapRiseThresholdGb);
  const level = classifyRamPressure(headroomGb, totalGb, swap.usedGb, trend.risingFast, limits);
  const runtime = localMlxProvider.status();
  const admission = evaluateRamAdmission(headroomGb, swap.usedGb, trend.risingFast, level, limits);
  observeParallelReplyMemory(headroomGb, Math.max(limits.highHeadroomGb, limits.emergencyReserveGb),
    admission.heavyWorkAllowed);

  const point: RamSample = {
    ...(performance ? {performance} : {}),
    at: new Date().toISOString(),
    totalGb,
    headroomGb,
    usedGb,
    policyPressurePct,
    swapUsedGb: swap.usedGb,
    swapDeltaGb: trend.deltaGb,
    swapRisingFast: trend.risingFast,
    level,
  };
  history = [...history, point].slice(-HISTORY_LIMIT);

  lastStatus = {
    sampledAt: point.at,
    platform: `${process.platform} ${os.arch()}`,
    totalGb,
    headroomGb,
    usedGb,
    headroomPct,
    policyPressurePct,
    pressureLevel: level,
    swapDeltaGb: trend.deltaGb,
    swapRisingFast: trend.risingFast,
    swap,
    temperature,
    policy: {
      adaptive,
      ...limits,
      swapRisingFast: trend.risingFast,
      trigger: admission.trigger,
      admissionState: admission.admissionState,
      heavyWorkAllowed: admission.heavyWorkAllowed,
      reason: admission.reason,
    },
    runtime: {
      loaded: runtime.loaded,
      model: runtime.model,
      activeMode: runtime.activeMode ?? null,
      mainResidency: runtime.loaded ? "hot" : "off",
      reasoningResidency: runtime.loaded ? "shared-hot" : "off",
      lastInferencePeakGb: runtime.lastInferencePeakGb ?? null,
      lastGenerationTps: runtime.lastGenerationTps ?? null,
    },
    sources: { headroom: headroom.source },
    history,
  };

  if (!lastStatus) throw new Error("RAM Police did not produce a status sample.");
  return lastStatus;
}

export function status(): RamPoliceStatus | null {
  return lastStatus;
}

export async function sample(): Promise<RamPoliceStatus> {
  const ownership = ordinaryOperations.acquire();
  if (!ownership) {
    if (lastStatus) return lastStatus;
    throw new Error("RAM sample admission is closed.");
  }
  // RAM status does not write canonical files and does not dirty an OFF marker.
  try { return await sampleOwned(); } finally { ownership.release(); }
}

async function monitorSample() {
  const ownership = ordinaryOperations.acquireBackground();
  if (!ownership) return lastStatus;
  try { return await sampleOwned(); } finally { ownership.release(); }
}
export async function ensureMonitor() {
  const generation = monitorGeneration, epoch = ordinaryOperations.backgroundGeneration();
  const result = await monitorSample();
  if (generation !== monitorGeneration || !ordinaryOperations.isBackgroundCurrent(epoch)) return result;
  if (!monitor) {
    monitor = setInterval(() => {
      if (generation === monitorGeneration && ordinaryOperations.isBackgroundCurrent(epoch)) void monitorSample().catch(() => undefined);
    }, SAMPLE_INTERVAL_MS);
    monitor.unref();
  }
  return result;
}
export function stopMonitor() {
  monitorGeneration++;
  if (monitor) clearInterval(monitor);
  monitor = null;
}

export function developmentPolicy() {
  return defaultRamLimits(os.totalmem() / 1024 ** 3);
}
