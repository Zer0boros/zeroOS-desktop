import {qualificationConfigurationDirectory} from './qualification.js';
import {readP3InvitationCustody} from './p3InvitationCustody.js';
import {createP3NodeRemoval,p3NodeRemovalEnabled} from './p3NodeRemoval.js';
import {attachP3NetworkSource,type P3NetworkSource} from './p3NetworkStatus.js';
import type {InvitationProvider} from './p3InvitationProvider.js';
import {roleBoundPersonalText} from './roleModels.js';
import {checkPersonalChatContext,setPersonalPreparation,withPersonalRecall,requireRecallAtPublication} from './chatRequests.js';
import {withKnowledgePublication} from './knowledge.js';
import {personalReplyWithKnowledge,type KnowledgeText} from './sharedKnowledge.js';
import {phoneWindowedPersonalText} from './phonePromptWindow.js';
import type {PersonalReplyProvider} from './privateListener.js';
/** Real entry composition: one runtime shared by local controls and private content. */
import {createIdentityRuntime,readIdentityCheckpoint} from './identity.js';
import {loadP3Artifacts} from './p3Artifacts.js';
import {P3ArtifactUnavailable} from './p3NativePeer.js';
import {hasP3Custody,readP3Custody,p3CustodyPaths,P3CustodyUnavailable,type P3CustodyView} from './p3Custody.js';
import {createP3LeafRenewal} from './p3LeafRenewal.js';
import {runP3Setup} from './p3Setup.js';
import type {HostEntry} from './hostEntry.js';
import type {RequiredRootBinding} from './identitySelection.js';
import {loadPersonalSelection} from './personalPreview.js';
import {stagedApiTransport} from './maintenanceApiStartup.js';
import {composePrivateAccess} from './privateAccess.js';
import {combinePrivateAccess} from './privateAccessGroup.js';
import type {P3ApplicationInput} from './p3Application.js';
import type {AIRuntimeMessage,AIRuntimeReply} from './mlxRuntime.js';
import type {ChatReply} from '../shared/contracts/chatRequest.js';
import {PersonalRuntimeUnavailableError,type PersonalPhase} from '../shared/contracts/personalReply.js';
type PersonalText=(messages:AIRuntimeMessage[],signal:AbortSignal,check:()=>void,phase?:PersonalPhase,onPreview?:import('../shared/contracts/publicPreview.js').PreviewSink)=>Promise<AIRuntimeReply>;
/** RB3 phone phase 2: the isolation interface point for installed replies. Data isolation is SetupScriptEngineer's lane; this lane
 * only defines the point. A hook receives the bound data root (it must read only from it) and the same per-request check. */
/** live-typing-1: the hook's personalText takes `typing` (4th): true only when the reply is published exactly as generated. */
export type InstalledReplyKnowledge=(input:{messages:AIRuntimeMessage[];signal:AbortSignal;check:()=>void;personalText:KnowledgeText;root:string;atPublication?:(check:()=>Promise<void>)=>void})=>Promise<ChatReply>;
/** Default hook (owner requirement, 31 Oct, relayed by the lead, AppArchitect: every device and every user has access to
 * shared knowledge): every signed-in person on every device gets the Mac's shared knowledge SOURCES. What is read, and from which bound root,
 * is decided by sharedKnowledge.ts (the isolation lane); admin conversations never cross over (Owner decision covers admin chats only); Projects, Memory and Recall never cross over
 * (the lead's call, AppArchitect: an architecture decision, not an Owner ruling). */
export const installedSharedKnowledge:InstalledReplyKnowledge=({messages,signal,check,personalText,atPublication})=>personalReplyWithKnowledge(messages,signal,check,personalText,atPublication);
/** Installed production replies. Gate: the frozen schema-3 profile flag as selected through the backend pin
 * (binding.selection.personalAccess.personalReplies) AND the verified access package; never the marker alone. Model readiness is
 * decided per request by the listener (beginAIRequest/canAcceptAIRequests, 503 'Personal model is not ready.'). */
