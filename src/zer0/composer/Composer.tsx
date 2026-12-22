import type { EvidenceRow } from '../api/productTypes';
import { TaskControls } from './TaskControls';
import type { RefObject } from 'react';
import { ArrowUp, Mic, RefreshCw } from 'lucide-react';
import { canProvision, type NavigationController, type NavigationState } from '../state/presentation';
import type { TaskController, TaskState } from '../state/taskController';
import { ModelStatusMenu } from '../context/ModelStatusMenu';
import { DictationButton } from './DictationButton';
import type { DictationController, DictationState } from '../dictation/controller';

export function Composer({ navigation, state, task, taskState, input, dictation, dictationState, evidence = [], onRemoveEvidence, evidenceReason }: { navigation: NavigationController; state: NavigationState; task: TaskController; taskState: TaskState; input: RefObject<HTMLTextAreaElement | null>; dictation?: DictationController; dictationState?: DictationState; evidence?: EvidenceRow[]; onRemoveEvidence?: (id: string) => void; evidenceReason?: string | null }) {
  const captureBusy=!!dictationState?.capturing||dictationState?.phase==='processing';
  const reason=captureBusy?'Finish or cancel dictation before Send.':task.sendReason();
  const voiceActive=dictationState && (['recording','processing','error'].includes(dictationState.phase)||dictationState.displaced||dictationState.phase==='complete'&&!dictationState.insertion||dictationState.phase==='permission-needed'&&dictationState.message.startsWith('Requesting macOS'));
  const stoppedHere=taskState.stop.target?.executionId===state.selection.executionId;
  const stopNotice=taskState.stop.message?`${stoppedHere?'':'Earlier task: '}${taskState.stop.message}`:null;
  const admissionNotice=taskState.phase==='admitted'&&taskState.descriptor?.executionId===state.detail.value?.executionId?null:taskState.message;
  const detail=state.detail.value,continuation=detail&&detail.outcome!=='completed'&&(detail.phase==='terminal'||detail.historyInert);
  const messages=[voiceActive?dictationState?.message:null,taskState.stop.phase!=='confirmed'?stopNotice:null,admissionNotice,evidenceReason,state.draft.trim()?reason??(!state.selection.workspaceId?'Choose a Project to send. Your draft stays here.':null):null,continuation&&task.continueReason()?`Continue unavailable: ${task.continueReason()}`:null,taskState.phase==='uncertain'?task.retryReason():null].filter((m):m is string=>!!m);
  const notices=[...new Set(messages)],primary=notices[0]??null;
  const supporting=[...new Set([...notices.slice(1),...(taskState.stop.phase==='confirmed'&&stopNotice?[stopNotice]:[])])];

  return <section className="zer0-composer" aria-label="Task composer">
    <div className="zer0-composer-shell" aria-hidden="true" />
    <div className="zer0-composer-body">
    <TaskControls task={task} state={state} taskState={taskState} compact />
    <div className="zer0-composer-scroll">
    {taskState.message && <div className="zer0-admission-status">
      {taskState.phase === 'needs-project' && <div className="zer0-admission-actions">
        <button type="button" onClick={() => navigation.setScreen('projects')}>Select Project</button>
        <button type="button" disabled={!canProvision(state)} onClick={() => void navigation.openWorkspace()}>Open Project…</button>
      </div>}
      {(taskState.phase === 'uncertain' || taskState.phase === 'admitted') && <div className="zer0-admission-actions">
        <button type="button" disabled={state.connection.status !== 'online'} onClick={() => void task.refreshCanonical()}>Refresh canonical history</button>
        {taskState.phase === 'uncertain' && <button type="button" disabled={!task.canRetry()} title={task.retryReason() ?? 'Retry the original body and identity'} onClick={() => void task.retrySameAction()}>Retry same Send</button>}
      </div>}
    </div>}
    {taskState.descriptor && (taskState.phase === 'pending' || taskState.phase === 'uncertain' || taskState.phase === 'admitted' && state.detail.value?.executionId !== taskState.descriptor.executionId) && <details className="zer0-local-request"><summary>Local Send request · canonical publication not verified here</summary><p>{taskState.descriptor.body.requestText}</p></details>}
    <label className="zer0-sr-only" htmlFor="zer0-draft">Task draft</label>
    <textarea ref={input} id="zer0-draft" aria-label="Task draft" autoFocus={state.localChatRevision > 0} value={dictationState?.provisional?.draft??state.draft} readOnly={captureBusy} aria-busy={captureBusy} onChange={event => navigation.setDraft(event.target.value)}
      onKeyDown={event => { if (!captureBusy && event.key === 'Enter' && event.metaKey && !event.shiftKey && !event.altKey && !event.nativeEvent.isComposing) { event.preventDefault(); void task.send(); } }}
      placeholder="Ask ZER0 anything…" rows={2} aria-describedby="zer0-send-reason" />
    {evidence.length > 0 && <div className="zer0-evidence-chips" aria-label="Selected evidence for future Send">{evidence.map(row => <span key={row.id} title={`Retained evidence ${row.id} · source ${row.sourceSha256}`}><span>{row.relativePath || 'Project directory'}</span><button type="button" aria-label={`Remove evidence ${row.relativePath || row.id}`} onClick={() => onRemoveEvidence?.(row.id)}>×</button></span>)}<small>{evidence.length}/64 verified retained IDs</small></div>}
    </div>
    <div className="zer0-composer-footer"><span id="zer0-send-reason" className={primary?"zer0-composer-reason":"zer0-sr-only"} role={primary?"status":undefined}>{primary??reason??"Send explicitly submits the current request."}</span>
      <div className="zer0-composer-controls"><ModelStatusMenu placement="composer" connection={state.connection} readiness={taskState.readiness} loading={taskState.readinessLoading}/>
        <button type="button" className="zer0-icon-button" aria-label="Refresh coding readiness" title="Refresh coding readiness" disabled={state.connection.status !== 'online' || taskState.readinessLoading} onClick={() => void task.refreshReadiness()}><RefreshCw size={15} /></button>
        {dictation ? <DictationButton controller={dictation} input={input}/> : <button type="button" className="zer0-icon-button" disabled aria-label="Local dictation" title="Local dictation — no native provider attached"><Mic size={18} /></button>}
        <button type="button" className="zer0-send" disabled={!!reason} aria-label="Send" title={reason ?? 'Send this explicit request'} onClick={() => void task.send()}><span>{taskState.phase === 'pending' ? 'Sending…' : 'Send'}</span><ArrowUp size={17} /></button>
      </div>
    </div>
    {supporting.length>0&&<details className="zer0-local-request"><summary>Additional input details</summary>{supporting.map((message,i)=><p key={i}>{message}</p>)}</details>}
    {dictationState?.displaced&&dictation && <div className="zer0-dictation-status" data-phase={dictationState.phase}><details><summary>Unsent transcript</summary><p>{dictationState.displaced.text}</p></details><button type="button" onClick={()=>{const field=input.current;if(field){field.focus();dictation.placeTranscript(field.selectionStart,field.selectionEnd);}}}>Place transcript in current draft</button><button type="button" onClick={dictation.discardTranscript}>Discard transcript</button></div>}
    </div>
  </section>;
}
