/**
 * B2 (closes CR LOW on 694dd684): an `unchanged` task page (a long-poll timeout included) only refreshes the elapsed
 * budget. The controller then copies the task so the UI sees the new time; this records that the copy is the SAME
 * observation as the task it was copied from, so identity-based "is this a new live read?" checks (the B16 Undo receipt)
 * never treat it as one. Memory only; entries go away with their task objects.
 */
const ORIGIN=new WeakMap<object,object>();
/** The observation a task object belongs to: itself, or for an elapsed-only copy, the task it was copied from. */
export function observedTask<T extends object|null|undefined>(task:T):T{return (task&&ORIGIN.get(task) as T|undefined)??task;}
/** Marks `copy` as an elapsed-only copy of `from` (same observation). */
export function markElapsedOnly(copy:object,from:object){ORIGIN.set(copy,observedTask(from));}
