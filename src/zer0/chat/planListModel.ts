import {PLAN_LIST_COPY} from './planListCopy';

/** Loose observation shapes — bind to task.plan; tolerate older/partial servers. */
export type PlanItemObs = {
  n: number;
  text: string;
  check?: string;
  engine: {edits: number; runs: number};
  engineSummary: string;
  checkPassed: boolean;
  testStatus?: 'passed' | 'failed' | 'did-not-run';
  skipped: boolean;
  /** Optional server reason for a skipped item (prefer when present). */
  reason?: string;
};

export type PlanObs = {
  revisions: number;
  items: PlanItemObs[];
  skippedCount: number;
  finishedWithoutCheck: boolean;
  finishedSummary?: string;
};

export type TaskWithPlan = {plan?: PlanObs | null} | null | undefined;

/** Hide when plan absent or items empty (Design ACCEPT). */
export function shouldShowPlanList(task: TaskWithPlan): boolean {
  const plan = task?.plan;
  if (!plan || typeof plan !== 'object') return false;
  if (!Array.isArray(plan.items) || plan.items.length === 0) return false;
  return true;
}

export function planFromTask(task: TaskWithPlan): PlanObs | null {
  if (!shouldShowPlanList(task)) return null;
  return task!.plan as PlanObs;
}

/** Prefer server reason string when present; else Design label Skipped. */
export function planItemSkippedLabel(item: PlanItemObs): string {
  if (typeof item.reason === 'string' && item.reason.trim()) return item.reason.trim();
  return PLAN_LIST_COPY.skipped;
}

/** Prefer server finishedSummary; else sealed Design string when finishedWithoutCheck. */
export function planFinishedSummary(plan: PlanObs | null | undefined): string | null {
  if (!plan) return null;
  if (!plan.finishedWithoutCheck && !plan.finishedSummary) return null;
  if (typeof plan.finishedSummary === 'string' && plan.finishedSummary.trim()) {
    return plan.finishedSummary.trim();
  }
  if (plan.finishedWithoutCheck) return PLAN_LIST_COPY.finishedWithoutCheck;
  return null;
}

/** Prefer server engineSummary; fall back to sealed "No actions recorded". */
export function planEngineLine(item: PlanItemObs): string {
  if (typeof item.engineSummary === 'string' && item.engineSummary.trim()) {
    return item.engineSummary.trim();
  }
  return PLAN_LIST_COPY.noActions;
}
