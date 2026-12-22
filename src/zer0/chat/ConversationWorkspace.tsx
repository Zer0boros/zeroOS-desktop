import {isFinishedCompletionReason} from '../../../shared/contracts/personalReply';
import { GeneratedDocumentCard } from '../../components/zeroos/GeneratedDocumentCard';
import {ResearchDisclosure} from '../../components/zeroos/ResearchDisclosure';
import {SourceDisclosure} from '../../components/zeroos/SourceDisclosure';
import {ProjectClient,type ProjectList} from '../api/projectClient';
import {MarkdownMessage} from '../../components/zeroos/MarkdownMessage';
import {CopyText} from '../../components/zeroos/CopyText';
import {experienceLabel,conversationInExperience} from '../../../shared/contracts/conversationExperience';
import {firstBuildReferenceIds} from '../../../shared/contracts/conversationBuildContext';
import {Fragment,createContext,useContext,useEffect,useRef,useState,type ReactNode,type RefObject} from 'react';
import {Plus,ArrowUp,Check,ChevronLeft} from 'lucide-react';
import {RowLight} from '../identity/RowLight';
import {sendState} from '../identity/motion';
import type {ConversationController,ConversationState} from '../state/conversationController';
import {currentConversation,observesCodingTurn,unconfirmedBuildSendNotice} from '../state/conversationController';
import type {NavigationController,NavigationState} from '../state/presentation';
import type {BuildController,BuildState} from '../state/buildController';
import {BUILD_RESULT_SUPERSEDED} from '../state/buildController';
import {BUILD_QUESTION_MAX_LENGTH,type BuildResultView,type BuildQuestionResult} from '../../../shared/buildObservation';
import {buildFailureSummary,recordedFileChanges,nextSteps} from './BuildActivity';
import {ConversationProgress,TestsProgress} from './ConversationProgress';
import {testSummary,userBuildProse} from './runPresentation';
import {chatDisplayTitle} from '../navigation/chatTitle';
import {DictationButton} from '../composer/DictationButton';
import type {DictationController,DictationState} from '../dictation/controller';
import {CodingModelMenu} from '../context/CodingModelMenu';
import {ModelStatusMenu,modelStatusLabel} from '../context/ModelStatusMenu';
import type {TaskState} from '../state/taskController';
import {CHAT_DOCUMENT_EXTENSIONS,validateDocumentFile} from '../../../shared/contracts/chatAttachments';
import type {Attachment,ChatMessage} from '../../lib/zeroos/types';
import {availabilityLabel} from '../../../shared/contracts/runtimeAvailability';
import type {ContextTab} from '../presentation';
import {ReviewPanel,reviewFolderName,EndingCardGates,ResultUndo,type AskForChanges} from '../gates/ReviewPanel';
import {PermissionsMenu} from '../gates/PermissionsMenu';
import {TaskResultCard} from '../review/TaskResultCard';
import {draftingTask} from '../review/EndingCard';
import {undoOutcome} from '../gates/undoState';
import {LiveWorkingLine} from './LiveSteps';
import {CODEX_COPY} from './codexCopy';
import {DraftFailure,UnlessFailureCard,useFailureShown} from '../gates/DraftGates';
import {LightFolderConsent} from '../gates/LightFolderConsent';
import {GATES_COPY} from '../gates/gatesCopy';
import {isStopShortcut,stoppedBeforeActing,taskStateKey,UnconfirmedBanner} from './BuildTimeline';
import {NeedsYouCard} from './NeedsYouCard';
import {SteerChip} from './SteerChip';
import {NEEDS_YOU_COPY} from './needsYouCopy';
import {shouldShowNeedsYouCard,shouldShowSteerChip,activeSteerTaskId} from './needsYouSteer';
import {EvidenceMark} from './evidence';
import {WORKSPACE_COPY,DETAILS_COPY,AMBIGUITY_COPY,EMPTY_CODING_COPY,ROUTE_ASK_NOTICE,TASK_STATE_COPY,TIMELINE_COPY} from './timelineCopy';
import {REVIEW_COPY} from '../review/reviewCopy';
import {BuildReadLines,shownDestinationReason} from '../build/BuildReadLines';
import {ForeignFolderOkSheet} from '../build/ForeignFolderOkSheet';
import {CodingWebsiteCard,type FilePanelActions} from '../filePanel/CodingFilePanel';
import {BUILD_NOTICE_COPY} from '../state/buildNoticeCopy';
import {asksAboutRun, explainChatRun, explainCodingRun, UNAVAILABLE} from '../../lib/zeroos/runExplanation';
export function WorkingFolderIndicator({folder,enabled,onChoose}:{folder?:string;enabled:boolean;onChoose:()=>void}){
 const name=folder?.split(/[\\/]/).filter(Boolean).at(-1);
 return <div className="zer0-working-folder">
  {name&&<><span>{CODEX_COPY.workingFolder.workingIn(name)}</span><span aria-hidden="true">·</span></>}
  <button type="button" className="zer0-link-button" title={CODEX_COPY.workingFolder.projectHint} disabled={!enabled} onClick={onChoose}>{name?CODEX_COPY.permissions.change:CODEX_COPY.workingFolder.choose}</button>
 </div>;
}
function FirstFileLocation({chat,state}:{chat:ConversationController;state:ConversationState}){
 const [remember,setRemember]=useState(true);
 const copy=CODEX_COPY.workingFolder, disabled=state.phase!=='idle'||!!(state.loading||state.stale||state.active||state.organizationPending||state.organizationUncertain);
 return <section aria-label={copy.defaultLabel}>
  <p>{copy.firstLocation}</p>
  {state.managed?.defaults?.parentPath&&<p>{state.managed.defaults.parentPath}</p>}
  <label><input type="checkbox" checked={remember} disabled={disabled} onChange={e=>setRemember(e.target.checked)}/>{copy.remember}</label>
  <button type="button" disabled={disabled} onClick={()=>void chat.chooseFirstWorkingLocation('suggested',remember)}>{copy.suggested}</button>
  <button type="button" disabled={disabled} onClick={()=>void chat.chooseFirstWorkingLocation('pick',remember)}>{copy.choose}</button>
 </section>;
}
function replyModelCaption(message:ChatMessage){
 if(message.provenanceOrigin!=='server-recorded'||message.capability!=='chat'||message.error!==undefined||
    message.workRef||message.generatedDocument||message.research||message.imageUrl||message.assetId)return null;
 // A deterministic Recall miss records the loaded model without running it.
 if(!isFinishedCompletionReason(message.completionReason))return null;
 const label=availabilityLabel(message.model);
 // Approved local names are single labels. A namespace slash could be a relative path here.
 if(!label||label.length>120||label.includes('/')||/^(unknown|unselected|unavailable|none)$/i.test(label.trim()))return null;
 return <p className="zer0-source-caption" title="Model recorded with this reply" data-transcript-noncontent="">{CODEX_COPY.card.inferenceModel(label)}</p>;
}
export function ConversationWorkspace({chat,state,build,buildState,screen='task',query='',filePanel}:{chat:ConversationController;state:ConversationState;build:BuildController;buildState:BuildState;screen?:string;query?:string;filePanel?:FilePanelActions|null}){
 const c=currentConversation(state),task=buildState.task,lastLinked=c?.messages.filter(m=>m.workRef).at(-1)?.id;
 const coding=(c?.experience??state.experienceForNew)==='zer0';
 const showSources=state.experienceForNew==='zeroos'&&!state.stale&&state.workspace?.access===chat.access
  &&c&&(c.state??'active')==='active'&&conversationInExperience(c,'zeroos');
 const notice=coding?userBuildProse(state.notice):state.notice;
 const errorText=(value:string|null|undefined)=>value&&coding?(userBuildProse(value)??CODEX_COPY.activity.actionUnavailable):value;
 const starting=state.experienceForNew==='zer0'&&!state.stale&&!state.active&&!task?.active?state.startingCoding:undefined;
 const empty=!c?.messages.length;
 const searchQuery=screen==='search'?query.toLowerCase():'';
 const history=state.workspace?.conversations.filter(row=>(!row.state||row.state==='active')&&conversationInExperience(row,state.experienceForNew)&&chatDisplayTitle(row).toLowerCase().includes(searchQuery)).sort((a,b)=>b.updatedAt-a.updatedAt)??[];
 return <ChatContext.Provider value={{chat,state}}><section className="zer0-chat" aria-label="Conversation" data-starting-empty={!!starting&&empty||undefined}>
  {state.error&&<p className="zer0-read-error" role="alert">{errorText(state.error)}</p>}{state.stale&&<p role="status">History unavailable or stale. Refresh reads before sending.</p>}
  {state.notice===ROUTE_ASK_NOTICE?<AmbiguityChips chat={chat} state={state}/>:notice&&<p className="zer0-read-status" role="status">{notice}</p>}
  {state.phase==='uncertain'&&<div role="status"><p>{WORKSPACE_COPY.outcomeUnconfirmed}</p><button disabled={state.stale||state.loading||!!state.active||(coding&&(buildState.busy||!!buildState.task?.active))} onClick={()=>chat.beginFreshTurn()}>{WORKSPACE_COPY.startOver}</button></div>}
  <button className="zer0-chat-refresh" type="button" disabled={state.loading} onClick={()=>void chat.refresh()}>Refresh conversation</button>
  {screen==='history'||screen==='search'?<div className="zer0-chat-history" aria-label="Saved conversations">{history.map(row=><button type="button" key={row.id} disabled={!chat.canNavigate()} onClick={()=>void chat.select(row.id)}>{chatDisplayTitle(row)}</button>)}{!state.loading&&!state.stale&&history.length===0&&<p role="status">{screen==='search'&&query?'No matching chats. Try another search.':'No saved chats yet.'}</p>}</div>:<>
  {empty&&!starting&&(c?.codingProjectRef&&buildState.projects.some(p=>p.id===c.codingProjectRef!.codingProjectId)?<EmptyCodingChat projectId={c.codingProjectRef.codingProjectId} state={buildState}/>:<div className="zer0-chat-empty"><h2>Start a new chat.</h2><p>Ask a question or describe what you want to create.</p></div>)}
  <div className="zer0-chat-transcript">{c?.messages.map(m=>{
    // A failed ordinary Chat request may persist its refusal as both the reply and its error.
    // Show the exact duplicate as one status. A partial reply or a different error needs both.
    const refusalOnly=!coding&&m.role==='assistant'&&m.provenanceOrigin==='server-recorded'
      &&(m.capability==='auto'||m.capability==='chat')&&!m.endedEarly&&!m.completionReason&&!m.research
      &&!!m.error&&m.error===m.content;
    return <Fragment key={m.id}><article data-message-id={m.id} className={`zer0-chat-message is-${m.role}`}><small>{m.role==='user'?'You':m.role==='assistant'?experienceLabel(c?.experience):'Context'}</small>{m.role==='assistant'?<>{refusalOnly?<p role="status">{m.error}</p>:m.research?<ResearchDisclosure research={m.research}/>:<MarkdownMessage content={m.content}/>}
    {showSources&&<SourceDisclosure messageId={m.id} sources={m.sources} recallSources={m.recallSources} provenanceOrigin={m.provenanceOrigin}/>}
    {c.experience!=='zer0'&&(m.assetId||m.imageUrl)&&<p className="zer0-source-caption" data-transcript-noncontent="">ZER0 does not load images.</p>}{c.experience==='zer0'&&!state.stale&&replyModelCaption(m)}<CopyText text={m.content}/></>:<p>{m.content}</p>}{m.generatedDocument&&<GeneratedDocumentCard file={m.generatedDocument} access={chat.access} location={{experience:c.experience==='zer0'?'zer0':'zeroos',conversationId:c.id,messageId:m.id}}/>} {m.attachments?.map(a=><span className="zer0-chat-attachment" key={a.id}>{a.name}</span>)}{m.id===lastLinked&&m.workRef?.version===1&&task&&observesCodingTurn(task,m.workRef,c.id,chat.access)&&<IncludedBuildContext prompt={task.prompt} current={m.content}/>}{m.error&&!refusalOnly&&<p role="status">{errorText(m.error)}</p>}{m.role==='assistant'&&<span className="zer0-reply-read-marker" data-read-message={m.id} aria-hidden="true"/>}</article>{m.workRef&&<TurnBuildActivity reference={m.workRef} conversationId={c.id} access={chat.access} latest={m.id===lastLinked} build={build} state={buildState} filePanel={filePanel}/>}</Fragment>;
  })}</div>
  {starting&&<CodingStarting kind={starting} empty={empty}/>}
  {!state.stale&&!state.loading&&state.phase==='idle'&&!state.turn&&!state.active&&c?.messages.at(-1)?.role==='user'&&!c.messages.at(-1)?.workRef&&
   <p role="status">{!coding?WORKSPACE_COPY.notAnswered:chat.wasReplyStopped(c)?WORKSPACE_COPY.responseStopped:WORKSPACE_COPY.noCodingReply}</p>}
  {state.active&&<p role="status" className={state.active.origin.conversationId===c?.id?'zer0-live-text':undefined}>{state.active.origin.conversationId===c?.id?'Working on this response…':'The shared model is busy in another conversation. Finish or stop that response there.'}</p>}
  {state.unsavedReply&&<details><summary>{WORKSPACE_COPY.replyNotSaved}</summary><pre>{state.unsavedReply}</pre><CopyText text={state.unsavedReply} label={WORKSPACE_COPY.copyReply}/><button onClick={()=>chat.dismissUnsavedReply()}>{WORKSPACE_COPY.dismissReply}</button></details>}
  {c?.experience==='zer0'&&c.projectId&&<ProjectSourceChoice key={c.id} projectId={c.projectId} chat={chat} state={state}/>}
  {!!state.sourceOptions.length&&<section aria-label="Select source"><p>{WORKSPACE_COPY.whichSource}</p>{state.sourceOptions.map(s=><button key={s.id} onClick={()=>void chat.chooseSource(s.id)}>{s.label}</button>)}</section>}
  {coding&&<ForeignFolderOkSheet controller={build} state={buildState} codingProjectId={c?.codingProjectRef?.codingProjectId}/>}
  {(state.phase==='idle'||state.phase==='saving')&&state.firstWorkingLocation&&state.firstWorkingLocation.turn===state.turn&&c?.id===state.turn?.conversationId&&c?.experience==='zer0'&&!c.codingProjectRef&&<FirstFileLocation key={state.turn!.requestId} chat={chat} state={state}/>}
  {state.phase==='consent'&&state.managed?.status==='needs-build-confirmation'&&<section aria-label={CODEX_COPY.buildConfirmation.prompt}>
   <p role="status">{CODEX_COPY.buildConfirmation.prompt}</p>
   <div className="zer0-ambiguity-chips">
    <button type="button" className="zer0-chip" disabled={state.stale} onClick={()=>void chat.confirmBuild()}>{CODEX_COPY.buildConfirmation.build}</button>
    <button type="button" className="zer0-chip" onClick={()=>void chat.dismissConsent()}>{CODEX_COPY.buildConfirmation.cancel}</button>
   </div>
  </section>}
  {state.managed?.status==='capacity'&&<ManagedCapacity chat={chat} state={state} build={build}/>}

  {coding&&<><BuildReadLines state={{...buildState,error:buildState.error?(userBuildProse(buildState.error)??CODEX_COPY.activity.missingActivity):null}} stale={BUILD_NOTICE_COPY.staleDraft}/>{userBuildProse(buildState.notice)&&<p role="status">{userBuildProse(buildState.notice)}</p>}{buildState.uncertain&&<p role="status">{WORKSPACE_COPY.outcomeUnconfirmed}</p>}</>}
  <SeedControls chat={chat} state={state} build={build} buildState={buildState}/>
  </>}
 </section></ChatContext.Provider>;
}
/** Codex pass: lets the result card's More menu offer "Save a copy elsewhere…" without threading chat through the turns. */
export function CodingStarting({kind,empty=false}:{kind:'chat'|'turn';empty?:boolean}){
 return <div className="zer0-coding-starting" role="status" data-empty={empty||undefined}>
  <span className="zer0-coding-spinner" aria-hidden="true"/>
  <span>{kind==='chat'?CODEX_COPY.live.startingChat:CODEX_COPY.live.startingTurn}</span>
 </div>;
}

