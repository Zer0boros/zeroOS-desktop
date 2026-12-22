export type RecoveryClockStatus = {
  confirmationRequired: boolean;
  fault: string | null;
  eligibilityTime?: number | null;
  maintenanceFault?: string | null;
};

export async function loadRecoveryClockStatus(): Promise<RecoveryClockStatus> {
  const response = await fetch('http://127.0.0.1:8787/lifecycle/purge-clock', {
    credentials: 'include', cache: 'no-store',
  });
  const payload = await response.json() as { ok?: boolean; data?: RecoveryClockStatus; error?: { message?: string } };
  if (!response.ok || !payload.ok || !payload.data) throw new Error(payload.error?.message ?? 'Clock status is unavailable.');
  return payload.data;
}

export const ADMIN_TIME_REQUIRED = 'Recovery timing has not been verified for this session. An administrator must verify system time before this item can be restored.';
export const CLOCK_STATUS_UNAVAILABLE = 'Recovery timing status is unavailable. Check the local Supervisor and try again.';

export async function recoveryTimingBlock(): Promise<string | null> {
  try {
    const status = await loadRecoveryClockStatus();
    if (typeof status.confirmationRequired !== 'boolean' ||
      (status.fault !== null && typeof status.fault !== 'string')) return CLOCK_STATUS_UNAVAILABLE;
    return status.confirmationRequired || status.fault !== null ? ADMIN_TIME_REQUIRED : null;
  } catch {
    return CLOCK_STATUS_UNAVAILABLE;
  }
}
