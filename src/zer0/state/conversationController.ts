import {ROUTE_ASK_NOTICE} from '../chat/timelineCopy';
import {CODEX_COPY} from '../chat/codexCopy';
import {shortCodingChatTitle} from '../navigation/chatTitle';
import {currentResearchDocuments} from '../../../shared/contracts/documentResearch';
import {isConversationSchemaVersion} from '../../../shared/contracts/conversationSchema';
import {CONVERSATION_PROPOSAL_TTL,type RouteV2Result} from '../../../shared/contracts/conversationRoute';
import {MANAGED_AREA_COLLISION,type ManagedLimits} from '../../../shared/contracts/managedCoding';
import {conversationInExperience,type ConversationExperience} from '../../../shared/contracts/conversationExperience';
import {ConversationClient,ConversationRefusal,type TurnRequest,type Consent} from '../api/conversationClient';
import type {WorkspacePayload} from '../../lib/zeroos/conversationDurability';
import type {Conversation,Attachment} from '../../lib/zeroos/types';
import type {ChatRequestSnapshot} from '../../../shared/contracts/chatRequest';
import {rememberConversationSelection,recalledConversationSelection} from '../../lib/zeroos/conversationApi';
import {validateCurrentDocuments} from '../../../shared/contracts/chatAttachments';
import {studioAccess,studioContentIdentity} from '../../lib/zeroos/studioAccess';
import type {NavigationController} from './presentation';
import type {BuildController,BuildState} from './buildController';
import type {CodingModelChoices} from '../../../shared/contracts/modelLibrary';
import type {ConversationWorkRef} from '../../../shared/contracts/conversationCoding';
type FirstWorkingLocation={turn:TurnRequest; sessionId:string; expiresAt:number};
type DefaultChatOpening={
 key:string; scope:number; identity:string|null; session:string|null; stop:()=>void;
 interrupted:boolean; status:'opening'|'unconfirmed'|'not-created'; createdId:string|null; revision:number;
};
type DraftCodingModel={id:string;selectionRevision:string};
type ConversationDraft={text:string;attachments:Attachment[];codingModel?:DraftCodingModel};
export interface ConversationState {
 draftModelSaved?:{conversationId:string;choices:CodingModelChoices};
 firstWorkingLocation?:FirstWorkingLocation;draftCodingModel?:DraftCodingModel;modelSelectionPending?:boolean;startingCoding?:'chat'|'turn';readVisit?:number;folderApproval:import('../../../shared/contracts/managedFolderApproval').ConversationFolderApproval|null;sourceForNext:string|null;sourceOptions:{id:string;label:string}[];managed:RouteV2Result|null;externalConsent:boolean;experienceForNew:ConversationExperience;sendSequence:number;workspace:WorkspacePayload|null;selectedId:string|null;loading:boolean;stale:boolean;phase:'idle'|'saving'|'routing'|'consent'|'uncertain';notice:string|null;error:string|null;turn:TurnRequest|null;active:ChatRequestSnapshot|null;sessionId:string|null;stopping:boolean;attachments:Attachment[];unsavedReply:string|null;hadUnconfirmedRequest:boolean;organizationPending?:boolean;organizationError?:string|null;organizationUncertain?:boolean;}
const message=(e:unknown)=>e instanceof Error?e.message:'Conversation source unavailable.';
const OTHER_MODE='That conversation belongs to the other mode. Switch modes to open it. No request was sent.';
const STOP_PENDING='Stop requested for this response.';
/** #63 (Design Reviewer wording): shown when an unconfirmed Build action blocks a Coding Send, and as the disabled Send button's title. */
export function unconfirmedBuildSendNotice(action:string|null|undefined){
 const name=action==='stop'?'Stop':action==='apply'?'Apply':action==='discard'?'Discard':'action';
 return "The last "+name+" hasn't finished yet. Check the project, then try again.";
}
const terminalReply=(r:ChatRequestSnapshot)=>['completed','failed','cancelled','interrupted','save_failed'].includes(r.status);
const live=(r:ChatRequestSnapshot)=>r.status==='admitting'||r.status==='running';
function codingRouteNotice(result:RouteV2Result,conversation:Conversation|null,turn:TurnRequest){
 if(conversation?.id===turn.conversationId&&conversation.experience==='zer0'&&conversation.codingProjectRef){
  // Choosing another project opens a separate chat. It cannot renew the old draft’s access.
  if(result.status==='needs-folder-consent'&&result.reason?.startsWith('Folder access is revoked.'))
   return 'Access to this chat’s folder was revoked. Choosing a different Git project opens a new chat.';
  if(result.status==='needs-area-consent'||result.status==='needs-folder-consent')
   return 'ZER0 can’t use this chat’s folder. Choosing a different Git project opens a new chat.';
  if(result.status==='refused'&&result.reason==='Continue source or authority changed.')
   return 'ZER0 couldn’t verify this draft’s files or folder access. No new task started.';
 }
 return ['needs-area-consent','needs-target','needs-folder-consent'].includes(result.status??'')?CODEX_COPY.workingFolder.chooseForChat:result.reason;
}
export function currentConversation(s:ConversationState){return s.workspace?.conversations.find(c=>c.id===s.selectedId)??null;}
/** An explicit turn owns its exact task. Continue may advance its head without adding another message. */
export function observesCodingTurn(task:BuildState['task'],ref:ConversationWorkRef,conversationId:string,access:string){
 const draft=task?.draft;
 if(!task||!draft||draft.conversationId!==conversationId||draft.access!==access||draft.id!==ref.draftId)return false;
 if(task.id===ref.taskId)return true;
 return !!task.continuedFrom&&draft.headId===task.id&&draft.headRequestId===ref.requestId&&draft.revision>ref.expectedDraftRevision+1;
}

