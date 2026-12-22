/**
 * Chat Restore guidance shared by zeroOS web and ZER0 (RESTORE-GUIDANCE-01). Presentation only: the Supervisor
 * still decides clock authority, the 30-day recovery deadline, permissions and every refusal.
 */
/** Exact server refusals (server/purgeClock.ts requireTime; server/conversations.ts transitionConversation). */
export const RESTORE_CLOCK_REFUSAL = 'Confirm the computer clock in Recently Deleted before deciding recovery expiry.';
export const RESTORE_EXPIRED_REFUSAL = 'Recovery deadline passed; pending permanent deletion.';

const CLOCK_REASON = 'Restore is paused because the clock on this computer hasn’t been confirmed since zeroOS last started.';
export type RestoreAudience = 'admin' | 'member' | 'zer0';
export const RESTORE_CLOCK_GUIDANCE: Record<RestoreAudience, string> = {
  admin: `${CLOCK_REASON} Open System → Recovery, choose Review current time and confirm it on this computer, then restore again.`,
  member: `${CLOCK_REASON} Only the Admin can confirm it, in zeroOS → System → Recovery. Ask them, then restore again.`,
  zer0: `${CLOCK_REASON} The Admin can confirm it in zeroOS in the browser: System → Recovery → Review current time, while zeroOS is running. Then restore again.`,
};
export const RESTORE_EXPIRED_GUIDANCE = 'This chat was deleted more than 30 days ago. Its recovery period has ended, so it can’t be restored and is waiting to be permanently deleted.';

/** Translates only the two exact Restore refusals; every other message, including a stale-workspace conflict, is unchanged. */
export function restoreRefusalGuidance(message: string | null | undefined, audience: RestoreAudience): string | null {
  if (message === RESTORE_CLOCK_REFUSAL) return RESTORE_CLOCK_GUIDANCE[audience];
  if (message === RESTORE_EXPIRED_REFUSAL) return RESTORE_EXPIRED_GUIDANCE;
  return message ?? null;
}
