/** Codex pass, plan item A2: the live line at the end of the steps while ZER0 works ("Editing index.html · 14s").
 * Presentation only: the label comes from the recorded status and the step in progress; the time comes from the
 * server's elapsed time, advanced locally once a second for display (no request, no retry). */
import {useEffect,useRef,useState} from 'react';
import {hasLiveBuildClock} from '../../../shared/buildObservation';
import type {BuildState} from '../state/buildController';
import {liveStep,timelineStepLabel} from './BuildTimeline';
import {CODEX_COPY as C,shortElapsed} from './codexCopy';

/** What ZER0 is doing now, in words. Never invents a file: a file appears only from the step in progress. */
export function liveWorkLabel(state:Pick<BuildState,'task'|'steps'|'stale'>):string{
 const task=state.task;if(!task)return C.live.fallback;
 const live=liveStep(state as BuildState);
 if(live)return live.action==='RUN'||live.action==='FINAL'?C.live.runningChecks:timelineStepLabel(live);
 return C.live.phase[task.status]??C.live.fallback;
}
/** "Generating · 1.2k tokens" only when the server reports live output tokens; otherwise null (the elapsed time shows). */
export function liveTokensLabel(task:BuildState['task']):string|null{
 const tokens=task?.liveOutput?.tokens;
 return typeof tokens==='number'&&Number.isFinite(tokens)&&tokens>0?C.live.generating(tokens):null;
}
/** Elapsed time for display: the last observed server value plus the local time since it was observed. */
function useDisplayElapsed(elapsedMs:number,active:boolean){
 const seen=useRef({value:elapsedMs,at:Date.now()}),[now,setNow]=useState(()=>Date.now());
 if(seen.current.value!==elapsedMs)seen.current={value:elapsedMs,at:Date.now()};
 useEffect(()=>{if(!active)return;const id=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(id);},[active]);
 return active?seen.current.value+Math.max(0,now-seen.current.at):elapsedMs;
}
export function LiveWorkingLine({state}:{state:BuildState}){
 const task=state.task,active=!!task?.active&&!state.stale;
 const ticking=!!task&&active&&hasLiveBuildClock(task.status,task.active)&&task.startedAt!==undefined
  &&task.stoppedAt===undefined&&!task.budget.elapsedUnconfirmed;
 const elapsed=useDisplayElapsed(task?.budget.elapsedMs??0,ticking);
 if(!task||!active)return null;
 const label=liveWorkLabel(state),tokens=liveTokensLabel(task);
 const detail=tokens??(task.budget.elapsedUnconfirmed?null:shortElapsed(elapsed));
 return <div className="zer0-live-work" data-live="">
  <span className="zer0-live-dot" aria-hidden="true"/>
  {/* Only the words are announced; the ticking time is not, so VoiceOver isn't flooded. */}
  <span className="zer0-live-label zer0-live-text" role="status" aria-live="polite">{label}</span>
  {detail&&<span className="zer0-live-meta" aria-hidden="true"> · {detail}</span>}
  <span className="zer0-sr-only">{tokens?`, ${tokens}`:''}</span>
  <span className="zer0-live-hint" aria-hidden="true">{C.live.stopHint}</span>
 </div>;
}