const ChatContext=createContext<{chat:ConversationController;state:ConversationState}|null>(null);
function SaveElsewhereItem({build,buildState}:{build:BuildController;buildState:BuildState}){
 const ctx=useContext(ChatContext);if(!ctx)return null;
 return <SeedControls chat={ctx.chat} state={ctx.state} build={build} buildState={buildState} placement="menu"/>;
}
export function IncludedBuildContext({prompt,current}:{prompt:string;current:string}){
 const ids=firstBuildReferenceIds(prompt,current);
 if(ids)return <p className="zer0-source-caption">Included earlier context · {ids.length} messages. References do not grant permission.</p>;
 // Codex pass: nothing to say when nothing extra was included (or it isn't known); only inclusion is shown.
 void current;return null;
}
export function FolderConsent({chat,build,state}:{chat:ConversationController;build:BuildController;state:BuildState}){
 useEffect(()=>{void build.open();},[build]);
 const approved=state.projects.filter(p=>p.approvalScope),reason=build.destinationUnavailableReason(),shown=shownDestinationReason(reason,state.error);
 return <section className="zer0-folder-consent" aria-label="Folder approval"><h3>Where should this code live?</h3><p>Choose an approved project or pick a location for a new project.</p>
 {approved.length>0&&!state.catalogError&&<label>{WORKSPACE_COPY.useProject}<select disabled={!build.canAct()} defaultValue="" onChange={e=>{if(e.target.value)void chat.approve({projectId:e.target.value});}}><option value="">{WORKSPACE_COPY.chooseProject}</option>{approved.map(p=><option key={p.id} value={p.id}>{p.name} · {p.path} · {p.allowedRoots.join(', ')}</option>)}</select></label>}
 <div className="zer0-folder-fields"><label>New folder name<input value={state.name} onChange={e=>build.setName(e.target.value)}/></label></div>
 {shown&&<p id="zer0-destination-reason" role="status">{shown}</p>}{(chat.getSnapshot().error||state.error)&&<p className="zer0-read-error" role="alert">{chat.getSnapshot().error||state.error}</p>}
 <div><button type="button" disabled={!!reason||!state.name.trim()} aria-describedby={shown?'zer0-destination-reason':undefined} onClick={()=>void chat.approve({name:state.name.trim()})}>Choose folder and start</button><button type="button" onClick={()=>chat.dismissConsent()}>Cancel</button></div></section>;
}
export function draftPhase(state:BuildState){
 const task=state.task!;if(state.stale)return WORKSPACE_COPY.draftStatusNA;
 if(task.status==='cancelled'&&stoppedBeforeActing(task))return TIMELINE_COPY.stoppedBeforeActing;
 const phases=WORKSPACE_COPY.phases;
 const save=task.save;
 // Saved only from the verified merged receipt; never inferred from a commit or from tests.
 if(save){if(task.active&&['review_ready','applying'].includes(task.status)&&['not-attempted','saving'].includes(save.state))return 'Saving to your folder';
  if(save.state==='saved'&&task.status==='merged')return WORKSPACE_COPY.savedToFolder;if(save.state==='failed')return WORKSPACE_COPY.saveFailed;if(save.state==='unknown')return WORKSPACE_COPY.saveUnconfirmed;if(save.state==='refused'&&task.status==='review_ready')return WORKSPACE_COPY.draftReadyNotSaved;}
 return phases[task.status]??WORKSPACE_COPY.draftStatusNA;
}
export function TurnBuildActivity({reference,conversationId,access,latest,build,state,filePanel}:{reference:NonNullable<import('../../lib/zeroos/types').ChatMessage['workRef']>;conversationId:string;access:string;latest:boolean;build:BuildController;state:BuildState;filePanel?:FilePanelActions|null}){
 const selected=latest&&observesCodingTurn(state.task,reference,conversationId,access);
 const live=selected&&state.task?.draft?.headId===state.task?.id;
 const observed=selected?state:state.history?.[reference.taskId];
 if(!observed)return latest&&(state.loading||!state.task&&!state.error)?<p role="status">{CODEX_COPY.activity.openedActivity}</p>:null;
 if(!observed.task||observed.task.draft?.conversationId!==conversationId||observed.task.draft.id!==reference.draftId||observed.task.draft.access!==access){
  return !observed.loading&&observed.error?<p role="status">{CODEX_COPY.activity.missingActivity}</p>:null;
 }
 return <DraftActivity build={build} state={observed} readOnly={!live} filePanel={filePanel}/>;
}
/**
 * Codex pass: one draft turn reads like Codex. The steps (quiet lines), then while working one live line
 * ("Editing index.html · 14s"), and when finished "Worked for 45s", the summary as reply text and ONE result card
 * (files with +/− counts, View changes, Undo, a quiet checks line, Details). The old heading, the working-in line,
 * "No automated tests ran", "What was checked", the follow-up line and the separate Apply/Discard buttons are gone:
 * their facts are on the card or in its Details; the folder is in the composer's Permissions menu.
 */
