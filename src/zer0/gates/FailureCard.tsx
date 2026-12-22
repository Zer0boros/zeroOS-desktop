/** A6 failure card. A repair requires the user's explicit action. */
import {useContext} from 'react';
import type {BuildController,BuildState} from '../state/buildController';
import {userBuildProse} from '../chat/runPresentation';
import {taskForFailureCopy} from '../chat/BuildActivity';
import {GATES_COPY as T} from './gatesCopy';
import {failureActionLabel,failureView,type FailureAction} from './failureModel';
import {ReviewGatesContext} from './reviewGates';
export interface FailureCardHost{
 openReview:(request?:{path?:string})=>void;
 repairDraft?:(taskId:string,prompt:string)=>Promise<void>;
 canRepairDraft?:(taskId:string)=>boolean;
}
export function runFailureAction(action:FailureAction,prompt:string,build:Pick<BuildController,'prepareAction'>,host:FailureCardHost|null,taskId?:string){
 if(action==='try-again'){if(taskId&&host?.canRepairDraft?.(taskId))void host.repairDraft?.(taskId,prompt);}
 else if(action==='review-anyway')host?.openReview({});
 else if(action==='discard')build.prepareAction('discard');
 else if(action==='continue-more-steps')build.prepareAction('continue-more-steps');
 else build.prepareAction('continue');
}
export function FailureCard({build,state,host,plain=false}:{build:BuildController;state:BuildState;host?:FailureCardHost;plain?:boolean}){
 const gates=useContext(ReviewGatesContext);
 const view=failureView(state.task&&taskForFailureCopy(state.task,state),{canContinue:build.canContinue(),canContinueWithMoreSteps:!!build.canContinueWithMoreSteps?.()});
 if(!view)return null;
 const resolved:FailureCardHost|null=host??(gates?{openReview:gates.openReview,repairDraft:gates.repairDraft,canRepairDraft:gates.canRepairDraft}:null);
 const usable=build.canAct()&&!state.uncertain;
 const detail=plain?userBuildProse(view.detail):view.detail;
 const run=(action:FailureAction)=>runFailureAction(action,view.repairPrompt,build,resolved,state.task?.id);
 const enabled=(action:FailureAction)=>action==='try-again'?usable&&!!state.task&&!!resolved?.canRepairDraft?.(state.task.id)
  :action==='review-anyway'?!!resolved:action==='continue'?build.canContinue():action==='continue-more-steps'?!!build.canContinueWithMoreSteps?.():usable;
 const label=(action:FailureAction)=>failureActionLabel(action,action==='continue-more-steps'?view.continueMoreSteps:undefined);
 return <section className="zer0-failure-card" aria-label={T.failureLabel} data-reason={view.reasonKey}>
  <p className="zer0-failure-reason" role="status">
   <span aria-hidden="true">✕ {view.reason}</span>
   <span className="zer0-sr-only">{T.failureLabel}: {view.reason}</span>
  </p>
  {detail&&<p className="zer0-failure-detail">{detail}</p>}
  <div className="zer0-failure-actions"><button type="button" className="zer0-principal" disabled={!enabled(view.primary)} onClick={()=>run(view.primary)}>{label(view.primary)}</button>
   {view.secondary.map(action=><button type="button" key={action} disabled={!enabled(action)} onClick={()=>run(action)}>{label(action)}</button>)}</div>
 </section>;
}
