import {chatDataCardRequested} from '../shared/contracts/chatDataCard.js';
import * as recall from './conversationRecall.js';
import {PERSONAL_MODEL_SELECTION_COPY,type PersonalModelSelectionCode,PERSONAL_MESSAGE_TOO_LONG,PERSONAL_MODEL_NOT_READY,PersonalRuntimeUnavailableError,PERSONAL_REPLY_LIMITS,PERSONAL_FAILURE_COPY,personalFailureCode,ENDED_EARLY_BY_FAILURE,personalVisibleText,endedEarlyReplyId,type EndedEarly,type PersonalBusyReason,type PersonalPhase} from '../shared/contracts/personalReply.js';
import {replyQueueEnabled,personalReplyConcurrency} from './parallelReplies.js';
import {PhoneHistoryTooLarge} from './phoneHistoryWindow.js';
import {phoneWindowChars} from './phonePromptWindow.js';
import {CHAT_LIMIT_REACHED,CHAT_LIMIT_REACHED_COPY,chatWordInfo,type ChatWordInfo} from '../shared/contracts/chatWordLimit.js';
import {isPersonalPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {checkPromptFilter,PromptFilterBlocked} from './promptFilterFeedback.js';
import {PROMPT_FILTER_BLOCKED,PROMPT_FILTER_COPY} from '../shared/contracts/promptFilterFeedback.js';
import {conversationPartitionAccess,contentPromptFilterEnabled,contentScopeBinding,type ContentScope} from './contentPartition.js';
import {withPhoneChatAccount,type PhoneChatAccount} from './phoneChatAccount.js';
import {captureChatDocuments,documentSelectionHash} from './chatDocumentEvidence.js';
import type {DocumentEvidence} from '../shared/contracts/documentResearch.js';
import {readConfig} from './config.js';
import {rootIdentity} from './lifecycleStoreIO.js';
import { selectDocuments, validateCurrentDocuments, type DocumentSelection } from '../shared/contracts/chatAttachments.js';
import { selectionDescriptor, validateDocumentPayload } from './chatAttachmentValidation.js';
import { imageConversationPrompt, validatedImagePrompt } from './imagePrompt.js';
import { assets } from './assets.js';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import * as conversations from './conversations.js';
import type { ChatReply, ChatRequestOrigin, ChatRequestSnapshot } from '../shared/contracts/chatRequest.js';
import { captureRequestClockSnapshot, type RequestClockSnapshot } from './requestGrounding.js';
import { captureAdmissionSystemObservation, type AdmissionSystemObservation } from './systemObservation.js';
import { createPublicPreviewGate, type PreviewSink } from '../shared/contracts/publicPreview.js';
import { createPreviewThrottle } from './previewThrottle.js';
import { isOrdinaryChatShutdownEligible } from '../shared/contracts/chatShutdown.js';
import { isFinishedCompletionReason } from '../shared/contracts/personalReply.js';
import {DOCUMENT_MAC_HANDOFF, generatedDocumentFormat, plainConversionFormat, pdfChartRevision, type GeneratedDocumentFormat} from '../shared/contracts/generatedDocument.js';
import { timingMark, timingServed, withTimingRequest } from './requestTiming.js';
import { ModelLibraryError } from './modelLibrary.js';

type Entry = { stopRequested?:boolean; waitingDuplicates?:number; shutdownId?:string; personal?:ContentScope; researchReadable?:()=>Promise<conversations.StoredConversation>; root?:Awaited<ReturnType<typeof rootIdentity>>; snapshot: ChatRequestSnapshot; fingerprint: string; controller: AbortController; done: Promise<ChatRequestSnapshot>; publishing?: boolean; settledAt?: number; words?: ChatWordInfo };
export type DocumentResearchAdmission=Readonly<{origin:ChatRequestOrigin;question:string;root:Awaited<ReturnType<typeof rootIdentity>>;documents:DocumentEvidence[];selectionSha256:string;check:()=>Promise<void>;fence:()=>void}>;
const documentAdmissions=new WeakSet<object>();
export function requireDocumentResearchAdmission(value:DocumentResearchAdmission){if(!documentAdmissions.has(value))throw conflict('Live Chat document admission required.');value.fence();}
export type CanonicalChatRequestContext = Readonly<{
  experience?: import('../shared/contracts/conversationExperience.js').ConversationExperience;
  personalMessages?:ReadonlyArray<Readonly<{role:'user'|'assistant';content:string}>>;
  codingModelScope?: Readonly<{access:ChatRequestOrigin['access'];conversationId:string;scopeKey:string | null}>;
  research?:DocumentResearchAdmission;
  codingAdmitted?: (identity:{taskId:string;submission:string})=>boolean;
  imagePrompt?: string;
  beginImagePublication?: () => void;
  checkPromptFilter?: () => void;
  documents?: DocumentSelection | null;
  documentFormat?: GeneratedDocumentFormat;
  documentSkill?: Readonly<{ name: string; text: string; verify: () => void }>;
  dataCard?: true;
  checkDocumentText?: (text: string) => void;
  imageOperation?: Readonly<{ correlationId: string }>;
  projectId?: string;
  clockSnapshot?: RequestClockSnapshot;
  systemObservation?: AdmissionSystemObservation;
  publicPreview?: PreviewSink;
  batchAdmission?: import('./mlxRuntime.js').ChatBatchAdmission;
}>;
/** B1: bounds only not-yet-admitted Stop fences (cancel before the POST arrives). Chat admission never counts
 *  requests; in-flight generation is bounded by the reply slots (`running`, parallel-gen-1).
 *  Owner requirement: keep the safety cap and the 10-minute window.
 *  Owner requirement: the Stop cap is per person. B1-N2: Personal is per account, so one account at 128 never blocks another account's early Stop. Local stays one Mac pool. */
export const CHAT_REQUEST_LIMITS=Object.freeze({local:4096,personal:128});
/** B1-N1, owner requirement: drop the oldest finished replies after 500.
 *  At most this many SETTLED entries are retained per account; above it the account's
 *  oldest settled entries are dropped first (ordinary before Build-consent proposals). Never refuses a request, never
 *  touches an in-flight entry, never counts messages. The Mac (local) counts as one account. */
export const CHAT_REQUEST_RETENTION_PER_ACCOUNT=500;
/** B1: a settled request stays readable for the phone's rejoin (GET /chat/requests, 160 s window + Check again)
 *  and as a duplicate-POST fence, then its entry is freed. Nothing settled ever counts against admission.
 *  Owner requirement: keep the safety cap and the 10-minute window. */
export const CHAT_REQUEST_RETENTION_MS=Object.freeze({settled:10*60_000,proposal:24*60*60_000,cancelFence:10*60_000});
const personalRecallContexts=new WeakMap<CanonicalChatRequestContext,string>();
/** Invoke only inside the already admitted provider; it adds bounded evidence after shared Knowledge selection.
 *  server-fix-1120: the evidence is its own leading system message; the turns (the user's turn included) are copied
 *  unchanged. Before, it was prepended INTO the user's turn with "Current question and approved context:". */
export function withPersonalRecall<T extends {role:string;content:string}>(context:CanonicalChatRequestContext,messages:readonly T[]):T[]{
 checkPersonalChatContext(context);const evidence=personalRecallContexts.get(context),copy=messages.map(m=>({...m}));
 if(evidence&&copy.length&&copy.reduce((n,m)=>n+m.content.length,0)+evidence.length+2000<=PERSONAL_REPLY_LIMITS.maxInputChars)return [{role:'system',content:evidence} as T,...copy];
 return copy;
}
const recallPublicationChecks=new WeakMap<CanonicalChatRequestContext,()=>Promise<void>>();
type PublicationOwner = <T>(commit: () => Promise<T>) => Promise<T>;
const evidencePublicationOwners = new WeakMap<CanonicalChatRequestContext, PublicationOwner>();
function publishWithEvidence<T>(context: CanonicalChatRequestContext, commit: () => Promise<T>): Promise<T> {
  const owner = evidencePublicationOwners.get(context);
  return owner ? owner(commit) : commit();
}
class EvidencePublicationRefused extends Error {}
export function requireRecallAtPublication(context: CanonicalChatRequestContext, check: () => Promise<void>, owner?: PublicationOwner) {
  if (owner) {
    const earlier = evidencePublicationOwners.get(context);
    evidencePublicationOwners.set(context, earlier ? commit => earlier(() => owner(commit)) : owner);
  }
  const existing = recallPublicationChecks.get(context);
  recallPublicationChecks.set(context, async () => {
    await existing?.();
    try { await check(); }
    catch (error) {
      if ((error as {code?:string})?.code === 'RECALL_SOURCE_CHANGED') throw error;
      throw new EvidencePublicationRefused('Source evidence changed or became unavailable. Send again.');
    }
  });
}
const personalContexts=new WeakMap<CanonicalChatRequestContext,()=>void>();
const personalPreparation=new WeakMap<CanonicalChatRequestContext,PersonalPhase>();
export function setPersonalPreparation(context:CanonicalChatRequestContext,...phase:Parameters<PersonalPhase>){personalPreparation.get(context)?.(...phase);}
function observeReplyWait(entry: Entry, check: () => void): PersonalPhase {
  return (state, reason) => {
    if (!state) { delete entry.snapshot.phase; delete entry.snapshot.waitingReason; return; }
    if (!running.has(entry) || entry.controller.signal.aborted || entry.snapshot.status !== 'running') return;
    check();
    entry.snapshot.phase = state === 'waiting' ? 'waiting' : 'starting';
    entry.snapshot.waitingReason = state === 'waiting' ? reason : undefined;
  };
}
export function checkPersonalChatContext(context:CanonicalChatRequestContext){const check=personalContexts.get(context);if(!check)throw conflict('Personal provider context unavailable.');check();return context.personalMessages!;}
const entries = new Map<string, Entry>();
// Fence a cancelled identity even if its POST has not reached admission yet.
const cancelledBeforeAdmission = new Map<string, number>();
function awaitingConsent(e:Entry){const s=e.snapshot;return s.status==='completed'&&!s.codingHandoff&&['needs-build-confirmation','needs-area-consent','needs-target','capacity'].includes(s.routeResult?.status??'');}
/** B1 leak fix: free settled entries and stale Stop fences by age. Never touches an unsettled (in-flight) entry. */
function sweepChatRequests(now=Date.now()){
 for(const [key,e]of entries)if(!running.has(e)&&e.settledAt!==undefined&&now-e.settledAt>=(awaitingConsent(e)?CHAT_REQUEST_RETENTION_MS.proposal:CHAT_REQUEST_RETENTION_MS.settled))entries.delete(key);
 for(const [key,at]of cancelledBeforeAdmission)if(now-at>=CHAT_REQUEST_RETENTION_MS.cancelFence)cancelledBeforeAdmission.delete(key);
}
/** Account of a content scope: the same (root, principal) pair account deletion purges by; the Mac is 'local'. */
function accountOfOwnerKey(ownerKey:string){try{const v=JSON.parse(ownerKey);if(Array.isArray(v)&&typeof v[0]==='string'&&typeof v[4]==='string')return JSON.stringify([v[0],v[4]]);}catch{/* opaque key */}return ownerKey;}
function accountOfEntry(e:Entry){return e.personal?accountOfOwnerKey(e.personal.ownerKey):'local';}
/** Account of a Stop-fence key: Personal keys are JSON [ownerKey, revision, session, id]; local ids are never JSON arrays. */
function accountOfFence(key:string){if(!key.startsWith('['))return 'local';try{const v=JSON.parse(key);if(Array.isArray(v)&&typeof v[0]==='string')return accountOfOwnerKey(v[0]);}catch{/* not personal */}return key;}
/** B1-N1: drop this account's oldest settled entries beyond CHAT_REQUEST_RETENTION_PER_ACCOUNT. */
function evictSettled(account:string){
 const settled:[string,Entry][]=[];for(const pair of entries){const e=pair[1];if(!running.has(e)&&e.settledAt!==undefined&&accountOfEntry(e)===account)settled.push(pair);}
 let excess=settled.length-CHAT_REQUEST_RETENTION_PER_ACCOUNT;if(excess<=0)return;
 settled.sort(([,a],[,b])=>Number(awaitingConsent(a))-Number(awaitingConsent(b))||a.settledAt!-b.settledAt!);
 for(const [key,e]of settled){if(excess<=0)break;if(entries.get(key)===e){entries.delete(key);excess--;}}
}
/** Observation only (tests and diagnostics): counts, never ids or content. With a scope: that account only. */
export function chatRequestRetention(now=Date.now(),scope?:ContentScope){sweepChatRequests(now);const account=scope?accountOfOwnerKey(scope.ownerKey):undefined;let inFlight=0,settled=0,cancelFences=0;
 for(const e of entries.values())if(account===undefined||accountOfEntry(e)===account){if(e.settledAt===undefined)inFlight++;else settled++;}
 for(const key of cancelledBeforeAdmission.keys())if(account===undefined||accountOfFence(key)===account)cancelFences++;
 return Object.freeze({inFlight,settled,cancelFences});}
/** Read-only bounded counts for the current local Studio root. No failed-reply text. */
export async function readRecentStudioReplyFailures(root: string, now=Date.now()) {
  const bound = await rootIdentity(root), cutoff = now-60*60*1000;
  const counts = {failed:0,saveFailed:0,interrupted:0};
  for (const entry of entries.values()) {
    if (entry.personal || entry.settledAt===undefined || entry.settledAt<cutoff || !isDeepStrictEqual(entry.root,bound)) continue;
    if (entry.snapshot.status==='failed') counts.failed++;
    else if (entry.snapshot.status==='save_failed') counts.saveFailed++;
    else if (entry.snapshot.status==='interrupted') counts.interrupted++;
  }
  return counts;
}
/** Called only under ordinary + Personal capture; include every historical session/epoch. */
function deletedOwnerKey(ownerKey:string,root:string,principal:string){try{const v=JSON.parse(ownerKey);return Array.isArray(v)&&v[0]===root&&v[4]===principal;}catch{return false;}}
export function assertAccountChatSettled(root:string,principal:string){for(const e of entries.values())if(e.personal&&deletedOwnerKey(e.personal.ownerKey,root,principal)&&['admitting','running'].includes(e.snapshot.status))throw conflict('Account response is still settling.');}
export function purgeAccountChatCache(root:string,principal:string){
  assertAccountChatSettled(root,principal);
  for(const [key,e]of entries)if(e.personal&&deletedOwnerKey(e.personal.ownerKey,root,principal))entries.delete(key);
  for(const key of cancelledBeforeAdmission.keys()){try{const v=JSON.parse(key);if(Array.isArray(v)&&typeof v[0]==='string'&&deletedOwnerKey(v[0],root,principal))cancelledBeforeAdmission.delete(key);}catch{/* Non-personal entry. */}}
}
export const chatRequestSessionId = randomUUID();
/** Every admitted unfinished request, including audio-free text replies waiting for runtime capacity. */
const running = new Set<Entry>();
let shutdownAdmissionClosed = false;
function runningLocal(){for(const e of running)if(!e.personal)return e;return undefined;}
function runningOfAccount(account:string){for(const e of running)if(e.personal&&accountOfEntry(e)===account)return e;return undefined;}
const ordinaryReply = (origin: ChatRequestOrigin) => origin.mode === 'chat' && (origin.capability === 'auto' || origin.capability === 'chat');
/** live-typing-1 S-4: waiting duplicate POST /chat per phone request (fixed; no setting). */
export const MAX_WAITING_DUPLICATES=1;
function busy(reason:PersonalBusyReason,activeRequestId?:string):Error{
  return Object.assign(conflict('Another response is in progress. Wait or stop it before sending again.'),{reason,...(activeRequestId?{activeRequestId}:{})});
}
/** Observation only (tests and diagnostics): running replies and the effective limit. */
export function chatRequestSlots(){let personal=0;for(const e of running)if(e.personal)personal++;return Object.freeze({running:running.size,personal,limit:personalReplyConcurrency()});}

function conflict(message: string): Error { return Object.assign(new Error(message), { status: 409 }); }
class ChatLimitReached extends Error{constructor(){super(CHAT_LIMIT_REACHED_COPY);}}
/** better-chats-1 (4), audit S-1: the request's chat word counts, computed in memory when the turn is reserved
 *  (refusals, failures, cancels) and again when the reply is published. No storage read, so a poll racing the run's own
 *  save cannot fail; undefined (fields omitted) when the request never reached its reservation. */
export function personalChatRequestWords(scope:ContentScope,id:string):ChatWordInfo|undefined{
 const entry=entries.get(personalRequestKey(scope,id));return entry?.personal?entry.words:undefined;
}

/** Explicit Studio Imagine resumes the canonical effective prompt of its latest
 * successful image. Text replies between images never become image context.
 * The caller holds Conversations' existing Asset-reference ordering boundary.
 */
async function studioImagePrompt(messages: readonly conversations.StoredMessage[]): Promise<string | null> {
  const current = messages.at(-1);
  if (current?.role !== 'user' || validatedImagePrompt(current.content) === null) return null;
  const previous = messages.slice(0, -1).reverse().find(message =>
    message.role === 'assistant' && message.capability === 'image' && message.assetId && !message.error);
  if (!previous?.assetId) return imageConversationPrompt(messages);
  let previousPrompt: string;
  try {
    const { asset } = await assets.file(previous.assetId);
    previousPrompt = asset.prompt;
  } catch {
    throw conflict('The previous image could not be verified. Restore it or start a new image chat with a complete description.');
  }
  if (validatedImagePrompt(previousPrompt) === null) return null;
  return validatedImagePrompt(`Previous image description:\n${previousPrompt}\n\nCurrent image request:\n${current.content}`);
}

export function parseChatOrigin(body: Record<string, unknown>, pathname: string): ChatRequestOrigin {
  for (const key of ['requestId', 'conversationId', 'userMessageId']) {
    if (typeof body[key] !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(body[key] as string)) throw new Error(`${key} is required.`);
  }
  const access = conversations.parseConversationAccess(body.access);
  const mode = pathname.endsWith('/reason') ? 'reasoning' : pathname.endsWith('/vision') ? 'vision' : pathname.endsWith('/image') ? 'image' : 'chat';
  if (body.imageContext !== undefined && (mode !== 'image' || body.imageContext !== 'conversation')) throw new Error('Invalid image context selection.');
  const capability = body.capability;
  if (typeof capability!=='string'||!['auto', 'chat', 'reasoning', 'coding', 'vision', 'image','research'].includes(capability)) throw new Error('Invalid conversational capability.');
  if ((pathname.endsWith('/research'))!==(capability==='research'))throw new Error('Research requires its explicit route.');
  if ((mode === 'vision' && capability !== 'vision') || (mode === 'image' && capability !== 'image')
    || (mode === 'reasoning' && capability !== 'reasoning' && capability !== 'coding')
    || (mode === 'chat' && capability !== 'auto' && capability !== 'chat' && capability !== 'coding' && capability !== 'research')) throw new Error('Request mode and capability conflict.');
  return Object.freeze({ id: body.requestId as string, conversationId: body.conversationId as string,
    userMessageId: body.userMessageId as string, access, capability: capability as ChatRequestOrigin['capability'], mode });
}

/** Awaited by the original route lease even when its HTTP client disappears. */
export function runChatRequest(origin: ChatRequestOrigin, body: Record<string, unknown>, canAccept: () => boolean,
  generate: (signal: AbortSignal, context: CanonicalChatRequestContext) => Promise<ChatReply>,
  readSystemStatus?: () => unknown, resumeProposal=false, personal?:ContentScope, local?:ContentScope): Promise<ChatRequestSnapshot> {
  if(personal){conversationPartitionAccess(personal);if(!isPersonalPrincipal(personal.principal)||origin.access!=='user'||origin.mode!=='chat'||origin.capability!=='chat')throw conflict('Personal request unavailable.');}
  const requestKey=personal?personalRequestKey(personal,origin.id):origin.id;
  // fix-b69188 (6): server log only; BA N-1: phone tracks keyed by requestKey (personalRequestKey), never logged.
  const timingKey=personal?requestKey:undefined;
  timingMark(origin.id,'received',timingKey);
  const fingerprint = createHash('sha256').update(JSON.stringify(body, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value)).digest('hex');
  sweepChatRequests();
  const existing = entries.get(requestKey);
  if (existing) {
    if (!isDeepStrictEqual(existing.snapshot.origin, origin) || existing.fingerprint !== fingerprint) throw conflict('Request identity was reused with different input or destination.');
    if(!resumeProposal){
      // live-typing-1 S-4 (BA delta audit 815f9f2): each waiting duplicate POST holds a reply-pool handler until the run
      // settles, so a phone may keep at most MAX_WAITING_DUPLICATES of them per request; an extra duplicate is refused at
      // once with the existing same-account busy answer naming this request (the app rejoins it with GET /chat/requests).
      if(personal&&existing.settledAt===undefined){
        if((existing.waitingDuplicates??0)>=MAX_WAITING_DUPLICATES)throw busy('same-account',origin.id);
        existing.waitingDuplicates=(existing.waitingDuplicates??0)+1;
        return existing.done.finally(()=>{existing.waitingDuplicates=(existing.waitingDuplicates??1)-1;}).then(()=>readPersonalChatRequest(personal,origin.id));
      }
      return existing.done.then(()=>personal?readPersonalChatRequest(personal,origin.id):projectedSnapshot(existing));
    }
    if(existing.snapshot.status!=='completed'||existing.snapshot.assistant||!['needs-build-confirmation','needs-area-consent','needs-target'].includes(existing.snapshot.routeResult?.status??''))throw conflict('Proposal continuation is no longer available.');

  }else if(resumeProposal)throw conflict('Proposal continuation is no longer available.');
  if (shutdownAdmissionClosed) throw conflict('Confirmed shutdown is settling Chat. New generation was not admitted.');
  if (replyQueueEnabled() && ordinaryReply(origin)) {
    // Keep canonical publication ordered inside its own conversation. Different
    // conversations can wait for runtime capacity or enter the shared model batch.
    const account = personal ? accountOfOwnerKey(personal.ownerKey) : 'local';
    for (const entry of running) {
      const current = entry.snapshot.origin;
      if (accountOfEntry(entry) === account && current.access === origin.access && current.conversationId === origin.conversationId) {
        throw personal ? busy('same-account', current.id) : busy('capacity-full');
      }
    }
  } else if (personal) {
    const own=runningOfAccount(accountOfOwnerKey(personal.ownerKey));
    if (own) throw busy('same-account',own.snapshot.origin.id);
    let phones=0;for(const e of running)if(e.personal)phones++;
    if (runningLocal() || phones >= personalReplyConcurrency()) throw busy('capacity-full');
  } else if (running.size) throw busy('capacity-full');
  if (!canAccept()) throw conflict('Supervisor is not accepting generation.');
  // B1: no request count gates admission. A duplicate stays fenced while its settled entry is retained; after
  // that, the canonical turn itself refuses a replay of a published reply (reserveReply / protectGenerationTurn).
  const entry: Entry = { personal, shutdownId:personal?randomUUID():undefined, snapshot: { origin, status: 'admitting' }, fingerprint, controller: new AbortController(), done: Promise.resolve({ origin, status: 'admitting' }) };
  entries.set(requestKey, entry); running.add(entry);
  if (cancelledBeforeAdmission.delete(requestKey)) entry.controller.abort(new Error('Generation cancelled before admission.'));
  entry.done = (async () => {
    const previewGate = createPublicPreviewGate();
    // smooth-stream-1: the entry preview refreshes at most every PREVIEW_INTERVAL_MS (50 ms, was 250 ms), leading edge
    // at once, latest text on the trailing edge (previewThrottle.ts). The text kept on an early end is still the
    // gate's latest (keepTyped), so a pending window never loses text.
    const previewThrottle = createPreviewThrottle(() => {
      if (!running.has(entry) || entry.controller.signal.aborted || entry.publishing || entry.snapshot.status !== 'running' || !canAccept()) return false;
      // server-fix-1120 (BGE N-1 residual): a withdrawn web (Mac) preview carries no text on the wire. The phone's view
      // already drops a disabled preview (personalChatRequestView), so its entries are left exactly as they were.
      const shown = previewGate.get();
      entry.snapshot.preview = !personal && shown.disabled ? Object.freeze({ sequence: shown.sequence, text: '', disabled: true }) : shown;
      return true;
    });
    const publicPreview: PreviewSink = value => {
      if (!running.has(entry) || entry.controller.signal.aborted || entry.publishing || entry.snapshot.status !== 'running' || !canAccept()) return;
      if (!previewGate.accept(value)) return;
      if (previewGate.get().text) timingMark(origin.id,'first_token',timingKey);
      previewThrottle.push();
    };
    // live-typing-1: set only while a phone reply that ended early publishes the text it had typed (see keepTyped).
    let keepingTyped=false;
    let ownership: ReturnType<typeof conversations.protectGenerationTurn> | Awaited<ReturnType<ReturnType<typeof conversations.createConversationOwner>['reserveTextReply']>> | undefined;
    let canonicalContext: CanonicalChatRequestContext | undefined;
    let personalTurn: ReadonlyArray<{content:string}> | undefined;
    let personalDocumentHandoff = false;
    const filter = (prompt:string,kind:'chat'|'image') => {
      let allowedWithFilter=false;
      return () => {
        const enabled=personal?contentPromptFilterEnabled(personal):local?contentPromptFilterEnabled(local):true;
        if(enabled&&!allowedWithFilter){checkPromptFilter(prompt,kind);allowedWithFilter=true;}
      };
    };
    try {
      entry.controller.signal.throwIfAborted();
      // Validate and reserve inside the same serialization boundary as every
      // deletion/save. The canonical user turn was saved before submission.
      if(personal){
        // live-typing-1: the user's own Stop does not fence the publication of the text typed before it (keepTyped).
        const fence=()=>{conversationPartitionAccess(personal);if(!(keepingTyped&&entry.stopRequested))entry.controller.signal.throwIfAborted();if(!canAccept())throw conflict('Personal generation unavailable.');};
        const reservation=await conversations.createConversationOwner(personal).reserveTextReply(origin.conversationId,origin.userMessageId,fence);ownership=reservation;
        fence();
        const owner=conversations.createConversationOwner(personal);
        const question=reservation.messages.at(-1)?.content??'';
        // better-chats-1 (4), t705u: a chat at its word limit gets no new reply (a resend of a settled request was
        // answered above from its stored entry; a published reply is refused by the reservation itself).
        personalTurn=reservation.messages;entry.words=chatWordInfo(personalTurn);
        if(entry.words.limitState==='reached')throw new ChatLimitReached();
        const checkPrompt=filter(question,'chat');checkPrompt();
        personalDocumentHandoff = generatedDocumentFormat(question) !== undefined;
        if (personalDocumentHandoff) {
          canonicalContext = Object.freeze({ checkPromptFilter: checkPrompt });
        } else {
        const rows=()=>owner.loadWorkspace('user').then(v=>v.workspace.conversations.filter(c=>!c.state||c.state==='active'));
        // The veto may be after the search prefix. Keep the full user turn for the model.
        const found=recall.declinesHistory(question)?{results:[]}:await recall.search('user',await rows(),question.slice(0,1000),{canonicalOnly:true,limit:4,excludeConversationId:origin.conversationId});
        // Only matching passages need a fresh canonical read before they enter the prompt.
        const fresh = found.results.length > 0 ? await rows() : [];
        const passages=recall.fetchPassages([],found.results.map(r=>({conversationId:r.conversationId,messageIds:r.sourceMessageIds,matchedMessageId:r.matchedMessageId,access:'user'})),[{access:'user',conversations:fresh}]);
        timingMark(origin.id,'recall_done',timingKey); // fix-b69188 (6): phone Recall reads + search settled (server log only)
        // server-fix-1120: ordinary phone chat gets Recall as optional background (no "answer only from these" rule); a real
        // recall question keeps the strict passages mode. withPersonalRecall sends it as its own system block, never in the user's turn.
        const messages=reservation.messages.map(m=>({...m})),framed=recall.recallContextFor(passages.passages,question,origin.conversationId),context=framed.context;
        // Code Reviewer N3 (434b331): the publication check compares only the passages actually sent (as the Mac does), so a
        // change to a passage the background filter left out no longer raises RECALL_SOURCE_CHANGED.
        const usedKey=(p:{access?:string;conversationId:string;matchedMessageId?:string})=>JSON.stringify([p.access??'',p.conversationId,p.matchedMessageId??'']);
        const used=structuredClone(framed.passages),usedKeys=new Set(used.map(usedKey));
        // Audit N-4: size Recall against the 16k-token window that is actually sent, not the whole stored chat (R23: Recall
        // stays on). phonePromptWindow drops it later only if the newest turn plus excerpts cannot fit the window.
        const room=PERSONAL_REPLY_LIMITS.maxInputChars-phoneWindowChars(messages)-2000;

        // live-typing-1: phone replies get the same throttled entry preview; the provider connects it only for a reply
        // published exactly as generated (no Knowledge redaction), so GET /chat/requests can show it while it runs.
        fence();canonicalContext=Object.freeze({personalMessages:Object.freeze(messages.map(m=>Object.freeze(m))),checkPromptFilter:checkPrompt,publicPreview});personalContexts.set(canonicalContext,reservation.check);
        personalPreparation.set(canonicalContext,observeReplyWait(entry,reservation.check));
        if(context&&context.length<=room)personalRecallContexts.set(canonicalContext,context);
        if(context&&context.length<=room)requireRecallAtPublication(canonicalContext,async()=>{
          fence();const current=recall.fetchPassages([],found.results.map(r=>({conversationId:r.conversationId,messageIds:r.sourceMessageIds,matchedMessageId:r.matchedMessageId,access:'user'})),[{access:'user',conversations:await rows()}]);fence();
          if(!isDeepStrictEqual(used,current.passages.filter(p=>usedKeys.has(usedKey(p)))))throw Object.assign(conflict('Personal historical evidence changed.'),{code:'RECALL_SOURCE_CHANGED'});
        });
        }
      }else await conversations.mutateWorkspace(origin.access, async current => {
        const target = current.conversations.find(c => c.id === origin.conversationId);
        const user = target?.messages.find(m => m.id === origin.userMessageId && m.role === 'user');
        const messages = target?.messages.filter(m => m.role !== 'system').map(({ id, role, content }) => ({ id, role, content }));
        const supplied = Array.isArray(body.messages) ? body.messages.map(m => {
          const row = m as Record<string, unknown>; return { id: row.id, role: row.role, content: row.content };
        }) : undefined;
        if (!target || !user || target.messages.at(-1)?.id !== user.id || !isDeepStrictEqual(messages, supplied)) throw conflict('Canonical question/history is missing or changed. Generation was not admitted.');
        if ((target.projectId ?? undefined) !== (body.projectId ?? undefined)) throw conflict('Canonical project changed.');
        if (origin.mode === 'image' && body.prompt !== user.content) throw conflict('Image prompt differs from its canonical question.');
        if (origin.mode === 'vision' && !isDeepStrictEqual(body.images, user.attachments?.filter(a => a.kind === 'image' && a.dataUrl))) throw conflict('Vision attachments differ from the canonical question.');
        const documents = origin.capability==='research'?{messageId:user.id,current:true,attachments:user.attachments??[]}:['chat', 'reasoning'].includes(origin.mode) ? selectDocuments(target.messages) : null;
        if(target.experience==='zer0'&&documents?.attachments.some(a=>a.id.startsWith('lib1:')))throw conflict('Coding Chat cannot read selected Knowledge. Use an explicitly approved project source.');
        if(origin.capability==='research'&&target.experience==='zer0')throw conflict('Research is available only in zeroOS Chat.');
        if (documents?.current) {
          validateCurrentDocuments(user.attachments ?? []);
          if (user.attachments?.some(a => a.kind === 'image')) throw conflict('Send images and documents separately.');
          for (const attachment of documents.attachments) validateDocumentPayload(attachment);
        }
        if (documents && !isDeepStrictEqual(body.attachmentSelection, selectionDescriptor(documents))) throw conflict('Canonical attachment selection is missing or changed.');
        if (!documents && body.attachmentSelection !== undefined && !isDeepStrictEqual(body.attachmentSelection, [])) throw conflict('Unexpected attachment selection.');
        if (origin.mode === 'vision' && user.attachments?.some(a => a.kind === 'file')) throw conflict('Send images and documents separately.');
        if (origin.mode === 'image' && body.imageContext !== 'conversation' && user.attachments?.some(a => a.kind === 'file')) throw conflict('Send documents in Chat, not Create image.');
        const imagePrompt = origin.mode === 'image' && body.imageContext === 'conversation'
          ? await studioImagePrompt(target.messages) : undefined;
        if (imagePrompt === null) throw conflict('Imagine context exceeds the Image prompt limit or contains invalid text. Start a new conversation with a complete image description.');
        // A plain conversion ("Convert this document to PDF") of the Word file this chat produced on the
        // directly preceding turn: the same predicate and source turn the chart reader uses. A file attached to
        // this request is a new target, so the request never falls back to the earlier file.
        const precedingReply = target.messages.at(-2);
        const convertsPrecedingWord = !user.attachments?.length && precedingReply?.role === 'assistant' &&
          precedingReply.generatedDocument?.format === 'docx' && plainConversionFormat(user.content) === 'pdf';
        const editsPdf = !user.attachments?.length && precedingReply?.role==='assistant' &&
          precedingReply.generatedDocument?.format==='pdf' && !!pdfChartRevision(user.content);
        const documentFormat = ordinaryReply(origin) ? generatedDocumentFormat(user.content) ?? (convertsPrecedingWord || editsPdf ? 'pdf' : undefined) : undefined;
        const dataCard=target.experience!=='zer0'&&!documentFormat&&ordinaryReply(origin)&&chatDataCardRequested(user.content);
        let documentTextCheck: (()=>void)|undefined;
        const checkPrompt=origin.mode==='image'?filter(imagePrompt??user.content,'image')
          :documentFormat||dataCard||(target.experience!=='zer0'&&origin.capability!=='research'&&origin.capability!=='coding'&&['chat','reasoning'].includes(origin.mode))
            ?filter(user.content,'chat'):undefined;
        checkPrompt?.();
        const documentSkill = documentFormat && local?.principal === 'studio' && /^Use skill:/m.test(user.content)
          ? await (await import('./importedSkills.js')).selectImportedSkill(user.content, () => {
            entry.controller.signal.throwIfAborted();
            if (!canAccept()) throw conflict('Document generation is no longer available.');
            conversationPartitionAccess(local);
          }) : undefined;
        if (documentSkill) filter(documentSkill.text, 'chat')();
        const clockSnapshot = origin.mode === 'chat' || origin.mode === 'reasoning' ? captureRequestClockSnapshot() : undefined;
        const systemObservation = clockSnapshot === undefined
          ? undefined
          : captureAdmissionSystemObservation(clockSnapshot.observedAtUtc, readSystemStatus);
        const frozenDocuments = documents ? Object.freeze({ ...documents,
          attachments: Object.freeze(documents.attachments.map(a => Object.freeze({ ...a }))) as unknown as DocumentSelection['attachments'] }) : null;
        entry.root=await rootIdentity((await readConfig()).dataRoot);
        const codingModelScope = target.experience === 'zer0' ? Object.freeze({
          access: origin.access, conversationId: target.id,
          scopeKey: (await import('./roleModels.js')).studioModelScope(entry.root),
        }) : undefined;
        canonicalContext = Object.freeze({ experience:target.experience==='zer0'?'zer0':'zeroos', documents: frozenDocuments,
          ...(codingModelScope ? {codingModelScope} : {}),
          ...(documentFormat?{documentFormat}:{}),
          ...(documentSkill?{documentSkill:Object.freeze(documentSkill)}:{}),
          ...(dataCard?{dataCard:true as const}:{}),
          ...(documentFormat||dataCard?{checkDocumentText:(text:string)=>{documentTextCheck=filter(text,'chat');documentTextCheck();}}:{}),
          codingAdmitted:(identity:{taskId:string;submission:string})=>{entry.publishing=true;entry.snapshot.codingHandoff=identity;ownership?.release();return !entry.controller.signal.aborted;},
          ...(imagePrompt === undefined ? {} : { imagePrompt }),
          ...(checkPrompt?{checkPromptFilter:checkPrompt}:{}),
          ...(['chat', 'reasoning'].includes(origin.mode) ? { publicPreview } : {}),
          ...(ordinaryReply(origin) && target.experience !== 'zer0' ? { batchAdmission: {
            check: () => { if(local) conversationPartitionAccess(local); fence(); checkPrompt?.(); },
            phase: observeReplyWait(entry, () => { if(local) conversationPartitionAccess(local); fence(); }),
          }} : {}),
          ...(origin.mode === "image" ? {
            imageOperation: Object.freeze({ correlationId: createHash("sha256").update(chatRequestSessionId + ":" + origin.id).digest("hex") }),
            // The Library index is visible before the assistant reply. Stop must agree with both.
            beginImagePublication: () => {
              entry.controller.signal.throwIfAborted();
              if (!canAccept()) throw conflict('Image publication is no longer available.');
              ownership?.check();
              entry.publishing = true;
            },
          } : {}),
          ...(target.projectId === undefined ? {} : { projectId: target.projectId }),
          ...(clockSnapshot === undefined ? {} : { clockSnapshot }),
          ...(systemObservation === undefined ? {} : { systemObservation }),
        });
        const root=entry.root,originalUser=structuredClone(user),experience=target.experience;
        const fence=()=>{if(!running.has(entry)||entry.controller.signal.aborted||!canAccept())throw conflict('Research cancelled or no longer current.');ownership?.check();};
        const documentFence = documentFormat || dataCard ? () => {
          fence();
          if (local) conversationPartitionAccess(local);
          checkPrompt?.();
          documentSkill?.verify();
          if (documentSkill) filter(documentSkill.text, 'chat')();
          documentTextCheck?.();
        } : undefined;
        ownership = conversations.protectGenerationTurn(origin, user, target.messages.length - 1, target.projectId,
          documentFence ?? (origin.capability==='research'?fence:undefined));
        if(origin.capability==='research'){
          if(user.content.length>8000||!user.content.trim())throw conflict('Research question must contain 1–8000 characters.');
          const documentsCaptured=await captureChatDocuments(documents!,entry.controller.signal);
          entry.researchReadable=async()=>{const observed=await rootIdentity((await readConfig()).dataRoot);if(!isDeepStrictEqual(root,observed))throw conflict('Research root changed.');const loaded=await conversations.servingConversations(origin.access,'active');const c=loaded.conversations.find(c=>c.id===origin.conversationId);if(!c||c.experience!==experience||c.projectId!==target.projectId||!isDeepStrictEqual(c.messages.find(m=>m.id===originalUser.id),originalUser))throw conflict('Research question, access or source selection changed.');return c;};
          const check=async()=>{fence();const c=await entry.researchReadable!();if(c.messages.at(-1)?.id!==originalUser.id)throw conflict('Research turn superseded.');fence();};
          const research=Object.freeze({origin,question:user.content,root:Object.freeze(root),documents:structuredClone(documentsCaptured),selectionSha256:documentSelectionHash(documentsCaptured),check,fence});
          documentAdmissions.add(research);canonicalContext=Object.freeze({...canonicalContext,research});
        }
        return undefined;
      }, undefined, undefined, typeof body.projectId === 'string' ? body.projectId : undefined, origin.conversationId);
      if (!canAccept()) throw Object.assign(new Error('Generation interrupted before inference admission.'), { cancelled: true });
      entry.controller.signal.throwIfAborted();
      canonicalContext?.checkPromptFilter?.();
      entry.snapshot.status = 'running';
      timingMark(origin.id,'admitted',timingKey);
      /** live-typing-1 (the Owner, 16 Nov 2026 18:12 / 18:15 CET): a phone reply that ends early (Stop, time-out, stall) keeps
       *  the visible text it had typed: the last preview text this entry accepted (already through the worker's final
       *  visible-text rule; never thinking). Same publication as a normal reply: the reservation's fence (session,
       *  account, store, admission) and the Recall check. Nothing typed, a withdrawn preview (disabled gate), Knowledge
       *  replies (no preview) or any refusal: nothing is saved, exactly as before. */
      const keepTyped=async(endedEarly:EndedEarly)=>{
        // R-2/SF-2 (BA audit affc282): re-apply the Mac side's think rule; save nothing unless it leaves the text as is.
        const typed=previewGate.get(),shown=typed.disabled?'':typed.text.trim(),text=personalVisibleText(shown)===shown?shown:'';
        if(!personal||!ownership||!canonicalContext||!text||text.length>PERSONAL_REPLY_LIMITS.maxOutputChars||text.includes('\0')||Buffer.from(text,'utf8').toString('utf8')!==text)return undefined;
        try{
          personal.check();if(!canAccept())return undefined;
          keepingTyped=true;entry.publishing=true;
          // R-1: the marker rides in the reply id (rollback-safe); conversations.ts never writes the endedEarly field.
          const assistant={id:endedEarlyReplyId(`reply_${createHash('sha256').update(requestKey).digest('hex')}`,endedEarly),role:'assistant' as const,content:text,createdAt:Date.now(),endedEarly};
          await ownership.publish(assistant,recallPublicationChecks.get(canonicalContext));
          if(personalTurn)entry.words=chatWordInfo([...personalTurn,assistant]);
          return assistant;
        }catch{return undefined;}
        finally{keepingTyped=false;}
      };
      /** server-fix-1120 (b) (Coordinator GO, 20 Nov 18:24 CET): the web page's Mac Chat reply that ends early keeps the
       *  visible text it had typed, as the phone does (keepTyped): a user Stop ('stopped'), the worker time-out
       *  ('timed-out') or a worker crash ('restarted'). The same text rule (the last accepted preview, never a withdrawn
       *  one, re-checked with personalVisibleText), the same reply-id marker (R-1: endedEarlyReplyId, derived on read,
       *  never written) and the same publication (reservation + Recall check). Only zeroOS Chat (mode chat, Auto/Chat)
       *  has a preview to keep. Nothing typed or any refusal: the old outcome, exactly as before. Phone entries never
       *  reach this (`personal` returns at once). */
      const keepTypedLocal=async(endedEarly:EndedEarly)=>{
        const typed=previewGate.get(),shown=typed.disabled?'':typed.text.trim(),text=personalVisibleText(shown)===shown?shown:'';
        if(personal||origin.mode!=='chat'||(origin.capability!=='auto'&&origin.capability!=='chat')||!ownership||!canonicalContext
          ||canonicalContext.experience!=='zeroos'||canonicalContext.research||!text||text.includes('\0')||Buffer.from(text,'utf8').toString('utf8')!==text||!canAccept())return undefined;
        try{
          entry.publishing=true;
          const assistant={id:endedEarlyReplyId(`reply_${createHash('sha256').update(origin.id).digest('hex')}`,endedEarly),role:'assistant' as const,content:text,createdAt:Date.now(),capability:origin.capability};
          const saved=await ownership.publish(assistant,recallPublicationChecks.get(canonicalContext));
          const canonical=saved?.conversations.find(c=>c.id===origin.conversationId)?.messages.find(m=>m.id===assistant.id);
          return canonical?{...canonical,role:'assistant' as const,endedEarly}:undefined;
        }catch{return undefined;}
      };
      let result: ChatReply;
      let localSetupRefusal: ModelLibraryError | undefined;
      let localFailure:ReturnType<typeof personalFailureCode>;
      let personalSelectionCode: PersonalModelSelectionCode | undefined;
      let personalPreparationFailed=false,personalTooLong=false,personalFailure:ReturnType<typeof personalFailureCode>;
      try {
        personal?.check();
        result = personalDocumentHandoff ? { ok: true, text: DOCUMENT_MAC_HANDOFF } :
          await withTimingRequest(origin.id,()=>generate(entry.controller.signal, canonicalContext!),timingKey);
        personal?.check();
      }
      catch (error) {
        if(error instanceof PromptFilterBlocked)throw error;
        personalPreparationFailed=!!personal&&error instanceof PersonalRuntimeUnavailableError;
        personalTooLong=!!personal&&error instanceof PhoneHistoryTooLarge;
        personalFailure=personal?personalFailureCode(error):undefined;
        localFailure=personal?undefined:personalFailureCode(error);
        if (error instanceof ModelLibraryError) {
          if (!personal) localSetupRefusal = error;
          else if (!error.code && error.role === 'chat' && error.selectionIssue) {
            personalSelectionCode = error.selectionIssue === 'missing' ? 'PERSONAL_MODEL_MISSING' : 'PERSONAL_MODEL_UNAVAILABLE';
          }
        }
        result = { ok: false, cancelled: (error as { cancelled?: boolean }).cancelled,
          error: error instanceof Error ? error.message : 'Generation failed.' };
      }
      if (personal && abandoned(entry.controller.signal)) entry.snapshot = { origin, status: 'interrupted', message: 'Personal request unavailable.' };
      else if (entry.controller.signal.aborted || result.cancelled || result.code === 'ZEROOS-AI-CANCELLED') {
        const kept=(personal&&entry.stopRequested?await keepTyped('stopped'):undefined)??(!personal&&entry.stopRequested?await keepTypedLocal('stopped'):undefined);
        entry.snapshot = { origin, status: 'cancelled', ...(entry.snapshot.codingHandoff?{codingHandoff:entry.snapshot.codingHandoff}:{}), ...(kept?{assistant:kept}:{}), message: 'Generation cancelled.', result: { ok: false, cancelled: true, ...(personal?{completionReason:'cancelled' as const}:{}), ...(kept?{endedEarly:kept.endedEarly}:{}) } };
      } else if(personal){
        personal.check();if(!canAccept())throw conflict('Personal generation unavailable.');
        // Only validated successful provider completion may enter canonical publication.
        if (personalSelectionCode) {
          entry.snapshot = {origin, status: 'failed', message: PERSONAL_MODEL_SELECTION_COPY[personalSelectionCode],
            result: {ok: false, completionReason: 'failed', code: personalSelectionCode}};
        } else if(!result.ok||(result.completionReason!==undefined&&result.completionReason!=='eos'&&result.completionReason!=='length')){
          // parallel-gen-1: stall, ceiling and worker restart are named failures (the app offers Send again).
          // live-typing-1: a time-out, stall or worker restart keeps the typed text (same status, message and code, plus `assistant`).
          const endedEarly=personalFailure?ENDED_EARLY_BY_FAILURE[personalFailure]:undefined,kept=endedEarly?await keepTyped(endedEarly):undefined;
          entry.snapshot={origin,status:'failed',...(kept?{assistant:kept}:{}),message:personalPreparationFailed?PERSONAL_MODEL_NOT_READY:personalTooLong?PERSONAL_MESSAGE_TOO_LONG:personalFailure?PERSONAL_FAILURE_COPY[personalFailure]:'Personal reply failed.',result:{ok:false,completionReason:'failed',code:personalPreparationFailed?'PERSONAL_NOT_READY':personalTooLong?'PERSONAL_MESSAGE_TOO_LONG':personalFailure??'PERSONAL_GENERATION_FAILED',...(kept?{endedEarly:kept.endedEarly}:{})}};
        }
        else{
          if(typeof result.text!=='string'||!result.text.trim()||result.text.length>PERSONAL_REPLY_LIMITS.maxOutputChars)throw conflict('Personal reply unavailable.');
          entry.publishing=true;const assistant={id:`reply_${createHash('sha256').update(requestKey).digest('hex')}`,role:'assistant' as const,content:result.text,createdAt:Date.now(),...(isFinishedCompletionReason(result.completionReason)?{completionReason:result.completionReason}:{})};
          const publicationCheck = recallPublicationChecks.get(canonicalContext!);
          const scope = personal;
          const checkAccount = publicationCheck && (() => {
            scope.check();
            return withPhoneChatAccount(phoneChatAccountFor(scope), publicationCheck);
          });
          await publishWithEvidence(canonicalContext!, () => ownership!.publish(assistant,checkAccount));
          if(personalTurn)entry.words=chatWordInfo([...personalTurn,assistant]);
          personal.check();entry.snapshot={origin,status:'completed',assistant,result:{ok:true,...(result.completionReason?{completionReason:result.completionReason}:{}),...(result.sharedKnowledge===true?{sharedKnowledge:true as const}:{})}};
        }
      } else if(result.routeResult){
        entry.snapshot={origin,status:'completed',routeResult:result.routeResult,...(entry.snapshot.codingHandoff?{codingHandoff:entry.snapshot.codingHandoff}:{})};
      } else if (!canAccept()) {
        entry.snapshot = { origin, status: 'interrupted', message: 'Generation was interrupted by a lifecycle transition; it was not replayed.' };
      } else if (localSetupRefusal) {
        // A setup refusal belongs to this request's status, not to the saved conversation.
        entry.snapshot = { origin, status: 'failed', message: localSetupRefusal.userMessage(origin.access === 'admin'), result: { ok: false } };
      } else {
        // Publication is the completion boundary. A later cancel cannot turn a
        // committed reply into a cancelled request or target following work.
        const localEnded=!result.ok&&localFailure?ENDED_EARLY_BY_FAILURE[localFailure]:undefined,keptLocal=localEnded?await keepTypedLocal(localEnded):undefined;
        if(keptLocal){entry.snapshot={origin,status:'failed',assistant:keptLocal,result:{ok:false,endedEarly:keptLocal.endedEarly}};}
        else{
        if(canonicalContext?.research)await canonicalContext.research.check();
        const generated = result.ok ? result.generatedDocument : undefined;
        const documentPublication = generated ? async () => {
          entry.controller.signal.throwIfAborted();
          if (!canAccept() || generated.format !== canonicalContext?.documentFormat ||
              !isDeepStrictEqual(entry.root, await rootIdentity((await readConfig()).dataRoot))) throw conflict('Document publication is no longer available.');
          if (local) conversationPartitionAccess(local);
          canonicalContext.checkPromptFilter?.();
          await recallPublicationChecks.get(canonicalContext)?.();
        } : undefined;
        entry.publishing = true;
        const error = typeof result.error === 'string' ? result.error : result.error?.message ?? 'Assistant failed.';
        const assistant: NonNullable<ChatRequestSnapshot['assistant']> = {
          id: `reply_${createHash('sha256').update(origin.id).digest('hex')}`, role: 'assistant', content: result.ok ? result.text || 'No response.' : error,
          createdAt: Date.now(), capability: origin.capability,
          ...(result.ok ? { ...(isFinishedCompletionReason(result.completionReason)?{completionReason:result.completionReason}:{}), model: result.model, runtime: result.runtime, thinkingHidden: result.thinkingHidden,
            imageUrl: result.imageUrl, assetId: result.asset?.id, sources: result.sources, research:result.research, recallSources: result.recall?.results,
            ...(generated ? { generatedDocument: generated } : {}) } : { error }),
        };
        try {
          const saved = await publishWithEvidence(canonicalContext!, () => ownership!.publish(assistant,documentPublication ?? recallPublicationChecks.get(canonicalContext!)));
          const canonical = saved.conversations.find(c => c.id === origin.conversationId)!.messages.find(m => m.id === assistant.id)!;
          entry.snapshot = { origin, status: result.ok ? 'completed' : 'failed', assistant: { ...canonical, role: 'assistant' },
            result: { ok: result.ok, ...(result.ok && isFinishedCompletionReason(result.completionReason) ? { completionReason: result.completionReason } : {}), ...(result.context ? { context: result.context } : {}) } };
        } catch (saveError) {
          if(saveError instanceof EvidencePublicationRefused || (saveError as {code?:string}).code==='RECALL_SOURCE_CHANGED')throw saveError;
          if (evidencePublicationOwners.has(canonicalContext!)) {
            // This snapshot can be polled or replayed long after its sources lose access.
            entry.snapshot = {origin, status: 'save_failed', message: 'This answer could not be saved. Send again.'};
          } else {
            const recovery = { ...assistant }; delete recovery.completionReason;
            if (generated) { delete recovery.generatedDocument; recovery.content = 'The document could not be saved.'; }
            entry.snapshot = { origin, status: 'save_failed', assistant: recovery, message: `Reply was not saved: ${saveError instanceof Error ? saveError.message : 'persistence failed'}` };
          }
        }
        }
      }
    } catch (error) {
      if(error instanceof ChatLimitReached)entry.snapshot={origin,status:'failed',message:CHAT_LIMIT_REACHED_COPY,result:{ok:false,code:CHAT_LIMIT_REACHED,completionReason:'failed'}};
      else if(error instanceof PromptFilterBlocked)entry.snapshot={origin,status:'failed',message:PROMPT_FILTER_COPY,
        result:{ok:false,code:PROMPT_FILTER_BLOCKED,...(personal?{completionReason:'failed' as const}:{})}};
      else if(personal&&error instanceof conversations.PersonalChatOperationRefused&&error.code==='PERSONAL_HISTORY_FULL')
       entry.snapshot={origin,status:'failed',message:error.message,result:{ok:false,completionReason:'failed'}};
      else entry.snapshot = { origin, status: entry.controller.signal.aborted && !abandoned(entry.controller.signal) ? 'cancelled' : 'interrupted',
        message: personal?'Personal request unavailable.':error instanceof Error ? error.message : 'Request was not admitted.' };
    } finally {
      previewGate.seal(); previewThrottle.cancel();
      delete entry.snapshot.preview;
      delete entry.snapshot.phase;
      delete entry.snapshot.waitingReason;
      if(canonicalContext)personalPreparation.delete(canonicalContext);
      if(canonicalContext?.research)documentAdmissions.delete(canonicalContext.research);
      ownership?.release(); running.delete(entry);
      timingMark(origin.id,'settled',timingKey);
      entry.settledAt = Date.now();
      evictSettled(accountOfEntry(entry));
    }
    return structuredClone(entry.snapshot);
  })();
  return entry.done.then(()=>personal?readPersonalChatRequest(personal,origin.id):projectedSnapshot(entry));
}
export function chatRequestSnapshots(requestId?: string): ChatRequestSnapshot[] {
  return [...entries.values()].filter(e => !e.personal&&(running.has(e) || e.snapshot.origin.id === requestId)).map(e => {const snapshot=structuredClone(e.snapshot);if(snapshot.origin.capability==='research')delete snapshot.assistant;return snapshot;});
}
export function localChatRequestIsRunning(id:string) {
  const entry=entries.get(id);
  return entry!==undefined&&!entry.personal&&running.has(entry);
}
/** Document-bearing cached replies retain the same root/source/access read boundary as Conversations. */
async function projectedSnapshot(entry:Entry):Promise<ChatRequestSnapshot>{
 const snapshot=structuredClone(entry.snapshot);
 if(snapshot.origin.capability==='research'&&snapshot.assistant){try{if(!entry.researchReadable)throw Error('Research origin unavailable.');const c=await entry.researchReadable();if(snapshot.status!=='save_failed'&&!isDeepStrictEqual(c.messages.find(m=>m.id===snapshot.assistant!.id),snapshot.assistant))throw Error('Retained Research reply unavailable.');}catch{delete snapshot.assistant;snapshot.message='Research source is unavailable in the current conversation scope. The request was not replayed.';}}
 return snapshot;
}
export async function readChatRequestSnapshots(requestId?:string):Promise<ChatRequestSnapshot[]>{
 return Promise.all([...entries.values()].filter(e=>!e.personal&&(running.has(e)||e.snapshot.origin.id===requestId)).map(projectedSnapshot));
}
/** Existing live Chat owner is the sole cancellation authority for consent effects.
 * The returned guard is synchronous so queued owner writes can check it without
 * taking another owner's lock. A saved proposal can never recreate this entry. */
export function proposalConsentGuard(origin:Pick<ChatRequestOrigin,'id'|'access'|'conversationId'|'userMessageId'>,root:Awaited<ReturnType<typeof rootIdentity>>){
 const entry=entries.get(origin.id);
 const check=()=>{const s=entry?.snapshot;
  if(!entry||entries.get(origin.id)!==entry||!isDeepStrictEqual(entry.root,root)||!s||s.origin.id!==origin.id||s.origin.access!==origin.access||s.origin.conversationId!==origin.conversationId||s.origin.userMessageId!==origin.userMessageId||entry.controller.signal.aborted||s.cancellationRequested||s.status!=='completed'||s.codingHandoff||s.routeResult?.proposal.route!=='build'||!['needs-area-consent','needs-target','capacity'].includes(s.routeResult.status??''))throw conflict('Build consent is cancelled, stale or unavailable. Send a new turn.');
 };check();return check;
}
/** The web page's Stop (routes/models.ts). server-fix-1120 (b): marks the entry as a user Stop, so a Mac Chat reply keeps
 *  the text it had typed; a lifecycle stop (stopChatRequests) cancels without that mark, as on the phone. */
export function cancelOwnedChatRequest(requestId: unknown) { return cancelLocalChatRequest(requestId, true); }
function cancelLocalChatRequest(requestId: unknown, userStop: boolean) {
  if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(requestId)) throw new Error('Cancellation requires the request ID.');
  sweepChatRequests();
  if (!entries.has(requestId)) {
    if ([...cancelledBeforeAdmission.keys()].filter(key=>!key.startsWith('[')).length >= CHAT_REQUEST_LIMITS.local) throw new Error('This Supervisor session has reached its cancellation identity limit.');
    cancelledBeforeAdmission.set(requestId, Date.now());
    return { ok: true, cancelled: true };
  }
  const entry=entries.get(requestId)!;
  const recorded=entry.snapshot;
  if(awaitingConsent(entry)){recorded.status='cancelled';return {ok:true,cancelled:true};}
if(recorded?.codingHandoff)return {ok:true,cancelled:false,codingHandoff:recorded.codingHandoff};
  const active=entries.get(requestId);
  if (!active || active.personal || !running.has(active) || active.publishing || !['admitting', 'running'].includes(active.snapshot.status)) return { ok: true, cancelled: false };
  active.snapshot.cancellationRequested = true;
  if (userStop) active.stopRequested = true;
  active.controller.abort(Object.assign(new Error('Generation cancelled.'), { cancelled: true }));
  return { ok: true, cancelled: true };
}