/** Session-local view and one-shot orchestration. Conversations/Coding own all durable facts. */
export class ConversationController {
 private state:ConversationState={folderApproval:null,sourceForNext:null,sourceOptions:[],managed:null,externalConsent:false,experienceForNew:'zer0',sendSequence:0,workspace:null,selectedId:null,loading:false,stale:true,phase:'idle',notice:null,error:null,turn:null,active:null,sessionId:null,stopping:false,attachments:[],unsavedReply:null,hadUnconfirmedRequest:false,organizationPending:false,organizationError:null,organizationUncertain:false};
 // Session-local ownership prevents a successful poll from clearing mutation/refusal evidence.
 private readError=false;
 // A complete reply observation belongs only to the Coding row visible at that read.
 private repliesElsewhere=false;
 private viewedReadAttempt:string|null=null;private viewedForcedState:string|null=null;private initialViewedVisit:string|null=null;
 private drafts=new Map<string,ConversationDraft>();
 // An early Stop can leave the saved user message without a task. Keep only
 // the confirmed message identity for this controller and Supervisor session.
 private stoppedReplies=new Map<string,Pick<TurnRequest,'access'|'userMessageId'>>();
 wasReplyStopped(conversation:Conversation){
  const last=conversation.messages.at(-1),stop=this.stoppedReplies.get(conversation.id);
  return conversation.experience==='zer0'&&last?.role==='user'&&!last.workRef
   &&this.state.workspace?.access===this.client.access&&stop?.access===this.client.access&&stop.userMessageId===last.id;
 }
 private attachmentEpoch=0;
 // A missing conversation must never turn its unsent text or files into a new draft.
 private unavailableDraftId:string|null=null;
 private holdUnavailableDraft(id:string){
  this.unavailableDraftId=id;
  this.attachmentEpoch++;
 }
 private clearUnavailableSelection(id:string){
  this.holdUnavailableDraft(id);
  this.build.clearSelection();
  this.initialViewedVisit=null;
  rememberConversationSelection(this.client.access,'');
  this.update({selectedId:'',stale:false,notice:'This conversation is unavailable. Copy any draft you want to keep, then choose New Chat or another conversation. Nothing was sent.'});
 }
 private conversationDraftKey(id:string){return 'conversation:'+this.state.experienceForNew+':'+id;}
 private viewKey(){
  const id=this.unavailableDraftId||this.state.selectedId;
  return this.openingDefaultChat?.key||(id?this.conversationDraftKey(id):'new:'+this.state.experienceForNew);
 }
 private keepDraft(key=this.viewKey()){this.drafts.set(key,{text:this.navigation.getSnapshot().draft,attachments:this.state.attachments,codingModel:this.state.draftCodingModel});}
 private restoreDraft(){const draft=this.drafts.get(this.viewKey());this.navigation.setDraft(draft?.text??'');this.update({attachments:draft?.attachments??[],draftCodingModel:draft?.codingModel});}
 private selections=new Map<ConversationExperience,string>();
 private eligible(id:string|null|undefined,experience=this.state.experienceForNew){const row=id?this.state.workspace?.conversations.find(c=>c.id===id):undefined;return !!row&&(!row.state||row.state==='active')&&conversationInExperience(row,experience);}
 private foreign(id:string|null|undefined){const row=id?this.state.workspace?.conversations.find(c=>c.id===id):undefined;return !!row&&!conversationInExperience(row,this.state.experienceForNew);}
 /** Owner amendment 2026-10-16: the mode owns visible history, selection and new-chat stamping; each mode keeps its own in-session selection and drafts. */
 setExperience(experience:ConversationExperience){if(this.state.phase!=='idle')return;if(experience!=='zeroos'&&experience!=='zer0')return;if(experience===this.state.experienceForNew||!this.canNavigate()||this.state.active)return;
  this.leaveDraft();this.selections.set(this.state.experienceForNew,this.state.selectedId??'');
  const remembered=this.selections.get(experience)??'',selectedId=remembered;
  this.epoch++;this.attachmentEpoch++;this.initialViewedVisit=null;this.viewedReadAttempt=null;this.viewedForcedState=null;rememberConversationSelection(this.client.access,selectedId);this.navigation.newConversationView();this.build.clearSelection();
  this.client.setExperience(experience);
  this.update({experienceForNew:experience,workspace:null,stale:true,selectedId,loading:true,readVisit:(this.state.readVisit??0)+1,folderApproval:null,turn:null,error:null,notice:null,attachments:[],unsavedReply:null,managed:null,externalConsent:false,sourceOptions:[],sourceForNext:null});this.restoreDraft();
  return this.refresh().then(()=>this.refresh());
 }
 private listeners=new Set<()=>void>();private off:(()=>void)|null=null;private timer:ReturnType<typeof setTimeout>|null=null;private online=false;private disposed=false;private detached=false;private epoch=0;private refreshFlight:{pending:Promise<void>;scheduled:boolean}|null=null;private pollWhileRunning=false;private readingRequests=false;private viewGeneration=0;
 constructor(private readonly navigation:NavigationController,private readonly build:BuildController,private readonly client=new ConversationClient(),private readonly id=()=>crypto.randomUUID(),private readonly now=()=>Date.now(),initialSelection?:string,private initialDraftRow?:(workspace:WorkspacePayload)=>string|undefined){navigation.setConversationMode();if(initialSelection!==undefined){this.state={...this.state,selectedId:initialSelection};this.initialViewedVisit=initialSelection;}}
 get access(){return this.client.access;}
 getSnapshot=()=>this.state;subscribe=(f:()=>void)=>{this.listeners.add(f);return()=>{this.listeners.delete(f);};};
 private update(p:Partial<ConversationState>,readError=false){
  if(this.disposed)return;
  if('selectedId'in p||p.stale)this.repliesElsewhere=false;
  if('error'in p)this.readError=readError;
  // A folder choice belongs to exactly one routed turn, including its awaiting result.
  const clearFirstLocation='turn'in p||'managed'in p;
  const forgetSavedModel=p.stale||p.loading||p.modelSelectionPending||('selectedId'in p&&p.selectedId!==this.state.selectedId);
  this.state={...this.state,...(clearFirstLocation?{firstWorkingLocation:undefined}:{}),
   ...(forgetSavedModel?{draftModelSaved:undefined}:{}),...p,
   ...(p.phase&&p.phase!=='saving'&&p.phase!=='routing'?{startingCoding:undefined}:{})};
  this.listeners.forEach(f=>f());
 }
 private historyOpened=false;
 private historyVisible=true;
 setHistoryVisible(visible:boolean){
  if(this.historyVisible===visible)return;
  this.historyVisible=visible;
  if(!visible){this.schedule();return;}
  if(this.online&&(!this.historyOpened||this.pollWhileRunning))void this.refreshHistory(this.historyOpened);
 }
 attach(historyVisible=true){this.historyVisible=historyVisible;this.disposed=false;this.detached=false;this.online=false;this.historyOpened=false;this.update({loading:false});this.build.setConversationMode(true);this.off=this.navigation.subscribe(this.observe);this.observe();}
 private observe=()=>{
  const connection=this.navigation.getSnapshot().connection;
  const online=connection.status==='online',wasOnline=this.online;
  const canPoll=online&&(connection.observation?.lifecycle==='ready'||connection.observation?.lifecycle==='active');
  const pollingChanged=canPoll!==this.pollWhileRunning;
  this.online=online;this.pollWhileRunning=canPoll;
  if(!online){if(wasOnline)this.viewGeneration++;this.update({stale:true});}
  if(online&&!wasOnline){
   // Opening this pane is deliberate. Reconnecting the same pane is automatic.
   if(this.historyVisible)void this.refreshHistory(this.historyOpened);
  }
  else if(pollingChanged)this.schedule();
 };
 private schedule(){
  if(this.timer)clearTimeout(this.timer);
  this.timer=null;
  if(!this.historyVisible||this.disposed||this.detached||!this.pollWhileRunning||this.refreshFlight)return;
  this.timer=setTimeout(()=>{this.timer=null;void this.refreshHistory(true);},1500);
 }
 private adopt(workspace:WorkspacePayload,scheduled=false){if(!isConversationSchemaVersion(workspace.schemaVersion)||workspace.access!==this.client.access||!Number.isSafeInteger(workspace.revision)||!Array.isArray(workspace.conversations))throw new Error('Unsupported conversation history.');
  // A direct-open or shared identity from the other mode is never shown, marked read or sent to.
  const id=this.state.selectedId,row=id?workspace.conversations.find(c=>c.id===id):undefined,foreign=!!row&&!conversationInExperience(row,this.state.experienceForNew);if(foreign&&this.initialViewedVisit===id)this.initialViewedVisit=null;
  if(this.openingDefaultChat&&this.state.workspace&&workspace.revision<this.state.workspace.revision)return false;
  // An unchanged poll can reuse the last complete read until the new reply list arrives.
  const previous=this.state.workspace,prior=currentConversation(this.state);
  if(!scheduled||this.state.stale||previous?.access!==workspace.access||previous.revision!==workspace.revision
   ||!prior||row?.experience!=='zer0'||(row.state??'active')!=='active'||row.updatedAt!==prior.updatedAt
   ||row.codingProjectRef?.codingProjectId!==prior.codingProjectRef?.codingProjectId)this.repliesElsewhere=false;
  if(foreign&&id)this.holdUnavailableDraft(id);
  this.update({workspace,stale:false,...(foreign?{selectedId:'',notice:OTHER_MODE}:{})});if(this.initialViewedVisit!==null){const id=this.initialViewedVisit;this.initialViewedVisit=null;if(this.state.selectedId===id)this.armViewedRead();}return true;}
 refresh(){return this.refreshHistory(false);}
 private async refreshHistory(scheduled:boolean):Promise<void>{
  if(scheduled&&!this.historyVisible)return;
  const active=this.refreshFlight;
  if(active){
   if(scheduled||!active.scheduled)return active.pending;
   // A deliberate refresh still owns an ordinary read in the same live view.
   const view=this.attachmentEpoch,generation=this.viewGeneration;
   await active.pending;
   if(this.detached||this.disposed||view!==this.attachmentEpoch||generation!==this.viewGeneration)return;
   return this.refreshHistory(false);
  }
  const pending=this.read(scheduled).finally(()=>{
   if(this.refreshFlight?.pending===pending){this.refreshFlight=null;this.schedule();}
  });
  this.refreshFlight={pending,scheduled};
  return pending;
 }
 private async read(scheduled:boolean){
  const generation=this.viewGeneration,epoch=this.epoch;
  if(this.detached||this.disposed||this.navigation.getSnapshot().connection.status!=='online')return;
  this.historyOpened=true;
  this.update({loading:this.state.workspace===null||this.state.stale});
  try{
   const workspace=scheduled?await this.client.pollHistory():await this.client.load();
   if(generation!==this.viewGeneration||epoch!==this.epoch)return;
   if(scheduled&&workspace===null){this.update({stale:true});return;}
   if(!workspace)throw new Error('Conversation history unavailable.');
   // A pane's own verified draft outranks another window's shared last selection on first load only.
   const firstRead=!this.state.workspace;
   if(!this.adopt(workspace,scheduled))return;
   if(firstRead&&this.initialDraftRow){
    const id=this.initialDraftRow(workspace);
    this.initialDraftRow=undefined;
    if(id&&this.eligible(id)){
     this.update({selectedId:id});
     this.armViewedRead();
    }
   }
   const opening=this.openingDefaultChat;
   if(!scheduled&&opening?.status==='unconfirmed'&&opening.createdId){
    await this.readRequests();
    if(generation!==this.viewGeneration||epoch!==this.epoch)return;
    if(this.confirmOpening(opening,workspace)){await this.syncBuild();return;}
   }
   if(this.state.selectedId===null){
    const recalled=recalledConversationSelection(this.client.access,this.state.workspace!,this.state.experienceForNew);
    this.update({selectedId:this.eligible(recalled)?recalled:''});
   }
   if(this.state.selectedId&&!workspace.conversations.some(c=>c.id===this.state.selectedId&&(!c.state||c.state==='active'))){
    this.clearUnavailableSelection(this.state.selectedId);
    return;
   }
   await this.readRequests();if(generation!==this.viewGeneration||epoch!==this.epoch)return;
   await this.syncBuild();if(generation!==this.viewGeneration||epoch!==this.epoch)return;
   await this.build.refreshActivity();if(generation!==this.viewGeneration||epoch!==this.epoch||this.detached||this.disposed)return;
   if(this.readError)this.update({error:null});
  }catch(e){
   if(generation===this.viewGeneration&&epoch===this.epoch&&!this.detached&&!this.disposed){
    if(!this.state.error||this.readError)this.update({stale:true,error:message(e)},true);
    else this.update({stale:true});
   }
  }finally{
   if(generation===this.viewGeneration&&epoch===this.epoch&&!this.disposed)this.update({loading:false});
  }
 }
 private async readRequests(){if(this.disposed||this.detached||this.readingRequests)return;const generation=this.viewGeneration,epoch=this.epoch;this.readingRequests=true;const turn=this.state.turn;try{
  const observation=await this.client.requests();if(!Array.isArray(observation.requests)||typeof observation.sessionId!=='string')throw new Error('Chat observation unavailable.');
  const lookup=turn?await this.client.requests(turn.requestId):null;if(lookup&&lookup.sessionId!==observation.sessionId)throw new Error('Supervisor session changed during Chat lookup. Refresh reads.');
  if(this.disposed||generation!==this.viewGeneration||epoch!==this.epoch)return;
  const matchesTurn=(r:ChatRequestSnapshot)=>!!turn&&r.origin.id===turn.requestId&&r.origin.access===turn.access
   &&r.origin.conversationId===turn.conversationId&&r.origin.userMessageId===turn.userMessageId;
  const own=turn&&lookup?.requests.find(matchesTurn);
  // A reply can finish between the running list and the exact lookup. Retire only
  // its stale Stop target. A missing or unknown result cannot prove completion.
  const settled=own&&this.state.turn===turn&&turn.access===this.client.access&&observation.sessionId.trim()
   &&!observation.unknown&&!lookup?.unknown&&terminalReply(own);
  const active=observation.requests.find(r=>live(r)&&!(settled&&matchesTurn(r)))??null;
  if(this.state.sessionId!==observation.sessionId)this.stoppedReplies.clear();
  else if(turn?.version===2&&this.state.turn===turn&&turn.access===this.client.access&&own?.status==='cancelled'&&!own.codingHandoff){
   this.stoppedReplies.set(turn.conversationId,{access:turn.access,userMessageId:turn.userMessageId});
  }
  if(this.openingDefaultChat?.session&&this.openingDefaultChat.session!==observation.sessionId)this.abandonOpening(false);
  const row=currentConversation(this.state);
  const elsewhere=(r:ChatRequestSnapshot)=>live(r)?(
   typeof r.origin?.conversationId==='string'&&r.origin.conversationId.trim().length>0
   &&['user','advanced','admin'].includes(r.origin.access)
   &&(r.origin.access!==this.client.access||r.origin.conversationId!==row?.id)
  ):terminalReply(r);
  this.repliesElsewhere=!!active&&!!observation.sessionId.trim()&&row?.experience==='zer0'&&this.eligible(row.id,'zer0')
   &&!observation.unknown&&observation.requests.every(elsewhere)
   &&(!turn||!!lookup&&!lookup.unknown&&!!own&&lookup.requests.every(elsewhere));
  // An acknowledgement is scoped to one live reply. A missing row does not prove cancellation.
  const prior=this.state.active?.origin;
  const sameReply=active&&prior&&this.state.sessionId===observation.sessionId
   &&active.origin.id===prior.id&&active.origin.access===prior.access
   &&active.origin.conversationId===prior.conversationId&&active.origin.userMessageId===prior.userMessageId;
  this.update({active,sessionId:observation.sessionId,
   ...(!sameReply&&this.state.notice===STOP_PENDING?{notice:null}:{})});
  if(own&&!live(own)&&this.state.turn===turn&&this.state.phase==='uncertain'){
   // A lost routing response can be adopted by observation, never resent.
   const conversation=currentConversation(this.state);
   if(own.status==='completed'&&own.routeResult?.status==='needs-area-consent'&&!this.state.managed
    &&conversation?.id===turn.conversationId&&conversation.experience==='zer0'&&!conversation.codingProjectRef){
    // A read can recover the outcome, but cannot re-establish when the picker continuation began.
    this.restoreWorkingRequest(turn);
    this.update({managed:null,turn:null,phase:'idle',error:null,notice:CODEX_COPY.workingFolder.recovered});
    return;
   }
   if(own.status==='completed'&&own.routeResult&&!this.state.managed){const managed=own.routeResult;if(managed.status==='needs-build-confirmation'&&turn.conversationId===this.state.selectedId){this.update({managed,phase:'consent',externalConsent:false,notice:null,error:null});return;}this.update({managed,phase:'idle',externalConsent:false,notice:codingRouteNotice(managed,conversation,turn)??'Route outcome recovered from the current request.',error:null});if(managed.status!=='admitted')this.restoreRequestText();}
   else if(this.state.managed?.status==='needs-area-consent'){const area=await this.client.managedArea();if(this.disposed||this.detached||generation!==this.viewGeneration||epoch!==this.epoch||this.state.turn!==turn)return;this.restoreRequestText();this.update({phase:'idle',turn:null,managed:null,error:null,notice:area.area?'Area consent is recorded. Send a new turn; the uncertain operation was not repeated.':'No active area is currently observed. Send a new turn; the uncertain operation was not repeated.'});}
   else this.update({phase:'idle',notice:own.message??`Chat ${own.status}.`,error:null,unsavedReply:own.status==='save_failed'?own.assistant?.content??null:null});
  }
 }finally{this.readingRequests=false;}}
 private async readAfterMutation(){if(this.refreshFlight)await this.refreshFlight.pending;await this.refresh();}
 private async syncBuild(){const epoch=this.epoch,c=currentConversation(this.state);const current=()=>epoch===this.epoch&&!this.disposed&&!this.detached&&this.state.selectedId===c?.id;const linked=c?.messages.flatMap(m=>m.workRef?[m.workRef]:[]).at(-1);if(!linked){this.build.clearSelection();return;}
  const observed=this.build.getSnapshot().task;
  const visit={conversationId:c!.id,draftId:linked.draftId,access:this.client.access};
  const id=observed&&observesCodingTurn(observed,linked,visit.conversationId,visit.access)?observed.id:linked.taskId;
  await this.build.selectTask(id,visit);if(!current())return;let task=this.build.getSnapshot().task;const head=task?.draft?.headId;if(head&&head!==task?.id&&task?.draft?.headRequestId===linked.requestId){await this.build.selectTask(head,visit);if(!current())return;task=this.build.getSnapshot().task;}
  // Another window can advance the head while either task is being read. Return to this turn once.
  if(task&&task.id!==linked.taskId&&!observesCodingTurn(task,linked,visit.conversationId,visit.access)){
   await this.build.selectTask(linked.taskId,visit);
   if(!current())return;
   task=this.build.getSnapshot().task;
  }
  if(task&&!this.build.getSnapshot().stale&&this.state.phase==='uncertain'&&this.state.turn?.conversationId===c?.id&&c?.messages.some(m=>m.id===this.state.turn?.userMessageId&&m.workRef?.taskId===linked.taskId))this.update({phase:'idle',notice:'Coding admission verified from canonical reference and current observation.',error:null});if(task?.draft&&(task.draft.conversationId!==c?.id||task.draft.access!==this.client.access)){this.build.clearSelection();throw new Error('Draft association could not be verified.');}const earlier=new Map(c!.messages.flatMap(m=>m.workRef&&m.workRef.taskId!==linked.taskId
 ?[[m.workRef.taskId,{conversationId:c!.id,draftId:m.workRef.draftId,access:this.client.access}] as const]:[]));
 await this.build.loadHistory([...earlier.keys()],earlier);}
 private viewedReadKey(row:import('../../lib/zeroos/types').Conversation){return JSON.stringify([row.id,row.messages.filter(m=>m.role==='user'||m.role==='assistant').at(-1)?.id??null,row.readState??null]);}
 private armViewedRead(){const row=currentConversation(this.state);this.viewedForcedState=row?.readState?.forcedUnread?this.viewedReadKey(row):null;this.viewedReadAttempt=null;}
 /** Called only after the focused visible transcript actually exposes the latest reply. */
 async viewedReply(conversationId:string,throughMessageId:string){
  const row=currentConversation(this.state),latest=row?.messages.filter(m=>m.role==='user'||m.role==='assistant').at(-1);
  if(this.detached||this.disposed||this.state.stale||this.state.loading||this.state.phase!=='idle'||this.state.organizationPending||this.state.organizationUncertain||this.navigation.getSnapshot().connection.status!=='online'||row?.id!==conversationId||latest?.id!==throughMessageId||latest.role!=='assistant')return;
  if(row.readState&&!row.readState.forcedUnread&&row.readState.throughMessageId===throughMessageId){this.viewedForcedState=null;return;}
  if(row.readState?.forcedUnread&&this.viewedForcedState!==this.viewedReadKey(row))return;
  const key=JSON.stringify([conversationId,throughMessageId,row.readState??null]);if(this.viewedReadAttempt===key)return;
  this.viewedReadAttempt=key;this.viewedForcedState=null;
  try{await this.organize({op:'mark-read',conversationId,expectedReadState:row.readState??null,throughMessageId});}catch{/* Existing organization error/reconciliation UI owns refusal; no automatic replay. */}
 }
 async organize(args:Record<string,unknown>,sourceRevision=this.state.workspace?.organization?.revision??0){
  if(!this.state.workspace||this.state.stale||this.state.organizationPending||this.state.organizationUncertain)throw new Error('Organization is unavailable. Read current history before another action.');
  if(args.op==='mark-unread'&&args.conversationId===this.state.selectedId)this.viewedForcedState=null;
  this.viewGeneration++;this.update({organizationPending:true,organizationError:null});
  try{
   const workspace=await this.client.organize({version:1,operationId:this.id(),access:this.client.access,expectedOrganizationRevision:sourceRevision,...args});
   this.viewGeneration++;this.adopt(workspace);this.update({organizationPending:false,organizationUncertain:false,organizationError:null});
   return workspace;
  }catch(error){
   this.viewGeneration++;const definite=error instanceof ConversationRefusal&&error.definite;
   this.update({organizationPending:false,organizationUncertain:!definite,organizationError:message(error)});
   try{this.adopt(await this.client.load());}catch{this.update({stale:true});}
   throw error;
  }
 }
 async reconcileOrganization(){try{this.viewGeneration++;this.adopt(await this.client.load());this.update({organizationUncertain:false,organizationError:null});}catch(error){this.update({stale:true,organizationError:message(error)});}}
 /** 69202 Coding session Delete: adopt the server workspace after one session left. A selected session switches to the blank view; nothing is created. */
 adoptRemovedCodingSession(conversationId:string,workspace:WorkspacePayload){
  this.viewGeneration++;this.adopt(workspace);
  if(this.state.selectedId===conversationId&&!this.state.unsavedReply)this.switchToNewChat();
  this.update({organizationPending:false,organizationUncertain:false,organizationError:null});
 }
 async transition(conversationId:string,state:'deleted'|'active',expectedProjectId:string|null){
  if(state==='deleted'&&conversationId===this.state.selectedId&&this.state.unsavedReply)throw new Error('Save a copy if needed, then dismiss the unsaved reply before deleting this chat.');
  if(!this.state.workspace||this.state.stale||this.state.organizationPending||this.state.organizationUncertain)throw new Error('Chat lifecycle unavailable. Read current history first.');
  this.viewGeneration++;this.update({organizationPending:true,organizationError:null});
  try{const workspace=await this.client.transition(conversationId,state,this.state.workspace.revision,expectedProjectId);this.adopt(workspace);
   if(state==='deleted'&&this.state.selectedId===conversationId){if(this.state.unsavedReply)this.update({notice:'Chat moved to Recently Deleted. Copy or explicitly dismiss the retained unsaved reply before leaving.'});else this.switchToNewChat();}
   this.update({organizationPending:false,organizationUncertain:false});return workspace;
  }catch(error){const definite=error instanceof ConversationRefusal&&error.definite;this.update({organizationPending:false,organizationUncertain:!definite,organizationError:message(error)});
   try{this.adopt(await this.client.load());}catch{this.update({stale:true});}throw error;}
 }
 /** CC:110 — Send is never blocked while a Build is busy. Mid-task text becomes a B8 steer/queue pending delivery (Mac/Screens wires the composer → /coding/tasks/steer when task.active). Chat-request `active` and advisory/uncertain still gate. */
 canSend(text=this.navigation.getSnapshot().draft) {
  const {connection}=this.navigation.getSnapshot(),current=currentConversation(this.state);
  const coding=(current?.experience??this.state.experienceForNew)==='zer0';
  const admitted=coding ? connection.observation?.serviceAdmissionOpen : connection.observation?.acceptingAIRequests;
  const build=this.build.getSnapshot();
  const codingActionPending=coding && (build.advisoryPending || !!build.uncertain);
  return !this.unavailableDraftId&&!this.openingDefaultChat&&!this.disposed&&!this.detached
   &&(!this.state.selectedId||!!current&&(!current.state||current.state==='active'))
   &&connection.status==='online'&&admitted===true&&!this.state.stale&&!this.state.loading
   &&!this.state.modelSelectionPending&&this.state.phase==='idle'&&!this.state.active&&!this.state.unsavedReply
   &&!codingActionPending&&!!text.trim();
 }
 canRepairDraft(taskId:string){
  const state=this.build.getSnapshot(),task=state.task,conversation=currentConversation(this.state);
  return this.canSend(taskId)&&!state.busy&&this.build.canAct()&&conversation?.experience==='zer0'
   &&!!conversation.codingProjectRef&&task?.id===taskId&&task.status==='failed'&&!task.active&&!task.interruption
   &&task.candidateRecorded===true&&task.draft?.headId===task.id&&task.draft.conversationId===conversation.id
   &&task.draft.access===this.client.access&&task.projectId===conversation.codingProjectRef.codingProjectId;
 }
 private selectionAvailable(){return !this.state.modelSelectionPending&&!this.state.unsavedReply&&!this.state.stopping&&!this.state.organizationPending&&!this.build.getSnapshot().busy&&!this.build.getSnapshot().review;}
 canNavigate(){return this.state.phase==='idle'&&this.selectionAvailable();}
 private openingDefaultChat:DefaultChatOpening|null=null;
 private releaseOpening(){
  const opening=this.openingDefaultChat;
  if(!opening)return;
  opening.stop();this.drafts.delete(opening.key);this.openingDefaultChat=null;
 }
 private leaveDraft(){
  if(this.openingDefaultChat)this.releaseOpening();
  else this.keepDraft();
  this.unavailableDraftId=null;
 }
 private abandonOpening(restoreGeneric=true){
  const opening=this.openingDefaultChat;
  if(!opening)return;
  // Restore the prior empty-view draft while Send is still fenced.
  const draft=restoreGeneric?this.drafts.get('new:zer0'):undefined;
  opening.stop();
  this.navigation.setDraft(draft?.text??'');
  if(this.openingDefaultChat!==opening)return;
  this.releaseOpening();
  this.update({phase:'idle',notice:null,attachments:draft?.attachments??[],draftCodingModel:draft?.codingModel});
 }
 private sameOpening(opening:DefaultChatOpening){
  return this.openingDefaultChat===opening&&!this.detached&&!this.disposed
   &&opening.scope===this.navigation.getAdmissionContext()
   &&(!opening.session||opening.session===this.state.sessionId)
   &&this.navigation.getSnapshot().screen==='task'&&this.state.experienceForNew==='zer0'&&!this.state.selectedId;
 }
 private openingOnline(opening:DefaultChatOpening){
  const access=studioAccess.get();
  return this.navigation.getSnapshot().connection.status==='online'&&opening.identity===studioContentIdentity(access)
   &&(!access.enabled||access.phase==='allowed');
 }
 private holdOpening(opening:DefaultChatOpening,notCreated=false){
  if(!this.sameOpening(opening))return;
  opening.status=notCreated?'not-created':'unconfirmed';
  const notice=notCreated?'Chat was not created. Choose New Chat to continue with your draft.':
   opening.createdId?'Chat unconfirmed. Refresh conversation to check again.':'Chat unconfirmed. Choose New Chat to continue with your draft.';
  this.update({phase:'idle',loading:false,notice});
 }
 private confirmOpening(opening:DefaultChatOpening,workspace:WorkspacePayload){
  if(!this.sameOpening(opening)||!this.openingOnline(opening)
   ||this.state.workspace!==workspace||workspace.revision<opening.revision||!this.selectionAvailable())return false;
  const row=workspace.conversations.find(item=>item.id===opening.createdId);
  if(!row||row.experience!=='zer0'||row.projectId||(row.state&&row.state!=='active'))return false;
  // The composer stays mounted. No listener sees an enabled Send before the saved ID owns the latest edit.
  this.keepDraft(this.conversationDraftKey(row.id));this.releaseOpening();
  this.epoch++;this.viewGeneration++;this.attachmentEpoch++;
  rememberConversationSelection(this.client.access,row.id);
  this.update({selectedId:row.id,phase:'idle',loading:false,notice:null,error:null,readVisit:(this.state.readVisit??0)+1});
  this.armViewedRead();return true;
 }
 // Only these two setup actions need no generation slot. Keep Send and Stop on their existing gates.
 private replyAllowsSetup(){
  if(!this.state.active)return true;
  const {connection}=this.navigation.getSnapshot(),build=this.build.getSnapshot();
  return this.repliesElsewhere&&this.state.experienceForNew==='zer0'
   &&!this.disposed&&!this.detached&&!this.openingDefaultChat&&!this.state.stale&&!this.state.loading
   &&!this.state.organizationUncertain&&!this.state.firstWorkingLocation&&this.canNavigate()
   &&!build.stale&&!build.loading&&!build.uncertain&&!build.task?.active&&!build.activeConversationIds?.includes(this.state.selectedId!)
   &&connection.status==='online'&&connection.observation?.serviceAdmissionOpen===true;
 }
 canOpenNewChat=()=>this.canNavigate()&&this.replyAllowsSetup();
 newChat=()=>{
  if(this.disposed||this.detached||!this.canOpenNewChat()||this.openingDefaultChat?.status==='opening')return;
  const create=this.state.experienceForNew==='zer0'&&this.navigation.getSnapshot().connection.status==='online'
   &&this.navigation.getSnapshot().connection.observation?.serviceAdmissionOpen===true;
  // Only another deliberate New can carry the unsent draft out of a failed opening.
  if(this.openingDefaultChat&&!create)return;
  if(!create){this.switchToNewChat();return;}
  const previous=this.openingDefaultChat;
  if(previous)this.keepDraft();
  const carry=previous?this.drafts.get(previous.key):undefined;
  const opening:DefaultChatOpening={key:'opening:'+this.id(),scope:this.navigation.getAdmissionContext(),identity:studioContentIdentity(studioAccess.get()),session:this.state.sessionId,
   stop:()=>{},interrupted:false,status:'opening',createdId:null,revision:0};
  this.switchToNewChat(opening,carry);
  const changed=()=>{
   if(this.openingDefaultChat!==opening)return;
   const access=studioAccess.get(),identity=studioContentIdentity(access);
   const revalidating=access.phase==='checking'||access.phase==='reconnecting';
   if(identity!==opening.identity&&!(identity===null&&revalidating)){this.abandonOpening(false);return;}
   if(!this.sameOpening(opening)){this.abandonOpening();return;}
   if(!this.openingOnline(opening))opening.interrupted=true;
  };
  const offNav=this.navigation.subscribe(changed),offIdentity=studioAccess.subscribe(changed);
  opening.stop=()=>{offNav();offIdentity();};
  changed();
  if(!this.sameOpening(opening))return;
  return this.newDefaultCodingChat(opening);
 };
 private async newDefaultCodingChat(opening:DefaultChatOpening){
  let dispatched=false;
  try{
   const before=await this.client.load();
   if(!this.sameOpening(opening))return;
   if(opening.interrupted||!this.openingOnline(opening)||!this.adopt(before)){this.holdOpening(opening,true);return;}
   if(!this.sameOpening(opening))return;
   if(opening.interrupted||!this.openingOnline(opening)){this.holdOpening(opening,true);return;}
   dispatched=true;
   const created=await this.client.create(this.id(),before.revision,'zer0');
   if(!this.sameOpening(opening))return;
   if(typeof created.conversationId!=='string'||!created.conversationId||before.conversations.some(row=>row.id===created.conversationId)
    ||!Number.isSafeInteger(created.revision)||created.revision<=before.revision){this.holdOpening(opening);return;}
   opening.createdId=created.conversationId;opening.revision=created.revision;
   if(!this.openingOnline(opening)){this.holdOpening(opening);return;}
   try{if(!opening.interrupted)await this.client.prepareDefaultWorkingFolder(created.conversationId,created.revision,this.id());}
   catch{/* A folder can already be bound when its reply is lost. Read the owner below. */}
   if(!this.sameOpening(opening))return;
   if(!this.openingOnline(opening)){this.holdOpening(opening);return;}
   const workspace=await this.client.load();
   if(!this.sameOpening(opening))return;
   if(!this.adopt(workspace)||!this.confirmOpening(opening,workspace)){this.holdOpening(opening);return;}
  }catch(error){
   this.holdOpening(opening,!dispatched||(!opening.createdId&&error instanceof ConversationRefusal&&error.code==='CONVERSATION_CONFLICT'));
   return;
  }
  const view=this.attachmentEpoch;
  await this.syncBuild();
  if(view===this.attachmentEpoch)await this.build.loadCatalog();
 }
 canChooseWorkingFolder(){
  return !this.unavailableDraftId&&!this.openingDefaultChat&&this.state.experienceForNew==='zer0'&&!this.state.stale&&!this.state.loading&&this.replyAllowsSetup()&&!this.state.unsavedReply&&!this.state.modelSelectionPending
   &&this.state.phase==='idle'&&!this.build.getSnapshot().task?.active
   &&!this.build.getSnapshot().busy&&!this.build.getSnapshot().review&&!this.build.getSnapshot().uncertain
   &&this.navigation.getSnapshot().connection.observation?.serviceAdmissionOpen===true;
 }
 readCodingModels(conversationId:string|null){return this.client.codingModelChoices(conversationId);}
 async selectCodingModel(conversationId:string|null,modelId:string|null,selectionRevision:string){
  if(this.disposed||this.detached||this.state.experienceForNew!=='zer0'||(this.state.selectedId||null)!==conversationId||this.state.phase!=='idle'||this.state.loading||this.state.active||this.state.modelSelectionPending||this.build.getSnapshot().task?.active)throw Error(CODEX_COPY.model.unavailable);
  if(!conversationId){this.update({draftCodingModel:modelId===null?undefined:{id:modelId,selectionRevision}});return null;}
  this.update({modelSelectionPending:true});
  try{const choices=await this.client.setCodingModel(conversationId,modelId,selectionRevision);this.update({draftCodingModel:undefined});return choices;}
  finally{this.update({modelSelectionPending:false});}
 }
 private async bindDraftCodingModel(conversationId:string){
  const draft=this.state.draftCodingModel;
  if(!draft)return;
  let choices:CodingModelChoices;
  try{choices=await this.client.setCodingModel(conversationId,draft.id,draft.selectionRevision);}
  catch(error){throw new ConversationRefusal(CODEX_COPY.model.saveFailed,error instanceof ConversationRefusal&&error.definite);}
  this.update({draftCodingModel:undefined,draftModelSaved:{conversationId,choices}});
 }
 readWorkingFolder(conversationId:string){return this.client.currentWorkingFolder(conversationId);}
 async chooseWorkingFolder(){
  if(!this.canChooseWorkingFolder())return;
  const selectedId=this.state.selectedId||null;
  this.viewGeneration++;
  this.update({phase:'saving',error:null});
  try{
   const observed=await this.client.load();
   const changed=await this.client.chooseWorkingFolder(selectedId,observed.revision,this.id());
   if(changed.cancelled){this.update({phase:'idle'});return;}
   this.viewGeneration++;
   const fresh=await this.client.load();
   if(!fresh.conversations.some(chat=>chat.id===changed.conversationId&&chat.experience==='zer0'&&!!chat.codingProjectRef))
    throw Error(CODEX_COPY.workingFolder.folderUnavailable);
   this.adopt(fresh);
   if(!selectedId&&this.state.draftCodingModel){
    this.keepDraft();
    const draft=this.drafts.get(this.viewKey());
    this.drafts.delete(this.viewKey());
    if(draft)this.drafts.set(this.conversationDraftKey(changed.conversationId),draft);
    this.update({selectedId:changed.conversationId});
    rememberConversationSelection(this.client.access,changed.conversationId);
    await this.bindDraftCodingModel(changed.conversationId);
   }
   this.update({phase:'idle',managed:null,folderApproval:null,turn:null,notice:null});
   await this.select(changed.conversationId);
   await this.build.loadCatalog();
  }catch(error){
   this.update({phase:'idle',notice:error instanceof ConversationRefusal?error.message:CODEX_COPY.workingFolder.folderUnavailable});
   await this.readAfterMutation();
  }
 }
 private switchToNewChat(opening?:DefaultChatOpening,carry?:ConversationDraft){
  this.leaveDraft();this.openingDefaultChat=opening??null;this.epoch++;this.attachmentEpoch++;
  rememberConversationSelection(this.client.access,'');const scope=this.navigation.newConversationView();if(opening)opening.scope=scope;this.build.clearSelection();
  if(opening&&carry)this.drafts.set(opening.key,carry);
  this.update({selectedId:'',loading:false,...(opening?{phase:'saving' as const,startingCoding:'chat' as const}:{}),folderApproval:null,turn:null,error:null,notice:null,attachments:[],unsavedReply:null,managed:null,externalConsent:false,sourceOptions:[],sourceForNext:null});
  this.restoreDraft();
 }
 async openView(id:string){if(this.detached||this.disposed)return;if(this.state.selectedId===id){this.navigation.setScreen('task');this.armViewedRead();this.update({readVisit:(this.state.readVisit??0)+1});return;}if(this.state.stale||!this.eligible(id)){this.update({notice:!this.state.stale&&this.foreign(id)?OTHER_MODE:'The requested conversation is unavailable. No request was sent.'});return;}if(!this.canNavigate()){this.update({notice:'This pane has unresolved work. Keep it here; open the conversation in another eligible view.'});return;}await this.select(id);}
 select=async(id:string)=>{if(!this.canNavigate()||!this.eligible(id))return;this.leaveDraft();this.epoch++;this.attachmentEpoch++;rememberConversationSelection(this.client.access,id);this.navigation.newConversationView();this.build.clearSelection();this.update({selectedId:id,loading:false,readVisit:(this.state.readVisit??0)+1,folderApproval:null,turn:null,error:null,notice:null,attachments:[],unsavedReply:null,managed:null,externalConsent:false,sourceOptions:[],sourceForNext:null});this.restoreDraft();this.armViewedRead();await this.syncBuild();};
 async newProjectChat(projectId:string,experience:ConversationExperience){if(experience!==this.state.experienceForNew||this.state.phase!=='idle'||this.state.active||(experience==='zer0'&&this.build.getSnapshot().task?.active))return;this.update({phase:'saving',startingCoding:experience==='zer0'?'chat':undefined,error:null});try{const w=await this.client.load(),c=await this.client.create(this.id(),w.revision,experience,projectId);this.update({phase:'idle'});await this.refresh();await this.select(c.conversationId);}catch(e){this.update({phase:'uncertain',error:message(e),notice:'Chat creation unconfirmed. Refresh Projects and history; no retry.'});}}
 async chooseSource(sourceId:string){const turn=this.state.turn;if(!turn||this.state.phase!=='idle'||this.state.stale||this.state.active||!this.state.sourceOptions.some(s=>s.id===sourceId))return;this.update({phase:'saving',error:null});try{const result=await this.client.sourceTurn(turn.conversationId,turn.userMessageId,this.state.workspace!.revision,sourceId);this.adopt(result.workspace);this.update({sourceOptions:[]});await this.route({...turn,expectedRevision:result.workspace.revision});}catch(e){this.update({phase:'uncertain',error:message(e),notice:'Source selection unconfirmed. Refresh; no replay.'});}}
 selectSource(sourceId:string|null){if(this.state.phase==='idle')this.update({sourceForNext:sourceId});}
 setAttachments(attachments:Attachment[]){validateCurrentDocuments(attachments);this.update({attachments});}
 attachmentDraftIdentity(){return `${this.attachmentEpoch}:${this.viewKey()}`;}
 appendSelectedAttachments(identity:string,additions:Attachment[]){if(this.disposed||this.detached||identity!==this.attachmentDraftIdentity()||this.state.phase!=='idle')throw new Error('Conversation changed while reading documents. Select them again.');const attachments=[...this.state.attachments,...additions];validateCurrentDocuments(attachments);this.update({attachments});}
 async send(research=false){await this.sendTurn(research);}
 async repairDraft(taskId:string,text:string){
  if(this.canRepairDraft(taskId))await this.sendTurn(false,{taskId,text});
 }
 private async sendTurn(research:boolean,repair?:{taskId:string;text:string}){
  const text=repair?.text??this.navigation.getSnapshot().draft;
  if(!this.canSend(text)){
   // #63: an unconfirmed Build action (for example a Stop) blocks a Coding Send; say so instead of doing nothing silently.
   const blockedBuild=this.build.getSnapshot(),row=currentConversation(this.state);
   if(!!text.trim()&&blockedBuild.uncertain&&(row?.experience??this.state.experienceForNew)==='zer0')this.update({notice:unconfirmedBuildSendNotice(blockedBuild.uncertain.action)});
   return;
  }
  if(research){if(this.state.experienceForNew!=='zeroos')return;try{currentResearchDocuments(this.state.attachments);}catch(e){this.update({error:message(e)});return;}}
  this.viewGeneration++;
  const attachments=repair?[]:this.state.attachments,experience=this.state.experienceForNew,sourceForNext=this.state.sourceForNext,epoch=this.epoch;
  if(!repair)this.attachmentEpoch++;
  this.update({phase:'saving',startingCoding:experience==='zer0'?(this.state.selectedId?'turn':'chat'):undefined,folderApproval:null,error:null,notice:null,unsavedReply:null,managed:null,externalConsent:false,sourceOptions:[],...(!repair?{sourceForNext:null}:{})});try{
  // Refresh and CAS against canonical source; no stale whole-workspace retry.
  this.adopt(await this.client.load());if(epoch!==this.epoch)throw new Error('Conversation selection changed.');
  let workspace=this.state.workspace!,existing=currentConversation(this.state);
  // A read can invalidate the selection before the first write. No save is in flight.
  if(this.unavailableDraftId||this.state.selectedId&&(!existing||existing.state&&existing.state!=='active')){
   if(this.state.selectedId)this.clearUnavailableSelection(this.state.selectedId);
   this.update({phase:'idle',startingCoding:undefined});
   return;
  }
  if(repair&&(!existing?.codingProjectRef||existing.experience!=='zer0'||!existing.messages.some(m=>m.workRef?.taskId===repair.taskId)))
   throw new ConversationRefusal('The draft changed. Reopen its current result to ask ZER0 to fix it.',true);
  if(!existing){const created=await this.client.create(this.id(),workspace.revision,experience);this.viewGeneration++;this.adopt(await this.client.load());workspace=this.state.workspace!;existing=workspace.conversations.find(c=>c.id===created.conversationId)??null;if(!existing||existing.experience!==experience)throw new Error('Created conversation could not be verified.');if(experience==='zer0'&&this.state.draftCodingModel){
   this.drafts.delete(this.viewKey());rememberConversationSelection(this.client.access,existing.id);this.update({selectedId:existing.id});
  }}
  if(experience==='zer0')await this.bindDraftCodingModel(existing.id);
  if(experience==='zer0'&&!existing.codingProjectRef){
   const prepared=await this.client.prepareDefaultWorkingFolder(existing.id,workspace.revision,this.id());
   if(prepared.available){
    const id=existing.id;this.viewGeneration++;this.adopt(await this.client.load());workspace=this.state.workspace!;
    existing=workspace.conversations.find(c=>c.id===id&&c.codingProjectRef)??null;
    if(!existing)throw new Error(CODEX_COPY.workingFolder.folderUnavailable);
   }
  }
  const time=this.now(),conversation:Conversation=structuredClone(existing);if(!conversation.messages.length)conversation.title=experience==='zer0'?shortCodingChatTitle(text):text.slice(0,80);
  const userMessageId=this.id();conversation.updatedAt=time;conversation.messages.push({id:userMessageId,role:'user',content:text,createdAt:time,...(attachments.length?{attachments}: {})});
  this.viewGeneration++;const saved=await this.client.save(existing?workspace.conversations.map(c=>c.id===conversation.id?conversation:c):[...workspace.conversations,conversation],conversation.id,workspace.revision);this.viewGeneration++;this.adopt(saved);rememberConversationSelection(this.client.access,conversation.id);
  if(!repair)this.drafts.delete(this.viewKey());
  this.update({selectedId:conversation.id,...(!repair?{attachments:[]}:{}),sendSequence:this.state.sendSequence+1});
  if(!repair&&this.navigation.getSnapshot().draft===text)this.navigation.setDraft('');
  const turn:TurnRequest={version:conversation.experience==='zer0'?2:1,access:this.client.access,conversationId:conversation.id,userMessageId,requestId:this.id(),expectedRevision:saved.revision,...(repair?{repairTaskId:repair.taskId}:{})};this.update({turn});if(research){this.update({phase:'routing'});const result=await this.client.research(conversation,userMessageId,turn.requestId);this.update({phase:'idle',notice:result.request?.message??null,unsavedReply:result.request?.status==='save_failed'?result.request.assistant?.content??null:null});await this.readAfterMutation();return;}if(conversation.projectId&&!repair){const source=await this.client.sourceTurn(conversation.id,userMessageId,saved.revision,sourceForNext);this.adopt(source.workspace);turn.expectedRevision=source.workspace.revision;if(source.status==='needs-source'){this.update({phase:'idle',sourceOptions:source.options,notice:'Which approved source should this question use?'});return;}}await this.route(turn);
 }catch(e){this.update({phase:e instanceof ConversationRefusal&&e.definite?'idle':'uncertain',error:message(e),notice:'Request not confirmed. Refresh reads; nothing will be resent. Keep or copy your unsent text.'});}}
 private async route(turn:TurnRequest,confirmBuild?:true){this.viewGeneration++;this.update({phase:'routing'});const observer=setInterval(()=>{void this.readRequests().catch(()=>this.update({notice:'Chat status unavailable; no execution outcome is inferred.'}));},750);try{const result=await this.client.route(turn,confirmBuild);this.viewGeneration++;if(result.request?.routeResult){const managed=result.request.routeResult;
  if(managed.status==='needs-build-confirmation'&&this.state.turn===turn&&this.state.selectedId===turn.conversationId){this.update({managed,phase:'consent',externalConsent:false,notice:null});return;}
  const conversation=currentConversation(this.state);
  if(managed.status==='needs-area-consent'&&this.state.turn===turn&&conversation?.id===turn.conversationId&&conversation.experience==='zer0'&&!conversation.codingProjectRef&&this.state.sessionId){
   this.update({managed,phase:'idle',externalConsent:false,notice:null,firstWorkingLocation:{turn,sessionId:this.state.sessionId,expiresAt:this.now()+CONVERSATION_PROPOSAL_TTL}});
   return;
  }
  this.update({managed,phase:'idle',externalConsent:false,notice:codingRouteNotice(managed,conversation,turn)??null});
  if(managed.status!=='admitted'){this.restoreRequestText();return;}
 }
 if(result.data){if(result.data.version!==1||result.data.proposal.version!==1)throw new Error('Unsupported route proposal.');if(result.data.needsProject){this.build.setName(proposedProjectName(currentConversation(this.state)?.messages.find(m=>m.id===turn.userMessageId)?.content??''));this.update({phase:'consent',notice:'Choose where this code should live: an already approved project, or a new folder you approve.'});void this.build.loadCatalog();return;}if(result.data.proposal.route==='ask'){this.update({phase:'idle',notice:ROUTE_ASK_NOTICE});return;}}
  this.update({phase:'idle',notice:result.request?.message??null,unsavedReply:result.request?.status==='save_failed'?result.request.assistant?.content??null:null});await this.readAfterMutation();
 }catch(e){if(!turn.repairTaskId&&e instanceof ConversationRefusal&&e.definite&&this.state.turn===turn&&this.state.selectedId===turn.conversationId&&!this.navigation.getSnapshot().draft){const user=currentConversation(this.state)?.messages.find(m=>m.id===turn.userMessageId&&m.role==='user');if(user){this.navigation.setDraft(user.content);if(!this.state.attachments.length)this.update({attachments:structuredClone(user.attachments??[])});}}this.update({phase:e instanceof ConversationRefusal&&e.definite?'idle':'uncertain',error:message(e),notice:'No automatic retry. Read canonical history; a refused Build needs a new user turn.'});this.viewGeneration++;await this.readAfterMutation();}finally{clearInterval(observer);}}
 private restoreWorkingRequest(turn:TurnRequest){
  if(this.detached||this.disposed||turn.repairTaskId||this.navigation.getSnapshot().draft||this.state.attachments.length)return;
  const chat=currentConversation(this.state);
  const saved=chat?.id===turn.conversationId&&chat.messages.find(m=>m.id===turn.userMessageId&&m.role==='user');
  if(saved){
   this.navigation.setDraft(saved.content);
   this.update({attachments:structuredClone(saved.attachments??[])});
  }
 }
 async chooseFirstWorkingLocation(source:'suggested'|'pick'='pick',remember=true){
  const pending=this.state.firstWorkingLocation;
  if(!pending||this.state.phase!=='idle'||this.state.stale||this.state.loading||this.state.active||this.state.organizationPending||this.state.organizationUncertain)return;
  const {turn,sessionId,expiresAt}=pending;
  const selected=()=>this.state.turn===turn&&this.state.selectedId===turn.conversationId;
  if(!selected())return;
  const generation=++this.viewGeneration;
  const current=()=>{
   const chat=currentConversation(this.state),last=chat?.messages.at(-1);
   return selected()&&generation===this.viewGeneration&&!this.detached&&!this.disposed
    &&this.navigation.getSnapshot().connection.status==='online'&&!this.state.stale&&!this.state.active
    &&this.state.sessionId===sessionId&&this.now()<expiresAt&&this.state.workspace?.revision===turn.expectedRevision
    &&chat?.experience==='zer0'&&(!chat.state||chat.state==='active')&&!chat.codingProjectRef
    &&last?.role==='user'&&last.id===turn.userMessageId&&!last.workRef;
  };
  const finish=(notice:string)=>{
   if(this.state.turn!==turn)return;
   if(selected())this.restoreWorkingRequest(turn);
   this.update({phase:'idle',managed:null,turn:null,notice:selected()?notice:null});
  };
  this.update({phase:'saving',error:null,notice:null});
  let failureNotice:string=CODEX_COPY.workingFolder.locationUnconfirmed;
  try{
   if(!current()){finish(CODEX_COPY.workingFolder.sendAgain);return;}
   const chosen=await this.client.chooseWorkingLocation({turn,source,remember}).catch((error:unknown)=>{
    if(!(error instanceof ConversationRefusal)||!error.definite||error.code!==MANAGED_AREA_COLLISION||!current())throw error;
    this.update({phase:'idle',firstWorkingLocation:pending,notice:CODEX_COPY.workingFolder.occupied});
    return null;
   });
   if(chosen===null)return;
   if(chosen.cancelled){
    const copy=CODEX_COPY.workingFolder;
    finish(chosen.reason==='timeout'?`${copy.pickerTimedOut} ${copy.sendAfterTimeout}`:copy.cancelled);
    return;
   }
   if(chosen.cancelled!==false||typeof chosen.name!=='string'||!chosen.name.trim()){
    finish(CODEX_COPY.workingFolder.locationUnconfirmed);return;
   }
   failureNotice=CODEX_COPY.workingFolder.continuationUnconfirmed;
   if(!current()){finish(CODEX_COPY.workingFolder.sendAgain);return;}
   const observation=await this.client.requests(turn.requestId);
   const request=observation.requests.find(row=>row.origin.id===turn.requestId&&row.origin.access===turn.access
    &&row.origin.conversationId===turn.conversationId&&row.origin.userMessageId===turn.userMessageId);
   if(!current()||observation.sessionId!==sessionId||request?.status!=='completed'||request.cancellationRequested
    ||request.codingHandoff||request.routeResult?.status!=='needs-area-consent'){
    finish(CODEX_COPY.workingFolder.sendAgain);return;
   }
   this.update({managed:null});
   // The routing owner independently checks expiry, current revision, latest message and folder access.
   await this.route(turn);
  }catch{finish(failureNotice);}
 }
 async confirmBuild(){
  const {turn,workspace}=this.state;
  if(!turn||!workspace||this.state.phase!=='consent'||this.state.managed?.status!=='needs-build-confirmation'||this.state.stale||this.state.selectedId!==turn.conversationId)return;
  const current={...turn,expectedRevision:workspace.revision};
  this.update({turn:current,error:null});
  await this.route(current,true);
 }
 async approve(choice:Consent){const turn=this.state.turn;if(this.state.phase!=='consent'||!turn||this.state.stale||this.state.managed?.status==='needs-build-confirmation')return;this.update({phase:'saving',startingCoding:this.state.experienceForNew==='zer0'?'turn':undefined,error:null});try{this.viewGeneration++;const workspace=await this.client.consent(turn,choice);this.viewGeneration++;this.adopt(workspace);const bound={...turn,expectedRevision:workspace.revision};this.update({turn:bound});if(this.state.managed?.status==='capacity'){this.restoreRequestText();this.update({phase:'idle',managed:null,turn:null,notice:'Folder approved. Send a new turn; the refused request was not replayed.'});}else await this.route(bound);}catch(e){this.update({phase:e instanceof ConversationRefusal&&e.definite?'consent':'uncertain',error:message(e),notice:'Consent outcome not confirmed. Refresh reads; approval and routing will not be resent.'});}}
 /** A10: a chip prefills the composer for a NEW turn; it never sends or resends. */
 prefillTurn(text:string){if(this.state.phase!=='idle'||this.state.active)return;this.navigation.setDraft(text);this.update({notice:null});}
 beginFreshTurn(){if(this.state.phase!=='uncertain'||this.state.stale||this.state.loading||this.state.active||(this.state.experienceForNew==='zer0'&&(this.build.getSnapshot().busy||this.build.getSnapshot().task?.active)))return;this.viewGeneration++;this.update({phase:'idle',turn:null,hadUnconfirmedRequest:true,notice:'Earlier outcome remains unconfirmed. Send saves a NEW user turn and identity; the prior request is never resent.'});}
 private restoreRequestText(){const turn=this.state.turn;if(turn?.repairTaskId)return;const text=currentConversation(this.state)?.messages.find(m=>m.id===turn?.userMessageId)?.content;if(text&&!this.navigation.getSnapshot().draft)this.navigation.setDraft(text);}
 async dismissConsent(){if(this.state.phase!=='consent')return;if(this.state.managed?.status==='needs-build-confirmation')this.update({phase:'saving'});try{const turn=this.state.turn;if(turn?.version===2){const observation=await this.client.requests(turn.requestId);await this.client.stop(turn.requestId,observation.sessionId);}this.restoreRequestText();this.update({phase:'idle',turn:null,managed:null,externalConsent:false,notice:'Consent cancelled. Send a new turn to request work.'});}catch(e){this.update({phase:'uncertain',error:message(e)});}}
 useExternalFolder(){this.update({externalConsent:true,phase:'consent'});void this.build.open();}
 async inspectFolderApproval(){
  const id=this.state.selectedId,epoch=this.epoch;
  if(!id||this.state.stale||!['idle','uncertain'].includes(this.state.phase)||this.state.active||this.build.getSnapshot().task?.active)return;
  const generation=++this.viewGeneration;
  const current=()=>generation===this.viewGeneration&&epoch===this.epoch&&id===this.state.selectedId&&!this.state.stale&&['idle','uncertain'].includes(this.state.phase)&&!this.state.active&&!this.build.getSnapshot().task?.active;
  try{const view=await this.client.folderApproval(id);if(!current())return;this.update({folderApproval:view,phase:'idle',error:null,notice:view.folder.authorized?'This folder is allowed. Send a new turn; no request was replayed.':null});}
  catch(e){if(current())this.update({folderApproval:null,error:message(e)});}
 }
 cancelFolderApproval(){if(this.state.phase==='idle'){this.viewGeneration++;this.update({folderApproval:null,notice:'Folder consent cancelled. Access is unchanged.'});}}
 async confirmFolderApproval(){const view=this.state.folderApproval;if(!view||view.folder.authorized||this.state.phase!=='idle'||this.state.stale||this.state.selectedId!==view.conversationId)return;this.viewGeneration++;this.update({phase:'saving',turn:null,error:null});try{await this.client.approveFolder(view);this.update({phase:'idle',folderApproval:null,managed:null,externalConsent:false,notice:'Folder allowed. Send a new turn; the earlier request was not replayed.'});await this.readAfterMutation();}catch(e){this.update({phase:e instanceof ConversationRefusal&&e.definite?'idle':'uncertain',folderApproval:null,error:message(e),notice:'Folder approval unconfirmed or refused. Read folder approval to reconcile; nothing is resent.'});}}
 inspectManagedArea(parent?:string){return this.client.managedArea(parent);}
 async setManagedLimits(observed:Awaited<ReturnType<ConversationClient['managedArea']>>,limits:ManagedLimits){if(!observed.area)return;try{await this.client.changeManagedArea({version:1,operationId:this.id(),expectedPeRevision:observed.peRevision,op:'set-limits',areaId:observed.area.id,expectedRevision:observed.area.revision,limits});this.update({notice:'Working area limits changed. Send a new turn; no refused work was replayed.'});}catch(e){this.update({error:message(e),notice:'Limit outcome unconfirmed. Read current area; no automatic retry.'});}}
 async revokeManagedArea(observed:Awaited<ReturnType<ConversationClient['managedArea']>>){if(!observed.area)return;try{await this.client.changeManagedArea({version:1,operationId:this.id(),expectedPeRevision:observed.peRevision,op:'revoke',areaId:observed.area.id,expectedRevision:observed.area.revision});this.update({notice:'Working area revoked. Existing folders stay on disk and can be re-allowed. No files were deleted.'});await this.readAfterMutation();}catch(e){this.update({error:message(e),notice:'Area outcome unconfirmed. Refresh reads; no automatic retry.'});}}
 async allowManaged(parent:'home'|{path:string},limits:ManagedLimits){const turn=this.state.turn,managed=this.state.managed;if(!turn||this.state.phase!=='consent'||managed?.status!=='needs-area-consent')return;this.update({phase:'saving',error:null});try{const allowed=await this.client.changeManagedArea({version:1,operationId:this.id(),expectedPeRevision:managed.peRevision,op:'allow',parent,limits});
  // zer0a-gates: no per-area automatic saving is requested from the client (the Owner, 17 Nov). Apply goes through Review or 'Approve for me'.
  await this.route(turn);}catch(e){const definite=e instanceof ConversationRefusal&&e.definite;if(!definite)this.restoreRequestText();this.update({phase:definite?'consent':'uncertain',error:message(e),notice:definite?'The existing folder was kept. Choose another location below; no approval or Build was replayed.':'Consent outcome unconfirmed. Refresh reads; do not repeat this request.'});}}
 async raiseManagedLimit(budgetBytes:number){const managed=this.state.managed;if(!managed?.areaId||!managed.limits)return;try{const state=await this.client.managedArea();await this.client.changeManagedArea({version:1,operationId:this.id(),expectedPeRevision:state.peRevision,areaId:managed.areaId,expectedRevision:managed.areaRevision,op:'set-limits',limits:{...managed.limits,budgetBytes}});this.update({managed:null,notice:'Limit changed. Send a new turn; the refused request was not replayed.'});}catch(e){this.update({error:message(e)});}}

