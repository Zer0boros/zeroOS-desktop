import {BAD_RESPONSE_ENDPOINT,PROMPT_FILTER_BLOCKED,PROMPT_FILTER_COPY} from '../shared/contracts/promptFilterFeedback.js';
import {BAD_RESPONSE_LIMITS,BadResponseError,PromptFilterBlocked,parseBadResponse} from './promptFilterFeedback.js';
import {serializePersonalContent} from './personalContentQueue.js';
import {PERSONAL_SELF_DELETE} from '../shared/contracts/personalSelfDeletion.js';
import {SELF_DELETE_LIMITS,SelfDeleteError} from './personalSelfDeletion.js';
import {MobileManagementError} from './identityMobileApprovals.js';
import {isPersonalPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {PERSONAL_MODEL_SELECTION_COPY,isPersonalModelSelectionCode,type PersonalModelSelectionCode,PERSONAL_MODEL_NOT_READY,PERSONAL_REPLY_LIMITS,PERSONAL_BUSY_REASONS,PersonalRuntimeUnavailableError} from '../shared/contracts/personalReply.js';
import * as supervisor from './supervisor.js';
import {PARALLEL_REPLY_MEMORY} from './parallelReplies.js';
/** parallel-gen-1 S-1: long reply handlers (POST /chat, Imagine) have their own pool.
 *  live-typing-1 S-5 (BA audit 32fc3f7, lead decision): 2 per reply slot (each account's running reply plus its one waiting
 *  duplicate, MAX_WAITING_DUPLICATES = 1 in chatRequests.ts) plus 16 spare for Imagine, rejoins and refusals. Fixed; 2 x 32 + 16 = 80. */
export const PRIVATE_REPLY_HANDLER_CAP=2*PARALLEL_REPLY_MEMORY.ceiling+16;
import {runPersonalChatRequest,readPersonalChatRequest,cancelPersonalChatRequest,personalChatRequestWords,personalChatRequestView,timingServedPersonal,type CanonicalChatRequestContext} from './chatRequests.js';
import {CHAT_LIMIT_REACHED,CHAT_LIMIT_REACHED_COPY,chatWordInfo,type ChatWordInfo} from '../shared/contracts/chatWordLimit.js';
/** better-chats-1 (4): carries the chat's word counts to the 422 answer. */
class ChatLimitRefusal extends Error{constructor(readonly words:ChatWordInfo|undefined){super(CHAT_LIMIT_REACHED_COPY);}}
import type {ChatReply} from '../shared/contracts/chatRequest.js';
/** Dedicated Personal adapter. No host route registry or second Identity owner. */
import http from 'node:http';
import {createHash} from 'node:crypto';
import {DeviceInvitationRefusal,PersonalToolRefusal,personalRouteAllowed,type IdentityRuntime,type IdentityTicket} from './identity.js';
import type {RequiredRootBinding} from './identitySelection.js';
import {parseBrowserProof} from './identityBrowserProof.js';
import {comparisonCode} from '../shared/contracts/personalEnrollment.js';
import type {P3AuthDataByPath} from '../shared/contracts/p3Http.js';
import {p3HttpProfile,parseP3Json,parseP3AuthBody,parseP3ProofHeader,P3_AUTH_BODY_LIMIT,type P3HttpProfile} from './p3HttpProtocol.js';
import {IDENTITY_PROOF_CLOCK_COPY,IDENTITY_PROOF_REFUSED_CODE} from '../shared/contracts/identityProof.js';
import {resolveContentPartitionHttp} from './contentPartitionHttp.js';
import type {ContentScope} from './contentPartition.js';
import {createConversationOwner,requireRevision,WorkspaceConflict,PersonalChatOperationRefused} from './conversations.js';
import {NARROW_APPEND_RESPONSE,appendResponseRequest,appendTurnView} from './personalChatEdit.js';
import {createPersonalLibrary,PersonalLibraryCapacityError} from './personalLibrary.js';
import {createPersonalMemory,PersonalMemoryConflictError,PersonalMemoryCapacityError} from './personalMemory.js';
import {createPersonalBioVault,PersonalBioVaultConflictError,PersonalBioVaultCapacityError} from './personalBioVault.js';
import {createPersonalImagine,PersonalImagineConflictError,PersonalImagineFullError,PersonalImagineBusyError,PersonalImagineCapacityError,PersonalImagineUnavailableError,PersonalImagineSavedError,type PersonalImageEngine} from './personalImagine.js';
import {createPersonalProjects} from './personalProjects.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {acquireDataRootMutation} from './dataRoot.js';
import {privateRequestGuard,privateSecurityHeaders,PRIVATE_BODY_LIMIT,PRIVATE_COOKIE} from './privateRequestGuard.js';
import {claimSource,CLIENT_ADDR_HEADER,type PeerKind} from './clientSource.js';
import {deviceRegistry} from './deviceDetails.js';
import {enrollmentStatus,enrollmentStatusLimiter,enrollmentNonces} from './enrollmentStatus.js';
import {ENROLLMENT_STATUS_HEADER} from '../shared/contracts/enrollmentStatus.js';
import {personalRb3,resolvePhoneDeviceHandle} from './routes/helper2Rb3.js';
import {PERSONAL_RB3_TARGETS} from '../shared/contracts/helper2Rb3.js';
import {withAssociation} from './privateAssociation.js';
import type {AssociatedApps} from '../shared/contracts/associatedDomains.js';
import type {RegistrationResponseJSON,AuthenticationResponseJSON} from '@simplewebauthn/server';
import {PersonalStorageCapacityError,PersonalStorageFormatLimit,PersonalStorageItemTooLarge} from './personalStorageQuota.js';

class PersonalModelSelectionRefusal extends Error {
 constructor(readonly code: PersonalModelSelectionCode) { super(PERSONAL_MODEL_SELECTION_COPY[code]); }
}

const toolErrors=[
 [PersonalStorageItemTooLarge,413,'PERSONAL_STORAGE_ITEM_TOO_LARGE','A Library upload can be up to 512 KiB.'],
 [PersonalStorageFormatLimit,409,'PERSONAL_STORAGE_FORMAT_LIMIT','Personal storage has reached its supported record limit.'],
 [PersonalLibraryCapacityError,409,'PERSONAL_LIBRARY_FULL','Your Library is full.'],
 [PersonalMemoryCapacityError,409,'PERSONAL_MEMORY_FULL','Your Memory is full.'],
 [PersonalMemoryConflictError,409,'PERSONAL_MEMORY_CHANGED','Your notes changed. Refresh Memory and try again.'],
 [PersonalBioVaultConflictError,409,'PERSONAL_BIOVAULT_CHANGED','Your BioVault changed. Refresh BioVault and try again.'],
 [PersonalBioVaultCapacityError,409,'PERSONAL_BIOVAULT_FULL','Your BioVault is full.'],
 [PersonalImagineConflictError,409,'PERSONAL_IMAGINE_CHANGED','The image request changed. Reopen your gallery.'],
 [PersonalImagineFullError,409,'PERSONAL_IMAGINE_FULL','Your image gallery is full.'],
 [PersonalImagineBusyError,409,'PERSONAL_IMAGINE_BUSY','An image is being generated. Try again when it finishes.'],
 [PersonalImagineCapacityError,409,'PERSONAL_IMAGINE_CAPACITY',"Image generation isn't working. Contact your Admin."],
 [PersonalRuntimeUnavailableError,503,'PERSONAL_NOT_READY',PERSONAL_MODEL_NOT_READY],
 [PersonalImagineUnavailableError,503,'PERSONAL_IMAGINE_UNAVAILABLE',"Image generation isn't working. Contact your Admin."],
 [PersonalImagineSavedError,409,'PERSONAL_IMAGINE_SAVED','Image saved, conversation update not confirmed. Retry this saved turn to reconcile it.'],
] as const;
function personalToolError(error:unknown,tool:ReturnType<IdentityRuntime['authorizePersonalTool']>['tool']){
 if(error instanceof PersonalStorageCapacityError&&(tool==='library'||tool==='imagine'))return {status:409,code:tool==='library'?'PERSONAL_LIBRARY_FULL':'PERSONAL_IMAGINE_FULL',message:error.message,storage:error.usage};
 if(error instanceof WorkspaceConflict)return {status:409,code:'PERSONAL_REVISION_CHANGED',message:'Saved history changed. Refresh saved history before sending again.'};
 if(error instanceof PersonalChatOperationRefused)return {status:409,code:error.code,message:error.message};
 const entry=toolErrors.find(([ErrorType])=>error instanceof ErrorType);
 return entry&&{status:entry[1],code:entry[2],message:entry[3]};
}
export type PersonalAssets=Readonly<Record<'/'|'/personal.js'|'/personal.css',string>>;
function refuse():never{throw Error('Personal request unavailable.');};
const inactiveImageEngine:PersonalImageEngine={ready:()=>false,generate:async()=>{throw new PersonalImagineUnavailableError();}};
const fields=(body:Record<string,unknown>,allowed:string[])=>{if(Object.keys(body).some(k=>!allowed.includes(k)))refuse();};
const string=(v:unknown)=>{if(typeof v!=='string'||v.length>4096)return refuse();return v;};
async function readBody(req:http.IncomingMessage,limit=PRIVATE_BODY_LIMIT,strict=false){
 const chunks:Buffer[]=[];let bytes=0;
 for await(const chunk of req){const b=Buffer.from(chunk);bytes+=b.length;if(bytes>limit)refuse();chunks.push(b);}
 const raw=Buffer.concat(chunks);if(bytes!==Number(req.headers['content-length']??0))refuse();
 const body=raw.length?(strict?parseP3Json(raw,limit):JSON.parse(raw.toString('utf8'))):{};
 if(!body||typeof body!=='object'||Array.isArray(body))refuse();
 return {raw,body:body as Record<string,unknown>};
}
export type PersonalReplyProvider=(signal:AbortSignal,context:CanonicalChatRequestContext)=>Promise<ChatReply>;
/** RB3 L3 server flag: remote Restart / Safety Shutdown from a phone. Off by default; with it off the routes do not exist
 *  (the guard refuses them). Turning it on is a separate Owner decision (see REPORT.md: fix (a) + D04-2 first). */
export const REMOTE_POWER_ROUTES=false;
/** RB3 L3 (0008): `/context` power fields. `powerAvailable` = this handler's remote-power flag AND the person's own canPower
 *  (canPower is already false for the Owner's phone), so it is false whenever the flag is off. */
function personContextReply(context:ReturnType<IdentityRuntime['personContext']>,remotePower:boolean){
 return context?{...context,powerAvailable:remotePower&&context.canPower===true}:{powerAvailable:false,capabilities:{super:false,invite:false}};
}
/** Omitted by every shipped composition. Only an explicit trusted caller can supply the bounded provider. */
/**
 * peer: 'private-socket' only from createPrivateServer (the 0600 unix socket behind Caddy); every other composition is 'direct'.
 * unixBinding: the server's own binding check (createPrivateServer: listening on a unix path). 'private-socket' takes effect only
 * when it reports true, decided synchronously at request entry; a TCP-bound or unchecked composition never reads the header
 * (Connection07, X W64-S2 review r01 L-1).
 */
/** RB3 r3 (A 01:43 ruling a): in-flight cap for GET /enrollment/status, its own, apart from the auth routes' 8 and the 32
 *  ordinary phone requests; Helper2's enrollmentStatus limiter already rate-limits it per browser key and host-wide. */
export const ENROLLMENT_STATUS_IN_FLIGHT=4;
/** The credential id inside an X-ZeroOS-Enrollment proof that enrollmentStatus has already verified (used on its 200 only). */
function enrollmentCredentialId(header:string|undefined):string{try{const v=JSON.parse(Buffer.from(header??'','base64url').toString('utf8')) as {credentialId?:unknown};return typeof v?.credentialId==='string'?v.credentialId:'';}catch{return '';}}
export function createPrivateHandler(identity:IdentityRuntime,binding:RequiredRootBinding,assets:PersonalAssets,replyProvider?:PersonalReplyProvider,options:{peer?:PeerKind;unixBinding?:()=>boolean;remotePower?:boolean;imageEngine?:PersonalImageEngine;p3?:P3HttpProfile}={}){
 const p3=options.p3?p3HttpProfile(options.p3,identity.deviceServiceDescriptor):undefined;
 const composed:PeerKind=options.peer==='private-socket'?'private-socket':'direct';const unixBinding=options.unixBinding;
 deviceRegistry.attachStore(()=>identity.snapshot()); // RB3 L4: last-seen is pruned against the live identity store (review N-3a)
 identity.attachPhoneDevices?.({resolvePhoneDevice:resolvePhoneDeviceHandle,deviceRegistry}); // optional call: listener tests pass structural identity stubs. RB3 L3 (X N-2, L-4; NEEDS-r4): phone revoke-device handles; signedOut on every phone session end
 const remotePower=!p3&&(options.remotePower??REMOTE_POWER_ROUTES)===true;
 // Captured immutable assets only; never arbitrary filesystem paths or host UI.
 const frozen=Object.freeze({...assets});let pending=0,replyPending=0,anonymousPending=0,enrollmentPending=0;
 let deletionStatusPending=0;
 // One process-selected authority for Host/Origin and proof URLs; never request-derived and never silently defaulted here.
 const authority=p3?Object.freeze({origin:p3.server.origin,host:new URL(p3.server.origin).host,personalTools:true as const}):identity.privateAuthority;if(!authority?.origin||!authority.host)throw Error('Personal authority unavailable.');
 return async(req:http.IncomingMessage,res:http.ServerResponse)=>{
  // L-1: peer kind and socket address are fixed synchronously here, before any await; never re-read after the body.
  const peer:PeerKind=composed==='private-socket'&&unixBinding?.()===true?'private-socket':'direct';const socketAddress=req.socket?.remoteAddress;
  const handle=req.socket;let p3Peer:ReturnType<P3HttpProfile['authority']['authorize']>=null;
  const ingressValid=()=>{try{return !p3||p3Peer?.valid()===true;}catch{return false;}};
  const admit=(token:string|undefined,activity:boolean)=>p3?identity.admitDeviceRemote(token,handle,activity):identity.admitRemote(token,activity);
  let ticket:IdentityTicket|null=null,scope:ContentScope|undefined;
  let ingressSession:IdentityTicket['session']|undefined;
  let toolPermit:ReturnType<IdentityRuntime['authorizePersonalTool']>|undefined;
  let ordinary:ReturnType<typeof ordinaryOperations.acquire>=null,rootLease:(()=>void)|null=null;
  const abort=new AbortController();let abandonReply:(()=>void)|undefined;const lost=()=>{abandonReply?.();abort.abort();};
  // better-chats-1 (2): while an admitted POST /chat runs, a dropped connection DETACHES (stop writing; the run continues,
  // is saved and stays readable by GET /chat/requests) instead of cancelling. Stop, an ended or revoked session, invalid
  // P3 ingress (link) and shutdown still cancel. Anything else that drops still cancels as before.
  // parallel-gen-1 S-3 (audit a724eb6): the HTTP deadline (httpMs) detaches an admitted /chat run the same way (it
  // used to cancel it 'interrupted'), so time spent waiting before admission never shortens the reply's own 600 s
  // ceiling; the run is bounded by its runtime limits (stall, ceiling) and still ends on Stop or session loss.
  let chatRun:{detach():boolean}|undefined,detached=false;
  const dropped=()=>{if(chatRun&&!abort.signal.aborted&&(detached||chatRun.detach())){detached=true;return;}lost();};
  req.once('aborted',dropped);res.once('close',dropped);
  const send=(status:number,data:unknown)=>{if(detached)return;if(p3Peer&&!ingressValid()){lost();res.destroy();return;}if(abort.signal.aborted||res.writableEnded)return;res.writeHead(status,{...privateSecurityHeaders,'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
  // RB3 r3 (Builder delta3 item 2, X delta3 review rec. 2): the session token this phone request presented (phone routes
  // only), whether it carried a well-formed browser proof (a signed request), and whether the Identity checks themselves
  // refused it (no live session or a proof that does not verify), for the 401.
  // rb3-r1 (R1): `proofWindow` is why a well-formed proof was refused while its session was still live ('clock' or 'proof'), for the 401 -005.
  let presented:string|undefined,phoneRoute=false,signedPhone=false,identityRefused=false,proofRefused=false,proofWindow:'clock'|'proof'|null=null;
  // 69169 B5: set while a phone's /enroll/begin runs, so an invitation refusal gets its own code instead of the bare 403.
  let inviteBegin=false;
  let deletionRequest=false,deletionStatusCounted=false,badResponseRequest=false;
  let turnSave=false;let replyRoute=false;let counted=false,replyCounted=false,anonymousCounted=false,enrollmentCounted=false;let deadline:ReturnType<typeof setTimeout>|undefined;
  try{
   if(p3){p3Peer=p3.authority.authorize(handle);if(!p3Peer||!ingressValid())refuse();}
   const route=privateRequestGuard(req,replyProvider!==undefined,authority,remotePower,!!p3);const longReply=route.target==='/chat'&&replyProvider!==undefined||route.tool?.path==='/imagine/generate';badResponseRequest=route.target===BAD_RESPONSE_ENDPOINT;deletionRequest=(Object.values(PERSONAL_SELF_DELETE) as string[]).includes(route.target);turnSave=['/conversations/save','/conversations/archive','/conversations/delete','/conversations/restore'].includes(route.target);deadline=setTimeout(()=>{if(chatRun&&!abort.signal.aborted&&(detached||chatRun.detach())){detached=true;if(!res.writableEnded)res.destroy();return;}lost();if(!res.writableEnded)res.destroy();},longReply?PERSONAL_REPLY_LIMITS.httpMs:PERSONAL_REPLY_LIMITS.shortMs);if(p3&&(route.kind==='static'||route.kind==='auth'&&Number(route.headers.get('content-length'))>P3_AUTH_BODY_LIMIT))refuse();if(route.kind==='auth'){if(anonymousPending>=8)refuse();anonymousPending++;anonymousCounted=true;}else if(route.kind==='enrollment'){if(enrollmentPending>=ENROLLMENT_STATUS_IN_FLIGHT)refuse();enrollmentPending++;enrollmentCounted=true;}else if(route.kind==='deletion-status'){
     if(deletionStatusPending>=SELF_DELETE_LIMITS.inFlightStatus)throw new SelfDeleteError('limited');
     deletionStatusPending++;deletionStatusCounted=true;
    }else if(route.kind!=='static'){phoneRoute=true;signedPhone=parseBrowserProof(route.headers.get('x-zeroos-proof'))!==null;presented=route.headers.get('cookie')?.slice(PRIVATE_COOKIE.length+1);const capacity=admit(presented,false);if(!capacity){identityRefused=true;if(deletionRequest)throw new SelfDeleteError('session');refuse();}try{
     if(route.tool&&identity.authorizePersonalTool(capacity,route.tool.tool).revision===route.tool.revision)ingressSession=capacity.session;
    }catch(error){if(!(error instanceof PersonalToolRefusal))throw error;}finally{capacity.release();}
    // parallel-gen-1 S-1 (audit a724eb6): long reply handlers (POST /chat, Imagine) are held while their run lasts,
    // also detached. They count in their own pool, sized 2 per reply slot (2 x 32, S-5) plus headroom (16) for rejoins,
    // refusals and Imagine, so the 32-request pool every other phone route uses (Stop, polls, saves) is never
    // exhausted by running replies: Stop and GET /chat/requests always get through.
    if(longReply){if(replyPending>=PRIVATE_REPLY_HANDLER_CAP)refuse();replyPending++;replyCounted=true;}
    else{if(pending>=32)refuse();pending++;counted=true;}}
   if(route.kind==='static'){
    const target=route.target as keyof PersonalAssets;
    const headers=target==='/'&&authority.personalTools
     ?{...privateSecurityHeaders,'Content-Security-Policy':privateSecurityHeaders['Content-Security-Policy']+'; img-src blob:'}:privateSecurityHeaders;
    res.writeHead(200,{...headers,'Content-Type':target==='/'?'text/html; charset=utf-8':target.endsWith('.js')?'text/javascript; charset=utf-8':'text/css; charset=utf-8'});res.end(frozen[target]);return;
   }
   const {raw,body}=await readBody(req,badResponseRequest?BAD_RESPONSE_LIMITS.bodyBytes:deletionRequest?SELF_DELETE_LIMITS.bodyBytes:p3&&(route.kind==='auth'||route.target.startsWith('/users/approvals/')||route.target.startsWith('/users/phone-invitations'))?P3_AUTH_BODY_LIMIT:PRIVATE_BODY_LIMIT,!!p3);if(abort.signal.aborted||!ingressValid())refuse();
   if(route.kind==='deletion-status'){
    const data=identity.selfDeleteStatus(binding,handle,raw);
    send(200,{ok:true,data});return;
   }
   // RB3 L4 delta 6 (Helper2 NEEDS-r6, adapted by Helper1 r3): a waiting phone's approval check. No session, so never the
   // phone-route 401 ZEROOS-IDENTITY-001 (no sign-out); its own proof refusals are Helper2's ZEROOS-ENROLL-401. Own in-flight
   // cap (A 01:43 a), no ordinary-operation slot, no ticket, no data-root lease: it only reads. After the proof and binding
   // pass, Identity's own request status decides, so a cancelled or removed request reads 'declined' at once (A 01:43 b, c).
   if(route.kind==='enrollment'){
    const header=route.headers.get(ENROLLMENT_STATUS_HEADER);let parsed:Record<string,unknown>|undefined;if(p3)try{parsed=parseP3ProofHeader('enrollment',header);}catch{/* Existing status owner emits its malformed-proof refusal without reading state. */}
    const r=enrollmentStatus({header:p3&&!parsed?undefined:header,origin:authority.origin,now:Date.now()},{limiter:enrollmentStatusLimiter,nonces:enrollmentNonces,store:()=>identity.snapshot(),...(p3?{resolve:(id:string,key:string)=>identity.resolveDeviceEnrollment(handle,id,key)}:{})});
    const data=r.status===200?(r.body as {data:{status:string;credentialId?:string}}).data:undefined;
    if(data){if(p3){if(data.status==='approved')data.credentialId=parsed!.credentialId as string;}else{const status=identity.remoteRequestStatus(enrollmentCredentialId(header));if(status)data.status=status;}}
    for(const [k,v] of Object.entries(r.headers??{}))res.setHeader(k,v);send(r.status,r.body);return;
   }
   if(route.kind==='auth'){
    ordinary=ordinaryOperations.acquire();if(!ordinary)refuse();rootLease=acquireDataRootMutation();if(!rootLease)refuse();if(abort.signal.aborted)refuse();
    // Identity owns its auth-run durability; anonymous requests never write the lifecycle marker.
    let data:unknown,enrolledId:string|undefined,session:Awaited<ReturnType<IdentityRuntime['finishRemoteAuthentication']>>|undefined;
    if(p3&&route.target==='/enroll/begin')inviteBegin=true;
    if(p3&&body.kind==='device-key-v2'&&(route.target==='/enroll/begin'||route.target==='/enroll/finish')){
     if(route.target==='/enroll/begin')data=await identity.beginMobileDeviceEnrollment(handle,Buffer.from(raw),parseP3ProofHeader('bootstrap',route.headers.get('x-zeroos-bootstrap')));
     else{const done=await identity.finishMobileDeviceEnrollment(handle,Buffer.from(raw));data=done;enrolledId=done.credentialId;}
    }else if(p3){
     const input=parseP3AuthBody(route.target,body);
     if(route.target.endsWith('/begin')){
      const proof=parseP3ProofHeader('bootstrap',route.headers.get('x-zeroos-bootstrap'));
      data=route.target==='/enroll/begin'?await identity.beginDeviceEnrollment(handle,input.invitation,input.browserKey,proof):await identity.beginDeviceAuthentication(handle,input.credentialId,proof);
     }else if(route.target==='/enroll/finish'){
      const done=await identity.finishDeviceEnrollment(handle,input.id,input.publicKey,input.signature);enrolledId=done.id;
      data={credentialId:done.id,readBack:done.readBack,compareCode:comparisonCode(done.readBack),expiresAt:done.expiresAt} satisfies P3AuthDataByPath['/enroll/finish'];
     }else session=await identity.finishDeviceAuthentication(handle,input.id,input.signature);
    }else if(route.target.endsWith('/begin')){
     fields(body,route.target==='/enroll/begin'?['invitation','browserKey']:['credentialId','browserKey']);
     data=route.target==='/enroll/begin'?await identity.beginRemoteEnrollment(string(body.invitation),string(body.browserKey),claimSource(peer,socketAddress,req.headers[CLIENT_ADDR_HEADER])):identity.beginRemoteAuthentication(body.credentialId===undefined?undefined:string(body.credentialId),string(body.browserKey));
    }else{
     fields(body,['id','response']);if(!body.response||typeof body.response!=='object'||Array.isArray(body.response))refuse();
     if(route.target==='/enroll/finish'){const done=await identity.finishRemoteEnrollment(string(body.id),body.response as RegistrationResponseJSON);data=done;enrolledId=done.id;}
     else session=await identity.finishRemoteAuthentication(string(body.id),body.response as AuthenticationResponseJSON);
    }
    if(enrolledId){
     const store=identity.snapshot(),owner=store?.accounts.find(a=>'remote' in a&&(a as {remote:{credentials:{id:string}[]}}).remote.credentials.some(k=>k.id===enrolledId))?.id;
     if(owner)deviceRegistry.observeEnrollment({account:owner,credentialId:enrolledId,userAgent:req.headers['user-agent']});
    }
    if(session){
     ticket=admit(session.token,false);if(!ticket||!ticket.valid()||abort.signal.aborted||!ingressValid())refuse();
     if(ticket.session.remoteCredential)deviceRegistry.observe({account:ticket.session.account,credentialId:ticket.session.remoteCredential.id,userAgent:req.headers['user-agent'],at:Date.now(),signedIn:true});
     const expiresAt=ticket.session.issuedAt+ticket.session.lifetime.absoluteMs;
     res.setHeader('Set-Cookie',`${PRIVATE_COOKIE}=${session.token}; Secure; HttpOnly; SameSite=Strict; Path=/; Expires=${new Date(expiresAt).toUTCString()}`);
     data={sessionId:ticket.session.id,expiresAt};
    }
    if(abort.signal.aborted||!ingressValid())refuse();send(200,{ok:true,data});return;
   }
   const token=route.headers.get('cookie')?.slice(PRIVATE_COOKIE.length+1),encoded=route.headers.get('x-zeroos-proof'),proof=parseBrowserProof(encoded);
   if(p3){proofRefused=true;identityRefused=true;parseP3ProofHeader('request',encoded);proofRefused=false;identityRefused=false;}
   const signedRequest={method:route.method,url:authority.origin+route.target,contentType:route.headers.get('content-type')??'',filename:''};
   if(!proof||proof.body!==createHash('sha256').update(raw).digest('hex')||!(p3?identity.verifyDeviceRequest(token,encoded,signedRequest,handle):identity.verifyBrowserRequest(token,encoded,signedRequest,'content'))){identityRefused=true;proofRefused=true;if(signedPhone)proofWindow=p3?identity.deviceProofRefusal(handle,token,encoded,signedRequest):identity.remoteProofRefusal?.(token,encoded,signedRequest)??null;refuse();}
   ticket=admit(token,route.target==='/context?activity=user'||route.method!=='GET'&&route.target!=='/logout');if(!ticket||!ticket.valid()){identityRefused=true;if(deletionRequest)throw new SelfDeleteError('session');refuse();}
   if(deletionRequest){
    if(route.target===PERSONAL_SELF_DELETE.begin)send(200,{ok:true,data:identity.selfDeleteBegin(ticket,binding,handle,raw)});
    else send(202,{ok:true,data:await identity.selfDeleteFinish(ticket,binding,handle,raw,abort.signal)});
    return;
   }
   if(ticket.session.remoteCredential)deviceRegistry.observe({account:ticket.session.account,credentialId:ticket.session.remoteCredential.id,userAgent:req.headers['user-agent'],at:Date.now()});
   if(route.target==='/context'||route.target==='/context?activity=user'){const accountDeletionVersion=p3?identity.selfDeleteCapability(ticket,binding,handle):undefined;const observed=identity.observeContext(token,true)?.context,ownName=observed?.sessionId===ticket.session.id&&observed.account===ticket.session.account&&observed.context==='personal'&&observed.audience==='private-personal'?observed.displayName:undefined;send(200,{ok:true,data:{principal:ticket.session.account,label:'Personal',...(typeof ownName==='string'?{displayName:ownName}:{}),sessionId:ticket.session.id,repliesAvailable:replyProvider!==undefined,...(p3?{server:p3.server,badResponseVersion:1,narrowAppendResponse:NARROW_APPEND_RESPONSE,mobileInvitations:identity.mobileCapabilities(ticket,binding,handle),...(accountDeletionVersion?{accountDeletionVersion}:{})}:{}),...(reply=>({...reply,...(reply.capabilities.super?(m=>m?{management:m}:{})(identity.managementContext(ticket)):{})}))(personContextReply(identity.personContext(ticket),remotePower))}});return;}
   if(route.method==='GET'&&(route.target==='/users'||route.target.startsWith('/users?cursor='))){const data=await identity.listManagedAccounts(ticket,binding,route.target==='/users'?undefined:route.target.split('=')[1]);if(!ticket.valid()||abort.signal.aborted)refuse();send(200,{ok:true,data});return;}
   if((Object.values(PERSONAL_RB3_TARGETS) as string[]).includes(route.target.split('?')[0])){
    if(route.method==='POST'){ordinary=ordinaryOperations.acquire();if(!ordinary)refuse();rootLease=acquireDataRootMutation();if(!rootLease)refuse();}
    const r=await personalRb3(identity,ticket,{method:route.method,target:route.target,signal:abort.signal,readBody:async()=>body});if(!ticket.valid()||abort.signal.aborted)refuse();send(r.status,r.body);return;
   }
   if(p3&&route.method==='POST'&&['/users/phone-invitations','/users/phone-invitations/status'].includes(route.target)){
    try{if(route.target==='/users/phone-invitations'){ordinary=ordinaryOperations.acquire();if(!ordinary)throw new MobileManagementError('MOBILE_BUSY');rootLease=acquireDataRootMutation();if(!rootLease)throw new MobileManagementError('MOBILE_BUSY');}
      const data=route.target.endsWith('/status')?identity.mobileInvitationStatus(ticket,binding,handle,Buffer.from(raw)):await identity.createMobileInvitation(ticket,binding,handle,Buffer.from(raw),abort.signal);
      if(!ticket.valid()||abort.signal.aborted||!ingressValid()){res.destroy();return;}send(200,{ok:true,data});return;
    }catch(error){if(error instanceof MobileManagementError){if(ticket.valid()&&!abort.signal.aborted){send(error.status,error.body);return;}if(error.code==='MOBILE_UNKNOWN'){res.destroy();return;}}throw error;}
   }
   if(p3&&route.method==='POST'&&['/users/approvals/challenge','/users/approvals/complete','/users/approvals/status'].includes(route.target)){
    try{if(route.target!=='/users/approvals/status'){ordinary=ordinaryOperations.acquire();if(!ordinary)throw new MobileManagementError('MOBILE_BUSY');rootLease=acquireDataRootMutation();if(!rootLease)throw new MobileManagementError('MOBILE_BUSY');}
      const input=Buffer.from(raw),data=route.target.endsWith('/challenge')?await identity.mobileApprovalChallenge(ticket,binding,handle,input):route.target.endsWith('/complete')?await identity.mobileApprovalComplete(ticket,binding,handle,input):identity.mobileApprovalStatus(ticket,binding,handle,input);
      if(!ticket.valid()||abort.signal.aborted||!ingressValid()){res.destroy();return;}send(200,{ok:true,data});return;
    }catch(error){if(error instanceof MobileManagementError){if(ticket.valid()&&!abort.signal.aborted){send(error.status,error.body);return;}if(error.code==='MOBILE_UNKNOWN'){res.destroy();return;}}throw error;}
   }
   if(route.method==='POST'&&route.target==='/users/actions'){ordinary=ordinaryOperations.acquire();if(!ordinary)refuse();rootLease=acquireDataRootMutation();if(!rootLease)refuse();let data;try{data=await identity.manageAccount(ticket,body,binding);}catch(error){
     // X review L2 / revoke-device: an authorized set-feature or revoke-device against a stale view (revisions incl. rolesRevision) is a 409
     // with nothing changed. Every other refusal, including a stale view on the older people actions, stays the generic 403 (unchanged contract).
     const staleAction=typeof body==='object'&&body!==null&&['set-feature','revoke-device'].includes((body as {action?:unknown}).action as string);
     if(staleAction&&error instanceof Error&&error.message==='Management target changed.'&&ticket.valid()&&!abort.signal.aborted){send(409,{ok:false,error:{message:'Not done. Nothing changed. Refresh and try again.'}});return;}throw error;}
    if(!ticket.valid()||abort.signal.aborted)refuse();send(200,{ok:true,data});return;}
   if(route.method==='POST'&&(route.target==='/power/restart'||route.target==='/power/shutdown')){
    // RB3 L3: only behind the server flag, only for a Super person with the restart/shutdown permission. The existing
    // lifecycle owner (supervisor) does the work after the reply is written, because stopping closes this transport.
    if(!remotePower)refuse();const action=route.target==='/power/restart'?'restart':'shutdown';
    fields(body,['confirm']);if(body.confirm!==action)refuse();
    const permit=identity.authorizePower(ticket);const state=supervisor.status().lifecycle;
    if(action==='restart'&&state!=='ready'&&state!=='active'){send(409,{ok:false,error:{code:'POWER_UNAVAILABLE',message:'zeroOS is not running, so it cannot restart.'}});return;}
    permit.check();if(!ticket.valid()||abort.signal.aborted)refuse();
    send(202,{ok:true,data:{action,accepted:true,lifecycle:state}});
    setImmediate(()=>{if(action==='restart')void supervisor.restart().catch(()=>{});else supervisor.stop();});return;
   }
   if(route.target==='/logout'){
    fields(body,[]);const op={kind:'sign-out' as const},review=identity.review(ticket,op);if(review.status!=='ready')refuse();
    const result=await identity.commit(ticket,op,review.effect.operationId,abort.signal);
    res.setHeader('Set-Cookie',`${PRIVATE_COOKIE}=; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    if(result.status!=='confirmed')refuse();if(ticket.session.remoteCredential)deviceRegistry.signedOut({account:ticket.session.account,credentialId:ticket.session.remoteCredential.id});send(200,{ok:true});return;
   }
   if(route.tool){
    if(ingressSession!==ticket.session)throw new PersonalToolRefusal('Personal permission changed.');
    toolPermit=identity.authorizePersonalTool(ticket,route.tool.tool);
    if(toolPermit.revision!==route.tool.revision)throw new PersonalToolRefusal('Personal permission changed.');
   }
   const resolved=await resolveContentPartitionHttp(ticket,binding,abort.signal);if(!resolved.ok)refuse();scope=resolved.scope;
   if(!isPersonalPrincipal(scope.principal)||!badResponseRequest&&!toolPermit&&!personalRouteAllowed(scope,route.target))refuse();
   ordinary=ordinaryOperations.acquire();if(!ordinary)refuse();rootLease=acquireDataRootMutation();if(!rootLease)refuse();
   scope.check();await ordinary.prepare();scope.check();
   let data:unknown;
   if(badResponseRequest){
    const report=parseBadResponse(raw),ownedScope=scope,reportTicket=ticket;
    data=await serializePersonalContent(ownedScope,()=>identity.recordBadResponse(reportTicket,report,async()=>{
      ownedScope.check();
      if(report.kind==='image'){
        try {
          const permit=identity.authorizePersonalTool(reportTicket,'imagine');
          const owner=createPersonalImagine(ownedScope,permit.check,inactiveImageEngine,permit);
          await owner.assertReportableImage(report.imageId);
          return permit.check;
        } catch {throw new BadResponseError('unavailable');}
      }else{
        const {workspace}=await createConversationOwner(ownedScope).loadWorkspace('user');
        const item=workspace.conversations.find(c=>c.id===report.conversationId&&(c.state??'active')!=='deleted');
        const matching=item?.messages.filter(m=>m.id===report.messageId);
        if(matching?.length!==1||matching[0].role!=='assistant'||!matching[0].completionReason||matching[0].error)
          throw new BadResponseError('unavailable');
      }
      return ownedScope.check;
    }));
   }else if(route.tool&&toolPermit){
    const target=route.tool.path;
    if(route.tool.tool==='library'){
     const library=createPersonalLibrary(scope,toolPermit.check,toolPermit);
     if(target==='/library')data=await library.list();
     else if(target==='/library/upload')data=await library.upload(body);
     else if(target==='/library/delete')data=await library.delete(body);
     else data=await library.read(target.slice('/library/'.length));
    }else if(route.tool.tool==='memory'){
     const memory=createPersonalMemory(scope,toolPermit.check);
     if(target==='/memory')data=await memory.list();
     else if(target==='/memory/create')data=await memory.create(body);
     else if(target==='/memory/update')data=await memory.update(body);
     else if(target==='/memory/archive')data=await memory.archive(body);
     else refuse();
    }else if(route.tool.tool==='biovault'){
     const vault=createPersonalBioVault(scope,toolPermit.check);
     if(target==='/biovault')data=await vault.read();
     else if(target==='/biovault/profile')data=await vault.profile(body);
     else if(target==='/biovault/measurement')data=await vault.measurement(body);
     else refuse();
    }else if(route.tool.tool==='imagine'){
     const imagine=createPersonalImagine(scope,toolPermit.check,options.imageEngine??inactiveImageEngine,toolPermit);
     if(target==='/imagine')data=await imagine.list();
     else if(target==='/imagine/conversations')data={workspace:await imagine.workspace()};
     else if(target==='/imagine/conversations/save'){await imagine.workspace();data={workspace:await imagine.conversations.editConversation(body)};}
     else if(['/imagine/conversations/archive','/imagine/conversations/delete','/imagine/conversations/restore'].includes(target)){
      fields(body,['access','conversationId','expectedRevision']);if(body.access!=='user')refuse();
      await imagine.workspace();
      data={workspace:await imagine.conversations.transitionConversation(string(body.conversationId),target.endsWith('/archive')?'archived':target.endsWith('/delete')?'deleted':'active',body.expectedRevision)};
     }
     else if(target==='/imagine/images/delete')data=await imagine.delete(body);
     else if(target==='/imagine/generate')data=Object.hasOwn(body,'conversationId')?await imagine.generateConversation(body,abort.signal):await imagine.generate(body,abort.signal);
     else data=await imagine.read(target.slice('/imagine/'.length));
    }else refuse();
    toolPermit.check();
   }else if(route.target.startsWith('/chat')){replyRoute=true;
    if(!replyProvider)refuse();
    // live-typing-1: a running entry carries `preview` (the reply's full visible text so far, a string) for this session's own request.
    if(route.method==='GET'){const id=route.target.split('=')[1],snapshot=await readPersonalChatRequest(scope,id);timingServedPersonal(scope,snapshot.origin.id);data={...personalChatRequestView(snapshot),...personalChatRequestWords(scope,id)};}
    else if(route.target==='/chat/cancel'){fields(body,['requestId']);data=cancelPersonalChatRequest(scope,string(body.requestId));}
    else if(route.target==='/chat'){
     fields(body,['requestId','conversationId','userMessageId']);
     const origin={id:string(body.requestId),conversationId:string(body.conversationId),userMessageId:string(body.userMessageId),access:'user' as const,capability:'chat' as const,mode:'chat' as const};
     for(const id of [origin.id,origin.conversationId,origin.userMessageId])if(!/^[a-zA-Z0-9_-]{1,200}$/.test(id))refuse();
     if(!supervisor.beginAIRequest('Personal text'))throw Object.assign(new Error('Personal model is not ready.'),{status:503});
     // A deadline or lost connection is not a user Stop. Only the connection that created the entry gets the handle (a duplicate POST attaches without one); it needs no scope.
     // better-chats-1 (2): the run's own authority watch. Each second the scope (session live, account revision, store,
     // and for P3 the link) is re-checked; a failure cancels the run (abandon: 'interrupted', nothing saved). A closed
     // connection detaches first, so only session/link loss cancels a detached run.
     const runScope=scope!,runTicket=ticket!;
     // Detach only while the authority is still whole: session live, link current, scope (root/config/account) unchanged.
     chatRun={detach:()=>{if(runTicket.detachIngress?.()!==true)return false;try{runScope.check();return runTicket.valid();}catch{return false;}}};
     const watch=setInterval(()=>{if(abort.signal.aborted)return;
      const ok=()=>{try{runScope.check();return runTicket.valid();}catch{return false;}};
      if(ok())return;if(!detached&&(res.destroyed||req.socket?.destroyed)&&chatRun?.detach()){detached=true;if(ok())return;}
      lost();},1000);watch.unref?.();
     try{
      const snapshot=await runPersonalChatRequest(scope,origin,supervisor.canAcceptAIRequests,(signal,context)=>replyProvider(AbortSignal.any([signal,abort.signal]),context),abandon=>{abandonReply=abandon;});
      if(snapshot.status==='failed'&&snapshot.result?.code===PROMPT_FILTER_BLOCKED)throw new PromptFilterBlocked();
      const failureCode = snapshot.result?.code;
      if (snapshot.status === 'failed' && isPersonalModelSelectionCode(failureCode)) throw new PersonalModelSelectionRefusal(failureCode);
      if(snapshot.status==='failed'&&snapshot.result?.code==='PERSONAL_NOT_READY')throw Object.assign(new PersonalRuntimeUnavailableError(),{status:503});
      const words=personalChatRequestWords(scope,origin.id);
      // better-chats-1 (4), t705u: a chat at its word limit is refused 422 (also for a resend of that refused request).
      if(snapshot.status==='failed'&&snapshot.result?.code===CHAT_LIMIT_REACHED)throw new ChatLimitRefusal(words);
      data={...personalChatRequestView(snapshot),...words};
     }
     finally{clearInterval(watch);chatRun=undefined;abandonReply=undefined;supervisor.endAIRequest();}
    }else refuse();
   }else if(route.target.startsWith('/conversations')){
    const owner=createConversationOwner(scope);
    if(route.method==='GET'){const loaded=await owner.loadWorkspace('user');const view=new URL(route.target,authority.origin).searchParams.get('view');const workspace=view?{...loaded.workspace,conversations:loaded.workspace.conversations.filter(c=>(c.state??'active')===view)}:loaded.workspace;
     // better-chats-1 (4): per-chat words beside the workspace (not inside it, so a save round trip is unchanged).
     data={workspace,chatWords:Object.fromEntries(workspace.conversations.map(c=>[c.id,chatWordInfo(c.messages)]))};}
    else if(route.target==='/conversations/create')data=await owner.createConversation(body);
    else if(route.target!=='/conversations/save'){fields(body,['access','conversationId','expectedRevision']);if(body.access!=='user')refuse();data={workspace:await owner.transitionConversation(string(body.conversationId),route.target==='/conversations/archive'?'archived':route.target==='/conversations/delete'?'deleted':'active',body.expectedRevision)};}
    // P3 only (advertised in its /context): an append may ask for {turn} instead of the whole workspace. Elsewhere the key
    // stays an unknown edit field and is refused as before.
    else if(Object.hasOwn(body,'edit')){const request=p3?appendResponseRequest(body):{edit:body,turn:false};const workspace=await owner.editConversation(request.edit);data=request.turn?{turn:appendTurnView(workspace,request.edit)}:{workspace};}
    else{fields(body,['access','conversations','currentId','expectedRevision']);if(body.access!=='user')refuse();data={workspace:await owner.saveWorkspace('user',body.conversations,body.currentId,body.expectedRevision)};}
   }else{
    const owner=createPersonalProjects(scope);
    if(route.method==='GET')data=route.target==='/projects'?await owner.list():await owner.members(route.target.split('=')[1]);
    else{
     const create=route.target==='/projects/create';fields(body,create?['id','name','note','expectedRevision']:['name','note','expectedRevision']);const revision=requireRevision(body.expectedRevision);
     data=create?await owner.create({id:body.id===undefined?undefined:string(body.id),name:string(body.name),note:body.note===undefined?undefined:string(body.note)},revision):await owner.update(route.target.slice('/projects/'.length),{name:body.name,note:body.note},revision);
    }
   }
   scope.check();if(!ticket.valid()||abort.signal.aborted)refuse();send(200,{ok:true,data});
  }catch(error){
   const status=(error as {status?:number}).status;let live=false;
   try{scope?.check();live=!!scope&&ticket?.valid()===true&&!abort.signal.aborted;}catch{/* Authority loss always refuses. */}
   const message=error instanceof Error?error.message:'',capacity=message.includes('identity limit'),busy=message.startsWith('Another response');
   const result=live&&toolPermit?personalToolError(error,toolPermit.tool):undefined;
   // 69169 B5 (LOW-1): the invitation is unknown, used (also from another phone), cancelled, expired or not for this
   // server. One code for all (ZEROOS-ENROLL-401, phone ZP-220 in ERROR-MANUAL-v3), one plain line, nothing about who used it.
   if(badResponseRequest&&error instanceof BadResponseError&&ticket?.valid()&&!abort.signal.aborted){
    if(error.status===429)res.setHeader('Retry-After',String(BAD_RESPONSE_LIMITS.windowMs/1000));
    send(error.status,{ok:false,error:{code:error.code,message:error.message}});
   }
   else if(error instanceof PromptFilterBlocked&&live){
    try{toolPermit?.check();send(422,{ok:false,error:{code:PROMPT_FILTER_BLOCKED,message:PROMPT_FILTER_COPY}});}
    catch{send(403,{ok:false,error:{message:'Personal request unavailable.'}});}
   }
   else if(deletionRequest){
    const deletionError=error instanceof SelfDeleteError?error:new SelfDeleteError(identityRefused?'session':'invalid');
    if(deletionError.status===429)res.setHeader('Retry-After',String(SELF_DELETE_LIMITS.statusWindowMs/1000));
    send(deletionError.status,{ok:false,error:{code:deletionError.code,message:deletionError.message}});
   }
   else if(p3&&inviteBegin&&error instanceof DeviceInvitationRefusal&&!abort.signal.aborted)send(401,{ok:false,code:P3_INVITATION_REFUSED_CODE,error:{message:P3_INVITATION_REFUSED_COPY}});
   else if(error instanceof PersonalToolRefusal&&ticket?.valid()&&!abort.signal.aborted)send(403,{ok:false,error:{code:'PERSONAL_FEATURE_UNAVAILABLE',message:'This feature is unavailable to your account. Contact your Admin if you need access.'}});
   else if(toolPermit&&result){
    try{toolPermit.check();send(result.status,{ok:false,error:{code:result.code,message:result.message,...('storage' in result?{storage:result.storage}:{})}});}
    catch{send(403,{ok:false,error:{code:'PERSONAL_FEATURE_UNAVAILABLE',message:'This feature is unavailable to your account.'}});}
   }
   else if(replyRoute&&live&&error instanceof PersonalModelSelectionRefusal)send(503,{ok:false,error:{code:error.code,message:error.message}});
   else if(replyRoute&&live&&error instanceof ChatLimitRefusal)send(422,{ok:false,error:{code:CHAT_LIMIT_REACHED,message:CHAT_LIMIT_REACHED_COPY,...error.words}});
   else if((turnSave||replyRoute)&&live&&error instanceof PersonalChatOperationRefused)send(409,{ok:false,error:{code:error.code,message:error.message}});
   else if(turnSave&&live&&error instanceof WorkspaceConflict)send(409,{ok:false,error:{code:'PERSONAL_REVISION_CHANGED',message:'Saved history changed. Refresh saved history before sending again.'}});
   else if(replyRoute&&live&&(status===503||status===409&&(capacity||busy))){
    // better-chats-1 (2): a busy refusal names the running request only when it belongs to this same account.
    const activeRequestId=busy&&typeof (error as {activeRequestId?:unknown}).activeRequestId==='string'?(error as {activeRequestId:string}).activeRequestId:undefined;
    // parallel-gen-1 (approved contract): a busy refusal says why ('same-account' with activeRequestId, or 'capacity-full')
    // and carries the reply ceiling so the app knows how long a running reply may take.
    const reason=busy&&(PERSONAL_BUSY_REASONS as readonly unknown[]).includes((error as {reason?:unknown}).reason)?(error as {reason:string}).reason:undefined;
    send(capacity?429:status,{ok:false,error:{code:capacity?'PERSONAL_CAPACITY':status===503?'PERSONAL_NOT_READY':busy?'PERSONAL_BUSY':'PERSONAL_REQUEST_CHANGED',message:capacity?'This account has reached its short-term request limit. Try again shortly.':status===503?PERSONAL_MODEL_NOT_READY:busy?'Another response is in progress. Wait or stop it before sending again.':'The conversation changed. Reopen its saved history before sending.',...(reason?{reason,ceilingMs:PERSONAL_REPLY_LIMITS.ceilingMs}:{}),...(activeRequestId?{activeRequestId}:{})}});
   }
   // RB3 r3 (Builder delta3 item 2; X delta3 review rec. 2, A 01:20): on a phone route, a signed request (well-formed
   // browser proof) refused by the Identity checks (admitRemote, proof verification, ticket.valid()) or whose session is
   // over by the time of the refusal answers 401 ZEROOS-IDENTITY-001 (same shape as the other identity refusals) so the
   // phone signs out. Not while Identity is transiently unable to answer (not ready, latched, restoring, mid-change for
   // that person): those keep the session. Ruling R-1 (A 02:12, X REVIEW-builder-rb3-delta4 option a): a request whose
   // cookie names a LIVE session but whose proof is missing, malformed or wrong gets the same 401. An unsigned request
   // without a live session (Next6 step02 contract), every other refusal, permission included, and every
   // Host/Origin/guard refusal stays the opaque 403.
   // rb3-r1 (AppArchitect 14:21 CET, R1): a proof signed by the live session's own key but refused (outside the 30 s
   // window, a reused nonce, a claimed body digest that is not the body sent) is NOT a sign-out: 401 ZEROOS-IDENTITY-005
   // with a Date header (the server's clock, so the phone can see the skew); the session is left untouched. A signature
   // that does not verify (another URL or body signed, or a wrong browser key: indistinguishable) keeps 001, as does an
   // invalid, ended, revoked, timed-out or revision-changed session (re-checked here: live at refusal time and now).
   else if(p3&&phoneRoute){
    const state=identity.deviceSessionState(handle,presented);
    if(proofWindow!==null&&state==='live'){res.setHeader('Date',new Date().toUTCString());send(401,{ok:false,code:IDENTITY_PROOF_REFUSED_CODE,error:{message:proofWindow==='clock'?IDENTITY_PROOF_CLOCK_COPY:'Personal request unavailable.'}});}
    else if((state==='live'||state==='ended')&&(signedPhone&&(identityRefused||state==='ended'||ticket!==null&&!ticket.valid())||!signedPhone&&proofRefused&&state==='live'))send(401,{ok:false,code:'ZEROOS-IDENTITY-001',error:{message:'Sign in again.'}});
    else send(403,{ok:false,error:{message:'Personal request unavailable.'}});
   }
   else if(phoneRoute&&proofWindow!==null&&!identity.remoteIdentityTransient(presented)&&identity.remoteSessionLive(presented)){res.setHeader('Date',new Date().toUTCString());send(401,{ok:false,code:IDENTITY_PROOF_REFUSED_CODE,error:{message:proofWindow==='clock'?IDENTITY_PROOF_CLOCK_COPY:'Personal request unavailable.'}});}
   else if(phoneRoute&&!identity.remoteIdentityTransient(presented)&&(signedPhone&&(identityRefused||ticket!==null&&!ticket.valid()||identity.remoteSessionEnded(presented))||!signedPhone&&proofRefused&&identity.remoteSessionLive(presented)))send(401,{ok:false,code:'ZEROOS-IDENTITY-001',error:{message:'Sign in again.'}});
   else send(403,{ok:false,error:{message:'Personal request unavailable.'}});
  }
  finally{clearTimeout(deadline);rootLease?.();ordinary?.release();ticket?.release();if(counted)pending--;if(replyCounted)replyPending--;if(deletionStatusCounted)deletionStatusPending--;if(anonymousCounted)anonymousPending--;if(enrollmentCounted)enrollmentPending--;req.off('aborted',dropped);res.off('close',dropped);}
 };
}
/** 69169 B5: reply for a refused invitation on a phone's /enroll/begin. */
export const P3_INVITATION_REFUSED_CODE='ZEROOS-ENROLL-401',P3_INVITATION_REFUSED_COPY="This invitation isn't working. Contact your Admin.";
export function createPrivateServer(identity:IdentityRuntime,binding:RequiredRootBinding,assets:PersonalAssets,replyProvider?:PersonalReplyProvider,associatedApps:AssociatedApps|undefined=undefined,imageEngine?:PersonalImageEngine){
 // The default keeps createPrivateServer.length at 4 (Infra h04 mirrors the 4-parameter call shape).
 // L-1: the header is trusted only while this server is bound to a unix path (server.address() is a string); TCP never.
 const personal=createPrivateHandler(identity,binding,assets,replyProvider,{peer:'private-socket',imageEngine,unixBinding:()=>typeof server.address()==='string'});
 // Connection09 W61: undefined apps returns the Personal handler itself (no association route, byte-identical behaviour).
 const server:http.Server=http.createServer({maxHeaderSize:8192},withAssociation(personal,identity.privateAuthority,associatedApps));
 server.requestTimeout=15_000;server.headersTimeout=10_000;server.keepAliveTimeout=1000;server.maxRequestsPerSocket=64;
 server.on('upgrade',(_req,socket)=>socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));
 server.on('connect',(_req,socket)=>socket.destroy());return server;
}
