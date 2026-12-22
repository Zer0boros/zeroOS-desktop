/**
 * B11 (L8) continue with n more steps and Owner-approved action tolerance.
 *
 * Owns: Continue-with-N admission helpers (moreSteps parse, step-budget eligibility,
 * observation offer), and the durable tolerance contract ARE will apply inside the
 * build loop. Refusals are journaled steps, not retries; there is no remaining-tries meter.
 *
 * ARE B11 wires evaluateActionTolerance into codingBuild.ts; this file stays the contract source.
 * Does NOT own: the Mac/Screens "Continue with N more steps" control.
 *
 * Caps never exceed BUILD_LIMITS.steps (a tightener only). continueMoreStepsMax is the
 * numeric twin of BUILD_LIMITS.steps (200) so this module can load without a circular
 * init when codingBuild.ts imports evaluateActionTolerance (ARE B11 wire).
 */
export const BUILD_ACTION_TOLERANCE = Object.freeze({
  /** Up to this many invalid actions in a row are journaled as "refused, no effect". */
  invalidInRowFeedback: 2,
  /** The 3rd invalid action in a row → Needs-you (reasonCode invalid_streak). */
  invalidInRowNeedsYou: 3,
  /** At most this many invalid actions per task; the next one STOP the task. */
  invalidPerTask: 6,
  /** 2 out-of-folder attempts STOP the task (not Needs-you). */
  outOfFolderStop: 2,
  /**
   * Default N when Continue-with-more-steps omits moreSteps after a step_budget stop.
   * Chosen as a small Owner-approved increment, well under BUILD_LIMITS.steps.
   */
  continueMoreStepsDefault: 20,
  /** Must stay equal to BUILD_LIMITS.steps; hardcoded to avoid circular module init. */
  continueMoreStepsMax: 200,
  continueMoreStepsMin: 1,
});

export type ActionRefusalKind = 'invalid' | 'out_of_folder';

/** Journaled step fields the helper can read. ARE may pass refusalKind/signature explicitly. */
export type ToleranceStep = {
  action: string;
  outcome: string;
  summary?: string;
  /** Stable signature of the model action (action + path/argv/body). */
  signature?: string;
  refusalKind?: ActionRefusalKind;
};

export type ToleranceVerdict =
  | { action: 'feedback'; detail: 'refused_no_effect' }
  | { action: 'needs_you'; reasonCode: 'invalid_streak' | 'repeated_refusal' }
  | { action: 'stop'; reason: 'invalid_per_task' | 'out_of_folder' };

function stepRefusalKind(step: ToleranceStep): ActionRefusalKind | null {
  if (step.outcome !== 'refused') return null;
  if (step.refusalKind === 'out_of_folder' || step.refusalKind === 'invalid') return step.refusalKind;
  if (typeof step.summary === 'string' && /BUILD_SCOPE/.test(step.summary)) return 'out_of_folder';
  if (step.action === 'INVALID') return 'invalid';
  return null;
}

/**
 * Classify one incoming refused action against already-journaled steps.
 *
 * Precedence: 2 out-of-folder → STOP; more than 6 invalids per task → STOP;
 * same refused signature repeated → Needs-you; 3rd invalid in a row → Needs-you;
 * otherwise journal as "refused, no effect" (no remaining-tries meter).
 *
 * Does not replace the existing 3-strike invalid-argv stop or the loop-fix
 * "3 identical final check results" stop (both stay in codingBuild.ts).
 *
 * ARE call site (ask): after journaling is possible without throwing on the
 * first invalid / first out-of-folder, call this with the current steps and
 * the incoming refusal; then feedback → keep looping, needs_you →
 * pauseCodingBuildNeedsYou, stop → terminal stop.
 */
export function evaluateActionTolerance(
  history: ReadonlyArray<ToleranceStep>,
  incoming: { kind: ActionRefusalKind; signature: string },
): ToleranceVerdict {
  const priorKinds = history.map(stepRefusalKind);
  const outOfFolder = priorKinds.filter(k => k === 'out_of_folder').length + (incoming.kind === 'out_of_folder' ? 1 : 0);
  if (outOfFolder >= BUILD_ACTION_TOLERANCE.outOfFolderStop) return { action: 'stop', reason: 'out_of_folder' };

  const invalidCount = priorKinds.filter(k => k !== null).length + 1;
  if (invalidCount > BUILD_ACTION_TOLERANCE.invalidPerTask) return { action: 'stop', reason: 'invalid_per_task' };

  if (incoming.signature && history.some(s => s.outcome === 'refused' && s.signature === incoming.signature)) {
    return { action: 'needs_you', reasonCode: 'repeated_refusal' };
  }

  let streak = 1;
  for (let i = history.length - 1; i >= 0; i--) {
    if (stepRefusalKind(history[i]) !== null) streak++;
    else break;
  }
  if (streak >= BUILD_ACTION_TOLERANCE.invalidInRowNeedsYou) return { action: 'needs_you', reasonCode: 'invalid_streak' };
  return { action: 'feedback', detail: 'refused_no_effect' };
}

/** Parse Owner-supplied N for Continue with more steps. */
export function parseMoreSteps(value: unknown, options: { defaultIfOmitted?: boolean } = {}): number {
  if (value === undefined || value === null) {
    if (options.defaultIfOmitted) return BUILD_ACTION_TOLERANCE.continueMoreStepsDefault;
    throw new Error('Continue with more steps requires an explicit moreSteps count.');
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error('moreSteps must be a safe integer.');
  if (value < BUILD_ACTION_TOLERANCE.continueMoreStepsMin || value > BUILD_ACTION_TOLERANCE.continueMoreStepsMax) {
    throw new Error(`moreSteps must be ${BUILD_ACTION_TOLERANCE.continueMoreStepsMin}–${BUILD_ACTION_TOLERANCE.continueMoreStepsMax}.`);
  }
  return value;
}

export type BudgetContinueTask = {
  status: string;
  worktreePath?: string;
  build?: { stopReason?: string };
};

/**
 * Settled step-budget failure with a retained worktree. Continue-with-N may
 * reuse the Continue successor path without first inventing an interruption
 * record (so the step_budget stop reason stays visible).
 */
export function isBudgetContinueEligible(task: BudgetContinueTask): boolean {
  return task.status === 'failed'
    && task.build?.stopReason === 'step_budget'
    && typeof task.worktreePath === 'string'
    && task.worktreePath.length > 0;
}

export type ContinueWithMoreStepsView = { offered: true; defaultSteps: number; maxSteps: number };

/** Observation offer for Mac/Screens. Absent when not a step-budget head. */
export function continueWithMoreStepsView(
  task: BudgetContinueTask,
  options: { hasSuccessor: boolean },
): ContinueWithMoreStepsView | undefined {
  if (!isBudgetContinueEligible(task) || options.hasSuccessor) return undefined;
  return {
    offered: true,
    defaultSteps: BUILD_ACTION_TOLERANCE.continueMoreStepsDefault,
    maxSteps: BUILD_ACTION_TOLERANCE.continueMoreStepsMax,
  };
}
