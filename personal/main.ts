import {clientDeviceLabel} from '../shared/contracts/clientDevice';
import {isPersonalModelSelectionCode,PERSONAL_MODEL_SELECTION_COPY,PERSONAL_HISTORY_REPLY_FULL,isEndedEarly,type EndedEarly} from '../shared/contracts/personalReply';
import {titleAfterUserMessage} from '../src/lib/zeroos/chatTitle';
import {createPersonalUsersAccessApi} from '../src/lib/zeroos/personalUsersAccessApi';
import {mountPersonalUsersAccess} from '../src/lib/zeroos/personalUsersAccessView';
import {PersonalClient,PersonalReplyError,PersonalRequestError,browserIdentity,base64url,decode,excludeCredentialOptions} from '../client/personalClient';
import {consumeInvitationFragment,comparisonCode,enrollmentAccountName} from '../shared/contracts/personalEnrollment';
import {ceremonyMatchesPage,pageAuthorityOrigin} from '../shared/contracts/privateConnection';
import type {ChatRequestSnapshot} from '../shared/contracts/chatRequest';
import {mountSharedPresentation as mountPhone} from './ui/sharedPresentation';
import {SHARED_KNOWLEDGE_LABEL,sharedKnowledgeOf,turnUsedSharedKnowledge} from './ui/sharedKnowledge';
import {APPROVED_LINE,CHECK_AGAIN_LABEL,CONTINUE_LINE,DECLINED_LINE,EXPIRED_LINE,STILL_WAITING_LINE,browserKeyProver,continueAfterApproval,enrollmentStatus,startApprovalWait} from './ui/approvalWait';
import {parseContext,featuresOf,personalToolAvailable,SESSION_POLICY_COPY,type VerifiedContext} from './ui/capabilityView';
import {imagineWorkspace} from './ui/personalImagineClient';
import {completionFromSnapshot,savedCompletion,PRODUCT05_COPY,PRODUCT05_SETTLED_MEMORY} from '../src/lib/zeroos/product05ChatState';
// The page origin is the only client-side authority input; server Host/Origin/proof checks and begin options must agree with it.
// Connection07 W66: it counts only when it equals, exactly, the authority the server named when serving '/'
// (<meta name="zeroos-personal-origin">); a missing, duplicated, malformed or different meta leaves no authority ('').
const pageOrigin=pageAuthorityOrigin(document,location.origin);
const client=new PersonalClient(undefined,pageOrigin);const element=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
// RB3 M3: the one-tap Continue fallback (index.html #continue); optional so a page without it still signs in with Use passkey.
const resumeButton=document.getElementById('continue') as HTMLButtonElement|null;
const chooser=document.getElementById('choose-passkey') as HTMLButtonElement|null;
let chooserView=-1;
const message=(text:string,owner?:'imagine')=>{element('status').dataset.statusOwner=owner??'';element('status').textContent=text;};
// Initial sign-in is unresolved, not signed out. Never flash the passkey form during a confirmed-session reopen.
element('signin').hidden=true;
// Strip share secret before any async setup; never put it in browser storage.
let sharedInvitation='',linkError='';try{sharedInvitation=consumeInvitationFragment(location,history,pageOrigin);}catch(e){linkError=e instanceof Error?e.message:'Invalid invitation link.';}
// RB3 delta5 (X L-3): opening a device link is a new enrollment, so a saved "waiting for approval" is dropped, not restored.
const linkOpened=!!sharedInvitation||!!linkError;
if(sharedInvitation){element<HTMLInputElement>('invitation').value=sharedInvitation;sharedInvitation='';element<HTMLDetailsElement>('enrollment').open=true;}
let startupFailed=false;
let browser:Awaited<ReturnType<typeof browserIdentity>>,workspace:any=null,projects:any=null,busy=false,view=0,pendingApproval=false,stopWait:ReturnType<typeof startApprovalWait>|null=null,checkAgain:HTMLButtonElement|null=null,pendingStored=true,repliesAvailable=false,signingOut=false,verified=false;
type ActiveReply={requestId:string;conversationId:string;userMessageId:string;phase:'saving'|'working'|'stopping'|'uncertain';dispatched:boolean;stopRequested:boolean;waiting?:'memory'|'model-busy'};
const managementRoot=document.createElement('section');managementRoot.id='users-management';managementRoot.hidden=true;element('content').append(managementRoot);
const management=mountPersonalUsersAccess(managementRoot,createPersonalUsersAccessApi(client),featureFailure,document,pageOrigin,{refreshMs:10000});
let resumeSessionId='',pageActive=true;let currentContext:VerifiedContext|null=null;
let localDraft:any=null;
type Entry={restoreTab:boolean;expiresAt?:number};
let pendingEntry:Entry|undefined;
const tabChatKey='zeroos-personal-tab-chat-v1';
let choiceVersion=0;
type ChatChoice={kind:'chat'|'imagine';id:string|null};
function blankChat(projectId?:string){
 const at=Date.now();return {id:crypto.randomUUID(),title:'',createdAt:at,updatedAt:at,experience:'zeroos',...(projectId?{projectId}:{}),messages:[]};
}
type PersonalChatEdit =
 | {kind:'rename';title:string}
 | {kind:'pin';pinned:boolean}
 | {kind:'append';messageId:string;text:string;title:string}
 | {kind:'note';messageId:string;text:string;title:string};
