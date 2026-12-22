import os from 'node:os';
import { parseParallelRepliesMode } from './runtimePreferences.js';

export const PARALLEL_REPLY_SETTING = 'ZEROOS_PARALLEL_REPLIES';
export const PARALLEL_REPLY_MEMORY = Object.freeze({ perReplyGb: 0.65, ceiling: 32 });
const GIB = 1024 ** 3;
let controlled: { setting: string; freeBytes: number } | undefined;
let memory: { freeBytes: number; at: number } | undefined;

export function parallelReplyLimit(setting: string | undefined, freeBytes: number): number {
  if ((setting ?? 'auto').trim().toLowerCase() !== 'auto') return 1;
  const slots = Math.floor(freeBytes / GIB / PARALLEL_REPLY_MEMORY.perReplyGb);
  return Number.isSafeInteger(slots) ? Math.max(1, Math.min(PARALLEL_REPLY_MEMORY.ceiling, slots)) : 1;
}
/** 69191 R2: replies are always Automatic (bounded by RAM Police). ZEROOS_PARALLEL_REPLIES is an admin-only
 *  launch escape hatch; no saved setting or UI control can change the mode. */
export function effectiveReplyMode(): 'auto' | 'serial' | 'off' {
  return parseParallelRepliesMode(controlled?.setting ?? process.env[PARALLEL_REPLY_SETTING]) ?? 'auto';
}
export function replyQueueEnabled(): boolean { return effectiveReplyMode() !== 'off'; }
/** A recent host RAM sample reports memory available to MLX, including reclaimable memory on macOS. */
export function observeParallelReplyMemory(headroomGb: number, remainingFloorGb: number, allowed: boolean) {
  if (Number.isFinite(headroomGb) && Number.isFinite(remainingFloorGb)) {
    memory = { freeBytes: allowed ? Math.max(0, headroomGb - remainingFloorGb) * GIB : 0, at: Date.now() };
  }
}
export function personalReplyConcurrency(): number {
  if (effectiveReplyMode() !== 'auto') return 1;
  const available = memory && Date.now() - memory.at < 15_000 ? memory.freeBytes : 0;
  return parallelReplyLimit('auto', controlled?.freeBytes ?? available);
}
/** Explicit fixture control. Passing undefined selects the legacy off path. */
export function configurePersonalReplyConcurrency(setting: string | undefined, freeBytes = os.freemem()) {
  controlled = { setting: setting ?? 'off', freeBytes };
  return personalReplyConcurrency();
}