 private seedOperationId:string|null=null;
 seedProposal(){const task=this.build.getSnapshot().task,c=currentConversation(this.state);if(!task||!c||this.state.phase!=='idle'||!this.build.canAct())throw new Error('Current source is unavailable.');return this.client.seedProposal(c.id,task.id);}
 inspectRestoredCapture(captureId:string,codingProjectId:string){return this.client.inspectRestoredCapture(captureId,codingProjectId);}
 readRestoredCaptures(){return this.client.restoredCaptures();}
 async allowAdoptionArea(observed:Awaited<ReturnType<ConversationClient['managedArea']>>){await this.client.changeManagedArea({version:1,operationId:this.id(),expectedPeRevision:observed.peRevision,op:'allow',parent:'home',limits:observed.defaults.limits});}
 async saveElsewhere(proposal:{operationId:string;source:object},name:string){const conversationId=this.state.selectedId;if(!conversationId)return;await this.performSeed(proposal.operationId,()=>this.client.saveElsewhere({...proposal,conversationId,name}));}
 async adoptCaptured(captureId:string,codingProjectId:string){const proposal=await this.client.adoptionProposal(captureId,codingProjectId);await this.performSeed(proposal.operationId,()=>this.client.adoptCapture({...proposal,captureId,codingProjectId}));}
 private async performSeed(operationId:string,post:()=>Promise<{cancelled:true}|{newConversationId:string;taskId?:string}>){if(this.state.phase!=='idle'||this.state.active||this.build.getSnapshot().task?.active)return;this.seedOperationId=operationId;this.update({phase:'saving',turn:null,error:null,notice:'Creating a new location and draft. The source remains unchanged.'});try{const result=await post();if('cancelled' in result){this.seedOperationId=null;this.update({phase:'idle',notice:null});return;}await this.finishSeed(result);}catch(e){this.update({phase:'uncertain',error:message(e),notice:'Seed outcome unconfirmed or refused. Reconcile by reading; this operation will never be resent.'});}}
 private async finishSeed(result:{newConversationId?:string;taskId?:string}){
  this.seedOperationId=null;
  const id=result.newConversationId, taskId=result.taskId, session=this.state.sessionId, identity=studioContentIdentity(studioAccess.get());
  let epoch=this.epoch, scope=this.navigation.getAdmissionContext();
  const current=()=>!this.detached&&!this.disposed&&this.epoch===epoch&&scope===this.navigation.getAdmissionContext()
   &&(!session||session===this.state.sessionId)&&identity===studioContentIdentity(studioAccess.get())
   &&this.navigation.getSnapshot().connection.status==='online';
  this.update({phase:'idle'});
  await this.refresh();
  if(!current())return;
  // Legacy Chat history deliberately excludes Coding copies. Check the target in
  // its own view without publishing Coding rows to the source conversation.
  const fromChat=this.state.experienceForNew==='zeroos';
  const recorded=(workspace:WorkspacePayload|null)=>!!workspace&&workspace.access===this.client.access
   &&isConversationSchemaVersion(workspace.schemaVersion)&&Number.isSafeInteger(workspace.revision)
   &&Array.isArray(workspace.conversations)&&workspace.conversations.some(row=>row.id===id
    &&row.experience==='zer0'&&(!row.state||row.state==='active')
    &&Array.isArray(row.messages)&&row.messages.some(m=>m.workRef?.taskId===taskId));
  if(id&&taskId&&fromChat&&!this.state.stale&&this.canNavigate()){
   const copy=await this.client.loadCodingHistory().then(recorded,()=>false);
   if(!current())return;
   if(copy&&!this.state.stale&&this.canNavigate()){
    const switched=this.setExperience('zer0');
    epoch=this.epoch;scope=this.navigation.getAdmissionContext();
    await switched;
    if(!current())return;
   }
  }
  const available=!!id&&!!taskId&&this.state.experienceForNew==='zer0'&&!this.state.stale&&this.canNavigate()
   &&this.eligible(id)&&(fromChat?recorded(this.state.workspace):this.state.workspace?.conversations.some(c=>c.id===id&&c.experience==='zer0'));
  if(available){
   const selection=this.select(id);
   epoch=this.epoch;scope=this.navigation.getAdmissionContext();
   await selection;
   if(!current())return;
  }
  const opened=available&&this.state.selectedId===id;
  this.update({notice:!result.taskId?'No task was admitted. Any partial location remains retained. Choose a new explicit operation; no replay.':opened?'New draft recorded. Inspect validation and Changes; fresh Review/Apply is required. Tests need native RUN receipts.':'New draft recorded, but it could not be opened here. Refresh history and open it from ZER0 mode; nothing was resent.'});}
 async reconcileSeed(){
  const operation=this.seedOperationId;
  if(!operation)return;
  try{
   const result=await this.client.seedOutcome(operation);
   if(this.seedOperationId!==operation||this.disposed||this.detached)return;
   if(!result.taskId){this.update({phase:'uncertain',notice:'No task is currently recorded. The operation may still be in progress or have retained partial state. Read again to reconcile; nothing was resent.'});return;}await this.finishSeed(result);
  }catch(e){
   if(this.seedOperationId!==operation||this.disposed||this.detached)return;
   this.update({error:message(e),notice:'Seed status unavailable. Keep this view; nothing was resent.'});}}
 stopTarget(){const active=this.state.active;return !this.state.stale&&active&&live(active)&&active.origin.access===this.client.access&&active.origin.conversationId===this.state.selectedId&&this.state.sessionId?{requestId:active.origin.id,sessionId:this.state.sessionId}:null;}
 async stop(){const target=this.stopTarget();if(!target||this.state.stopping)return;this.update({stopping:true});try{const result=await this.client.stop(target.requestId,target.sessionId);await this.refresh();if(result.codingHandoff){const handoff=result.codingHandoff;if(typeof handoff.taskId!=='string'||!/^[a-f0-9]{64}$/.test(handoff.submission))throw new Error('Invalid Coding handoff observation.');const linked=currentConversation(this.state)?.messages.find(m=>m.workRef?.requestId===target.requestId)?.workRef;if(linked?.taskId!==handoff.taskId)throw new Error('Coding handoff does not match the current canonical turn. Refresh to reconcile.');await this.build.selectTask(handoff.taskId);this.update({notice:`ZER0 already started this work. Chat was not cancelled. Use this task's Stop control if eligible.`});}else if(result.cancelled){
   // The routing reply can finish before the Stop response comes back.
   const current=this.stopTarget();
   if(current?.requestId===target.requestId&&current.sessionId===target.sessionId)this.update({notice:STOP_PENDING});
  }else this.update({notice:'Chat cancellation was not accepted; current state has been refreshed.'});}catch(e){this.update({error:message(e),notice:'Stop outcome not confirmed. Refresh request state.'});}finally{this.update({stopping:false});}}
 dismissUnsavedReply(){this.update({unsavedReply:null,notice:'You dismissed the unpersisted reply.'});}
 detach=()=>{this.detached=true;this.repliesElsewhere=false;this.abandonOpening();this.online=false;this.viewGeneration++;this.attachmentEpoch++;this.refreshFlight=null;this.off?.();this.off=null;if(this.timer)clearTimeout(this.timer);this.timer=null;};
 dispose=()=>{this.abandonOpening();this.disposed=true;this.epoch++;this.viewGeneration++;this.attachmentEpoch++;this.refreshFlight=null;this.off?.();this.off=null;if(this.timer)clearTimeout(this.timer);this.timer=null;};
}

/** Local suggestion only; server name/path validation and explicit consent still own creation. */
export function proposedProjectName(text:string){
 const rest=text.replace(/^(?:(?:please|can you|could you|would you|will you|i would like you to|i want you to)\s+)*(?:build|create|make|write|edit|change|update|add|remove|fix|implement|generate)\s+/i,'');
 const skip=new Set('me a an the that sells selling make it this look cool for my so i can just open with to please project new'.split(' '));
 const words=(rest.toLowerCase().match(/[a-z0-9]+/g)??[]).filter(word=>!skip.has(word)).slice(0,3);
 return words.join('-').slice(0,90)||'New project';
}