function saveChatEdit(id:string, edit:PersonalChatEdit){
 const draft = (edit.kind==='append'||edit.kind==='note')&&localDraft?.id===id
  ? {createdAt:localDraft.createdAt,projectId:localDraft.projectId??null} : undefined;
 return client.write('/conversations/save',{access:'user',expectedRevision:workspace.revision,conversationId:id,edit:{...edit,draft}});
}
function clearTabChat(sessionId:string){
 try{const hint=JSON.parse(window.sessionStorage.getItem(tabChatKey)??'null');if(hint?.sessionId===sessionId)window.sessionStorage.removeItem(tabChatKey);}catch{/* optional navigation preference */}
}
function restoredChoice(context:VerifiedContext):ChatChoice|undefined{
 try{const raw=window.sessionStorage.getItem(tabChatKey);if(!raw||raw.length>1024)return;const hint=JSON.parse(raw);
  if(!hint||hint.principal!==context.principal||hint.sessionId!==context.sessionId)return;
  const keys=Object.keys(hint).sort().join(',');
  if(keys==='id,principal,sessionId'&&typeof hint.id==='string')return {kind:'chat',id:hint.id};
  if(keys==='id,kind,principal,sessionId,version'&&hint.version===2&&['chat','imagine'].includes(hint.kind)&&
    (hint.id===null||typeof hint.id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(hint.id)))return {kind:hint.kind,id:hint.id};
 }catch{/* storage may be unavailable */}
}
function recordChoice(id:string|null,kind:'chat'|'imagine'='chat'){
 if(!verified||!currentContext)return;
 if(kind==='imagine'&&!personalToolAvailable(currentContext,'imagine'))return;
 const saved=id!==null&&(kind==='imagine'||workspace?.conversations.some((c:{id:string;state?:string})=>c.id===id&&(!c.state||c.state==='active')));
 choiceVersion++;
 element('content').dataset.entryKind=kind;
 element('content').dataset.entryChat=saved?id:kind==='chat'?localDraft?.id??'':'';
 try{window.sessionStorage.setItem(tabChatKey,JSON.stringify({version:2,principal:currentContext.principal,sessionId:currentContext.sessionId,kind,id:saved?id:null}));
 }catch{/* the current view still works without tab storage */}
}
function startOrdinaryChat(){
 if(busy||active||signingOut||!verified||!featuresOf(currentContext).chat)return;
 if(!localDraft||localDraft.projectId||drafts.get(localDraft.id))localDraft=blankChat();
 recordChoice(null);render();
}
let active:ActiveReply|null=null;const drafts=new Map<string,string>();
// Live settlement fallback is bounded; canonical completion metadata owns reopened notices.
const shortenedReplies=new Map<string,string>();
// RB3 M3: replies whose settled snapshot said sharedKnowledge:true, keyed like shortenedReplies (same bound, cleared together).
const sharedReplies=new Map<string,string>();
function updateReplySend(button: HTMLButtonElement) {
 const id = button.dataset.replySend;
 const disabled = !id || !featuresOf(currentContext).chat || busy || !!active || !verified ||
  !repliesAvailable || !drafts.get(id)?.trim() || button.dataset.inactive === 'true';
 if (button.disabled !== disabled) button.disabled = disabled;
}
// A view handle only. The active request owns the phase and the canonical turn owns placement.
let thinkingHint: HTMLParagraphElement | null = null;
function controls(){
 if (thinkingHint) {
  const hidden = !verified || active?.phase !== 'working';
  if (thinkingHint.hidden !== hidden) thinkingHint.hidden = hidden;
  const text = active?.waiting ? replyWaitCopy(active.waiting) : 'Thinking…';
  if (thinkingHint.textContent !== text) thinkingHint.textContent = text;
 }
 document.querySelectorAll<HTMLButtonElement>('button').forEach(button=>{
  if(button.closest?.('[data-personal-shared]'))return; // Shared navigation owns presentation; legacy actions own their admission state.
  if(button.id==='login'){button.textContent=client.signedIn&&!verified?'Retry connection':'Use passkey';button.disabled=startupFailed||busy||signingOut||!browser;}
  else if(button.id==='choose-passkey'){button.hidden=chooserView!==view;button.disabled=button.hidden||startupFailed||busy||signingOut||!browser;}
  else if(button.dataset.managementAction){/* The shared management view owns its grant and pending controls. */}
  else if(button.id==='enroll')button.disabled=startupFailed||!browser||busy||!!active||signingOut;
  else if(button.id==='continue')button.disabled=startupFailed||busy||signingOut||!browser;
  else if(button.id==='check-again')button.disabled=busy||signingOut||!stopWait||Date.now()<(stopWait.retryUntil?.()??0);
  else if(button.dataset.replyStop){button.hidden=!active||active.conversationId!==button.dataset.replyStop;button.disabled=!verified||!active||active.conversationId!==button.dataset.replyStop||active.phase==='stopping';}
  else if(button.id==='logout')button.disabled=signingOut||!client.signedIn;
  else if(button.id==='reload')button.disabled=busy||!client.signedIn;
  else if(button.id==='create-text')button.disabled=busy||!!active||signingOut||!verified||!featuresOf(currentContext).chat;
  else if(button.id==='create-project')button.disabled=busy||!!active||signingOut||!verified||!featuresOf(currentContext).projects;
  else if(button.dataset.replySend)updateReplySend(button);
  else button.disabled=busy||!!active||signingOut||!verified;
 });
}
function conceal(){thinkingHint=null;management.setContext(null);verified=false;currentContext=null;element('content').dataset.access=client.signedIn?'unconfirmed':'signed-out';shortenedReplies.clear();sharedReplies.clear();workspace=projects=null;repliesAvailable=false;element('texts').replaceChildren();element('projects').replaceChildren();element('project-select').replaceChildren(new Option('No Project',''));element('content').hidden=true;element('signin').hidden=pendingApproval;/* RB3 delta3 (b): no Use passkey while waiting for approval */try{phone?.sync();}catch{/* optional layout */}}
function clear(preserveApproval=true,forgetResume=true){const id=resumeSessionId;pendingEntry=undefined;if(forgetResume)clearTabChat(id);delete element('content').dataset.entryChat;resumeSessionId='';const cleared=++view;client.clear();accessRecoveryPending=false;if(forgetResume&&id)void browser.forgetSession(id).catch(()=>{if(view===cleared)message('Remembered sign-in could not be cleared. Server sign-out is not confirmed.');});active=null;busy=false;signingOut=false;drafts.clear();localDraft=null;conceal();element<HTMLInputElement>('project-name').value='';if(!preserveApproval){endPending();element('readback').textContent='';element('approval').hidden=true;element('signin').hidden=false;}try{phone?.setUnreachable(false);}catch{/* optional layout */}controls();}
/** RB3 delta5: the wait is over (approved, declined, server-expired, signed in, signed out or a new enrollment): stop it and drop the kept record. */
function endPending(){pendingApproval=false;stopWait?.();stopWait=null;if(pendingStored){pendingStored=false;void browser?.clearPendingApproval?.().catch(()=>{/* best effort; a stale entry only restores the neutral wait */});}}
/**
 * RB3 delta5 (X M-2): wait for the Mac. The outcome stays unknown until the status route says approved, declined or expired:
 * no answer, 403, 429 or 5xx shows STILL_WAITING_LINE; a clock-skewed 401, a 404 ZEROOS-ENROLL-404 and a 503 show their
 * own A 01:59 line (the wait's still.line, from stillLine); always with Check again, never 'expired' or 'not approved'. No local expiry (X C-6).
 * A 429, or a 503 with Retry-After, disables Check again until that Retry-After. Starts only where timers exist.
 */
