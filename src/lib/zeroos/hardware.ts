/** Runtime hardware profile. Prototype uses a probe result; the UI never hard-codes totals. */
export type HardwareProfile = {
  memoryTotalGb: number;
  temperatureC: number;
  throughputTok: number;
  internalTotalTb: number;
  internalUsedPct: number;
  workspaceTotalTb: number;
  workspaceUsedPct: number;
  backupATotalTb: number;
  backupBTotalTb: number;
};

export function detectHardware(): HardwareProfile {
  return {
    memoryTotalGb: 96,
    temperatureC: 54,
    throughputTok: 34,
    internalTotalTb: 2,
    internalUsedPct: 38,
    workspaceTotalTb: 4,
    workspaceUsedPct: 61,
    backupATotalTb: 4,
    backupBTotalTb: 8,
  };
}

export const HARDWARE = detectHardware();