export function installedReplyProvider(binding:RequiredRootBinding|null,access:{kind?:'access';personalReplies:boolean;assertCurrent:()=>void},personalText:PersonalText|undefined,knowledge:InstalledReplyKnowledge=installedSharedKnowledge):PersonalReplyProvider|undefined{
 if(access.kind!=='access'||access.personalReplies!==true||binding?.selection.scope!=='production'||binding.selection.personalAccess?.personalReplies!==true)return undefined;
 const root=binding.selection.root;
 return async(signal,context)=>{
  const check=()=>{access.assertCurrent();checkPersonalChatContext(context);context.checkPromptFilter?.();};check();
  if(!personalText)throw new PersonalRuntimeUnavailableError();
  // better-chats-1 (3): the prompt is the newest history that fits 16k tokens (storage unchanged); Recall, then Knowledge, are dropped before a too-long message is refused.
  // live-typing-1: live typing (and partial text kept on Stop) only for a reply published exactly as generated.
  const windowed=phoneWindowedPersonalText(checkPersonalChatContext(context),turns=>withPersonalRecall(context,turns),(m,typing)=>personalText(m,signal,check,(starting,reason)=>setPersonalPreparation(context,starting,reason),typing===true?context.publicPreview:undefined));
  const messages=windowed.messages;
  // Audit R7 (recheck e6ff190): whatever hook answers, only a confirmed eos/length completion is ever published.
  const reply=await knowledge({messages,signal,check,personalText:(messages,_signal,_check,typing)=>windowed.personalText(messages,typing),root,atPublication:verify=>requireRecallAtPublication(context,verify,withKnowledgePublication)});
  if(reply.ok!==true||(reply.completionReason!=='eos'&&reply.completionReason!=='length'))throw Error('Personal completion unconfirmed.');
  return reply;
 };
}
/** 69167 L1 / CR LOW-B (ios1112): the two phone-link reads Identity uses. `phoneLinkReady` is the validating gate
 *  (mint/publish/deliver); `phoneLinkStatus` is observation only (status/capability reads) and never calls ready(). */
export function p3PhoneLinkGates(resource:()=>{ready():boolean;readiness():string}|undefined){
 return {phoneLinkReady:()=>resource()?.ready()===true,phoneLinkStatus:()=>resource()?.readiness()==='ready'};
}
/** 69169 deletion audit log: `<workspace>/.zeroos/deletion-audit.jsonl` (the bound configuration directory). Unresolvable
 *  while Identity is enabled = null, which refuses removals (reason=audit-write) rather than skipping the log. */