function startWait(credentialId:string){
 stopWait?.();stopWait=null;if(typeof setInterval!=='function')return;
 if(!checkAgain){checkAgain=document.createElement('button');checkAgain.id='check-again';checkAgain.type='button';checkAgain.textContent=CHECK_AGAIN_LABEL;checkAgain.onclick=()=>{const w=stopWait;if(!w||!pendingApproval||checkAgain?.disabled)return;void w.checkNow?.().finally(controls);controls();};element('approval').append(checkAgain);}
 stopWait=startApprovalWait({credentialId,timers:{setInterval:(fn,ms)=>setInterval(fn,ms),clearInterval:id=>clearInterval(id as ReturnType<typeof setInterval>)},
  /* RB3 delta5 (Helper2 FINAL): signed by the enrolled browser key; outside PersonalClient, so its 401 never signs out */
  check:handle=>enrollmentStatus(handle,{fetch:(url,init)=>fetch(url,init),origin:pageOrigin,prover:browserKeyProver(()=>client.publicKey(),browser.key.privateKey)}),
  visible:()=>document.visibilityState!=='hidden',
  onStill:still=>{if(!pendingApproval)return;if(still.reason!=='pending'||still.manual)message(still.line);controls();const wait=still.retryUntil-Date.now();if(wait>0&&typeof setTimeout==='function')setTimeout(controls,wait+50);},
  onEnd:status=>{stopWait=null;/* RB3 delta3 (b): the wait outlives an app switch (pagehide/pageshow bump view); a new enrollment or a sign-in stops it */if(!pendingApproval)return;if(status==='approved'){endPending();element('approval').hidden=true;element('signin').hidden=false;element('readback').textContent='';message(APPROVED_LINE);void continueAfterApproval({signIn:async()=>{await login();return verified;},showContinue:()=>{if(verified)return;message(CONTINUE_LINE);if(!resumeButton){element('login').focus();return;}resumeButton.hidden=false;controls();resumeButton.focus();}});}else{endPending();element('approval').hidden=true;element('signin').hidden=false;element('readback').textContent='';message(status==='declined'?DECLINED_LINE:EXPIRED_LINE);}}});
 controls();
}
/**
 * RB3 delta5 (X C-6): the comparison read-back. The "Review by" time is the one /enroll/finish sent, shown as text only:
 * nothing decides on it. A count (ms) or a parseable ISO string is shown; anything else (Date.parse NaN, the old bug)
 * shows the code alone. Local to this file so the page's import list (and the vm harnesses that supply it) is unchanged.
 */
