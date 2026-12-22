/**
 * B6 plan list — Design ACCEPT copy (Screens web).
 * Prefer server reason / engineSummary / finishedSummary when present.
 * R-SIMPLECOPY: one Admin line only on error paths.
 */
export const PLAN_LIST_COPY = {
  heading: 'Plan',
  finishedWithoutCheck: 'Finished without a check',
  skipped: 'Skipped',
  noActions: 'No actions recorded',
  error: "Plan isn't working. Contact your Admin.",
  passed: 'Passed',
} as const;
