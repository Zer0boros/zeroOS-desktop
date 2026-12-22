/**
 * B16 reload: a narrow client-side read of the server's derived Undo observation (BE d2de4cb, CR source ACCEPT):
 *   BuildTaskView.undo?: {state:'none'|'undone'|'undo-incomplete'|'abandoned'|'unknown'}
 * The shared type is not on this base, so the field is read here without editing shared/. REDUNDANT once IE lands d2de4cb:
 * then read `task.undo?.state` typed by shared/buildObservation.ts (BuildUndoView) and delete this file.
 * Source of truth is the task view (GET /coding/build/task). Catalog rows and successor rows are never used (CR L-1:
 * successor rows don't carry undo yet).
 *  - missing field (older server): 'none'
 *  - anything malformed or unrecognised: 'unknown' (fail safe: no Undo, no Resume/Abandon)
 */
import {UNDO_COPY} from './undoCopy';
export type UndoObservation='none'|'undone'|'undo-incomplete'|'abandoned'|'unknown';
const STATES:readonly UndoObservation[]=['none','undone','undo-incomplete','abandoned','unknown'];
export function undoObservation(task:unknown):UndoObservation{
 if(!task||typeof task!=='object'||!('undo' in task)||(task as {undo?:unknown}).undo===undefined)return 'none';
 const view=(task as {undo?:unknown}).undo;
 if(!view||typeof view!=='object')return 'unknown';
 const state=(view as {state?:unknown}).state;
 return typeof state==='string'&&(STATES as readonly string[]).includes(state)?state as UndoObservation:'unknown';
}
/** ZER0-CARD-UNDO-STATE-01: the server's confirmed Undo state replaces the applied claim on the chat card, as it does on
 * the Review status row (B16). No server Undo state (none, unknown) keeps the applied outcome. The server also reports
 * undo-incomplete while its own Undo still holds the task: that is 'Undoing…', and only a settled one did not finish. */
export function undoOutcome(task:unknown,folder:string):{text:string;tone:'neutral'|'failure'}|null{
 const state=undoObservation(task),running=!!task&&typeof task==='object'&&(task as {active?:unknown}).active===true;
 return state==='undone'?{text:UNDO_COPY.undone,tone:'neutral'}:state==='abandoned'?{text:UNDO_COPY.abandoned,tone:'neutral'}
  :state==='undo-incomplete'?(running?{text:UNDO_COPY.undoing,tone:'neutral'}:{text:UNDO_COPY.incomplete(folder),tone:'failure'}):null;
}