function reviewByOf(value:unknown):number|undefined{const ms=typeof value==='number'?value:typeof value==='string'?Date.parse(value):Number.NaN;return Number.isFinite(ms)&&ms>=0?ms:undefined;}
function readbackText(code:string,reviewBy:number|undefined):string{return reviewBy===undefined?code:code+' · Review by '+new Date(reviewBy).toLocaleTimeString();}
/** RB3 delta5 (X L-3): show the wait screen (no Use passkey) for this credential; used after Create passkey and after a reload. */
function showPending(credentialId:string,code:string,reviewBy:number|undefined,line:string){pendingApproval=true;element('signin').hidden=true;element('readback').textContent=readbackText(code,reviewBy);element('approval').hidden=false;message(line);startWait(credentialId);}
function featureFailure(error:unknown,presentation?:'imagine'){failure(error,presentation);if(error instanceof PersonalRequestError&&error.kind==='forbidden')void checkAccess(true);}
function failure(error:unknown,presentation?:'imagine'){
 if(error instanceof PersonalRequestError&&error.kind==='session-changed')return;
 if(!client.signedIn)clear();
 else if(error instanceof PersonalRequestError&&['transport','malformed','uncertain'].includes(error.kind)){conceal();try{phone?.setUnreachable(error.kind==='transport');}catch{/* optional layout */}}
 // Presentation ownership only: the legacy fallback still receives every notice.
 // Authentication, access and connection errors remain global, never tool-owned.
 const owner=presentation==='imagine'&&client.signedIn&&error instanceof PersonalRequestError&&error.kind==='operation'?'imagine':undefined;
 message(error instanceof Error?error.message:'Request unavailable. Try again from this step.',owner);
}
async function action(work:()=>Promise<void>){if(busy||active)return;const attempt=view;busy=true;controls();try{await work();}catch(e){if(attempt===view)failure(e);}finally{if(attempt===view){busy=false;if(!verified&&!pendingApproval)element('signin').hidden=false;controls();}}}
let refreshSequence=0,accessCheckRunning=false,accessCheckQueued=false,accessRecoveryPending=false;
const accessFingerprint=(context:VerifiedContext|null)=>JSON.stringify(context);
function observedAccessChange(next:VerifiedContext){
 // Retire pending UI continuations, not the server request or canonical history.
 ++view;busy=false;accessRecoveryPending=!!active&&featuresOf(next).chat;
 if(!featuresOf(next).chat){drafts.clear();localDraft=null;active=null;}
 if(!featuresOf(next).projects)element<HTMLInputElement>('project-name').value='';
 conceal();message('Checking access…');controls();
}
async function refresh(userAction=false,observed?:unknown,retryEntry=true):Promise<void>{
 const entry=pendingEntry;
 let generation=view;const sequence=++refreshSequence;
 // Context determines which existing consumers this account may read. No denied sibling read blocks an allowed feature.
 let previousId:string|null|undefined;
 if(entry?.expiresAt!==undefined){
  try{previousId=(await browser.readResume())?.sessionId??null;}catch{/* the session still requires signed server confirmation */}
  if(generation!==view||sequence!==refreshSequence||!client.signedIn)return;
 }
 const context:any=(entry?.expiresAt===undefined?observed:undefined)??await client.read(userAction?'/context?activity=user':'/context');
 if(generation!==view||sequence!==refreshSequence||!client.signedIn)return;
 const parsed=parseContext(context);
 if(!parsed.ok||!client.matchesSession(context.sessionId))throw new PersonalRequestError('malformed','The response could not be confirmed. Retry connection.');
 const changed=!!currentContext&&accessFingerprint(currentContext)!==accessFingerprint(parsed.context);
 if(changed){observedAccessChange(parsed.context);generation=view;}
 try{
 let rememberFailed=false;
 if(entry?.expiresAt!==undefined){
  let contested=false;
  if(previousId===undefined)rememberFailed=true;
  else try{contested=await browser.rememberSession(context.sessionId,entry.expiresAt,previousId)===false;}catch{rememberFailed=true;}
  if(generation!==view||sequence!==refreshSequence||!client.matchesSession(context.sessionId))return;
  // A competing publication needs a new signed check against the current cookie, even when our earlier check succeeded.
  if(contested&&retryEntry)return refresh(false,undefined,false);
  rememberFailed||=contested;
  delete entry.expiresAt;
 }
 const features=featuresOf(parsed.context);
 const settled=await Promise.allSettled([features.chat?client.read('/conversations?access=user'):Promise.resolve({workspace:{revision:0,conversations:[]}}),features.projects?client.read('/projects'):Promise.resolve({revision:0,projects:[]})]);
 if(generation!==view||sequence!==refreshSequence)return;
 const refused=settled.find(r=>r.status==='rejected'&&r.reason instanceof PersonalRequestError&&r.reason.kind==='access')??settled.find(r=>r.status==='rejected');
 if(refused)throw (refused as PromiseRejectedResult).reason;
 const [text,list]=settled.map(r=>(r as PromiseFulfilledResult<any>).value);
 if(generation!==view||sequence!==refreshSequence||!client.matchesSession(context.sessionId))return;
 if(!Array.isArray(text?.workspace?.conversations)||!Array.isArray(list?.projects))throw new PersonalRequestError('malformed','The response could not be confirmed. Retry connection.');
 if(entry){
  let choice=entry.restoreTab?restoredChoice(parsed.context):undefined;
  if(choice?.kind==='imagine'){
   if(!personalToolAvailable(parsed.context,'imagine'))choice=undefined;
   else if(choice.id!==null){
    const raw=await client.read('/imagine/conversations?grant='+parsed.context.toolGrantRevision);
    if(generation!==view||sequence!==refreshSequence||!client.matchesSession(context.sessionId))return;
    if(!imagineWorkspace(raw).conversations.some(row=>row.id===choice!.id&&(row.state??'active')==='active'))choice=undefined;
   }
  }else if(choice?.id&&!text.workspace.conversations.some((row:{id:string;state?:string})=>row.id===choice!.id&&(row.state??'active')==='active'))choice=undefined;
  pendingEntry=undefined;
  const saved=choice?.kind==='chat'?choice.id:undefined;
  localDraft=features.chat&&!saved?blankChat():null;
  element('content').dataset.entryKind=choice?.kind??'chat';
  element('content').dataset.entryChat=choice?.kind==='imagine'?choice.id??'':saved??localDraft?.id??'';
  if(!choice){try{window.sessionStorage.removeItem(tabChatKey);}catch{/* optional navigation preference */}}
 }
 currentContext=parsed.context;
 // RB3 M3: the phone shell gets the verified projection (principal, label, sessionId, repliesAvailable, management, features, canPower, powerAvailable; Owner ruling 6: invite) and nothing else.
 try{phone?.setContext(parsed.ok?parsed.context:null);}catch{/* phone layout is optional */}
 // An Imagine mutation can complete while this ordinary refresh is awaiting its response.
 // Keep the newer verified projection intact; never adopt only its revision.
 if(!workspace||text.workspace.revision>=workspace.revision)workspace=text.workspace;
 if(localDraft&&workspace.conversations.some((c:any)=>c.id===localDraft.id))localDraft=null;projects=list;repliesAvailable=context.repliesAvailable===true;verified=true;render();management.setContext(parsed.ok?parsed.context.management??null:null,parsed.ok&&parsed.context.invite===true);
 if(rememberFailed)message('This sign-in could not be remembered. Use your passkey when you reopen Personal.');
 }catch(e){if(changed&&generation===view){failure(e);controls();}throw e;}
}
/** Imagine shares the canonical chat owner; read its ordinary projection without retiring an active tool view. */
async function synchronizeChatProjection():Promise<void>{
 const generation=view,sequence=refreshSequence,sessionId=client.sessionHandle;
 if(!verified||!client.signedIn||!featuresOf(currentContext).chat)throw new PersonalRequestError('session-changed','Session changed');
 const text=await client.read('/conversations?access=user');
 if(generation!==view||sequence!==refreshSequence||!verified||!client.matchesSession(sessionId))return;
 const next=text?.workspace;
 if(!next||!Number.isSafeInteger(next.revision)||next.revision<0||!Array.isArray(next.conversations))throw new PersonalRequestError('malformed','Saved history could not be confirmed. Refresh to try again.');
 // A newer confirmed ordinary read wins over a late response from another owner.
 if(!workspace||next.revision<workspace.revision)return;
 workspace=next;
 if(localDraft&&workspace.conversations.some((conversation:{id:string})=>conversation.id===localDraft.id))localDraft=null;
 render();
}
/** Passive context only: unchanged ticks neither touch history nor renew idle activity. */
async function checkAccess(afterDenial=false){
 if(accessCheckRunning){if(afterDenial)accessCheckQueued=true;return;}
 if(!pageActive||document.visibilityState==='hidden'||!client.signedIn||signingOut||(!verified&&busy))return;
 accessCheckRunning=true;let attempt=view;
 try{
  const raw=await client.read('/context');if(attempt!==view||!client.signedIn)return;
  const parsed=parseContext(raw);
  if(!parsed.ok||!client.matchesSession(raw.sessionId))throw new PersonalRequestError('malformed','Sign-in could not be confirmed. Retry connection.');
  if(accessFingerprint(currentContext)!==accessFingerprint(parsed.context)){if(currentContext)observedAccessChange(parsed.context);attempt=view;await refresh(false,raw);}
  if(accessRecoveryPending&&attempt===view&&verified&&!busy){await recover(false);if(!active)accessRecoveryPending=false;}
 }catch(e){if(attempt===view){++view;busy=false;accessRecoveryPending=!!active;failure(e);controls();}}
 finally{accessCheckRunning=false;if(accessCheckQueued){accessCheckQueued=false;void checkAccess();}}
}
function render(){
 thinkingHint = null;
 element('content').dataset.access='verified';
 endPending();element('approval').hidden=true;resumeButton&&(resumeButton.hidden=true);element('readback').textContent='';element('content').hidden=false;element('signin').hidden=true;element('texts').replaceChildren();element('projects').replaceChildren();element('project-select').replaceChildren(new Option('No Project',''));
 element('reply-availability').textContent=repliesAvailable?'Replies use the local model on the Mac.':'Replies are switched off on the Mac. You can still read your saved chats.';
 for(const project of projects.projects){element<HTMLSelectElement>('project-select').add(new Option(project.name,project.id));const row=document.createElement('article'),name=document.createElement('input'),save=document.createElement('button');name.value=project.name;name.setAttribute('aria-label','Project name');save.textContent='Save Project name';save.onclick=()=>void action(async()=>{await client.write('/projects/'+project.id,{name:name.value,expectedRevision:projects.revision},'PATCH');await refresh();});row.append(name,save);element('projects').append(row);}
 for(const conversation of [...(localDraft?[localDraft]:[]),...workspace.conversations]){
  const row=document.createElement('article'),title=document.createElement('input');title.value=conversation.title;title.setAttribute('aria-label','Conversation title');row.className='conversation';row.dataset.localDraft=String(localDraft?.id===conversation.id);row.dataset.updatedAt=String(conversation.updatedAt);row.dataset.state=conversation.state??'active';row.dataset.pinned=String(conversation.pinned===true);row.dataset.project=String(!!conversation.projectId);if(conversation.deletedAt!==undefined)row.dataset.deletedAt=String(conversation.deletedAt);if(conversation.purgeAfter!==undefined)row.dataset.purgeAfter=String(conversation.purgeAfter);const editable=!conversation.state||conversation.state==='active';
  row.append(title);
  if(editable&&(!localDraft||localDraft.id!==conversation.id)){
   const save=document.createElement('button');save.className='save-title';save.textContent='Save title';save.onclick=()=>void action(async()=>{await saveChatEdit(conversation.id,{kind:'rename',title:title.value});await refresh();message('Title saved.');});row.append(save);
  }
  if(row.dataset.localDraft!=='true'){
   const command=(name:string,label:string,work:()=>Promise<void>)=>{const button=document.createElement('button');button.className='chat-'+name;button.textContent=label;button.onclick=()=>{if(name==='delete'){const confirmed=button.dataset.deleteConfirmed==='true';delete button.dataset.deleteConfirmed;if(!confirmed&&(typeof window.confirm!=='function'||!window.confirm('Move this chat to Recently Deleted? You can restore it before its 30-day recovery deadline.')))return;}void action(work);};row.append(button);};
   if(!conversation.projectId){
    if(editable)command('pin',conversation.pinned?'Unpin':'Pin',async()=>{const pinned=!conversation.pinned;await saveChatEdit(conversation.id,{kind:'pin',pinned});await refresh();message(pinned?'Chat pinned.':'Chat unpinned.');});
    for(const name of (editable?['archive','delete']:conversation.state==='archived'?['restore','delete']:['restore']))command(name,name[0].toUpperCase()+name.slice(1),async()=>{await client.write('/conversations/'+name,{access:'user',conversationId:conversation.id,expectedRevision:workspace.revision});drafts.delete(conversation.id);await refresh();message(name==='archive'?'Chat archived.':name==='delete'?'Chat moved to Recently Deleted.':'Chat restored.');});
   }
  }
  const legacy=editable&&conversation.messages.length<=1&&conversation.messages.every((m:any)=>m.role==='user');
  if(legacy){
   const text=document.createElement('textarea'),save=document.createElement('button');text.className='legacy-draft';text.value=conversation.messages[0]?.content??'';text.setAttribute('aria-label','Saved draft text');save.className='save-text';save.textContent='Save text';
   save.onclick=()=>void action(async()=>{const generation=view,choiceAt=choiceVersion;if(localDraft?.id===conversation.id&&!text.value.trim())return;await saveChatEdit(conversation.id,{kind:'note',messageId:crypto.randomUUID(),title:title.value||titleAfterUserMessage(conversation.title,conversation.messages.length,text.value),text:text.value});if(generation!==view)return;await refresh();if(generation!==view)return;if(choiceAt===choiceVersion)recordChoice(conversation.id);message('Text saved.');});row.append(text,save);
  }
  const history=document.createElement('div');history.className='reply-history';
  for(const turn of conversation.messages){const item=document.createElement('div'),label=document.createElement('strong'),body=document.createElement('p');item.className='turn '+(turn.role==='assistant'?'assistant-turn':'user-turn');label.textContent=turn.role==='assistant'?'zeroOS':turn.role==='user'?'You':'Saved note';body.className='message-body';body.textContent=turn.content;item.append(label,body);if(turn.role==='assistant'&&(savedCompletion(turn)==='length'||shortenedReplies.get(JSON.stringify([conversation.id,turn.id]))===turn.content)){const notice=document.createElement('p');notice.setAttribute('data-reply-shortened','');notice.textContent=PRODUCT05_COPY.shortened;item.append(notice);}if(turn.role==='assistant'&&(turnUsedSharedKnowledge(turn)||sharedReplies.get(JSON.stringify([conversation.id,turn.id]))===turn.content)){const shared=document.createElement('p');shared.setAttribute('data-shared-knowledge','');shared.textContent=SHARED_KNOWLEDGE_LABEL;item.append(shared);}{const ended=endedEarlyNotice(turn);if(ended)item.append(ended);}history.append(item);}row.append(history);
  if (active && active.conversationId === conversation.id && conversation.messages.at(-1)?.id === active.userMessageId) {
   const hint = document.createElement('p');
   hint.className = 'reply-thinking';
   hint.setAttribute('role', 'status');
   hint.setAttribute('aria-live', 'polite');
   hint.textContent = 'Thinking…';
   hint.hidden = true;
   row.append(hint);
   thinkingHint = hint;
  }
  const input=document.createElement('textarea'),send=document.createElement('button'),stop=document.createElement('button');input.className='reply-draft';input.disabled=!editable;input.maxLength=100000;input.value=drafts.get(conversation.id)??'';input.setAttribute('aria-label','New message');input.placeholder='Write a message…';input.oninput=()=>{drafts.set(conversation.id,input.value);updateReplySend(send);};send.className='reply-send';send.dataset.inactive=String(!editable);send.dataset.replySend=conversation.id;send.textContent='Send';send.onclick=()=>void sendTurn(conversation.id,input.value);stop.className='reply-stop';stop.dataset.replyStop=conversation.id;stop.textContent='Stop';stop.onclick=()=>void stopReply();row.append(input,send,stop);element('texts').append(row);
 }
 message('Signed in.');controls();
}
/** live-typing-1: the marker under a reply that ended early and kept its typed text: the app's approved lines
 *  (the Owner, 16 Nov 2026 19:03 CET). */