export function BuildQuestions({questions,pending}:{questions:readonly BuildQuestionResult[];pending?:'waiting'|'answering'}){
 if(!questions.length&&!pending)return null;
 return <section className="zer0-chat-work" aria-label="Questions between steps">
  {questions.map(question=><div key={question.id} className="zer0-build-question">
   <p className="zer0-muted">{question.afterStep>0?`Question after step ${question.afterStep}`:'Question before the first step'}</p>
   <p>{question.text}</p>
   <p>{question.state==='answered'?question.answer:'This question was left unanswered.'}</p>
  </div>)}
  {pending&&<p role="status">{pending==='waiting'?'Question queued for the next step boundary.':'Answering your question before continuing.'}</p>}
 </section>;
}
/** ZER0-ENDING-CARD-FLICKER-01: a gate on a finished draft (approve, Apply, Undo, Show in Finder) keeps its ending card;
 * only a draft still being written or checked shows live work (draftingTask). ZER0-CARD-UNDO-STATE-01: the server's
 * confirmed Undo state replaces the applied claim in the status line and on the card. */
export function DraftActivity({build,state,readOnly=false,filePanel}:{build:BuildController;state:BuildState;readOnly?:boolean;filePanel?:FilePanelActions|null}){
 const task=state.task!,usable=build.canAct()&&!state.uncertain,drafting=draftingTask(task),working=drafting&&!state.stale;
 const undoStatus=task.status==='merged'&&!state.stale?undoOutcome(task,reviewFolderName(state)):null;
 const finished=!drafting||state.advisoryPending||state.securityPending;
 const started=task.startedAt!==undefined||task.budget.elapsedMs>0||task.stepCount>0||task.runCount>0
  ||!!task.plan||task.candidateRecorded===true;
 const reviewInterruption=!readOnly&&task.dispositionAvailable&&!task.interruption
  ? <button disabled={!usable} onClick={()=>build.prepareAction('dispose')}>Review interruption</button> : null;
 const continueDraft=!readOnly&&task.interruption
  ? <button disabled={!build.canContinue()} onClick={()=>build.prepareAction('continue')}>Continue</button> : null;
 if(!task.active&&!started){
  const reason=task.interruption&&continueDraft ? WORKSPACE_COPY.interrupted
   : task.status==='failed'&&task.error ? buildFailureSummary(task) : null;
  if(!reason&&!reviewInterruption&&!continueDraft)return null;
  return <div className="zer0-chat-work">
   {reason&&<p role="status">{reason}</p>}
   {reviewInterruption}{continueDraft}
  </div>;
 }
 const summary=userBuildProse(task.finalSummary);
 const activity=<ConversationProgress state={state} finalSummary={finished?summary:null}
  files={{canOpenFile:filePanel?path=>filePanel.canOpen(state,path):undefined,onOpenFile:filePanel?path=>{filePanel.open(state,path);}:undefined}}/>;
 const blocked=state.steps.filter(step=>step.outcome==='refused').length;
 const worked=state.stale?WORKSPACE_COPY.draftStatusNA:CODEX_COPY.workedFor(task.budget.elapsedMs);
 const recorded=!!(state.steps.some(step=>step.outcome==='confirmed'&&step.action!=='FINAL')||state.runs.length||task.plan);
 // The one next step that is not already a button on the card (failed, interrupted, save unknown, cancelled, a failing
 // test command). The generic "Ask a follow-up…" line is dropped (the Owner's screenshot: clutter); the composer says it.
 const next=!readOnly&&!['review_ready','approved'].includes(task.status)?nextSteps(state).filter(item=>!/keep improving the same app/.test(item))[0]??null:null;
 return <section className="zer0-chat-work zer0-codex-work" aria-label="Current draft" data-state={state.stale?'stale':taskStateKey(task)}>
 <span className="zer0-sr-only" role="status">{undoStatus?.text??draftPhase(state)}</span>
 <UnconfirmedBanner state={state}/>
 {state.steps.length<task.stepCount&&<p className="zer0-source-caption">{TIMELINE_COPY.showingSome(state.steps.length,task.stepCount)}</p>}
 {blocked>0&&<p className="zer0-source-caption">{TIMELINE_COPY.blockedMerged(blocked)}</p>}
 {/* zer0a-gates A6 */}<DraftFailure build={build} state={state} readOnly={readOnly} plain fallback={null}/>{task.interruption&&<p>{WORKSPACE_COPY.interrupted}</p>}
 {finished?<>{recorded&&<details className="zer0-completed-activity"><summary>{CODEX_COPY.activity.title}</summary>{activity}</details>}
  {!task.budget.elapsedUnconfirmed&&<p className="zer0-worked-for">{worked}</p>}</>:activity}
 <BuildQuestions questions={task.questions??[]} pending={task.questionInput?.pending?.state}/>
 {working&&!readOnly&&<LiveWorkingLine state={state}/>}
 {finished&&<>
  {summary&&<div className="zer0-codex-summary"><MarkdownMessage content={summary}/></div>}
  {!state.stale&&task.inference?.fellBack&&<p className="zer0-review-note">{CODEX_COPY.card.inferenceFallback(task.inference.fallbackReason)}</p>}
  <section className="zer0-build-outcome" aria-label="Build outcome">
   <EndingCardGates state={state}>{g=><FailureShown build={build} state={state} readOnly={readOnly}>{failureShown=>{
    const canSave=!readOnly&&saveCopyEligible(task);
    const canDiscard=!readOnly&&!failureShown&&!task.active&&!['merged','discarded'].includes(task.status);
    return <TaskResultCard state={state} readOnly={readOnly} disabled={!usable} {...g} hideReason={failureShown} next={next} undoStatus={undoStatus} onOpenReview={readOnly?()=>false:g.onOpenReview}
    onInspectFile={filePanel?path=>filePanel.open(state,path):undefined}
    onLoadDiff={readOnly?undefined:more=>void build.loadDiff(more)}
    onShowInFinder={readOnly?()=>void build.revealResult(task.id):()=>void build.revealResult()}
    undo={readOnly?undefined:<ResultUndo build={build}/>}
    menuItems={(canSave||canDiscard)?<>
     {canSave&&<SaveElsewhereItem build={build} buildState={state}/>}
     {canDiscard&&<button type="button" disabled={!usable} onClick={()=>build.prepareAction('discard')}>{CODEX_COPY.card.discard}</button>}
    </>:undefined}
    files={readOnly?<HistoricalResult build={build} state={state} filePanel={filePanel}/>:undefined}
    details={!readOnly&&<RunRecovery build={build} state={state}/>}/>;
   }}</FailureShown>}</EndingCardGates>
   {!readOnly&&<ResultCard build={build} state={state}/>}
   <CodingWebsiteCard state={state} panel={filePanel} build={build}/>
   <CodingResultFooter state={state} summary={summary}/>
  </section>
 </>}
 {!readOnly&&<div className="zer0-chat-work-controls">{reviewInterruption}<UnlessFailureCard build={build} state={state} readOnly={readOnly}>{continueDraft}</UnlessFailureCard></div>}
 </section>;
}
export function CodingResultFooter({state,summary}:{state:BuildState;summary:string|null}){
 const updated=state.task?.updatedAt;
 const result=state.result;
 if(state.stale||!state.task)return null;
 const changed=result?.taskId===state.task.id?result.files.map(file=>file.path):[];
 const copy=[summary,testSummary(state).label,changed.join('\n')].filter(Boolean).join('\n\n');
 const date=typeof updated==='number'?new Date(updated):null;
 const time=date&&Number.isFinite(date.valueOf())?date:null;
 if(!time&&!copy)return null;
 const label=time?.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
 return <footer className="zer0-result-footer">
  {copy&&<CopyText text={copy} label={CODEX_COPY.card.copyResult}/>}
  {time&&label&&<time dateTime={time.toISOString()} title={label} aria-label={CODEX_COPY.card.updated(label)}>{time.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}</time>}
 </footer>;
}
/** Whether the A6 failure card is showing (so the result card does not repeat its reason). A component, so DraftActivity stays hook-free. */
function FailureShown({build,state,readOnly,children}:{build:BuildController;state:BuildState;readOnly:boolean;children:(shown:boolean)=>ReactNode}){return <>{children(useFailureShown(build,state,readOnly))}</>;}
const fileName=(path:string)=>path.split('/').filter(Boolean).at(-1)??path;
function fileLabels(files:readonly {path:string}[]) {
 const counts=new Map<string,number>();
 for(const {path} of files){const name=fileName(path);counts.set(name,(counts.get(name)??0)+1);}
 return (path:string)=>(counts.get(fileName(path))??0)>1?path:fileName(path);
}
/** A verified file name opens Coding's read-only result view for the exact digest it was shown with. */
/** Verified file list (historical turns) and the verified-source viewer. Show in Finder and
 * per-file Copy path live on the A5 ending card (onShowInFinder → build.revealResult(historyId?)). */
