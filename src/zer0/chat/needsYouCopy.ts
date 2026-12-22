/**
 * B8 Needs-you / steer — Screens (web) copy.
 * Prefer server reason / option labels / pendingDelivery.chip when present.
 * Design ACCEPT (Nov 19): strings below are sealed for this lane.
 */
export const NEEDS_YOU_COPY = {
  title: 'Needs you',
  confirm: 'Continue with this choice?',
  cardError: "Needs you isn't working. Contact your Admin.",
  steerError: "Steer isn't working. Contact your Admin.",
  change: 'Change',
  cancel: 'Cancel',
  placeholderWhileRunning: 'Add a steer…',
  /** Client fallbacks only when server reason is missing. */
  reasonFallback: (code: string | undefined): string => {
    switch (code) {
      case 'three_strike':
      case 'repeated_refusal':
        return "The same step didn't work three times. Choose how to continue.";
      case 'unclear':
        return 'Not clear what to build. Pick a direction.';
      case 'steer_now':
        return 'The current step was cancelled. Review what comes next.';
      case 'owner_pause':
      default:
        return 'Paused. Choose how to continue.';
    }
  },
  /** Client fallbacks only when server options are missing/empty. */
  optionFallbacks: [
    { id: 'continue', label: 'Continue' },
    { id: 'change_direction', label: 'Change direction' },
    { id: 'stop', label: 'Stop' },
    { id: 'pick_for_me', label: 'Pick for me' },
  ] as { id: string; label: string }[],
} as const;

/** BE-sealed chip strings (observation). Prefer pendingDelivery.chip from the server. */
export const STEER_CHIP_SEALED = [
  'Steers at next step',
  'Runs after this task',
  'Steer now',
] as const;
