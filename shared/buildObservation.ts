export const BUILD_HTML_PREVIEW_DISABLED = 'Generated HTML Preview is disabled. Interactive Preview is deferred. Inspect verified source in Changes.';
/** Presentation projections only. Coding's source owners remain authoritative. */
import type {BuildSaveView} from './contracts/managedAutoSave.js';
export type BuildStatus = 'queued'|'preparing'|'generating'|'applying'|'testing'|'needs_you'|'review_ready'|'approved'|'rejected'|'merged'|'cancelled'|'failed'|'discarded';

/** An active approval, save or Needs-you pause can own the task after drafting stopped. */
export function hasLiveBuildClock(status:BuildStatus,active:boolean){
 return active && (status==='queued'||status==='preparing'||status==='generating'||status==='testing');
}
/** Derived Undo observation for pollers and the Screens engineer. Absent on older servers. Never authority.
 *  none: no Undo record (a first Undo may still be available after Apply).
 *  undone: this Apply was undone; do not offer Undo again.
 *  undo-incomplete: sidecar phase is undoing or failed; offer resume and abandon, not a new Undo.
 *  abandoned: Undo was abandoned; do not offer Undo, resume, or the applied result.
 *  unknown: sidecar missing a match or unreadable; fail safe — do not offer Undo, resume, or abandon.
 *  A missing sidecar file with no issue is none (created projects have no sidecar until Undo starts; a deleted file cannot be told from never-written). */
export type BuildUndoState = 'none'|'undone'|'undo-incomplete'|'abandoned'|'unknown';
export type BuildUndoView = {state:BuildUndoState};
export type BuildProjectView = {id:string;name:string;path:string;allowedRoots:string[];approvalScope:string|null;createdByBuild:boolean;
 readTools?:{tier:'approved-reads';decision:'allow'|'ask';draftEdits?:'allow'|'ask';sealedChecks?:'allow'|'ask'}};
export type BuildTaskRow = {id:string;projectId:string;title:string;status:BuildStatus;updatedAt:number;continuedFrom:string|null;successors:string[];
 /** Derived Undo observation; absent on older servers. Never authority. */
 undo?:BuildUndoView;
 /** Derived, read-only: equals hasUnresolvedApplication(task) (Apply custody unresolved). Always set by this server;
  * absent on older servers (treat absent as unknown, not false). Never authority. */
 applyUnresolved?:boolean};
export type BuildCatalog = {version:1;projects:BuildProjectView[];tasks:BuildTaskRow[];nextCursor:string|null;reset?:boolean};
export type BuildStepView = {n:number;action:string;path?:string;outcome:'unknown'|'confirmed'|'refused';summary:string;modelNote?:string;
 /** Optional 1-based plan item pointer (legacy provisional name). Prefer itemNumber when both appear. Never authority. */
 item?:number;
 /** Optional 1-based plan item pointer (ARE durable B6 `itemNumber`, 1..7). Absent on older steps / pre-PLAN tips. Never authority. */
 itemNumber?:number};
export type BuildTestRunView = {status:'passed'|'failed'|'did-not-complete';
 /** Whether the confirmed run tested the latest draft. Older servers omit this. */
 current?:boolean;
 counts:{tests:number;passed:number;failed:number;skipped:number;todo:number;cancelled:number}};
export type BuildRunView = {id:string;argv:string[];state:'claimed'|'bootstrap_bound'|'group_bound'|'running'|'settled'|'unknown'|'released';
 result?:{status:string;settlement:string;exitCode:number|null;exitSignal:string|null;durationMs:number;stdout:string;stderr:string;
 tests?:BuildTestRunView};cleanup?:{status:'removed'|'refused'|'failed';observedAt:number}};
/** B6 plan observation — derived read view for the plan checklist. Absent when no plan is stored yet. Never authority.
 *  No agent-set ticks: checkPassed is true only when the named engine check passed; skipped items use "No actions recorded". */