export function VerifiedFiles({result,state,open,list=true}:{result:BuildResultView;state:BuildState;open:(path:string)=>void;list?:boolean}){
 const label=fileLabels(result.files);
 return <>{list&&<ul className="zer0-result-files" aria-label="Verified changed files">{result.files.map(f=><li key={f.path}>
   <div className="zer0-result-file-info">
    <button type="button" className="zer0-file-link" disabled={state.stale||!!state.resultLoading||f.change==='removed'} title={f.change==='removed'?'Removed · nothing to open':'Read this verified file here'} onClick={()=>open(f.path)} aria-pressed={state.selectedFile===f.path}>{label(f.path)}</button>
    <small>{f.change}</small>
   </div>
  </li>)}</ul>}
  {result.file&&<details open className="zer0-result-source"><summary>{result.file.path} · verified retained candidate{result.state==='failed'?' · Read-only draft':''}</summary><pre className="zer0-build-output">{result.file.text}</pre></details>}</>;
}
export function AdvisoryReview({state}:{state:BuildState}){
 const view=state.advisory;if(!view||state.stale||view.report.identity.taskId!==state.task?.id||view.report.identity.candidate.bindingDigest!==state.result?.candidateDigest||view.resultRevision!==state.result?.revision)return null;
 return <section aria-label={WORKSPACE_COPY.reviewNotes}><h4>{WORKSPACE_COPY.notesOnDraft}</h4><p>{WORKSPACE_COPY.risk(view.report.risk.level)}</p>
 {view.report.outcome==='no_findings'?<p><EvidenceMark kind="noResults" word={WORKSPACE_COPY.noNotes}/></p>:<ol>{view.report.findings.map((finding,index)=><li key={index}><strong>{finding.severity}</strong>: {finding.explanation}<details><summary>{finding.location.path} · {finding.location.side} · line {finding.location.line}</summary><pre>{view.references[index].text}</pre>{view.references[index].evidence.map(ref=><p key={ref.source+ref.index}>{ref.source}[{ref.index}] · {ref.label} · {ref.outcome}: {ref.detail}</p>)}</details></li>)}</ol>}
 <p>{view.report.limitation}</p></section>;
}
export function SecurityFindings({state}:{state:BuildState}){
 const v=state.security;if(!v||state.stale||v.report.identity.taskId!==state.task?.id||v.report.identity.bindingDigest!==state.result?.candidateDigest||v.resultRevision!==state.result?.revision)return null;
 return <section aria-label={WORKSPACE_COPY.securityCheck}><h4>{WORKSPACE_COPY.securityCheck}</h4>
 {v.report.outcome==='no_findings'?<p><EvidenceMark kind="noResults" word={WORKSPACE_COPY.noProblems}/></p>:<ol>{v.report.findings.map((f,i)=><li key={i}><strong>{f.severity}</strong>: {f.detail}<p>Entry {f.entryIndex+1} · {f.side==='before'?WORKSPACE_COPY.sideBefore:WORKSPACE_COPY.sideAfter} · {f.line!==undefined?`line ${f.line}`:WORKSPACE_COPY.atPointer(String(f.jsonPointer))}</p></li>)}</ol>}
 <p>{WORKSPACE_COPY.checkedFiles(v.report.coverage.entries)}</p><details><summary>{WORKSPACE_COPY.whatWasChecked}</summary><ul>{v.report.coverage.rules.map(r=><li key={r.ruleId}>{WORKSPACE_COPY.ruleRow(r.ruleId,r.images,r.notApplicable)}</li>)}</ul></details><p>{v.report.limitation}</p></section>;
}
/** A5 retired the result surface here: the ending card (src/zer0/review/EndingCard.tsx) is the single
 * place for state, files, checks and verification. What remains: the explicit verified-result read the
 * ending card depends on (data only, once per settled task, no retry), and the advisory Review and
 * Security check controls (A6/A7 gates, not result UI). */
