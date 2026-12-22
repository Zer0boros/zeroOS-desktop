import { Square } from 'lucide-react';
import type { NavigationState } from '../state/presentation';
import type { TaskController, TaskState } from '../state/taskController';
export function TaskControls({ task, state, taskState, compact=false }: { compact?:boolean; task: TaskController; state: NavigationState; taskState: TaskState }) {
  const target = task.stopTarget(), value = state.detail.value;
  const displayedTarget = value?.live && value.executionId === state.selection.executionId ? value.stopTarget : null;
  const stoppedHere = taskState.stop.target?.executionId === state.selection.executionId;
  const continuation = value && value.outcome !== 'completed' && (value.phase === 'terminal' || value.historyInert);
  const reason = continuation ? task.continueReason() : null;
  return <div className="zer0-task-controls" aria-label="Task controls">
    {displayedTarget && <button type="button" className="zer0-stop" aria-label="Stop task" disabled={!target || taskState.stop.phase === 'pending'} title={target ? 'Stop only this verified live task' : 'Refresh the authoritative task target before Stop'} onClick={() => void task.stop(displayedTarget)}><Square size={13} />{taskState.stop.phase === 'pending' ? 'Stopping…' : stoppedHere && taskState.stop.phase === 'uncertain' ? 'Retry Stop' : 'Stop task'}</button>}
    {continuation && (reason ? compact?<button type="button" className="zer0-continue" disabled aria-label="Continue task" title={`Continue unavailable: ${reason}`}>Continue task</button>:<span className="zer0-control-condition">Continue unavailable: {reason}</span> : <button type="button" className="zer0-continue" aria-label="Continue task" title="Admit your edited draft as a new continuation request" onClick={() => void task.continue(value.executionId)}>Continue task</button>)}
    {!compact && taskState.stop.message && <p role="status" className="zer0-control-condition">{stoppedHere ? '' : 'Earlier task: '}{taskState.stop.message}</p>}
  </div>;
}
