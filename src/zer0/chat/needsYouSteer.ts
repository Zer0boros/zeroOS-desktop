/**
 * B8 Needs-you / steer — pure helpers for Screens (web).
 * Observation fields are optional (older servers degrade silently).
 */
import {NEEDS_YOU_COPY,STEER_CHIP_SEALED} from './needsYouCopy';

export type NeedsYouObs = {
  reasonCode?: string;
  reason?: string;
  options?: {id: string; label: string}[];
  pausedAt?: number;
};
export type PendingDeliveryObs = {
  id: string;
  text: string;
  mode: 'steer' | 'queue' | 'steer_now';
  predicted?: 'steer' | 'queue';
  predictionBasis?: string;
  flipped?: boolean;
  createdAt?: number;
  chip?: string;
  changeable: boolean;
};
export type TaskObs = {
  id?: string;
  status?: string;
  active?: boolean;
  needsYou?: NeedsYouObs | null;
  pendingDelivery?: PendingDeliveryObs | null;
  undo?: {state?: string} | null;
};

/** Show the Needs-you card only for needs_you status or a needsYou observation — never for undo-incomplete alone. */
export function shouldShowNeedsYouCard(task: TaskObs | null | undefined): boolean {
  if (!task) return false;
  if (task.needsYou) return true;
  return task.status === 'needs_you';
}

/** Chip only while pendingDelivery is present and changeable (or read-only steer_now while pending). Prefer hide when absent. */
export function shouldShowSteerChip(task: TaskObs | null | undefined): boolean {
  const p = task?.pendingDelivery;
  if (!p || typeof p !== 'object') return false;
  if (!p.id || typeof p.text !== 'string') return false;
  return true;
}

export function needsYouBody(task: TaskObs | null | undefined): string {
  const ny = task?.needsYou;
  const server = typeof ny?.reason === 'string' ? ny.reason.trim() : '';
  if (server) return server;
  return NEEDS_YOU_COPY.reasonFallback(ny?.reasonCode);
}

export function needsYouOptions(task: TaskObs | null | undefined): {id: string; label: string}[] {
  const opts = task?.needsYou?.options;
  if (Array.isArray(opts) && opts.length > 0) {
    return opts
      .filter(o => o && typeof o.id === 'string' && typeof o.label === 'string' && o.id && o.label)
      .map(o => ({id: o.id, label: o.label}));
  }
  return NEEDS_YOU_COPY.optionFallbacks.map(o => ({...o}));
}

/** Prefer server chip; fall back to sealed mode mapping. */
export function steerChipLabel(pending: PendingDeliveryObs | null | undefined): string {
  if (!pending) return '';
  const chip = typeof pending.chip === 'string' ? pending.chip.trim() : '';
  if ((STEER_CHIP_SEALED as readonly string[]).includes(chip)) return chip;
  if (pending.mode === 'queue') return 'Runs after this task';
  if (pending.mode === 'steer_now') return 'Steer now';
  return 'Steers at next step';
}

/** Change is hidden for steer_now / when !changeable (server throws on flip). */
export function steerChipChangeable(pending: PendingDeliveryObs | null | undefined): boolean {
  if (!pending) return false;
  if (pending.mode === 'steer_now') return false;
  return pending.changeable === true;
}

export function truncateSteerText(text: string, max = 80): string {
  const t = text.trim().replace(/\s+/g, ' ');
  if (t.length <= max) return t;
  return `${t.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** Active coding build id for steer while the task is running on screen. */
export function activeSteerTaskId(task: TaskObs | null | undefined, canStop: boolean): string | null {
  if (!canStop) return null;
  if (!task?.id || typeof task.id !== 'string') return null;
  if (task.active === false) return null;
  return task.id;
}