export function ResultCard({build,state}:{build:BuildController;state:BuildState}){
 const task=state.task!,result=state.result,noCandidate=task.status==='failed'&&task.candidateRecorded===false&&(!task.save||task.save.state==='not-attempted'),settled=['review_ready','approved','failed','merged'].includes(task.status)&&(!task.active||state.advisoryPending||state.securityPending);
 useEffect(()=>{if(settled&&!noCandidate&&!state.stale&&!result&&!state.resultLoading&&!state.resultError)void build.loadResult();},[build,task.id,task.status,task.active,state.stale,result,state.resultLoading,state.resultError,settled,noCandidate]);
 const inference=state.stale?undefined:task.inference;
 const engine=inference?.engine;
 const modelName=inference?.modelName;
 const gates=task.status==='review_ready'&&!!task.draft,shown=!!engine||!!modelName||gates||state.advisoryPending||!!state.advisoryError||!!state.advisory||state.securityPending||!!state.securityError||!!state.security;
 if(!settled||noCandidate&&!engine&&!modelName||!shown)return null;
 // Codex pass: the optional Review / Security check controls fold into one quiet disclosure (open while one runs or has a result).
 const busyOrDone=state.advisoryPending||state.securityPending||!!state.advisoryError||!!state.securityError||!!state.advisory||!!state.security;
 return <details className="zer0-codex-more-checks" open={busyOrDone||undefined}><summary>{CODEX_COPY.card.moreChecks}</summary><section className="zer0-result-card" aria-label="Draft checks">
 {engine&&<p>{CODEX_COPY.card.inference[engine]}</p>}
 {inference&&(inference.generationTps!==undefined||inference.promptTps!==undefined)&&<div>
  <p>Last model reply</p>
  {inference.generationTps!==undefined&&<p>{`Output speed · ${inference.generationTps.toLocaleString(undefined,{maximumFractionDigits:1})} tokens/s`}</p>}
  {inference.promptTps!==undefined&&<p>{`Prompt processing · ${inference.promptTps.toLocaleString(undefined,{maximumFractionDigits:1})} tokens/s`}</p>}
 </div>}
 {modelName&&<p>{CODEX_COPY.card.inferenceModel(modelName)}</p>}
 {modelName&&inference?.modelReason&&<p>{inference.modelReason}</p>}
 {task.status==='review_ready'&&task.draft&&<div>{state.advisoryPending?<button onClick={()=>void build.stopCurrent()}>{WORKSPACE_COPY.stopReview}</button>:<button disabled={!build.canReviewAdvisory()} onClick={()=>void build.requestAdvisoryReview()}>{WORKSPACE_COPY.review}</button>}</div>}
 {state.advisoryPending&&<p role="status">{WORKSPACE_COPY.reviewing}</p>}{state.advisoryError&&<p role="alert">{WORKSPACE_COPY.reviewFailed(state.advisoryError)}</p>}<AdvisoryReview state={state}/>
 {task.status==='review_ready'&&task.draft&&<div>{state.securityPending?<button disabled={state.securityStopping} onClick={()=>void build.stopCurrent()}>{WORKSPACE_COPY.stopSecurity}</button>:<button disabled={!build.canCheckSecurity()} onClick={()=>void build.requestSecurityCheck()}>{WORKSPACE_COPY.securityCheck}</button>}</div>}
 {state.securityPending&&<p role="status">{state.securityStopping?WORKSPACE_COPY.stopping:WORKSPACE_COPY.checkingSecurity}</p>}{state.securityError&&<p role="alert">{state.securityError}</p>}<SecurityFindings state={state}/>
 </section></details>;
}
/** Earlier turn: recorded effects, plus explicit verified reads that Coding may refuse as stale. */
export function HistoricalResult({build,state,filePanel}:{build:BuildController;state:BuildState;filePanel?:FilePanelActions|null}){
 const task=state.task!,result=state.result&&state.result.taskId===task.id&&!state.stale?state.result:null,superseded=!!task.draft&&task.draft.headId!==task.id;
 const earlierWebsite=state.resultError===CODEX_COPY.activity.earlierWebsite;
 const open=(path:string)=>{if(!filePanel?.open(state,path))void build.loadHistoricalResult(task.id,path,result?.candidateDigest);};
 const recorded=recordedFileChanges(state.steps),label=fileLabels(recorded),readable=['review_ready','approved','failed','merged'].includes(task.status)&&task.candidateRecorded!==false&&!superseded&&!earlierWebsite&&!state.stale;
 return <section aria-label={WORKSPACE_COPY.result}>
  {result?<VerifiedFiles result={result} state={state} open={open}/>
  :recorded.length>0&&<ul className="zer0-result-files" aria-label="Recorded file changes">{recorded.map(f=><li key={f.path}>{readable?<button type="button" className="zer0-file-link" disabled={!!state.resultLoading} title="Verify and read this file" onClick={()=>open(f.path)}>{label(f.path)}</button>:<span>{label(f.path)}</span>}<small>{f.change} · recorded</small></li>)}</ul>}
  {superseded&&<p className="zer0-source-caption">{BUILD_RESULT_SUPERSEDED}</p>}
  {earlierWebsite?<p className="zer0-source-caption">{CODEX_COPY.activity.earlierWebsite}</p>
   :state.resultError&&state.resultError!==BUILD_RESULT_SUPERSEDED&&<p role="alert">{CODEX_COPY.activity.unverifiedFiles}</p>}
  {task.savedVersion&&<details><summary>{WORKSPACE_COPY.savedVersion}</summary><code>{task.savedVersion.commit}</code></details>}</section>;
}
function RunRecovery({state,build}:{state:BuildState;build:BuildController}){
 const unresolved=state.task?.dispositionAvailable?state.runs.find(run=>run.state==='unknown'):null;
 if(!unresolved)return null;
 return <button type="button" disabled={state.stale||!!state.uncertain} onClick={()=>build.prepareAction('retire',unresolved.id)}>{DETAILS_COPY.retire}</button>;
}