/** Controller-only projection of the same owner used by confirmed cancellation.
 * Never includes conversation IDs, prompts, previews, results or Coding tasks. */
/** parallel-gen-1: with several replies running this names the oldest eligible one; confirming it stops them all. */
function shutdownEligible(){return [...running].filter(e=>['admitting','running'].includes(e.snapshot.status)&&isOrdinaryChatShutdownEligible(e.snapshot));}
export function observeChatShutdown(): { requestId: string; sessionId: string } | null {
  const active=shutdownEligible()[0];
  return active ? { requestId: active.shutdownId??active.snapshot.origin.id, sessionId: chatRequestSessionId } : null;
}

/** Synchronous identity check/fence before cancellation. Dispatch retains the
 * original lease until entry.done and its awaited handler have actually settled. */
export function beginConfirmedChatShutdown(identity: unknown) {
  if (shutdownAdmissionClosed) throw conflict('Another confirmed Chat shutdown is settling.');
  let target: Entry | undefined;
  if (identity === null) {
    if ([...running].some(e=>isOrdinaryChatShutdownEligible(e.snapshot))) throw conflict('Chat changed. Confirm stopping the current response before shutdown.');
  } else {
    if (!identity || typeof identity !== 'object' || Array.isArray(identity)) throw conflict('Confirmed shutdown requires the observed Chat identity.');
    const row = identity as Record<string, unknown>;
    if (Object.keys(row).length !== 2 || row.sessionId !== chatRequestSessionId || typeof row.requestId !== 'string') throw conflict('The Supervisor session changed. Refresh before shutdown.');
    target = [...running].find(e=>e.personal&&e.shutdownId===row.requestId)??entries.get(row.requestId);
    if (!target || !isOrdinaryChatShutdownEligible(target.snapshot)) throw conflict('This request is not eligible ordinary Chat.');
    if (running.size && !running.has(target)) throw conflict('Chat changed. Confirm stopping the current response before shutdown.');
  }
  shutdownAdmissionClosed = true;
  // parallel-gen-1: the confirmed identity stands for every reply still running; all are stopped and awaited.
  const stopping = target && running.has(target) ? [...running] : [];
  for (const e of stopping) if (!e.publishing) { if (e.personal) { e.snapshot.cancellationRequested = true; e.controller.abort(); } else cancelLocalChatRequest(e.snapshot.origin.id, false); }
  const settled = stopping.length > 1 ? Promise.all(stopping.map(e => e.done)).then(() => undefined) : target?.done ?? Promise.resolve();
  return { settled, release: () => { shutdownAdmissionClosed = false; } };
}

