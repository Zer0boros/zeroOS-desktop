export const RAM_LIMIT_KEYS = [
  'emergencyReserveGb', 'highHeadroomGb', 'optionalLoadHeadroomGb',
  'sustainedSwapThresholdGb', 'swapRiseThresholdGb',
] as const;
export type RamLimitKey = typeof RAM_LIMIT_KEYS[number];
export type RamLimits = Record<RamLimitKey, number>;
/** Only the admin launch override ZEROOS_PARALLEL_REPLIES can select serial/off (69191 R2). */
export type ParallelRepliesMode = 'auto' | 'serial' | 'off';

export type RuntimePreferencesPatch =
  | {ram: {adaptive?: boolean; thresholds?: Partial<RamLimits> | null}}
  | {imageIdleUnloadEnabled: boolean};

export type RuntimePreferencesView = {
  ram: {
    totalGb: number;
    /** 69191: ON = limits follow installed RAM (the defaults table); OFF = Manual, the saved values apply.
     *  RAM Police enforces the resolved limits in both modes; there is no policy-off state. */
    adaptive: boolean;
    limits: RamLimits;
    defaults: RamLimits;
  };
  imageIdleUnloadEnabled: boolean;
};

// Each row gives installed GiB and the thresholds in RAM_LIMIT_KEYS order.
const RAM_DEFAULT_ROWS = [
  [16, [8 / 3, 4, 16 / 3, 2, 1 / 3]], // Preserve the existing small-machine profile.
  [24, [4, 6, 8, 6, 0.5]],
  [36, [4.5, 6.75, 9, 6, 0.5]],
  [64, [8, 9, 12, 6, 0.75]],
  [128, [8, 12, 16, 8, 1]],
  [256, [10, 16, 24, 12, 1]],
] as const;
const SMALL_RAM_FLOORS = [1, 1.5, 2, 0.5, 0.125] as const;

export function defaultRamLimits(totalGb: number): RamLimits {
  const upperIndex = RAM_DEFAULT_ROWS.findIndex(([installed]) => totalGb <= installed);
  let values: readonly number[];
  if (upperIndex === -1) {
    values = RAM_DEFAULT_ROWS[RAM_DEFAULT_ROWS.length - 1][1];
  } else if (upperIndex === 0) {
    const [installed, smallest] = RAM_DEFAULT_ROWS[0];
    values = smallest.map((value, index) => Math.max(SMALL_RAM_FLOORS[index], value * totalGb / installed));
  } else {
    const [lowerRam, lower] = RAM_DEFAULT_ROWS[upperIndex - 1];
    const [upperRam, upper] = RAM_DEFAULT_ROWS[upperIndex];
    const fraction = (totalGb - lowerRam) / (upperRam - lowerRam);
    values = lower.map((value, index) => value + fraction * (upper[index] - value));
  }
  return Object.fromEntries(RAM_LIMIT_KEYS.map((key, index) => [key, Math.round(values[index] * 100) / 100])) as RamLimits;
}

/**
 * 206 fix 4 (Owner, plan item 4): the one model-load rule. A model may load when its size plus this reserve fits in
 * the memory given: free memory for a load, installed memory for the Models page "Fits". The reserve is the emergency
 * reserve of the table above ("Always keep free", memory kept for the Mac itself), so it is set per Mac size: 4 GB on a
 * 24 GB Mac. A reading without a usable emergency reserve falls back to the larger pre-206 reserve, never to less.
 */
export function modelLoadReserveGb(limits: Partial<RamLimits>): number {
  const emergency = limits.emergencyReserveGb;
  if (typeof emergency === 'number' && Number.isFinite(emergency) && emergency >= 0) return emergency;
  const older = [limits.optionalLoadHeadroomGb, limits.highHeadroomGb]
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0);
  return older.length ? Math.max(...older) : Number.NaN;
}

/** True only when every number is readable and `needGb` plus the reserve stays within `memoryGb`. */
export function modelFitsWithReserve(needGb: number, memoryGb: number, limits: Partial<RamLimits>): boolean {
  const reserve = modelLoadReserveGb(limits);
  if (![needGb, memoryGb, reserve].every(Number.isFinite) || needGb < 0) return false;
  return memoryGb - needGb >= reserve;
}

/** macOS can retain swap after pressure subsides. A sustained amount alone does not block when there is enough
 *  headroom and swap is stable. (Moved here unchanged from server/ramPolice.ts for the shared load rule.) */
export function hasActiveSustainedSwap(headroomGb: number, swapUsedGb: number | null, swapRisingFast: boolean, limits: RamLimits): boolean {
  const headroom = limits.optionalLoadHeadroomGb || limits.highHeadroomGb || limits.emergencyReserveGb;
  return limits.sustainedSwapThresholdGb > 0 && swapUsedGb !== null && swapUsedGb >= limits.sustainedSwapThresholdGb
    && (swapRisingFast || headroomGb < headroom);
}

export type ModelLoadReading = {
  headroomGb: number;
  swapRisingFast?: boolean;
  swap?: {usedGb: number | null};
  policy: Partial<RamLimits>;
};

/**
 * 206 fix 4: RAM Police's verdict for loading a model of a known size. Memory uses the shared "model + reserve" rule
 * instead of the optional-load headroom (8 GB on a 24 GB Mac), which a load may go below.
 * Swap (review F1): swap rising fast refuses; heavy steady swap refuses only when the load would also leave less than
 * the same per-Mac reserve. "unconfirmed" means the reading cannot show that the load is safe.
 */
export function modelLoadAdmission(ram: ModelLoadReading, needGb: number): 'fits' | 'short' | 'swap' | 'unconfirmed' {
  const policy = ram.policy ?? {};
  const sustained = policy.sustainedSwapThresholdGb ?? 0, rise = policy.swapRiseThresholdGb ?? 0;
  const swapUsedGb = ram.swap?.usedGb ?? null;
  if (!Number.isFinite(ram.headroomGb) || !Number.isFinite(needGb) || needGb <= 0) return 'unconfirmed';
  if (swapUsedGb === null && (sustained > 0 || rise > 0)) return 'unconfirmed';
  if (!Number.isFinite(modelLoadReserveGb(policy))) return 'unconfirmed';
  const fits = modelFitsWithReserve(needGb, ram.headroomGb, policy);
  if (rise > 0 && ram.swapRisingFast === true) return 'swap';
  if (sustained > 0 && swapUsedGb !== null && swapUsedGb >= sustained && !fits) return 'swap';
  return fits ? 'fits' : 'short';
}

/**
 * 206 review F2: whether Coding Agent work waits for memory. It waits when RAM Police says "critical", or "high"
 * because swap is rising fast or free memory is below the per-Mac model reserve. A "high" level caused only by a loaded
 * model that still leaves that reserve free does not stop the next task. An unreadable reading waits.
 */
export function codingWorkMemoryBlocked(status: {
  pressureLevel?: string; headroomGb?: number; swapRisingFast?: boolean; policy?: Partial<RamLimits>;
}): boolean {
  if (status.pressureLevel === 'critical') return true;
  if (status.pressureLevel !== 'high') return false;
  if (status.swapRisingFast === true) return true;
  const reserve = modelLoadReserveGb(status.policy ?? {});
  const headroom = status.headroomGb;
  return !(typeof headroom === 'number' && Number.isFinite(headroom) && Number.isFinite(reserve) && headroom >= reserve);
}