/** A7: the right rail is the Review panel (Changes / Tests). Under ~1,100 px the same panel is the overlay sheet. */
export function ConversationContext({panelId="zer0-context",state,buildState,build,tab,onSelectTab,overlay,onClose,reviewFocus=null,askForChanges,filePanel}:{panelId?:string;state:ConversationState;buildState:BuildState;build:BuildController;tab:ContextTab;onSelectTab:(t:ContextTab)=>void;overlay:boolean;onClose:()=>void;reviewFocus?:string|null;askForChanges?:AskForChanges;filePanel?:FilePanelActions|null}){void state;const tabs:ContextTab[]=buildState.task?['Changes','Tests']:['Changes'];const current=tabs.includes(tab)?tab:'Changes';return <aside id={panelId} className={`zer0-context zer0-review-rail ${overlay?'is-overlay':''}`} role={overlay?'dialog':undefined} aria-modal={overlay||undefined} aria-label={GATES_COPY.panelLabel} tabIndex={-1}><div className="zer0-context-heading">{/* Codex pass (fix b69188, UIP): back control on the left; actions sit in the panel toolbar, never under the scroll. */}<button type="button" className="zer0-icon-button zer0-context-back" aria-label={CODEX_COPY.panel.back} title={CODEX_COPY.panel.back} onClick={onClose}><ChevronLeft size={16} aria-hidden="true"/><span className="zer0-sr-only">{CODEX_COPY.panel.back}</span></button>{tabs.length>1?<div className="zer0-context-tabs" role="tablist" aria-label={GATES_COPY.panelLabel}>{tabs.map(t=><button role="tab" aria-selected={t===current} key={t} onClick={()=>onSelectTab(t)}>{t==='Changes'?GATES_COPY.tabChanges:GATES_COPY.tabTests}</button>)}</div>:<h2 className="zer0-context-title">{GATES_COPY.tabChanges}</h2>}</div><div className="zer0-context-scroll">{current==='Changes'?<section className="zer0-context-card"><ReviewPanel build={build} state={buildState} focusPath={reviewFocus} askForChanges={askForChanges} filePanel={filePanel}/></section>:<section className="zer0-context-card"><TestsProgress details state={buildState}/><RunRecovery build={build} state={buildState}/></section>}</div></aside>;}
export function composerKey(event:Pick<KeyboardEvent,'key'|'metaKey'|'shiftKey'|'altKey'|'isComposing'>){return event.key==='Enter'&&!event.shiftKey&&!event.altKey&&!event.isComposing;}
/** Resize presentation only; never change text, selection, focus or dispatch. */
export function resizeConversationComposer(field:Pick<HTMLTextAreaElement,'clientWidth'|'scrollHeight'|'value'|'style'>){
 if(field.clientWidth<=0)return;field.style.height='0px';field.style.height=`${field.value?Math.min(192,Math.max(48,field.scrollHeight)):48}px`;
}
export function ConversationComposer({fieldId="zer0-draft",chat,state,navigation,nav,build,input,dictation,dictationState,taskState,onOpenAccess,activity=false,saved=false}:{activity?:boolean;saved?:boolean;fieldId?:string;chat:ConversationController;state:ConversationState;navigation:NavigationController;nav:NavigationState;build:BuildController;input:RefObject<HTMLTextAreaElement|null>;dictation:DictationController;dictationState:DictationState;taskState:TaskState;onOpenAccess?:()=>void}){
 const buildState=build.getSnapshot?.() as BuildState|undefined,conversation=currentConversation(state),coding=(conversation?.experience??state.experienceForNew)==='zer0';
 const files=useRef<HTMLInputElement>(null);const capture=!!dictationState.capturing||dictationState.phase==='processing',value=dictationState.provisional?.draft??nav.draft;const chatStop=chat.stopTarget(),codingStop=coding&&build.canStop();const send=sendState({stoppable:!!(chatStop||codingStop),stopping:state.stopping,saved});
 const [attachmentError,setAttachmentError]=useState('');
 const [steerError,setSteerError]=useState('');
 const [questionError,setQuestionError]=useState('');
 const [needsYouError,setNeedsYouError]=useState('');
 const [steerBusy,setSteerBusy]=useState(false);
 const [needsYouBusy,setNeedsYouBusy]=useState(false);
 useEffect(()=>{const field=input.current;if(!field)return;resizeConversationComposer(field);let width=field.clientWidth;const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(()=>{if(field.clientWidth===width)return;width=field.clientWidth;resizeConversationComposer(field);});observer?.observe(field);return()=>observer?.disconnect();},[input,value]);
 useEffect(()=>setAttachmentError(''),[state.selectedId,state.experienceForNew]);
 useEffect(()=>{if(typeof window==='undefined')return;const onKey=(event:KeyboardEvent)=>{const target=event.target as Element|null;const inTimeline=!!target?.closest?.('.zer0-timeline');if(!isStopShortcut(event,inTimeline)||chat.getSnapshot().stopping)return;const current=chat.getSnapshot();const codingNow=(currentConversation(current)?.experience??current.experienceForNew)==='zer0';const chatTarget=chat.stopTarget();if(!chatTarget&&!(codingNow&&build.canStop()))return;event.preventDefault();if(chatTarget)void chat.stop();else void build.stopCurrent();};window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey);},[chat,build]);

 const ownTask=!!buildState?.task?.draft&&buildState.task.draft.conversationId===conversation?.id;
 const taskRunning=!!codingStop&&!chatStop;
 const steerTaskId=activeSteerTaskId(buildState?.task??null,!!codingStop);
 const steerMode=!!steerTaskId&&taskRunning;
 const activeReply=state.active?.origin.conversationId===conversation?.id && state.active?.origin.access===chat.access ? state.active : null;
 const canReadRun=nav.connection.status==='online'&&!state.loading&&!state.stale&&(!conversation?.state||conversation.state==='active');
 const observedTask=ownTask&&buildState?.task?.draft?.access===chat.access?buildState.task:null;
 const lastMessage=conversation?.messages.at(-1);
 const lastUserMessage=conversation?.messages.filter(message=>message.role==='user').at(-1);
 const checkCoding=coding&&!activeReply&&(!!observedTask?.active||!!lastUserMessage?.workRef||lastMessage?.role!=='assistant');
 const staleTask=!!buildState?.stale||!!buildState?.uncertain;
 // A previously selected result can outlive a chat switch. Show only the current turn's save.
 const saveTask=canReadRun&&!staleTask&&state.phase!=='uncertain'&&observedTask?.save&&conversation&&lastUserMessage?.workRef
  &&observedTask.projectId===conversation.codingProjectRef?.codingProjectId&&observedTask.id===buildState?.taskId
  &&observedTask.draft?.headId===observedTask.id&&observesCodingTurn(observedTask,lastUserMessage.workRef,conversation.id,chat.access)
  ?observedTask:undefined;
 const explanationScope=JSON.stringify([canReadRun,checkCoding&&staleTask,state.phase==='uncertain',state.sessionId,chat.access,state.experienceForNew,state.selectedId,activeReply?.origin.id,observedTask?.id,conversation?.messages.at(-1)?.id]);
 const [explanation,setExplanation]=useState<{scope:string;text:string}|null>(null);
 useEffect(()=>{setExplanation(previous=>previous?.scope===explanationScope?previous:null);},[explanationScope]);
 const explanationQuestion=!state.attachments.length&&asksAboutRun(value,!!activeReply||!!observedTask?.active);
 const questionTask=ownTask&&coding&&steerMode&&buildState?.task?.questionInput&&!buildState.task.questionInput.pending
  ? buildState.task : null;
 const dictationError=useTransientDictationError(dictationState,nav.draft,state.sendSequence);
 useEffect(()=>{setSteerError('');},[buildState?.task?.id,buildState?.task?.pendingDelivery?.id]);
 useEffect(()=>{setQuestionError('');},[conversation?.id,buildState?.task?.id]);
 useEffect(()=>{setNeedsYouError('');},[buildState?.task?.id,buildState?.task?.needsYou?.pausedAt,buildState?.task?.status]);
 async function attach(list:FileList|null){const selected=Array.from(list??[]),identity=chat.attachmentDraftIdentity();try{if(!selected.length)return;setAttachmentError('');const additions:Attachment[]=[];for(const file of selected){validateDocumentFile(file.name,file.type,file.size);const dataUrl=await new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result));r.onerror=()=>reject(new Error(WORKSPACE_COPY.attachFailed));r.readAsDataURL(file);});additions.push({id:crypto.randomUUID(),name:file.name,kind:'file',dataUrl});}chat.appendSelectedAttachments(identity,additions);}catch(e){setAttachmentError(e instanceof Error?e.message:WORKSPACE_COPY.attachFailed);}finally{if(files.current)files.current.value='';}}
 async function submitSteer(){
  if(!steerTaskId||steerBusy||capture)return;
  const text=nav.draft.trim();
  if(!text)return;
  const composerIdentity=chat.attachmentDraftIdentity();
  const draftRevision=navigation.getDraftRevision();
  const sameComposer=()=>chat.attachmentDraftIdentity()===composerIdentity
    && build.getSnapshot().task?.id===steerTaskId && navigation.getDraftRevision()===draftRevision;
  setSteerBusy(true);setSteerError('');
  try{
   await build.steer(steerTaskId,text);
   if(sameComposer())navigation.setDraft('');
  }catch{
   if(sameComposer())setSteerError(NEEDS_YOU_COPY.steerError);
  }finally{setSteerBusy(false);}
 }
 async function onComposerSend(){
  if(explanationQuestion){
   if(capture||!canReadRun)return;
   let text:string;
   if(state.phase==='uncertain') text=UNAVAILABLE;
   else if(checkCoding) text=explainCodingRun(conversation??undefined,chat.access,observedTask,staleTask);
   else {
    const phase=state.stopping?'stopping':activeReply?.phase??(activeReply?.status==='admitting'?'admitting':'running');
    text=explainChatRun(conversation??undefined,chat.access,activeReply?{origin:activeReply.origin,phase,waitingReason:activeReply.waitingReason}:undefined);
   }
   setExplanation({scope:explanationScope,text});
   navigation.setDraft('');
   return;
  }
  setExplanation(null);
  if(steerMode){await submitSteer();return;}
  await chat.send();
 }
 async function submitQuestion(){
  const draft=questionTask?.draft,original=nav.draft,text=original.trim();
  if(!questionTask||!draft||!text||text.length>BUILD_QUESTION_MAX_LENGTH||steerBusy||capture||state.attachments.length)return;
  setSteerBusy(true);setQuestionError('');
  try{
   await build.askBetweenSteps(questionTask.id,draft.access,draft.conversationId,text);
   if(chat.getSnapshot().selectedId===draft.conversationId&&navigation.getSnapshot().draft===original)navigation.setDraft('');
  }catch{
   if(chat.getSnapshot().selectedId===draft.conversationId)setQuestionError('ZER0 couldn’t confirm that the question was queued.');
  }finally{setSteerBusy(false);}
 }
 return <section className="zer0-chat-composer" data-coding={coding||undefined} aria-label="Message composer">
  {/* Codex pass: the working line is inline in the chat now (LiveSteps.tsx), not pinned above the composer. */}
  {ownTask&&buildState&&shouldShowNeedsYouCard(buildState.task)&&<NeedsYouCard task={buildState.task} busy={needsYouBusy} error={needsYouError} onPick={async option=>{
   const id=buildState.task?.id;if(!id)return;
   setNeedsYouBusy(true);setNeedsYouError('');
   try{await build.resumeNeedsYou(id,option.label);}
   catch{setNeedsYouError(NEEDS_YOU_COPY.cardError);}
   finally{setNeedsYouBusy(false);}
  }}/>}
  {ownTask&&buildState&&shouldShowSteerChip(buildState.task)&&buildState.task?.pendingDelivery&&<SteerChip pending={buildState.task.pendingDelivery} busy={steerBusy} error={steerError} onChange={async()=>{
   const id=buildState.task?.id,deliveryId=buildState.task?.pendingDelivery?.id;if(!id)return;
   setSteerBusy(true);setSteerError('');
   try{await build.flipSteer(id,deliveryId);}catch{setSteerError(NEEDS_YOU_COPY.steerError);}finally{setSteerBusy(false);}
  }} onCancel={async()=>{
   const id=buildState.task?.id,deliveryId=buildState.task?.pendingDelivery?.id;if(!id)return;
   setSteerBusy(true);setSteerError('');
   try{await build.cancelSteer(id,deliveryId);}catch{setSteerError(NEEDS_YOU_COPY.steerError);}finally{setSteerBusy(false);}
  }}/>}
  <div className="zer0-chat-field" data-working={activity}><RowLight moving={activity}/>
  <textarea ref={input} id={fieldId} aria-label="Message" autoFocus={nav.localChatRevision>0} rows={1} value={value} readOnly={capture} aria-busy={capture} onChange={e=>navigation.setDraft(e.target.value)} placeholder={steerMode?NEEDS_YOU_COPY.placeholderWhileRunning:`Ask ${experienceLabel(currentConversation(state)?.experience??state.experienceForNew)} anything…`} onKeyDown={e=>{if(composerKey(e.nativeEvent)&&!capture&&(explanationQuestion||steerMode||!taskRunning)){e.preventDefault();void onComposerSend();}}}/>
  {chatStop||codingStop?<button type="button" className="zer0-chat-send" data-send-state={send} aria-label="Stop" title={state.stopping?'Stopping…':TIMELINE_COPY.stopHint} aria-keyshortcuts="Meta+." disabled={state.stopping} onClick={()=>chatStop?void chat.stop():void build.stopCurrent()}><span className="zer0-stop-glyph" aria-hidden="true"/></button>:null}
  {(steerMode&&value.trim()||explanationQuestion&&(chatStop||codingStop))?<button type="button" className="zer0-chat-send" data-send-state="ready" aria-label="Send" title={explanationQuestion?'Explain this run':'Send steer · Enter'} disabled={capture||steerBusy||(explanationQuestion&&!canReadRun)} onClick={()=>void onComposerSend()}><ArrowUp size={17} className="zer0-send-arrow" aria-hidden="true"/></button>:null}
  {!(chatStop||codingStop)&&!steerMode?<button type="button" className="zer0-chat-send" data-send-state={send} aria-label="Send" title={send==='saved'?'Saved to a local version · Send':coding&&buildState?.uncertain&&!chat.canSend()?unconfirmedBuildSendNotice(buildState.uncertain.action):'Send · Enter (Shift+Enter for a new line)'} disabled={capture||(explanationQuestion?!canReadRun:!chat.canSend())} onClick={()=>void onComposerSend()}>{send==='saved'?<Check size={17} className="zer0-saved-glyph" aria-hidden="true"/>:<ArrowUp size={17} className="zer0-send-arrow" aria-hidden="true"/>}</button>:null}
  </div>
  {canReadRun&&explanation?.scope===explanationScope&&<p role="status" className="zer0-read-status">{explanation.text}</p>}
  {questionTask&&value.trim()&&!explanationQuestion&&<button type="button" className="zer0-link-button"
   disabled={steerBusy||capture||!!state.attachments.length||value.trim().length>BUILD_QUESTION_MAX_LENGTH}
   onClick={()=>void submitQuestion()}>Ask between steps</button>}
  <div className="zer0-chat-composer-row"><input ref={files} hidden type="file" multiple accept={CHAT_DOCUMENT_EXTENSIONS.join(',')} onChange={e=>void attach(e.target.files)}/><button type="button" className="zer0-icon-button" aria-label="Attach documents" title="Attach bounded documents for Chat" disabled={capture||state.phase!=='idle'} onClick={()=>files.current?.click()}><Plus size={18}/></button><DictationButton controller={dictation} input={input}/>{/* t1003s3329 (the Owner): no Research action in the composer; Send is unchanged. */}{(currentConversation(state)?.experience??state.experienceForNew)==='zer0'&&<PermissionsMenu buildState={buildState} projectId={conversation?.codingProjectRef?.codingProjectId} onChangeFolder={onOpenAccess} showFolder={false} saveTask={saveTask}/>}<span className="zer0-chat-model">{coding&&nav.connection.status==='online'?<CodingModelMenu
    scope={conversation?.id??'new'} enabled={nav.connection.status==='online'&&!state.stale&&!state.loading}
    waiting={modelIsWaitReason(nav.connection,taskState)?modelStatusLabel({connection:nav.connection,readiness:taskState.readiness,loading:taskState.readinessLoading}):undefined}
    busy={state.phase!=='idle'||!!state.active||taskRunning||!!state.modelSelectionPending}
    stagedModel={state.draftCodingModel}
    draftModelSaved={state.draftModelSaved}
    read={()=>chat.readCodingModels(conversation?.id??null)}
    choose={(modelId,selectionRevision)=>chat.selectCodingModel(conversation?.id??null,modelId,selectionRevision)}
   />:<ModelStatusMenu placement="composer" connection={nav.connection} readiness={taskState.readiness} loading={taskState.readinessLoading}/>}</span></div>
  {attachmentError&&<p className="zer0-read-error" role="alert">{attachmentError}</p>}
  {steerError&&!shouldShowSteerChip(buildState?.task)&&<p className="zer0-read-error" role="alert">{steerError}</p>}
  {questionError&&<p className="zer0-read-error" role="alert">{questionError}</p>}
  {state.attachments.length>0&&<div className="zer0-evidence-chips">{state.attachments.map(a=><span key={a.id}>{a.name}<button aria-label={`Remove ${a.name}`} onClick={()=>chat.setAttachments(state.attachments.filter(row=>row.id!==a.id))}>×</button></span>)}</div>}
  {dictationState.capturing||dictationState.phase==='processing'?<p role="status">{dictationState.message}</p>:dictationError.show?<p role="status" className="zer0-dictation-error">{dictationState.message} <button type="button" className="zer0-path-action" onClick={dictationError.dismiss}>{TIMELINE_COPY.dismissDictationError}</button></p>:null}
  {dictationState.displaced&&<div><pre>{dictationState.displaced.text}</pre><button onClick={()=>{const f=input.current;if(f)dictation.placeTranscript(f.selectionStart,f.selectionEnd);}}>Place transcript</button><button onClick={dictation.discardTranscript}>Discard transcript</button></div>}
 </section>;
}