function deletionAuditDirectory(binding:RequiredRootBinding|null,qualification:{root:string}|null):string|null|undefined{
 if(binding)return binding.selection.configurationDirectory;
 if(!qualification)return undefined;
 try{return qualificationConfigurationDirectory();}catch{return null;}
}
export async function composeApplicationIdentity(binding:RequiredRootBinding|null,qualification:{root:string}|null,hostEntry:HostEntry,release?:string,options:{personalReplies?:true;installedKnowledge?:InstalledReplyKnowledge;p3?:P3ApplicationInput}={}){
 // RB3 phone phase 1: the disposable preview OR the installed production access (exactly one); text and Projects only on access.
 const preview=stagedApiTransport()?.localMaintenance?null:loadPersonalSelection(binding,release);
 if(options.personalReplies&&(!preview||'kind' in preview))throw Error('Real replies require an explicitly selected preview.');
 if(options.p3&&(!binding||!preview))throw Error('P3 requires existing selected Personal access.');
 let leafRenewal:ReturnType<typeof createP3LeafRenewal>|undefined;
 let persisted:ReturnType<typeof readP3Custody>|undefined,p3Status:P3CustodyView|undefined,selectedStoreId:string|undefined,persistedArtifacts:Awaited<ReturnType<typeof loadP3Artifacts>>|undefined;
 if(binding&&preview&&hasP3Custody(binding)){
  if(options.p3)throw Error('Explicit P3 input cannot override persisted custody.');
  binding.assertRoot(binding.selection.root);preview.assertCurrent();
  let checkpoint:Awaited<ReturnType<typeof readIdentityCheckpoint>>=null;
  try{checkpoint=await readIdentityCheckpoint(binding.selection.root);}catch{/* Actual single open below owns canonical unavailable state. */}
  binding.assertRoot(binding.selection.root);preview.assertCurrent();
  if(checkpoint){
   selectedStoreId=checkpoint.store.storeId;
   try{const artifacts=await loadP3Artifacts(binding,release??(binding.selection.personalAccess??binding.selection.personalPreview)!.release);
    if(!artifacts)p3Status={state:'unavailable'};else{persistedArtifacts=artifacts;
     // Option A: renew a leaf within 30 days of its end (or already ended) before custody is read, so a Mac that was
     // off through the end date serves a fresh leaf from the same CA on this start. Failure keeps the current leaf.
     const slot=p3CustodyPaths(binding,selectedStoreId).slot;
     leafRenewal=createP3LeafRenewal({slot,renew:()=>runP3Setup(artifacts.setup,{operation:'renew-leaf',directory:slot})});await leafRenewal.check();
     persisted=readP3Custody(binding,selectedStoreId,artifacts);if(persisted)p3Status=persisted.view;}
   }catch(error){if(!(error instanceof P3CustodyUnavailable)&&!(error instanceof P3ArtifactUnavailable))throw error;p3Status={state:'unavailable'};}
  }else p3Status={state:'unavailable'};
 }
 const input=options.p3??persisted?.input;
 let p3:ReturnType<typeof import('./p3Application.js')['prepareP3Application']>|undefined;
 if(input){const {prepareP3Application,P3ApplicationUnavailable}=await import('./p3Application.js');
  try{p3=prepareP3Application(input,binding!,preview!);}catch(error){if(!persisted||!(error instanceof P3ApplicationUnavailable))throw error;p3Status={state:'unavailable'};}
 }
 let invitationProvider:InvitationProvider|null=null;
 let providerView:import('./p3InvitationCustody.js').P3ProviderView|undefined;
 // 69169 N2: OFF unless ZEROOS_P3_REMOVE_TAILNET_NODE=1; off adds no option, so phone removal is exactly unchanged.
 const removedPhoneNode=p3&&p3NodeRemovalEnabled()?createP3NodeRemoval({provider:()=>invitationProvider}):undefined;
 const identity=createIdentityRuntime({invitationProvider:()=>invitationProvider,...(removedPhoneNode?{selfDeleteNodeRemoval:true,removedPhoneNode:(stableId:string)=>{void removedPhoneNode(stableId);}}:{}),...p3PhoneLinkGates(()=>p3?.resource),...(p3?{deviceKeyAuthority:p3.resource.authority}:{}),directory:binding?`${binding.selection.root}/identity`:qualification?`${qualification.root}/identity`:null,deletionAuditDirectory:deletionAuditDirectory(binding,qualification),listenerAudience:'host-local',remotePreview:preview!==null,...(preview?{privateAuthority:preview.authority}:{}),assertRemoteScope:preview?.assertCurrent,assertStartupMediaScope:binding?.selection.scope==='production'?()=>binding.assertRoot(binding.selection.root):undefined,assertRemotePublicationScope:preview?.assertPublicationCurrent,hostEntryAuthority:hostEntry,nativeConfirmation:hostEntry,reviewTtlMs:120000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}}});
 let privateAccess:ReturnType<typeof composePrivateAccess>|undefined;
 try {
 if(binding||qualification)await identity.open();
 if(persisted){
  binding!.assertRoot(binding!.selection.root);preview!.assertCurrent();
  let current=identity.state==='ready'&&identity.snapshot()?.storeId===selectedStoreId;
  if(current)try{persisted.check();}catch(error){if(!(error instanceof P3CustodyUnavailable)&&!(error instanceof P3ArtifactUnavailable))throw error;current=false;}
  if(!current){await p3?.resource.stop();p3=undefined;p3Status={state:'unavailable'};}
 }
 if(p3&&persisted?.view.state==='configured'&&persistedArtifacts&&binding&&identity.state==='ready'&&identity.snapshot()?.storeId===selectedStoreId){
  try{const read=readP3InvitationCustody(binding,selectedStoreId!,persisted,persistedArtifacts);invitationProvider=read.provider;providerView=read.view;}catch{providerView={state:'unavailable'};/* Missing/malformed optional credentials disable invites, never existing sign-in. */}
 }
 let provider:PersonalReplyProvider|undefined;
 // RB3 phone phase 2: the installed build gets its own provider; shared knowledge sources by default (installedSharedKnowledge).
 if(preview&&'kind' in preview)provider=installedReplyProvider(binding,{kind:'access',personalReplies:preview.personalReplies,assertCurrent:preview.assertCurrent},roleBoundPersonalText('chat'),options.installedKnowledge);
 else if((options.personalReplies===true||preview?.personalReplies===true)&&preview)provider=async(signal,context)=>{
  const check=()=>{preview.assertCurrent();checkPersonalChatContext(context);context.checkPromptFilter?.();};check();
  // N106 A: phone replies use the configured Chat role, never the fixed worker.
  const personalText=roleBoundPersonalText('chat');
  const windowed=phoneWindowedPersonalText(checkPersonalChatContext(context),turns=>withPersonalRecall(context,turns),(m,typing)=>personalText(m,signal,check,(starting,reason)=>setPersonalPreparation(context,starting,reason),typing===true?context.publicPreview:undefined));
  // RB3 L4: shared knowledge from all active sources; only the {sharedKnowledge:true} flag leaves the server.
  return personalReplyWithKnowledge(windowed.messages,signal,check,(messages,_signal,_check,typing)=>windowed.personalText(messages,typing),verify=>requireRecallAtPublication(context,verify,withKnowledgePublication));
 };
 privateAccess=composePrivateAccess(identity,binding,preview??undefined,provider);
 p3?.bind(identity,provider);
 // 69169 N1: observation-only source for the read-only network status route (Mac admin only).
 const resource=p3?.resource,custodyView=p3Status;
 const p3Network:P3NetworkSource={resource:()=>resource,custody:()=>custodyView,provider:()=>providerView,
  invitesReady:()=>{try{invitationProvider?.check();return invitationProvider!==null&&resource?.ready()===true;}catch{return false;}},removalCleanup:()=>removedPhoneNode!==undefined,
  control:()=>resource?.control,certificateRenewal:()=>leafRenewal?.state()};
 if(leafRenewal&&persisted?.view.state==='configured')leafRenewal.start(resource?event=>resource.noteRenewal(event):undefined);
 attachP3NetworkSource(identity,p3Network);
 return {identity,privateAccess:combinePrivateAccess(privateAccess,p3?.resource),preview,...(p3?{p3Access:p3.resource}:{}),...(p3Status?{p3Status}:{})};
 }catch(error){
  if(!p3)throw error; // Preserve the existing default-path failure behavior.
  const cleanup=await Promise.allSettled([
   Promise.resolve().then(()=>p3?.resource.stop()),
   Promise.resolve().then(()=>privateAccess?.stop()),
   Promise.resolve().then(async()=>{const result=await identity.close({timeoutMs:1000});if(result!=='clean'&&result!=='disabled')throw Error('P3 composition Identity retirement unconfirmed.');}),
  ]);
  const failures=cleanup.flatMap(r=>r.status==='rejected'?[r.reason]:[]);
  if(failures.length)throw new AggregateError([error,...failures],'P3 composition failed; retirement unconfirmed.');
  throw error;
 }
}
