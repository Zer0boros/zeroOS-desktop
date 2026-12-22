import type {RuntimePreferencesView} from '../../shared/contracts/runtimePreferences.js';

// Closed integral bound for the native setup frame and the health receipt.
export const MAX_OMLX_MEMORY_GIB = 1024;
export const OMLX_REQUEST_ALLOWANCE_GIB = 2;

export function omlxWorkerMemoryGiB({totalGb, limits}: Pick<RuntimePreferencesView['ram'], 'totalGb' | 'limits'>): number {
  if (!Number.isFinite(totalGb) || totalGb < 0) return 0;
  const reserve = Math.max(limits.optionalLoadHeadroomGb, limits.highHeadroomGb, limits.emergencyReserveGb);
  // Preserve space for a direct-runtime request while the sidecar owns its own ceiling.
  const outsideAllowance = OMLX_REQUEST_ALLOWANCE_GIB;
  return Math.max(0, Math.min(MAX_OMLX_MEMORY_GIB, Math.floor(totalGb - reserve - outsideAllowance)));
}
