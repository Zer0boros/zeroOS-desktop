/**
 * Small hook-owning pieces that DraftActivity renders as elements, so DraftActivity
 * itself stays a plain function (several tests call it directly).
 */
import {useContext,type ReactNode} from 'react';
import type {BuildController,BuildState} from '../state/buildController';
import {FailureCard} from './FailureCard';
import {failureView} from './failureModel';
import {ReviewGatesContext} from './reviewGates';
import {GATES_COPY as T} from './gatesCopy';
/** True when the A6 card is shown for this live draft (only inside a shell that provides the gates). */
export function useFailureShown(build:BuildController,state:BuildState,readOnly:boolean){
 const gates=useContext(ReviewGatesContext);
 return !readOnly&&!!gates&&!!failureView(state.task,{canContinue:build.canContinue(),canContinueWithMoreSteps:!!build.canContinueWithMoreSteps?.()});
}
/** A6: the failure card in a shell; elsewhere the existing reason line (fallback) unchanged. */
export function DraftFailure({build,state,readOnly,fallback,plain}:{build:BuildController;state:BuildState;readOnly:boolean;fallback:ReactNode;plain?:boolean}){
 return useFailureShown(build,state,readOnly)?<FailureCard build={build} state={state} plain={plain}/>:<>{fallback}</>;
}
/** Controls the failure card already offers (Continue, Discard) are not repeated beside it. */
export function UnlessFailureCard({build,state,readOnly,children}:{build:BuildController;state:BuildState;readOnly:boolean;children:ReactNode}){
 return useFailureShown(build,state,readOnly)?null:<>{children}</>;
}
/** A7: "Review changes" / "Apply to output folder" open the Review panel; outside a shell they keep the existing dialog. */
export function ReviewOpenButton({build,action,disabled,children}:{build:BuildController;action:'review'|'apply';disabled:boolean;children:ReactNode}){
 const gates=useContext(ReviewGatesContext);
 return <button disabled={disabled} onClick={()=>gates?gates.presence.open({}):build.prepareAction(action)}>{children}</button>;
}
/** A9: one line saying where this draft works, with Change (opens Access settings; choosing another folder there is the consent). */
export function WorkingInLine({state}:{state:BuildState}){
 const gates=useContext(ReviewGatesContext),project=(state.projects??[]).find(row=>row.id===(state.task?.projectId??state.projectId));
 const path=project?.path??state.result?.directory;if(!path)return null;
 const shown=path.split('/').filter(Boolean).slice(-2).join('/');
 return <p className="zer0-source-caption zer0-working-in"><span title={path}>{T.workingIn(shown)}</span><span className="zer0-sr-only"> ({path})</span>{gates?.openSettings&&<> · <button type="button" className="zer0-link-button" aria-label={T.changeFolderLabel} onClick={()=>gates.openSettings?.('access')}>{T.change}</button></>}</p>;
}