export type BuildPlanItemView = {
 /** 1-based index into the plan items (matches later action `itemNumber` / legacy `item` pointers). */
 n:number;
 /** Model's plan text (≤80 chars); UI styles this as the model's words. */
 text:string;
 /** Optional named check; solid ✓ only when this passed in task evidence. */
 check?:string;
 /** Confirmed-step engine counts for this item (WRITE/CREATE/EDIT → edits; RUN → runs). */
 engine:{edits:number;runs:number};
 /** e.g. "2 edits · 1 run", or "No actions recorded" when skipped. */
 engineSummary:string;
 /** A named check or a test execution step is complete only when supported by evidence. Never agent-set. */
 checkPassed:boolean;
 /** Derived outcome for running tests, when this item has one. */
 testStatus?:'passed'|'failed'|'did-not-run';
 /** True when no confirmed WRITE/CREATE/EDIT/RUN step pointed at this item. */
 skipped:boolean;
};
export type BuildPlanView = {
 /** How many times the plan was revised after the first (ARE durable `BuildPlan.revisions`, 0..2). */
 revisions:number;
 items:BuildPlanItemView[];
 /** Ending-card count of skipped items. */
 skippedCount:number;
 /** Prefer build.finishedWithoutCheck when set; else derived (FINAL + no named checks). */
 finishedWithoutCheck:boolean;
 /** Ending-card / observation text when finishedWithoutCheck — always "Finished without a check". */
 finishedSummary?:'Finished without a check';
};
/** B18 derived Apply gate observation — same folder/scope/repo/HEAD checks as verifyAuthority, read-only. Never authority.
 *  ok:true when those checks would pass; ok:false with reason+detail matching the Error Apply would throw.
 *  Absent when not applicable (wrong status / no binding / probe unavailable) or on older servers. */
export type BuildApplyGateReason = 'primary_head_changed'|'repository_or_scope_changed';
export type BuildApplyGateView =
 | {ok:true}
 | {ok:false;reason:BuildApplyGateReason;detail:string};
/** B7: project instructions + notes observation. Absent when none / older servers. Never authority.
 *  `needsOwnerOk` is NOT route status `needs-folder-consent` (revoked-folder re-grant). */
export type BuildProjectInstructionsView = {
 path:string;
 foreign:boolean;
 needsOwnerOk:boolean;
 bytes:number;
 text?:string;
 sha256?:string;
 tooLarge?:true;
 notes:{path:string;present:boolean};
};
export const BUILD_QUESTION_MAX_LENGTH = 600;
export type BuildQuestionResult = {id:string;text:string;afterStep:number} &
 ({state:'answered';answer:string}|{state:'unanswered'});