/** A9: the light folder consent (zer0a-gates). Auto-apply is offered nowhere until the Owner rules. */
export function ManagedConsent({chat,state}:{chat:ConversationController;state:ConversationState}){return <LightFolderConsent chat={chat} state={state}/>;}
export function ManagedCapacity({chat,state,build}:{chat:ConversationController;state:ConversationState;build:BuildController}){
 const managed=state.managed!,[budget,setBudget]=useState(String((managed.limits?.budgetBytes??0)/1024**3));
 return <section aria-label={WORKSPACE_COPY.folderSpace}><h3>{WORKSPACE_COPY.folderFull}</h3><p>{WORKSPACE_COPY.noFilesDeleted}</p>{managed.usage&&<p>{WORKSPACE_COPY.using(managed.usage.bytes)}</p>}<ul>{managed.usage?.byLocation.map(row=><li key={row.path}>{WORKSPACE_COPY.locationRow(row.path,row.bytes)}</li>)}</ul>{!!managed.usage?.incomplete.length&&<p>{WORKSPACE_COPY.unfinishedKept} {managed.usage.incomplete.join(', ')}</p>}{managed.canRaise&&<label>{WORKSPACE_COPY.spaceLimit}<input type="number" value={budget} onChange={e=>setBudget(e.target.value)}/><button onClick={()=>void chat.raiseManagedLimit(Number(budget)*1024**3)}>{WORKSPACE_COPY.raiseLimit}</button></label>}{!currentConversation(state)?.codingProjectRef&&<button onClick={()=>chat.useExternalFolder()}>{WORKSPACE_COPY.chooseFolder}</button>}{build.getSnapshot().task&&<button onClick={()=>void build.refresh()}>{WORKSPACE_COPY.reviewCurrentDraft}</button>}</section>;
}

/** Whether "Save a copy elsewhere…" belongs in the result card's More menu (same rule SeedControls uses). */
export function saveCopyEligible(task:BuildState['task']){return !!task&&task.candidateRecorded!==false&&!task.active&&!task.interruption&&(!task.draft||task.draft.headId===task.id)&&['failed','review_ready','approved','merged'].includes(task.status);}
/** Codex pass: placement 'menu' is the Save elsewhere entry in the result card's More menu (trigger and form);
 * 'transcript' (default) keeps only the status pieces (Check what happened, errors) under the chat. */