// Built on use, not at load (BGE R-1): page tests run this file in a vm with its imports stripped, so nothing new may
// evaluate PRODUCT05_COPY at load time.
function endedEarlyLine(kind:EndedEarly):string{return kind==='stopped'?PRODUCT05_COPY.replyStopped:kind==='timed-out'?PRODUCT05_COPY.replyTimedOutKept:kind==='stalled'?PRODUCT05_COPY.replyStalledKept:PRODUCT05_COPY.replyRestartedKept;}
function endedEarlyNotice(turn:{role?:unknown;endedEarly?:unknown}){if(turn.role!=='assistant'||!isEndedEarly(turn.endedEarly))return null;const notice=document.createElement('p');notice.setAttribute('data-reply-ended-early',turn.endedEarly);notice.textContent=endedEarlyLine(turn.endedEarly);return notice;}
function rememberReplyOutcome(request:ActiveReply,snapshot:ChatRequestSnapshot){
 const origin=snapshot.origin,assistant=snapshot.assistant;
 const shortened=completionFromSnapshot(snapshot)==='length',shared=sharedKnowledgeOf(snapshot);
 if((!shortened&&!shared)||!assistant||origin?.id!==request.requestId||origin.access!=='user'||origin.mode!=='chat'||origin.capability!=='chat'||origin.conversationId!==request.conversationId||origin.userMessageId!==request.userMessageId)return;
 const canonical=workspace.conversations.find((c:any)=>c.id===request.conversationId)?.messages.find((m:any)=>m.id===assistant.id&&m.role==='assistant'&&m.content===assistant.content);
 if(!canonical)return;
 for(const [on,memory] of [[shortened,shortenedReplies],[shared,sharedReplies]] as const){if(!on)continue;
  memory.set(JSON.stringify([request.conversationId,assistant.id]),assistant.content);
  while(memory.size>PRODUCT05_SETTLED_MEMORY)memory.delete(memory.keys().next().value!);}
 render();
}
function replyWaitCopy(reason:'memory'|'model-busy'){
 return reason==='memory'?PRODUCT05_COPY.waitingForRoom:PRODUCT05_COPY.waitingForModel;
}
function replyWaitOf(request:ActiveReply,snapshot:ChatRequestSnapshot):ActiveReply['waiting']{
 const origin=snapshot.origin;
 if(snapshot.phase!=='waiting'||!['admitting','running'].includes(snapshot.status)||origin?.id!==request.requestId
  ||origin.access!=='user'||origin.mode!=='chat'||origin.capability!=='chat'||origin.conversationId!==request.conversationId
  ||origin.userMessageId!==request.userMessageId)return;
 return snapshot.waitingReason==='memory'?'memory':'model-busy';
}
function observeReplyWaiting(request:ActiveReply,attempt:number){
 let open=true;
 const current=()=>open&&attempt===view&&active===request&&request.phase==='working';
 let timer=setTimeout(async function poll(){
  if(!current())return;
  try{
   if(pageActive&&document.visibilityState!=='hidden'){
    const snapshot:ChatRequestSnapshot=await client.read('/chat/requests?requestId='+encodeURIComponent(request.requestId));
    if(current()){
     const waiting=replyWaitOf(request,snapshot);
     if(waiting!==request.waiting){request.waiting=waiting;controls();}
    }
   }
  }catch{/* The canonical running request remains authoritative. */}
  if(current())timer=setTimeout(poll,1_000);
 },1_000);
 return ()=>{open=false;clearTimeout(timer);};
}
function resultMessage(snapshot:ChatRequestSnapshot,stopRequested:boolean){
 if(snapshot.status==='completed')return 'Saved.';
 // live-typing-1: the typed part of a reply that ended early was saved (its marker is shown under the reply).
 if(isEndedEarly(snapshot.assistant?.endedEarly))return 'Saved.';
 const code=snapshot.result?.code;
 if(snapshot.status==='failed'&&isPersonalModelSelectionCode(code))return PERSONAL_MODEL_SELECTION_COPY[code];
 if(snapshot.status==='failed'&&snapshot.message===PERSONAL_HISTORY_REPLY_FULL)return PERSONAL_HISTORY_REPLY_FULL;
 if(snapshot.status==='cancelled')return stopRequested?'Stopped. Your saved messages are kept.':'No reply was saved. Your message is saved; you can send another message.';
 if(snapshot.status==='failed'||snapshot.status==='interrupted')return 'No reply was saved. Your message is saved; you can send another message.';
 return 'Still working. Use Stop or refresh saved history to check again.';
}
async function sendTurn(conversationId:string,text:string){
 if(busy||active||!verified||!repliesAvailable||!text.trim())return;
 const attempt=view,choiceAt=choiceVersion,request:ActiveReply={requestId:crypto.randomUUID(),conversationId,userMessageId:crypto.randomUUID(),phase:'saving',dispatched:false,stopRequested:false};active=request;busy=true;message('Sending…');controls();
 try{
  const conversation=localDraft?.id===conversationId?localDraft:workspace.conversations.find((c:any)=>c.id===conversationId);
  if(!conversation)throw Error('Conversation unavailable. Refresh saved history.');
  const title=titleAfterUserMessage(conversation.title,conversation.messages.length,text);
  const saved=await saveChatEdit(conversationId,{kind:'append',messageId:request.userMessageId,text,title});if(attempt!==view)return;
  workspace=saved.workspace;if(localDraft?.id===conversationId)localDraft=null;drafts.set(conversationId,'');if(choiceAt===choiceVersion)recordChoice(conversationId);render();
  if(request.stopRequested){active=null;message('Message saved. No reply was started.');return;}
  request.dispatched=true;request.phase='working';message('');controls();
  const stopObserving=observeReplyWaiting(request,attempt);
  let snapshot:ChatRequestSnapshot;
  try{snapshot=await client.write('/chat',{requestId:request.requestId,conversationId,userMessageId:request.userMessageId});}
  finally{stopObserving();}
  if(attempt!==view)return;
  await refresh();if(attempt!==view)return;
  if(snapshot.status==='completed'&&!workspace.conversations.find((x:any)=>x.id===conversationId)?.messages.some((m:any)=>m.id===snapshot.assistant?.id))throw new PersonalReplyError('PERSONAL_UNCERTAIN','The reply was not confirmed. Refresh saved history before sending again.');
  rememberReplyOutcome(request,snapshot);active=null;message(resultMessage(snapshot,request.stopRequested));
 }catch(e){
  if(attempt!==view)return;
  if(!client.signedIn){failure(e);return;}
  if(e instanceof PersonalReplyError&&['PERSONAL_UNCERTAIN','PERSONAL_REVISION_CHANGED'].includes(e.code))request.phase='uncertain';else active=null;
  failure(e);
 }finally{if(attempt===view){busy=false;controls();}}
}
async function stopReply(){
 const request=active;if(!verified||!request||request.phase==='stopping')return;const attempt=view;request.stopRequested=true;request.phase='stopping';message('Stopping…');controls();
 if(!request.dispatched)return;
 try{await client.write('/chat/cancel',{requestId:request.requestId});if(attempt===view&&active===request)message('Stopping… Waiting for the Mac to finish safely.');}
 catch(e){if(attempt!==view)return;request.phase='uncertain';failure(e);}
 finally{if(attempt===view)controls();}
}
async function recover(userAction=false){
 if(busy)return;if(!active){await action(()=>refresh(userAction));return;}
 const request=active,attempt=view;busy=true;controls();
 try{
  await refresh(userAction);if(attempt!==view)return;
  if(workspace.conversations.find((c:any)=>c.id===request.conversationId)?.messages.some((m:any)=>m.id===request.userMessageId))drafts.set(request.conversationId,'');
  if(request.dispatched){const snapshot:ChatRequestSnapshot=await client.read('/chat/requests?requestId='+request.requestId);if(attempt!==view)return;if(['completed','cancelled','failed','interrupted'].includes(snapshot.status)){active=null;await refresh();if(attempt!==view)return;rememberReplyOutcome(request,snapshot);message(resultMessage(snapshot,request.stopRequested));}else{request.waiting=replyWaitOf(request,snapshot);message(request.stopRequested?'Still stopping. Refresh saved history to check again.':request.waiting?replyWaitCopy(request.waiting):'Still working. Use Stop or refresh saved history to check again.');}}
  else{active=null;render();message('Saved history refreshed. Review it before sending another message.');}
 }catch(e){if(attempt!==view)return;failure(e);}
 finally{if(attempt===view){busy=false;controls();}}
}
async function logout(){
 if(signingOut||!client.signedIn)return;signingOut=true;const attempt=++view;active=null;busy=true;conceal();try{phone?.setUnreachable(false);}catch{/* optional layout */}message('Signing out…');controls();
 const id=resumeSessionId||client.sessionHandle;
 clearTabChat(id);const forgotten=browser.forgetSession(id).then(()=>true,()=>false);
 let confirmed=false;try{await client.write('/logout',{});confirmed=true;}catch{/* A local clear does not prove server revocation. */}finally{const removed=await forgotten;if(attempt===view){clear(false,false);signingOut=false;controls();message('Signed out on this page.'+(!removed?' Remembered sign-in could not be cleared.':'')+(!confirmed?' Server sign-out was not confirmed.':''));}}
}
/** Server-selected ceremony options must name this exact page; clientData is produced by the browser and never rewritten. */
function approvedRp(start:{origin?:unknown;rpId?:unknown}){if(!ceremonyMatchesPage(pageOrigin,start))throw new PersonalRequestError('operation','This address does not match the approved Personal connection. No passkey was used.');return location.hostname;}
async function ceremony<T>(work:Promise<T>):Promise<T>{try{return await work;}catch(e){if(['NotAllowedError','AbortError'].includes((e as {name?:string})?.name??''))throw new PersonalRequestError('cancelled','Passkey cancelled. No sign-in was completed.');throw new PersonalRequestError('operation','Passkey verification was not completed. Try again.');}}
// RB3 M3: login() is shared by Use passkey, the automatic sign-in after approval and the one-tap Continue fallback.
function login(chooseAnother=false):Promise<void>{
 if(startupFailed||!browser||!pageActive||chooseAnother&&chooserView!==view)return Promise.resolve();
 if(client.signedIn&&!verified)return recover(true);
 if(busy||active||signingOut)return Promise.resolve();
 const hintedCredential=chooseAnother?undefined:browser.credentialId;
 clear();return action(async()=>{
  const attempt=view,browserKey=await client.publicKey();
  if(attempt!==view)return;
  let start;
  try{start=await client.call('/login/begin',{...(hintedCredential?{credentialId:hintedCredential}:{}),browserKey});}
  catch(e){
   if(attempt===view&&hintedCredential&&e instanceof PersonalRequestError&&e.kind==='access'){
    failure(e);chooserView=view;controls();return;
   }
   throw e;
  }
  if(attempt!==view)return;
  const rpId=approvedRp(start);
  const credential=await ceremony(navigator.credentials.get({publicKey:{
   challenge:decode(start.challenge),rpId,userVerification:'required',timeout:120000,
   ...(hintedCredential?{allowCredentials:[{type:'public-key' as const,id:decode(hintedCredential)}]}:{}),
  }})).catch(error=>{
   if(error instanceof PersonalRequestError&&error.kind==='cancelled')return null;
   throw error;
  }) as PublicKeyCredential|null;
  if(attempt!==view)return;
  if(!credential){
   // WebAuthn can give the same result for a dismissal and an unavailable credential.
   if(hintedCredential)chooserView=view;
   const nextStep=hintedCredential?'Choose another passkey if you have one.':'If none of your passkeys work, ask your admin to add this device to your existing account.';
   message('No passkey response was returned. The passkey may be unavailable, or the request may have been cancelled. '+nextStep);
   controls();return;
  }
  const r=credential.response as AuthenticatorAssertionResponse;
  const result=await client.call('/login/finish',{id:start.id,response:{
   id:credential.id,rawId:base64url(credential.rawId),type:'public-key',clientExtensionResults:credential.getClientExtensionResults(),
   response:{clientDataJSON:base64url(r.clientDataJSON),authenticatorData:base64url(r.authenticatorData),signature:base64url(r.signature),userHandle:r.userHandle?base64url(r.userHandle):undefined},
  }});
  if(attempt!==view)throw new PersonalRequestError('session-changed','Session changed');
  client.acceptSession(result.sessionId);resumeSessionId=result.sessionId;
  pendingEntry={restoreTab:false,expiresAt:result.expiresAt};
  await refresh();
  if(attempt!==view||!verified)return;
  browser.credentialId=credential.id;await browser.saveCredential(credential.id);
 });
}
element('login').onclick=()=>{void login();};
if(chooser)chooser.onclick=()=>{void login(true);};
if(resumeButton)resumeButton.onclick=()=>{resumeButton.hidden=true;void login();};
element('enroll').onclick=()=>{if(startupFailed||!browser||busy||active||signingOut)return;const invitation=element<HTMLInputElement>('invitation').value;clear(false);void action(async()=>{const attempt=view;const start=await client.call('/enroll/begin',{invitation,browserKey:await client.publicKey()});const rpId=approvedRp(start),exclusion=excludeCredentialOptions(start),accountName=enrollmentAccountName(start.displayName);message('Joining '+accountName+' on '+clientDeviceLabel(navigator.userAgent)+'.');const credential=await ceremony(navigator.credentials.create({publicKey:{challenge:decode(start.challenge),rp:{id:rpId,name:'zeroOS Personal'},user:{id:decode(start.userHandle),name:accountName,displayName:accountName},pubKeyCredParams:[{type:'public-key',alg:-7}],...exclusion,authenticatorSelection:{residentKey:'required',userVerification:'required'},attestation:'none',timeout:120000}})) as PublicKeyCredential|null;if(attempt!==view)throw new PersonalRequestError('session-changed','Session changed');if(!credential)throw new PersonalRequestError('cancelled','Passkey not created. Ask the Mac admin for a new invitation.');const r=credential.response as AuthenticatorAttestationResponse;const result=await client.call('/enroll/finish',{id:start.id,response:{id:credential.id,rawId:base64url(credential.rawId),type:'public-key',clientExtensionResults:credential.getClientExtensionResults(),response:{clientDataJSON:base64url(r.clientDataJSON),attestationObject:base64url(r.attestationObject),transports:r.getTransports()}}});if(attempt!==view)throw new PersonalRequestError('session-changed','Session changed');element<HTMLInputElement>('invitation').value='';browser.credentialId=result.id;const code=comparisonCode(result.readBack),reviewBy=reviewByOf(result.expiresAt);showPending(result.id,code,reviewBy,'Passkey created. Account: '+accountName+' on '+clientDeviceLabel(navigator.userAgent)+'. Waiting for approval on the Mac.');element('approval').scrollIntoView({block:'start'});await browser.saveCredential(result.id);if(attempt!==view)return;if(browser.savePendingApproval){try{await browser.savePendingApproval({credentialId:result.id,code,...(reviewBy===undefined?{}:{reviewBy})});pendingStored=true;}catch{/* not kept: a reload shows sign-in again; the server still refuses an unapproved passkey */}}});};
element('logout').onclick=()=>void logout();
element('reload').onclick=()=>void recover(true);
element('create-project').onclick=()=>void action(async()=>{await client.write('/projects/create',{name:element<HTMLInputElement>('project-name').value,expectedRevision:projects.revision});element<HTMLInputElement>('project-name').value='';await refresh();});
element('create-text').onclick=()=>{if(busy||active||signingOut||!verified||!featuresOf(currentContext).chat)return;
 const projectId=element<HTMLSelectElement>('project-select').value||undefined;
 if(projectId&&(!featuresOf(currentContext).projects||!projects.projects.some((project:{id:string})=>project.id===projectId))){message('This Project is unavailable. Refresh and choose again.');return;}
 // Moving an empty draft changes only its future destination. Typed text stays where it was written.
 if(localDraft){
  if(localDraft.projectId===projectId){recordChoice(null);return;}
  const editor=element('texts').children[0];
  if(drafts.get(localDraft.id)||editor?.querySelector<HTMLInputElement>('input')?.value||editor?.querySelector<HTMLTextAreaElement>('.legacy-draft')?.value){
   message('Your current draft is still open. Send or clear its text before choosing another destination.');return;
  }
  if(projectId)localDraft.projectId=projectId;else delete localDraft.projectId;
 }else localDraft=blankChat(projectId);
 recordChoice(null);render();};
