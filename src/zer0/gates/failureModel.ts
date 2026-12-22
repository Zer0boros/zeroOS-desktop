/**
 * A6 failure card model: one-line reason and one primary action per stop reason,
 * A repair starts a new user turn from the exact retained draft.
 * B11: "Continue with N more steps" is offered when task.continueWithMoreSteps.offered
 * (step-budget failure with retained worktree); POST moreSteps via continue-more-steps.
 */
import type {BuildTaskView} from '../../../shared/buildObservation';
import {buildFailureSummary,folderRefusalReason,invalidActionReason} from '../chat/BuildActivity';
import {GATES_COPY as T} from './gatesCopy';
export type FailureAction='try-again'|'review-anyway'|'discard'|'continue'|'continue-more-steps';
export interface FailureView{reasonKey:string;reason:string;
 /** final_checks only: SSE's one-line reason from task.error.what (loopfix 6c8d2d2), e.g. which check failed. Null when generic or absent. */
 detail:string|null;primary:FailureAction;secondary:FailureAction[];repairPrompt:string;
 /** B11: defaultSteps when continue-more-steps is offered; absent otherwise. Never a tries meter. */
 continueMoreSteps?:number}
/** The server's generic 'what' lines carry no information for the user. */
const GENERIC_WHAT=new Set(['Coding Agent task failed.','Coding Runtime candidate failed.']);
/** One line, whitespace collapsed, capped (never a multi-line log in the card). */
export function oneLine(text:string|null|undefined,max=240){const line=(text??'').split(/\r?\n/).map(l=>l.trim()).find(Boolean)??'';const flat=line.replace(/\s+/g,' ');return flat.length>max?flat.slice(0,max-1)+'…':flat;}
/** Stop reasons recorded by the Build loop (server/codingBuild.ts REASONS), plus known error codes. */
export const STOP_REASONS=['final','cancelled','protocol_invalid','step_budget','time_budget','token_budget','context_limit','provider_unconfirmed','execution_failed'] as const;
const RAM_WHY='RAM Police blocked Coding Agent work because memory pressure is critical.';
export function failureReasonKey(task:BuildTaskView):string{
 if(task.interruption)return 'interrupted';
 if(invalidActionReason(task))return 'invalid_action';
 const why=task.error?.why??'';
 if(why==='BUILD_FINAL_CHECKS_FAILED'||why.startsWith('BUILD_FINAL_CHECKS_FAILED:'))return 'final_checks';
 if(why===RAM_WHY)return 'memory';
 if(why==='BUILD_INFERENCE_TIMEOUT')return 'inference_timeout';
 if(why.startsWith('BUILD_RUN_REPEATED_REFUSAL'))return 'repeated_refusal';
 if(why==='BUILD_RUN_NO_PROGRESS')return 'tests_no_progress';
 // WDE batch 3 FINAL (WDE-ZER0-STRINGS-FINAL.md, 2c4f83a3): error.why prefixes.
 if(why.startsWith('BUILD_PROTOCOL'))return 'protocol_invalid';
 if(why.startsWith('BUILD_TIME_BUDGET'))return 'time_budget';
 if(why.startsWith('BUILD_FILE_LIMIT'))return 'file_limit';
 if(why.startsWith('BUILD_INSTRUCTIONS_TOO_LARGE'))return 'instructions_too_large';
 if(why.startsWith('BUILD_RUN_'))return 'run_failed';
 if(task.stopReason&&task.stopReason!=='final'&&(STOP_REASONS as readonly string[]).includes(task.stopReason))return task.stopReason;
 if(task.status==='cancelled')return 'cancelled';
 return 'unknown';
}
/** Reasons whose existing trusted sentence stays word-for-word (copy-pinned elsewhere). */
const EXISTING_SENTENCE=new Set(['memory','unknown','invalid_action']);
const KEEP_DRAFT=new Set(['cancelled','invalid_action','step_budget','time_budget','token_budget','final_checks','tests_no_progress','interrupted']);
/** Null when the card does not apply (running, ready, applied, discarded, or a save-outcome state). */
export function failureView(task:BuildTaskView|null|undefined,{canContinue,canContinueWithMoreSteps=false}:{canContinue:boolean;canContinueWithMoreSteps?:boolean}):FailureView|null{
 if(!task||task.active||task.save?.state==='unknown'||task.save?.state==='failed')return null;
 if(!(task.status==='failed'||task.status==='cancelled'||task.interruption))return null;
 const reasonKey=failureReasonKey(task);
 const reason=folderRefusalReason(task)??(EXISTING_SENTENCE.has(reasonKey)?buildFailureSummary(task):T.reasons[reasonKey]??buildFailureSummary(task));
 const hasDraft=task.candidateRecorded!==false;
 const available:FailureAction[]=[];
 // B11: Continue-with-N on step_budget when the observation offers it (no interruption required).
 const more=task.continueWithMoreSteps;
 const offerMore=!!more?.offered&&canContinueWithMoreSteps&&Number.isSafeInteger(more.defaultSteps)&&more.defaultSteps>0;
 if(offerMore)available.push('continue-more-steps');
 if(task.interruption&&canContinue)available.push('continue');
 if(hasDraft&&KEEP_DRAFT.has(reasonKey))available.push('review-anyway');
 available.push('try-again');
 if(hasDraft&&!KEEP_DRAFT.has(reasonKey))available.push('review-anyway');
 if(task.status!=='discarded')available.push('discard');
 const [primary,...secondary]=available;
 // SSE loopfix-v2 3434199: error.what carries project-relative paths joined by ' · '; keep it whole (one line, the card wraps long paths).
 const what=oneLine(task.error?.what,2048),detail=(reasonKey==='final_checks'||reasonKey==='tests_no_progress')&&what&&!GENERIC_WHAT.has(what)?what:null;
 return {reasonKey,reason,detail,primary,secondary,repairPrompt:T.repairPrompt(reason),...(offerMore?{continueMoreSteps:more!.defaultSteps}:{})};
}
export const failureActionLabel=(action:FailureAction,steps?:number)=>action==='continue-more-steps'?T.continueWithMoreSteps(steps??0):({'try-again':T.tryAgainWithError,'review-anyway':T.reviewDraftAnyway,discard:T.discard,continue:T.continueTask} as Record<Exclude<FailureAction,'continue-more-steps'>,string>)[action];
