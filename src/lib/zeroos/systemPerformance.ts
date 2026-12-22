import type { RamSample } from "./ramPoliceApi";

export const HISTORY_MS = 10 * 60_000;
export const STALE_MS = 15_000;

const metrics = [
  { key: "cpuActivityPct", label: "CPU activity", unit: "%", max: 100 },
  { key: "gpuActivityPct", label: "GPU activity", unit: "%", max: 100 },
  { key: "systemPowerWatts", label: "System power", unit: "W", max: 10_000 },
  { key: "cpuTemperatureC", label: "CPU temperature", unit: "°C", max: 150 },
  { key: "gpuTemperatureC", label: "GPU temperature", unit: "°C", max: 150 },
  { key: "usedGb", label: "Memory used", unit: "GiB", max: Number.MAX_SAFE_INTEGER },
  { key: "headroomGb", label: "Estimated memory headroom", unit: "GiB", max: Number.MAX_SAFE_INTEGER },
  { key: "swapUsedGb", label: "Swap used", unit: "GiB", max: Number.MAX_SAFE_INTEGER },
] as const;

export function systemPerformance(history: readonly RamSample[], now: number) {
  return metrics.flatMap(metric => {
    const readings = new Map<number, number | null>();
    for (const sample of history) {
      const key = metric.key;
      const hostMemory = key === "usedGb" || key === "headroomGb" || key === "swapUsedGb";
      const collectedAt = Date.parse(sample?.at);
      const timestamp = hostMemory ? collectedAt : sample?.performance?.at ?? collectedAt;
      if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) || timestamp < now - HISTORY_MS || timestamp > now) continue;
      const value = hostMemory ? sample?.[key] : sample?.performance?.at === timestamp ? sample.performance.values?.[key] : null;
      const valid = typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= metric.max;
      if (valid || !readings.has(timestamp)) readings.set(timestamp, valid ? value : null);
    }
    const points: { at: number; value: number | null }[] = [];
    const observed: { at: number; value: number }[] = [];
    for (const [at, value] of [...readings].sort((a, b) => a[0] - b[0])) {
      const previous = points.at(-1);
      if (previous && at - previous.at > STALE_MS) points.push({ at: previous.at + STALE_MS, value: null });
      points.push({ at, value });
      if (value !== null) observed.push({ at, value });
    }
    const last = observed.at(-1);
    if (!last) return [];
    const values = observed.map(sample => sample.value);
    return [{ ...metric, points, last, low: Math.min(...values), high: Math.max(...values), stale: now - last.at > STALE_MS }];
  });
}