/** fix-b69188 (6) BA N-1: a served phone poll marks the asking account's own timing track (server log only). */
export function timingServedPersonal(scope:ContentScope,id:string){try{timingServed([[id,personalRequestKey(scope,id)]]);}catch{/* observation never alters a request */}}
/** Personal adapter for the same request registry, active owner and Stop fence. */
function personalRequestKey(scope:ContentScope,id:string){
 conversationPartitionAccess(scope);if(!isPersonalPrincipal(scope.principal)||!/^[a-zA-Z0-9_-]{1,200}$/.test(id))throw conflict('Personal request unavailable.');
 return JSON.stringify([scope.ownerKey,scope.accountRevision,scope.sessionId,id]);
}
/** admitted receives an abandon handle only when this call created the entry (never on a duplicate attach); the handle needs no scope. */
/** RB3 phone-chat isolation: the provider runs with the asking account and the scope's bound root (phoneChatAccount.ts).
 *  An unresolvable scope gives no binding or root, so the phone reply path refuses (sharedKnowledge.ts boundKnowledgeRoot). */
function phoneChatAccountFor(scope:ContentScope):PhoneChatAccount{
 let root:string|null=null;try{root=conversationPartitionAccess(scope).canonicalRoot;}catch{root=null;}
 return {principal:scope.principal,binding:contentScopeBinding(scope),root};
}
export function runPersonalChatRequest(scope:ContentScope,origin:ChatRequestOrigin,canAccept:()=>boolean,generate:(signal:AbortSignal,context:CanonicalChatRequestContext)=>Promise<ChatReply>,admitted?:(abandon:()=>void)=>void){
 const key=personalRequestKey(scope,origin.id),attached=entries.get(key);
 const bound=(signal:AbortSignal,context:CanonicalChatRequestContext)=>withPhoneChatAccount(phoneChatAccountFor(scope),()=>generate(signal,context));
 const done=runChatRequest(origin,{conversationId:origin.conversationId,userMessageId:origin.userMessageId},canAccept,bound,undefined,false,scope);
 const created=entries.get(key);if(admitted&&created&&created!==attached)admitted(()=>abandonEntry(created));
 return done;
}
/** live-typing-1: the phone's wire form of a request entry. `preview` is the reply's full visible text so far, a plain
 *  string, only while it runs and only after the first text; it is never sent once the entry settles or after the
 *  worker withdrew it. Everything else is the entry as before. */