function reloadingTab(){
 const timing=window.performance;
 const navigation=timing?.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming|undefined;
 return navigation?navigation.type==='reload':timing?.navigation?.type===1;
}
function unavailableEntry(error:unknown){
 startupFailed=true;chooserView=-1;if(chooser){chooser.hidden=true;chooser.disabled=true;}
 const invitation=element<HTMLInputElement>('invitation');invitation.value='';invitation.disabled=true;
 element<HTMLButtonElement>('login').disabled=true;element<HTMLButtonElement>('enroll').disabled=true;
 if(resumeButton){resumeButton.hidden=true;resumeButton.disabled=true;}
 element('signin').hidden=false;
 message(error instanceof Error?error.message:'Secure browser sign-in is unavailable. Reopen the trusted Personal address.');
}
async function resume(restoreTab=reloadingTab()){
 if(!pageActive||startupFailed)return;
 const attempt=view;busy=true;element('signin').hidden=true;message('Checking remembered sign-in…');controls();
 try{const descriptor=await browser.readResume();if(attempt!==view)return;
  if(!descriptor){
   // RB3 delta5 (X L-3): after a reload while waiting, keep the waiting state (no Use passkey) for this browser's credential.
   const saved=pendingApproval||linkOpened||!browser.readPendingApproval?null:await browser.readPendingApproval().catch(()=>null);if(attempt!==view)return;
   if(saved&&saved.credentialId===browser.credentialId){pendingStored=true;showPending(saved.credentialId,saved.code,saved.reviewBy,STILL_WAITING_LINE);return;}
   if(!pendingApproval&&(saved||linkOpened))endPending();
   if(!pendingApproval)message(linkError||'Use your passkey, or create a passkey from your device link.');return;}
  resumeSessionId=descriptor.sessionId;client.acceptSession(descriptor.sessionId);
  // Revalidate the same session before requesting any private content. No issuance or write replay.
  pendingEntry={restoreTab};await refresh();
 }catch(e){if(attempt===view){if(e instanceof Error&&e.name==='PersonalBrowserStorageError')unavailableEntry(e);else failure(e);}}finally{if(attempt===view){busy=false;if(!verified&&!pendingApproval)element('signin').hidden=false;controls();}}
}
if(typeof setInterval==='function')setInterval(checkAccess,10000);
window.addEventListener('focus',()=>{void checkAccess();});
document.addEventListener?.('visibilitychange',()=>{if(document.visibilityState!=='hidden')void checkAccess();});
window.addEventListener('pagehide',()=>{pageActive=false;clear(true,false);});window.addEventListener('pageshow',event=>{pageActive=true;if(event.persisted){clear(true,false);if(browser)void resume(true);}});
let phone:ReturnType<typeof mountPhone>|undefined;try{if(typeof mountPhone==='function'&&typeof window.matchMedia==='function')phone=mountPhone(document,window.matchMedia.bind(window),client,featureFailure,recordChoice,synchronizeChatProjection,startOrdinaryChat);}catch{/* phone layout is optional; the desktop page stays */}
void(async()=>{try{if(!pageOrigin)throw Error('Open the approved Personal address.');browser=await browserIdentity(pageOrigin);await client.useBrowserKey(browser.key);element('session-policy').textContent=SESSION_POLICY_COPY;await resume();}catch(e){unavailableEntry(e);}})();