export function SeedControls({chat,state,build,buildState,recovery=false,placement='transcript'}:{chat:ConversationController;state:ConversationState;build:BuildController;buildState:BuildState;recovery?:boolean;placement?:'transcript'|'menu'}){
 const [proposal,setProposal]=useState<Awaited<ReturnType<ConversationController['seedProposal']>>|null>(null),[captures,setCaptures]=useState<Awaited<ReturnType<ConversationController['readRestoredCaptures']>>|null>(null),[area,setArea]=useState<Awaited<ReturnType<ConversationController['inspectManagedArea']>>|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [inspection,setInspection]=useState<Awaited<ReturnType<ConversationController['inspectRestoredCapture']>>|null>(null);
 const task=buildState.task,eligible=saveCopyEligible(task),disabled=busy||state.stale||state.phase!=='idle'||!build.canAct();
 const read=async(action:()=>Promise<void>)=>{setBusy(true);setError('');try{await action();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
 useEffect(()=>{setProposal(null);},[task?.id]);
 if(placement==='menu'&&!eligible&&!proposal&&!recovery&&!error)return null;
 return <section aria-label={WORKSPACE_COPY.savedWork}>
 {eligible&&!recovery&&placement==='menu'&&!proposal&&<button type="button" disabled={disabled} onClick={()=>void read(async()=>{setProposal(await chat.seedProposal());await build.open();})}>{CODEX_COPY.card.saveCopy}</button>}
 {placement==='menu'&&proposal&&<section className="zer0-folder-consent"><h3>{WORKSPACE_COPY.saveCopyTitle}</h3><p>{GATES_COPY.saveSource(reviewFolderName(buildState))}. {WORKSPACE_COPY.saveCopyBody}</p><details className="zer0-result-technical"><summary>Details</summary><p>{GATES_COPY.saveSourceTask} <code>{task?.id}</code></p></details><label>New folder name<input value={buildState.name} onChange={e=>build.setName(e.target.value)}/></label><button disabled={disabled||!buildState.name.trim()} onClick={()=>{const p=proposal;setProposal(null);void chat.saveElsewhere(p,buildState.name.trim());}}>Choose folder and create draft</button><button onClick={()=>setProposal(null)}>Cancel</button></section>}
 {recovery&&<details><summary>{WORKSPACE_COPY.restoredWork}</summary><p>{WORKSPACE_COPY.restoredReadOnly}</p><button disabled={disabled} onClick={()=>void read(async()=>{setCaptures(await chat.readRestoredCaptures());setArea(await chat.inspectManagedArea());})}>{WORKSPACE_COPY.showRestored}</button>
 {captures&&<><p>{captures.captureId?WORKSPACE_COPY.restoredCounts(captures.failed.length,captures.excluded.length):WORKSPACE_COPY.nothingRestored}</p>{captures.external.length>0&&<p>{WORKSPACE_COPY.externalNotRestored(captures.external)}</p>}{(captures.excluded.length+captures.unavailableLocations.length+captures.areaExclusions.length+captures.external.length)>0&&<p>{WORKSPACE_COPY.someNotRestored}</p>}{captures.unavailableLocations.map(e=><p key={e.codingProjectId}><code>{e.path}</code> · {e.reason}</p>)}{captures.areaExclusions.map(e=><p key={e.path}><code>{e.path}</code> · {e.reason}</p>)}{(captures.captureId||captures.excluded.length+captures.unavailableLocations.length+captures.areaExclusions.length>0)&&<details><summary>{WORKSPACE_COPY.details}</summary>{captures.captureId&&<p>{captures.captureId}</p>}{captures.excluded.map(e=><p key={e.taskId}>{e.taskId}: {e.reason}</p>)}{captures.unavailableLocations.map(e=><p key={e.codingProjectId}>{e.codingProjectId} · {e.path}</p>)}{captures.areaExclusions.map(e=><p key={e.path}>{e.areaId} · {e.path}</p>)}</details>}{area&&!area.area&&<div><p>{WORKSPACE_COPY.allowFoldersIn(area.defaults.parentPath,area.defaults.limits.budgetBytes,area.defaults.limits.maxLocations,area.defaults.limits.freeFloorBytes)}</p><button disabled={disabled} onClick={()=>void read(async()=>{await chat.allowAdoptionArea(area);setArea(await chat.inspectManagedArea());})}>{WORKSPACE_COPY.allow}</button></div>}{captures.locations.map(l=><div key={l.codingProjectId}><p>{WORKSPACE_COPY.restoredRow(l.name)}</p><details><summary>{WORKSPACE_COPY.details}</summary><p>{l.head}</p></details><p>{area?.area?WORKSPACE_COPY.opensIn(area.area.path):WORKSPACE_COPY.allowFoldersFirst}</p><button disabled={disabled} onClick={()=>void read(async()=>setInspection(await chat.inspectRestoredCapture(captures.captureId!,l.codingProjectId)))}>{WORKSPACE_COPY.showFiles}</button><button disabled={disabled||!area?.area} onClick={()=>void read(()=>chat.adoptCaptured(captures.captureId!,l.codingProjectId))}>{WORKSPACE_COPY.openInNewChat}</button></div>)}</>}
 {inspection&&<section aria-label={WORKSPACE_COPY.restoredFiles}><p>{WORKSPACE_COPY.notCheckedHere(inspection.label)}</p><details><summary>{WORKSPACE_COPY.details}</summary><p>{inspection.filesDigest}</p></details>{inspection.files.map(f=><details key={f.path}><summary>{f.path}</summary><pre>{f.text}</pre></details>)}</section>}</details>}{placement==='transcript'&&state.phase==='uncertain'&&<button disabled={busy} onClick={()=>void chat.reconcileSeed()}>{WORKSPACE_COPY.checkWhatHappened}</button>}{error&&<div role="alert"><p>{WORKSPACE_COPY.somethingWrong}</p><details><summary>{WORKSPACE_COPY.details}</summary><pre>{error}</pre></details></div>}
 </section>;
}

function ProjectSourceChoice({projectId,chat,state}:{projectId:string;chat:ConversationController;state:ConversationState}){
 const [projects,setProjects]=useState<ProjectList|null>(null),[error,setError]=useState('');
 useEffect(()=>{let live=true;(()=>{const client=new ProjectClient();client.setExperience(state.experienceForNew);return client.list();})().then(p=>{if(live)setProjects(p);}).catch(()=>{if(live)setError('Project sources unavailable. Refresh this view before selecting a source.');});return()=>{live=false;};},[projectId,state.experienceForNew]);
 const project=projects?.projects.find(p=>p.id===projectId);
 return <div className="zer0-source-caption">{error?<p role="status">{error}</p>:project&&<label>Source for next message <select disabled={state.phase!=='idle'||!!state.active} value={state.sourceForNext??''} onChange={e=>chat.selectSource(e.target.value||null)}><option value="">Automatic · sole source or Project default</option>{project.sourceLinks?.map(s=><option key={s.id} value={s.id}>{s.label}{s.id===project.primarySourceId?' · default':''}</option>)}</select></label>}<p>Selection applies on Send. It does not change the working folder or grant access.</p></div>;
}

export function ManagedFolderConsent({chat,state}:{chat:ConversationController;state:ConversationState}){
 const view=state.folderApproval;
 return <section aria-label="Existing folder approval"><button disabled={state.stale||!['idle','uncertain'].includes(state.phase)||!!state.active} onClick={()=>void chat.inspectFolderApproval()}>Read folder approval</button>{state.managed?.status==='needs-folder-consent'&&<p>This folder needs explicit approval. Re-allowing the working area does not restore revoked folder access.</p>}{view&&<><p><code>{view.folder.path}</code></p><p>Allowed roots: {view.folder.allowedRoots.join(', ')}. Changes stay isolated until fresh Review/Apply. No saved request will resume.</p>{view.folder.authorized?<p>This folder is currently allowed.</p>:<><button disabled={state.phase!=='idle'||state.stale} onClick={()=>void chat.confirmFolderApproval()}>Allow this folder again</button><button disabled={state.phase!=='idle'} onClick={()=>chat.cancelFolderApproval()}>Cancel</button></>}</>}</section>;
}

/** A8 / F75: in a coding chat the model is shown only when it is the reason for waiting. */
export function modelIsWaitReason(connection:NavigationState['connection'],task:Pick<TaskState,'readiness'|'readinessLoading'>){
 const o=task.readiness?.observation;
 return connection.status!=='online'||task.readinessLoading||!o||!(o.state==='ready'&&o.codingLoaded);
}
/** A8 / F59: empty coding chat · the project, two grey lines and its recent tasks. */
export function EmptyCodingChat({projectId,state}:{projectId:string;state:BuildState}){
 const project=state.projects.find(p=>p.id===projectId);if(!project)return null;
 const recent=state.tasks.filter(t=>t.projectId===projectId).sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,3);
 return <div className="zer0-chat-empty zer0-coding-empty"><h2>{EMPTY_CODING_COPY.title(project.name)}</h2>
  {EMPTY_CODING_COPY.lines.map(line=><p key={line} className="zer0-source-caption">{line}</p>)}
  {recent.length>0&&<section aria-label={EMPTY_CODING_COPY.recent}><h3>{EMPTY_CODING_COPY.recent}</h3><ul>{recent.map(t=><li key={t.id}>{t.title}</li>)}</ul></section>}
 </div>;
}
/** A10 / F51: two chips prefill a NEW turn in the composer. Nothing is sent automatically. */
export function AmbiguityChips({chat,state}:{chat:ConversationController;state:ConversationState}){
 const request=currentConversation(state)?.messages.filter(m=>m.role==='user').at(-1)?.content??'';
 return <div className="zer0-ambiguity-chips" role="group" aria-label={AMBIGUITY_COPY.label}>
  <button type="button" className="zer0-chip" disabled={!!state.active||state.phase!=='idle'} onClick={()=>chat.prefillTurn(AMBIGUITY_COPY.explainPrefill(request))}>{AMBIGUITY_COPY.explain}</button>
  <button type="button" className="zer0-chip" disabled={!!state.active||state.phase!=='idle'} onClick={()=>chat.prefillTurn(AMBIGUITY_COPY.buildPrefill(request))}>{AMBIGUITY_COPY.build}</button>
 </div>;
}

/** Verification with no running check is Unconfirmed, never an endless spinner. The working
 * mark appears only while a result read is actually in flight. */
export function VerificationState({state}:{state:BuildState}){
 return <p role="status" className="zer0-verification-state">{state.resultLoading?<EvidenceMark kind="working" word={REVIEW_COPY.ending.verify.pending}/>:<EvidenceMark kind="unconfirmed" word={REVIEW_COPY.ending.verify.unconfirmed}/>}</p>;
}
/** A speech-recognition failure shows once, where it happened: dismissible, and gone after the
 * next input or a new turn. Never a persistent banner. */
export function useTransientDictationError(dictation:DictationState,draft:string,turn:number){
 const [seen,setSeen]=useState<{source:DictationState;draft:string;turn:number;dismissed:boolean}|null>(null);
 useEffect(()=>{if(dictation.phase==='error')setSeen(prev=>prev?.source===dictation?prev:{source:dictation,draft,turn,dismissed:false});},[dictation,draft,turn]);
 const current=seen?.source===dictation?seen:null;
 const show=dictation.phase==='error'&&(!current||!current.dismissed&&current.draft===draft&&current.turn===turn);
 return {show,dismiss:()=>setSeen({source:dictation,draft,turn,dismissed:true})};
}