export type PersonalChatRequestView=Omit<ChatRequestSnapshot,'preview'>&{preview?:string};
export function personalChatRequestView(snapshot:ChatRequestSnapshot):PersonalChatRequestView{
 const {preview,...rest}=snapshot;
 return preview&&!preview.disabled&&preview.text&&(rest.status==='admitting'||rest.status==='running')?{...rest,preview:preview.text}:rest;
}
export async function readPersonalChatRequest(scope:ContentScope,id:string):Promise<ChatRequestSnapshot>{
 const entry=entries.get(personalRequestKey(scope,id));if(!entry?.personal)throw conflict('Personal request unavailable.');
 const snapshot=structuredClone(entry.snapshot);
 if(snapshot.assistant){
  const current=(await conversations.createConversationOwner(scope).loadWorkspace('user')).workspace;
  const saved=current.conversations.find(c=>c.id===snapshot.origin.conversationId)?.messages.find(m=>m.id===snapshot.assistant!.id);
  if(!isDeepStrictEqual(saved,snapshot.assistant))throw conflict('Personal reply unavailable.');
 }
 scope.check();return snapshot;
}
// A lost Personal connection (listener deadline or disconnect) is not a user Stop: it settles 'interrupted'.
// The first abort reason is kept, so whichever of Stop/shutdown/abandon happens first decides the outcome.
const ABANDONED = Symbol('abandoned');
function abandoned(signal:AbortSignal){return signal.aborted&&(signal.reason as {[ABANDONED]?:true}|undefined)?.[ABANDONED]===true;}
export function abandonPersonalChatRequest(scope:ContentScope,id:string){abandonEntry(entries.get(personalRequestKey(scope,id)));}
function abandonEntry(entry:Entry|undefined){
 if(entry?.personal&&running.has(entry)&&!entry.publishing)entry.controller.abort(Object.assign(new Error('Personal connection ended.'),{[ABANDONED]:true as const}));
}
/** B1-N2: unadmitted Personal Stop fences of ONE account (same 128, same 10-minute expiry). */
function pendingPersonalCancellations(account:string){let n=0;for(const key of cancelledBeforeAdmission.keys())if(key.startsWith('[')&&!entries.has(key)&&accountOfFence(key)===account)n++;return n;}
export function cancelPersonalChatRequest(scope:ContentScope,id:string){
 sweepChatRequests();const key=personalRequestKey(scope,id),entry=entries.get(key);
 if(!entry){
  if(!cancelledBeforeAdmission.has(key)){
   // B1: only unadmitted Stop fences count here (they expire); completed requests never do.
   if(pendingPersonalCancellations(accountOfOwnerKey(scope.ownerKey))>=CHAT_REQUEST_LIMITS.personal)throw conflict('Personal request identity limit reached for this account. Try again shortly.');
   cancelledBeforeAdmission.set(key,Date.now());
  }
  return {ok:true};
 }
 if(!entry.personal)throw conflict('Personal request unavailable.');
 if(running.has(entry)&&!entry.publishing){entry.snapshot.cancellationRequested=true;entry.stopRequested=true;entry.controller.abort();}
 return {ok:true};
}