export type BuildQuestionPending = {id:string;state:'waiting'|'answering'};
export const codingFallbackReasons = [
  'memory-pressure', 'memory-capacity', 'app-missing', 'app-unavailable',
  'reservation-wait', 'memory-unverified', 'memory-limit', 'memory-recheck',
  'release-unavailable', 'model-unavailable', 'model-identity-unavailable', 'different-model-active',
  'engine-stopping', 'ineligible-model', 'unavailable', 'count-fits',
  'acquire', 'ready', 'count', 'direct-count',
  'generate', 'app-selection-changed', 'app-root-changed', 'app-resources-changed',
  'app-seal-changed', 'app-interpreter-changed', 'source-unavailable', 'worker-unavailable',
  'worker-backoff', 'worker-retiring', 'worker-startup', 'worker-health',
  'worker-changed',
] as const;
export type CodingFallbackReason = typeof codingFallbackReasons[number];
export function isCodingFallbackReason(value: unknown): value is CodingFallbackReason {
  return codingFallbackReasons.some(reason => reason === value);
}
export type CodingInferenceEngine = 'omlx' | 'mlx' | 'mlx-fallback';
/** Engine measurements for the last completed model reply in this task, in tokens per second. */
export type CodingReplyRates = {generationTps?:number;promptTps?:number};
export function measuredCodingRates(reply: CodingReplyRates): CodingReplyRates {
 const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
 return {
  ...(positive(reply.generationTps) ? {generationTps:reply.generationTps} : {}),
  ...(positive(reply.promptTps) ? {promptTps:reply.promptTps} : {}),
 };
}
export type BuildTaskView = {localVersion?:true;draft?:{id:string;revision:number;conversationId:string;access:string;headId:string;/** Present only if this task and the current head share the originating turn. */ headRequestId?:string};id:string;projectId:string;prompt:string;status:BuildStatus;updatedAt:number;summary?:string;
 budget:{steps:number;maxSteps:number;chargedTokens:number;maxTokens:number;elapsedMs:number;elapsedUnconfirmed?:true;maxWallMs:number};
 startedAt?:number;stoppedAt?:number;stopReason?:string;finalSummary?:string;
 /** Recorded candidate metadata only; file reads still require existing verification. Absent on older observers. */
 candidateRecorded?:boolean;
 /** The bound Apply contains a subset of the draft that supplied the checks. */
 selectedApply?:true;
 /** A full-draft check binds review to all changed files. */
 wholeCandidateReview?:true;
 /** Derived from the saved candidate. The checker inputs may themselves be among the edits. */
 checkInputChanges?:string[];
 questions?:BuildQuestionResult[];
 questionInput?:{pending?:BuildQuestionPending};
 bindingDigest:string|null;evidence:{label:string;ok:boolean;detail:string}[];error?:{what:string;why:string;change:string;verify:string};
 interruption:boolean;dispositionAvailable:boolean;interruptionReason:string|null;active:boolean;
 savedVersion?:{commit:string;parent:string;tree:string};continuedFrom:string|null;successors:BuildTaskRow[];
 /** Derived Run58 automatic-save observation; absent for manual-only drafts. Never authority. */
 save?:BuildSaveView;
 /** Derived Undo observation; absent on older servers. Never authority. See BuildUndoView. */
 undo?:BuildUndoView;
 /** Derived, read-only: equals hasUnresolvedApplication(task) (Apply custody unresolved). Always set by this server;
  * absent on older servers (treat absent as unknown, not false). Never authority. */
 applyUnresolved?:boolean;
 /** Derived B6 plan checklist + engine counts. Absent when no plan is stored yet / older servers. Never authority. */
 plan?:BuildPlanView;
 /** B8 Needs-you card; absent when not paused for the Owner. */
 needsYou?:{reasonCode:string;reason:string;options:{id:string;label:string}[];pausedAt:number};
 /** B8 pending mid-task steer/queue; changeable until delivery. Absent when none. */
 pendingDelivery?:{id:string;text:string;mode:'steer'|'queue'|'steer_now';predicted:'steer'|'queue';predictionBasis:string;flipped:boolean;createdAt:number;chip:string;changeable:boolean};
 /** B11 Continue-with-N offer after a step-budget stop. Absent when not offered / older servers. Never a remaining-tries meter. */
 continueWithMoreSteps?:{offered:true;defaultSteps:number;maxSteps:number};
 /** B15 step rewind offer: beforeStep values that resolve from checkpoint commits. Absent when none / older servers. Never authority. */
 stepRewind?:{offered:true;steps:{n:number;action:string;path?:string;checkpointCommit:string}[]};
 /** B18 read-only Apply folder/scope/repo/HEAD probe (same refusals as verifyAuthority). Absent when not review_ready|approved with a binding, or on older servers. Never authority. */
 applyGate?:BuildApplyGateView;
 /** B7 project instructions / notes. Absent when none / older servers. Never authority. Distinct from needs-folder-consent. */
 projectInstructions?:BuildProjectInstructionsView;
 /** Codex pass (display only; produced by the server since int-1120 from validated worker progress counts, gen=1 then every 256): output tokens the model has generated so far in the step in
  * progress. When present the live line reads "Generating · 1.2k tokens"; absent, it shows the elapsed time. Never authority. */
 liveOutput?:{tokens:number};
 inference?:CodingReplyRates & {engine:CodingInferenceEngine;fellBack:boolean;fallbackReason?:CodingFallbackReason;modelName?:string;modelReason?:string};
 latestStep:BuildStepView|null;latestRun:BuildRunView|null;stepCount:number;runCount:number;previewAvailable:boolean;previewSource?:'candidate'|'current-project';omissions?:string[]};
export type BuildTaskPage = {version:1;id:string;revision:string;unchanged:boolean;reset:boolean;elapsedMs?:number;task?:BuildTaskView;steps:BuildStepView[];runs:BuildRunView[];nextCursor:string|null};
export type BuildCandidatePage = {id:string;revision:string;text:string;nextCursor:string|null;totalChars:number;reset:boolean};
export type BuildPreviewReceipt = {taskId:string;entry:'app/index.html';dispatched:true;inspectionOnly:true;source?:'candidate'|'current-project'};

/** Explicit current-candidate/result read; derived only, never persisted or an approval. */
export type BuildResultView={version:1;taskId:string;revision:string;candidateDigest:string;state:'draft'|'applied'|'failed';directory:string;
 files:{path:string;change:'created'|'updated'|'removed'}[];website?:import('./codingWebsiteEntry.js').CodingWebsiteEntry;file?:{path:string;text:string;sha256:string;before?:string|null};};
