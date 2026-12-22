/** t2079: GPU activity and system power for the Models page, read from the RAM Police poll it already makes.
 *  /ram-police/status carries the collector's samples in history[].performance ({at, values}); this reads the newest
 *  valid value per metric. No request of its own. Same rules as the server's system.performance: 5 s samples,
 *  stale after 15 s, invalid or missing values never shown. */
import type {RamPoliceStatus} from './ramPoliceApi';

export type PerformanceReading = {value: number; at: number; stale: boolean} | null;
export const PERFORMANCE_STALE_AFTER_MS = 15_000;
const LIMITS = {gpuActivityPct: 100, systemPowerWatts: 10_000} as const;

function newest(history: readonly unknown[], key: keyof typeof LIMITS, now: number): PerformanceReading {
  for (let i = history.length - 1; i >= 0; i--) {
    const performance = (history[i] as {performance?: {at?: unknown; values?: Record<string, unknown>}} | null)?.performance;
    const at = performance?.at, value = performance?.values?.[key];
    if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0 || at > now) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > LIMITS[key]) continue;
    return {value, at, stale: now - at > PERFORMANCE_STALE_AFTER_MS};
  }
  return null;
}

export function readModelsPerformance(ram: Pick<RamPoliceStatus, 'history'> | null, now: number): {gpu: PerformanceReading; power: PerformanceReading} {
  const history = Array.isArray(ram?.history) ? ram.history : [];
  return {gpu: newest(history, 'gpuActivityPct', now), power: newest(history, 'systemPowerWatts', now)};
}

export function performanceAge(reading: PerformanceReading, now: number): string {
  if (!reading) return 'Waiting for the sensor';
  const seconds = Math.max(0, Math.round((now - reading.at) / 1000));
  return `Updated ${seconds}s ago`;
}
