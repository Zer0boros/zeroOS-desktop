/**
 * B18 return-context copy — Design ACCEPT (fold before seal).
 * R-SIMPLECOPY. No Mac/device/Owner words. No new Apply/Approve buttons.
 */
export const RETURN_CONTEXT_COPY = {
  /** `Ready since {relative}.` Relatives: a moment ago · N min ago · N hours ago · N days ago. */
  readySince: (relative: string) => `Ready since ${relative}.`,
  /** Session-gap banner only. */
  away: 'While you were away, this became Ready.',
  /** Helper throw / format failure. Never raw errors. */
  error: "Ready details aren't working. Contact your Admin.",
  relatives: {
    moment: 'a moment ago',
    min: (n: number) => `${n} min ago`,
    hours: (n: number) => `${n} hours ago`,
    days: (n: number) => `${n} days ago`,
  },
} as const;
