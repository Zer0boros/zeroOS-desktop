import type {PerformanceMetricId, PerformanceTelemetry} from '../shared/contracts/helper2Rb3.js';

export type PerformanceSample = {at: number; values: Partial<Record<PerformanceMetricId, number>>};
const SPEC: Record<PerformanceMetricId, {unit: '%' | '°C' | 'GiB' | 'W'; max: number}> = {
  cpuActivityPct: {unit: '%', max: 100}, gpuActivityPct: {unit: '%', max: 100},
  cpuTemperatureC: {unit: '°C', max: 150}, gpuTemperatureC: {unit: '°C', max: 150},
  ramTotalGiB: {unit: 'GiB', max: Number.MAX_SAFE_INTEGER / 1024 ** 3},
  ramUsedGiB: {unit: 'GiB', max: Number.MAX_SAFE_INTEGER / 1024 ** 3},
  ramUsedPct: {unit: '%', max: 100}, systemPowerWatts: {unit: 'W', max: 10000},
};
const record = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const valid = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;
const round = (v: number) => Math.round(v * 1000) / 1000;

/** Decode only documented macmon fields; never use cpu_usage_pct/scaled aliases as active use.
 * at is the collector's command-start time, conservatively including its bounded sampling delay. */
export function parsePerformanceSample(raw: unknown, at: number): PerformanceSample {
  const data = record(raw), temp = record(data.temp), memory = record(data.memory);
  const values: PerformanceSample['values'] = {};
  for (const [key, value] of [['cpuActivityPct', data.cpu_active_ratio], ['gpuActivityPct', data.gpu_active_ratio]] as const)
    if (valid(value, 1)) values[key] = round(value * 100);
  for (const [key, value] of [['cpuTemperatureC', temp.cpu_temp_avg], ['gpuTemperatureC', temp.gpu_temp_avg], ['systemPowerWatts', data.sys_power]] as const)
    if (valid(value, SPEC[key].max)) values[key] = round(value);
  const total = memory.ram_total, used = memory.ram_usage;
  if (Number.isSafeInteger(total) && valid(total, Number.MAX_SAFE_INTEGER) && total > 0 && Number.isSafeInteger(used) && valid(used, total)) {
    values.ramTotalGiB = round(total / 1024 ** 3);
    values.ramUsedGiB = round(used / 1024 ** 3);
    values.ramUsedPct = round(used / total * 100);
  }
  return {at, values};
}

/** No I/O or retained state. ramPolice owns the bounded input history. Unknown values never escape.
 * Missing latest values keep only an explicitly aged observation; no fabricated zero or fresh timestamp. */
export function buildPerformanceTelemetry(samples: readonly PerformanceSample[], now: number): PerformanceTelemetry | undefined {
  if (!Number.isSafeInteger(now) || now < 0) return undefined;
  const recent = samples.filter(s => Number.isSafeInteger(s.at) && s.at >= 0 && s.at <= now && now - s.at <= 600000)
    .sort((a, b) => a.at - b.at).slice(-120);
  const metrics: PerformanceTelemetry['metrics'] = {};
  for (const key of Object.keys(SPEC) as PerformanceMetricId[]) {
    const seen = new Map<number, number>();
    for (const sample of recent) {
      const value = record(sample.values)[key];
      if (valid(value, SPEC[key].max)) seen.set(sample.at, value);
    }
    if (!seen.size) continue;
    const entries = [...seen], [observedAt, value] = entries[entries.length - 1], values = [...seen.values()];
    metrics[key] = {value, unit: SPEC[key].unit, observedAt, stale: now - observedAt > 15000,
      minimum: Math.min(...values), peak: Math.max(...values), from: entries[0][0], samples: entries.length};
  }
  if (!Object.keys(metrics).length) return undefined;
  return {version: 1, source: 'macmon', nominalIntervalMs: 5000, staleAfterMs: 15000,
    window: {maxSamples: 120, maxAgeMs: 600000, scope: 'process'}, metrics};
}
