import {decideAndAcknowledgeCallerAccess} from './codingCallerDecision.js';
import {callerHistoryInert} from './codingCallerSettlementForms.js';
import {projectCallerActivities} from './codingCallerActivity.js';
import fs from 'node:fs/promises';
/** One backend execution owner. Runtime owns live work; Coding owns content and
 * publication; PE owns grants. Disk history is observable, never resumable. */
import {isDeepStrictEqual as equal} from 'node:util';
import * as coding from './codingAgent.js';
import * as permissions from './permissions.js';
import * as supervisor from './supervisor.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {acquireDataRootMutation} from './dataRoot.js';
import {rootIdentity,read} from './lifecycleStoreIO.js';
import {openCodingAgentSessions} from './agentSessions.js';
import {isCallerSession,type CallerRuntimeSession,type CallerGeneration,type CallerTool} from './codingCallerRuntimeForms.js';
import {callerHash,callerId,callerRequire as must,parseCallerSelection,CALLER_RESERVATION,consumeCallerReservation,type CallerSelection,type CallerRef,type CallerOutcome} from './callerContracts.js';
import {callerSubmissionSha,callerProposalSha,callerAccessDigest,type CallerExecution,type CallerAccess} from './codingCallerForms.js';
import {assertNoThreadExpiry} from './codingWorkspaceExpiryForms.js';
import {workspaceHash,workspaceScopeBlocked,workspaceScopeIsolated,workspaceWriteSettled,type WorkspaceTurn} from './codingWorkspaceForms.js';
import {workspaceRecoverySlot} from './codingWorkspaceRecoveryObservation.js';
import {nativeWorkspaceIO,retainWorkspaceLease,releaseWorkspaceLease,type WorkspaceRead} from './codingWorkspace.js';
import {decodeCallerResponse,type CallerRequest,type CallerResponse} from './codingCallerProtocol.js';
import {createCallerEvidenceReader,callerScopeId,callerEffectAuthority,observeCallerTarget} from './codingCallerEvidence.js';
import {allocateCallerContent,storedCallerAnswer,validateCallerFoundation} from './codingCallerFoundation.js';
import {runWorkspaceCallerCheck} from './codingDjob.js';
import type {WorkspaceCheckTools} from './codingWorkspaceCheckSnapshot.js';
import type {WorkspaceHelper} from './codingWorkspaceWrite.js';
import type {ModelProvider} from './modelProvider.js';
import type {AIRuntimeMessage} from './mlxRuntime.js';
export type CallerSubmit={threadId:string;expectedRevision:number;idempotencyId:string;requestText:string;selection:CallerSelection;grantIds:string[];priorEvidenceIds:string[];previousExecutionId:string|null};
export type CallerProvider=Pick<ModelProvider,'id'|'status'|'generateCaller'|'countCallerTokens'>;
export type CallerTools={writer:WorkspaceHelper;check:WorkspaceCheckTools};
export type TrustedCallerResult={callId:string;attempted:boolean;settlement:'not_started'|'confirmed'|'unknown';outcome:'ok'|'failed'|'unavailable'|'denied'|'conflict'|'cancelled'|'unknown'|'pending_access'|'stale';evidenceIds:string[];data:Record<string,unknown>};
import {callerProtocolFraming as framing} from './codingCallerPrompt.js';
class CallerEnd extends Error{constructor(readonly outcome:CallerOutcome,readonly summary:string|null=null){super(outcome);}}
/** Audit F5: settle a failed admission. Admitted (or unknowable, because the store cannot be read) fails closed with an
 *  explicit latch and keeps the leases; provably not admitted releases them. Never rejects. */
export async function settleCallerAdmissionFailure(readStore:()=>Promise<{caller?:{executions:{id:string}[]}|null}>,id:string,finish:()=>void){
 let admitted: boolean;
 try { admitted=!!(await readStore()).caller?.executions.some(x=>x.id===id); }
 catch { admitted=true; }
 if(admitted)ordinaryOperations.failFinalization('Caller admission publication incomplete.');else finish();
 return admitted;
}
export function createCodingCallerBackend(root:string,provider:CallerProvider,tools:CallerTools){
 const live=new Map<string,{sessionId:string;incarnation:string;controller:AbortController;done:Promise<void>;error:string|null}>();
 let admission=Promise.resolve();
 async function status(executionId:string){const result=await readCallerStatus(root,executionId);return {...result,live:live.has(executionId),error:live.get(executionId)?.error??null};}
 async function poll(executionId:string,cursor:string|null){const result=await pollCallerActivity(root,executionId,cursor);return {...result,state:await status(executionId)};}
 async function submit(input:CallerSubmit,continuation=false){
  let result:Awaited<ReturnType<typeof admit>>|undefined;
  const action=admission.then(async()=>{result=await admit(input,continuation);});admission=action.catch(()=>{});await action;return result!;
 }
 async function admit(input:CallerSubmit,continuation:boolean){
  const selection=parseCallerSelection(input.selection);must(provider.id===selection.provider&&provider.generateCaller&&provider.countCallerTokens,'PROVIDER_UNAVAILABLE');const ps=provider.status();must(ps.loaded&&ps.state==='ready'&&ps.model===selection.model&&ps.runtime===selection.runtime,'PROVIDER_SELECTION');
  must(supervisor.canAcceptAIRequests(),'SUPERVISOR_NOT_READY');must(typeof input.requestText==='string'&&input.requestText.length>0&&input.requestText.length<=8000&&Buffer.byteLength(input.requestText)<=16384,'OWNER_REQUEST');
  must(typeof input.idempotencyId==='string'&&input.idempotencyId.length>0&&Buffer.byteLength(input.idempotencyId)<=128,'IDEMPOTENCY');
  const before=await coding.readCodingWorkspaceStore(root);assertNoThreadExpiry(before);await (await import('./codingCallerSettlement.js')).validateCallerSettlementBindings(root,before,true);must(before.schemaVersion===5&&before.caller&&(await permissions.readCallerPermissions(root)).schemaVersion===3,'ACTIVATION_PAIR');
  const foundThread=before.threads.find(t=>t.id===input.threadId);must(foundThread,'THREAD');const thread=foundThread;
  if(thread.turns.some(u=>u.idempotencyId===input.idempotencyId))return {duplicate:true as const,stored:await storedCallerAnswer(root,{threadId:thread.id,idempotencyId:input.idempotencyId,submissionSha:callerSubmissionSha(workspaceHash(input.requestText),selection)})};
  must(!workspaceScopeIsolated(before,before.workspaces.find(w=>w.id===thread.workspaceId)!.root),'WORKSPACE_BLOCKED');
  must(thread.revision===input.expectedRevision,'THREAD_REVISION');
  const previous=input.previousExecutionId===null?before.caller.executions.filter(e=>e.threadId===thread.id).at(-1):before.caller.executions.find(e=>e.id===input.previousExecutionId&&e.threadId===thread.id);
  if(continuation)must(previous&&((previous.phase==='terminal'&&previous.publication.acknowledged&&previous.outcome!=='completed')||callerHistoryInert(before.caller,previous.id,before)),'CONTINUE_STATE');
  else if(previous)must(previous.outcome==='completed'&&previous.publication.acknowledged,'FOLLOWUP_STATE');
  if(previous?.pendingAccessId){const a=before.caller.access.find(a=>a.id===previous.pendingAccessId);must(a&&a.state!=='pending'&&a.ackDigest!==null,'ACCESS_DECISION_PENDING');}
  must(Array.isArray(input.priorEvidenceIds)&&input.priorEvidenceIds.length<=64&&new Set(input.priorEvidenceIds).size===input.priorEvidenceIds.length,'HISTORY_SELECTION');
  const priorEvidence= input.priorEvidenceIds.map(id=>{const ev=before.caller!.evidence.find(ev=>ev.id===id);must(ev&&before.caller!.executions.some(e=>e.turnId===ev.turnId&&e.threadId===thread.id),'HISTORY_EVIDENCE');return ev;});
  const authoritySignal=permissions.projectAuthoritySignal(`workspace:${root}:${thread.workspaceId}`);
  const frozen=await permissions.freezeCallerAuthorityAtRoot(root,thread.workspaceId,input.grantIds);authoritySignal.throwIfAborted();must(!workspaceScopeBlocked(before,frozen.root,thread.workspaceId),'WORKSPACE_BLOCKED');
  const controller=new AbortController(),owner=await openCodingAgentSessions(root),dataRoot=await rootIdentity(root),turnId=callerId('wu'),id=callerId('ce'),sessionId=callerId('as'),incarnation=callerId('ai');
  const slot=await workspaceRecoverySlot(turnId,tools.writer),now=Date.now();
  const e:CallerExecution={kind:'caller-execution',version:1,id,threadId:thread.id,turnId,sessionId,incarnation,selection,frozenAuthorityRef:{owner:'runtime',id:sessionId,sha256:callerHash(frozen)},previousExecutionRef:previous?{owner:'coding',id:previous.id,sha256:callerProposalSha(previous)}:null,reason:continuation?'continue':previous?'follow_up':'owner_request',phase:'admitted',outcome:null,publicAnswerRef:null,checkpointRef:null,evidenceRefs:[],pendingAccessId:null,jobIds:[],resourceIds:[],budget:{generations:0,tools:0,checks:0,pendingAccess:0,dispatchDeadline:now+900000},reservedCapacity:{...CALLER_RESERVATION},publication:{proposedOutcome:null,proposalSha:null,runtimeTerminalSha:null,acknowledged:false}};
  const turn:WorkspaceTurn={id:turnId,requestText:input.requestText,requestSha:workspaceHash(input.requestText),idempotencyId:input.idempotencyId,sessionId,state:'admitted'};
  const session:CallerRuntimeSession={roleContract:{kind:'coding-caller',version:1},id:sessionId,origin:{kind:'coding-caller-origin',version:1,dataRoot,workspaceId:thread.workspaceId,threadId:thread.id,turnId,executionId:id,requestSha:turn.requestSha,submissionSha:callerSubmissionSha(turn.requestSha,selection),incarnation},parentId:null,provider:{provider:selection.provider,model:selection.model,runtime:selection.runtime,config:{mode:selection.mode,maxTokens:selection.maxTokens,temperature:selection.temperature},selectionSha:callerHash(selection)},incarnation,lifecycle:'admitted',envelope:{principal:'local-owner',approval:'unenabled',capabilities:[{capability:'coding.caller',operation:'execute',version:1,maximum:frozen}]},calls:[],generations:[],cancelFence:false,revision:1,createdAt:now,updatedAt:now,terminalResult:null,events:[{id:callerId('ae'),order:1,kind:'ENVELOPE_ADMITTED',reason:'record_admitted',at:now,callId:null,result:null,executor:null}],budget:{...e.budget},reservedBytes:900000};
  const lease=ordinaryOperations.acquire(),release=acquireDataRootMutation();if(!lease||!release){lease?.release();release?.();throw new Error('CALLER_LIFECYCLE_ADMISSION_CLOSED');}
  retainWorkspaceLease(lease);
  let released=false,permissionFence:(()=>void)|undefined,done:Promise<void>=Promise.resolve();
  const finish=()=>{if(!released){released=true;releaseWorkspaceLease(lease);release();lease.release();}};
  const fence=()=>{controller.signal.throwIfAborted();owner.executionSignal(sessionId).throwIfAborted();authoritySignal.throwIfAborted();must(!released&&!owner.isClosing,'CALLER_FENCE');coding.assertWorkspaceDataRoot(dataRoot);permissionFence?.();};
  const check=async()=>{fence();must(equal(await rootIdentity(dataRoot.path),dataRoot)&&equal(await rootIdentity(frozen.root.path),frozen.root),'CALLER_ROOT');fence();};
  try{
   await lease.prepare();await check();
   await coding.mutateCodingWorkspaceStore(root,s=>{must(!workspaceScopeIsolated(s,frozen.root),'WORKSPACE_BLOCKED');must(s.threads.find(t=>t.id===thread.id)!.revision===input.expectedRevision&&!workspaceScopeBlocked(s,frozen.root,thread.workspaceId),'ADMISSION_CHANGED');const t=s.threads.find(t=>t.id===thread.id)!;t.turns.push(turn);t.revision++;s.caller!.executions.push(e);s.reservations.push({workspaceId:thread.workspaceId,turnId,writeIds:[],state:'active'});s.recoverySlots!.push(slot);},'prospective');
   await owner.admitCaller(session,{fence,check,settle:async()=>{controller.abort();await done;}});
   await coding.mutateCodingWorkspaceStore(root,s=>{s.caller!.executions.find(x=>x.id===id)!.phase='running';s.threads.find(t=>t.id===thread.id)!.turns.find(u=>u.id===turnId)!.state='running';});
   await owner.updateCaller(sessionId,(s,event)=>{s.lifecycle='running';event('RUNNING','execution_started');});
  }catch(error){await settleCallerAdmissionFailure(()=>coding.readCodingWorkspaceStore(root),id,finish);throw error;}
  const handle={sessionId,incarnation,controller,done:Promise.resolve(),error:null as string|null};live.set(id,handle);
  const syncBudget=async()=>{const rt=await owner.callerSnapshot(),s=rt!.sessions.find(s=>s.id===sessionId);must(isCallerSession(s),'RUNTIME');e.budget={...s.budget};await coding.mutateCodingWorkspaceStore(root,c=>{c.caller!.executions.find(x=>x.id===id)!.budget={...s.budget};});return s;};
  const content=async(ref:CallerRef)=>{const c=await coding.readCodingWorkspaceStore(root),a=c.artifacts.find(a=>a.sha256===ref.sha256);must(a&&ref.id===a.sha256,'CONTENT');const value=await read(root,a.relative);must(value!==null&&workspaceHash(value)===a.sha256,'CONTENT_BYTES');return value;};
  const signal=AbortSignal.any([controller.signal,owner.executionSignal(sessionId)]);
  const results:CallerRef[]=[],delivered=new Set<string>(input.priorEvidenceIds);
  const reader=createCallerEvidenceReader(root,e,frozen,signal,fence);
  let activeGeneration='',requestRef:CallerRef|null=null;
  const requestCall=async(family:CallerTool['family'],operation:string,ref:CallerRef,callId=callerId('ac'))=>owner.updateCaller(sessionId,(s,event)=>{must(s.lifecycle==='running'&&s.calls.length<15&&s.calls.every(c=>c.settlement==='confirmed'),'TOOL_ADMISSION');const c:CallerTool={id:callId,token:callerId('ct'),generationId:activeGeneration,family,operation,requestRef:ref,requestSha:ref.sha256,authorityRef:e.frozenAuthorityRef,dispatch:'not_attempted',settlement:'pending',resultRef:null,resultSha:null,reason:'trusted_broker',executor:null};s.calls.push(c);s.budget.tools++;if(family==='ACCESS')s.budget.pendingAccess++;event('REQUESTED','call_requested',c.id);return c;});
  const attempt=async(callId:string)=>owner.updateCaller(sessionId,(s,event)=>{const c=s.calls.find(c=>c.id===callId)!;must(c.dispatch==='not_attempted'&&c.settlement==='pending','TOOL_ATTEMPT');c.dispatch='attempted';event('ATTEMPTED','execution_started',c.id);});
  const settle=async(callId:string,ref:CallerRef|null)=>owner.updateCaller(sessionId,(s,event)=>{const c=s.calls.find(c=>c.id===callId)!;must(c.settlement==='pending','TOOL_SETTLEMENT');c.settlement=ref?'confirmed':'unknown';c.resultRef=ref;c.resultSha=ref?.sha256??null;event(ref?'COMPLETED':'UNKNOWN',ref?'canonical_result':'process_interrupted',c.id);});
  const writer=nativeWorkspaceIO({root,turn,maximum:frozen,id:sessionId,controller,recoverySlot:slot,input:{helper:tools.writer},fence,checkpoint:async(op,relative)=>{fence();permissionFence=await callerEffectAuthority(root,frozen,op,relative);fence();},owned:work=>owner.trackCallerCheck(sessionId,work),charge:(s,artifacts)=>{const ex=s.caller!.executions.find(x=>x.id===id)!;consumeCallerReservation(ex.reservedCapacity,artifacts.reduce((n,a)=>n+a.bytes,0),artifacts.length);},owner:{checkWorkspaceCallAdmission:async()=>{fence();must((await syncBudget()).calls.length<15,'TOOL_BUDGET');},requestWorkspaceCall:async(_id,callId,op)=>{must(requestRef,'EDIT_REQUEST');await requestCall('EDIT',op,requestRef,callId);return;},attemptWorkspaceCall:async(_id,callId)=>{await attempt(callId);return;},settleWorkspaceCall:async(_id,callId,receipt)=>{await settle(callId,receipt?{owner:'coding',id:receipt.referenceId,sha256:receipt.sha256}:null);return;}}});
  async function broker(request:CallerRequest):Promise<TrustedCallerResult>{
   fence();if(Date.now()>=e.budget.dispatchDeadline)throw new CallerEnd('budget_exhausted');
   if(request.family==='CHECK'){
    must(request.snapshotId===null,'CHECK_SNAPSHOT_HANDLE_UNAVAILABLE');const result=await runWorkspaceCallerCheck(root,{executionId:id,generationId:activeGeneration,profileId:request.profileId,checkKind:request.checkKind},tools.check,{signal});await syncBudget();
    const s=await owner.callerSnapshot(),rt=s!.sessions.find(s=>s.id===sessionId);must(isCallerSession(rt),'RUNTIME');const call=rt.calls.at(-1);must(call?.family==='CHECK','CHECK_CALL');
    return {callId:call.id,attempted:call.dispatch==='attempted',settlement:call.settlement==='unknown'?'unknown':call.dispatch==='not_attempted'?'not_started':'confirmed',outcome:result.status==='CONFIRMED_PASSED'?'ok':result.status==='UNKNOWN'?'unknown':'failed',evidenceIds:[],data:{jobId:result.job?.id??null,status:result.status,resultRef:call.resultRef}};
   }
   if(request.family==='EDIT'){
    await callerEffectAuthority(root,frozen,request.op,request.relativePath);
    let prior:WorkspaceRead|undefined;
    if(request.op==='edit'){
     const c=await coding.readCodingWorkspaceStore(root),ev=c.caller!.evidence.find(x=>x.id===request.beforeEvidenceId);must(ev&&delivered.has(ev.id)&&ev.source.relative===request.relativePath&&ev.source.sha256===request.expectedSha256&&ev.extraction.kind==='text'&&ev.coverage.kind==='byte-range'&&ev.source.size<=262144,'BEFORE_EVIDENCE');
     const pages=c.caller!.evidence.filter(x=>delivered.has(x.id)&&equal(x.source,ev.source)&&equal(x.extraction,ev.extraction)).sort((a,b)=>a.coverage.start-b.coverage.start);let end=0,text='';for(const page of pages){if(page.coverage.start!==end)continue;text+=await content(page.contentRefs[0]);end=page.coverage.end;}must(end===ev.coverage.total&&workspaceHash(text)===ev.source.sha256,'BEFORE_INCOMPLETE');
     // Native helper performs its own current before-image check at publication.
     prior={text,sha256:ev.source.sha256,dev:ev.source.dev,ino:ev.source.ino,size:ev.source.size,mode:(await fs.lstat(frozen.root.path+'/'+request.relativePath)).mode};
    }
    const write=await writer.writeFile(request.op,request.relativePath,request.text,prior);await syncBudget();
    return {callId:write.callId,attempted:!write.notStarted,settlement:write.state==='unknown'?'unknown':write.notStarted?'not_started':'confirmed',outcome:write.state==='conflict'||write.state==='not_applied'&&!write.notStarted?'conflict':write.state==='unknown'?'unknown':write.notStarted?'unavailable':'ok',evidenceIds:[],data:{writeId:write.id,state:write.state,newSha256:write.newSha256}};
   }
   if(request.family==='ACCESS'){
    const target=await observeCallerTarget(frozen.root,request.target.relative);must(equal(target,request.target),'ACCESS_TARGET');
    const pe=await permissions.readCallerPermissions(root),callId=callerId('ac'),accessId=callerId('ca');
    const immutable={kind:'caller-access' as const,version:1 as const,id:accessId,threadId:thread.id,turnId,executionId:id,callId,target,extent:request.extent,operation:request.operation,profileId:request.profileId,reason:request.reason,sourcePeRevision:pe.revision!};
    const a:CallerAccess={...immutable,requestDigest:callerAccessDigest(immutable),state:'pending',decisionRef:null,ackDigest:null};
    const c=await requestCall('ACCESS','propose',{owner:'coding',id:a.id,sha256:a.requestDigest},callId);
    fence();
    await coding.mutateCodingWorkspaceStore(root,s=>{s.caller!.access.push(a);s.caller!.executions.find(x=>x.id===id)!.pendingAccessId=a.id;});
    const result:TrustedCallerResult={callId:c.id,attempted:false,settlement:'not_started',outcome:'pending_access',evidenceIds:[],data:{requestId:a.id}};
    const ref=await allocateCallerContent(root,id,JSON.stringify(result),'caller-evidence');await settle(c.id,ref);await syncBudget();return result;
   }
   const c=await requestCall('READ',request.op,requestRef!);let result:TrustedCallerResult;
   try{const {evidence,data}=await owner.trackCallerCheck(sessionId,()=>reader.read(request,c.id,()=>attempt(c.id))); delivered.add(evidence.id);result={callId:c.id,attempted:true,settlement:'confirmed',outcome:'ok',evidenceIds:[evidence.id],data:{...Object.fromEntries(Object.entries(data).filter(([key])=>key!=='text'&&key!=='entries')),evidence,contentRef:evidence.contentRefs[0]}};}
   catch(error){const code=await coding.readCodingWorkspaceStore(root);if(code.caller!.resources.some(r=>r.turnId===turnId&&r.state==='unknown'))throw new CallerEnd('interrupted_uncertain');const state=await owner.callerSnapshot(),rt=state!.sessions.find(s=>s.id===sessionId);must(isCallerSession(rt),'RUNTIME');const attempted=rt.calls.find(call=>call.id===c.id)!.dispatch==='attempted',message=error instanceof Error?error.message:'READ_UNAVAILABLE';result={callId:c.id,attempted,settlement:attempted?'confirmed':'not_started',outcome:signal.aborted?'cancelled':message.includes('STALE_CURSOR')||message.includes('SOURCE_CHANGED')?'stale':'denied',evidenceIds:[],data:{code:signal.aborted?'READ_CANCELLED':message}};}
   must(Buffer.byteLength(JSON.stringify(result))<=24576,'TRUSTED_RESULT_SIZE');const ref=await allocateCallerContent(root,id,JSON.stringify(result),'caller-evidence');await settle(c.id,ref);await syncBudget();return result;
  }
  async function publish(outcome:CallerOutcome,response?:Extract<CallerResponse,{type:'FINAL'|'CONTINUATION_NEEDED'}>){
   const s=await syncBudget(),c=await coding.readCodingWorkspaceStore(root);must(!c.caller!.checkRecoveries.some(r=>r.sources.runtimeSession.id===sessionId),'RECOVERY_SOURCE_IMMUTABLE');
   const unresolved:CallerRef[]=[...s.generations.filter(g=>g.settlement==='unknown'||g.settlement==='pending'||g.tokenAdmission.counterSettlement==='unknown').map(g=>g.recipeRef),...s.calls.filter(c=>c.settlement!=='confirmed').map(c=>c.requestRef),...c.caller!.resources.filter(r=>r.turnId===turnId&&r.state!=='released').map(r=>({owner:'coding' as const,id:r.id,sha256:callerHash(r)}))];
   if(outcome==='completed'){fence();must(s.generations.at(-1)?.responseKind==='FINAL'&&s.generations.every(g=>g.settlement==='returned')&&s.calls.every(c=>c.settlement==='confirmed')&&unresolved.length===0&&c.writes.filter(w=>w.turnId===turnId).every(w=>workspaceWriteSettled(w)&&!['unknown','conflict'].includes(w.state)),'COMPLETION_UNCONFIRMED');}
   const answer=outcome==='completed'&&response?.type==='FINAL'?await allocateCallerContent(root,id,response.text,'caller-text',true):null;
   const summary=response?.type==='CONTINUATION_NEEDED'?await allocateCallerContent(root,id,response.summary,'caller-text',true):null;
   const checkpoint=answer?null:await allocateCallerContent(root,id,JSON.stringify({reason:response?.type==='CONTINUATION_NEEDED'?'model_requested':outcome,summaryRef:summary,completedEvidenceRefs:c.caller!.executions.find(x=>x.id===id)!.evidenceRefs,unresolvedRefs:unresolved,nextAction:unresolved.length?'recovery':outcome==='awaiting_access'||outcome==='stopped'||outcome==='budget_exhausted'?'continue':outcome==='context_limit'||outcome==='unavailable'?'select_model':'none'}),'caller-evidence',true);
   await coding.mutateCodingWorkspaceStore(root,c=>{const ex=c.caller!.executions.find(x=>x.id===id)!;ex.phase='settling';ex.publicAnswerRef=answer;ex.checkpointRef=checkpoint;ex.publication.proposedOutcome=outcome;ex.publication.proposalSha=callerProposalSha(ex);});
   const proposal=(await coding.readCodingWorkspaceStore(root)).caller!.executions.find(x=>x.id===id)!;
   const terminal={executionId:id,outcome,codingProposalSha:proposal.publication.proposalSha!,publicAnswerRef:answer,checkpointRef:checkpoint,unresolvedRefs:unresolved,counters:{...proposal.budget}};
   await owner.updateCaller(sessionId,(v,event)=>{v.terminalResult=terminal;v.reservedBytes=0;if(v.lifecycle==='cancelling'){v.lifecycle='cancelled';event('CANCEL_SETTLED','cancel_settled');}else{v.lifecycle='completed';event('SESSION_COMPLETED','canonical_result');}});
   await coding.mutateCodingWorkspaceStore(root,c=>{const ex=c.caller!.executions.find(x=>x.id===id)!;ex.phase='terminal';ex.outcome=outcome;ex.publication.runtimeTerminalSha=callerHash(terminal);ex.publication.acknowledged=true;ex.reservedCapacity.released=unresolved.length===0;const u=c.threads.find(t=>t.id===thread.id)!.turns.find(u=>u.id===turnId)!;u.state=outcome==='completed'?'completed':unresolved.length?'unknown':'stopped';const r=c.reservations.find(r=>r.turnId===turnId)!;r.state=unresolved.length?'blocked':'released';});
   if(unresolved.length===0)finish();else ordinaryOperations.failFinalization('Caller unresolved work retained.');
  }
  async function loop(){
   try{
    for(let index=1;index<=16;index++){
     fence();if(Date.now()>=e.budget.dispatchDeadline)throw new CallerEnd('budget_exhausted');
     activeGeneration=callerId('gg');const token=callerId('ct'),history=before.caller!.executions.filter(x=>x.threadId===thread.id&&x.publication.acknowledged&&x.publicAnswerRef).slice(-8);
     const refs=[...history.map(x=>x.publicAnswerRef!),...priorEvidence.flatMap(x=>x.contentRefs),...results];must(refs.length<=64,'CONTEXT_REFS');
     const recipe={kind:'caller-context-recipe',version:1,threadId:thread.id,turnId,executionId:id,generationId:activeGeneration,token,framing:'caller-protocol/v1',ownerRequestRef:{owner:'coding',id:turnId,sha256:turn.requestSha},orderedRefs:refs,omittedHistoryIds:before.caller!.executions.filter(x=>x.threadId===thread.id&&!history.includes(x)).map(x=>x.id),selectionSha:callerHash(selection)};
     must(Buffer.byteLength(JSON.stringify(recipe))<=32768,'CONTEXT_RECIPE');const recipeRef=await allocateCallerContent(root,id,JSON.stringify(recipe),'caller-evidence');
     const messages:AIRuntimeMessage[]=[{role:'system',content:framing+'\nCurrent generation token: '+token+'\nFrozen scopes: '+JSON.stringify(frozen.grants.map(g=>({grantId:g.grant.id,scopes:g.grant.scopes.map((s,i)=>({...s,id:callerScopeId(g.grant.id,s,i)})),operations:g.grant.operations,profiles:'checkProfiles' in g.grant?g.grant.checkProfiles.map(p=>p.id):[]})))},{role:'user',content:input.requestText}];
     for(const ev of priorEvidence){must(ev.source.rootRef.id===frozen.workspaceId,'HISTORY_ROOT');await callerEffectAuthority(root,frozen,'read',ev.source.relative);}
     for(const ref of refs)messages.push({role:'user',content:await content(ref)});
     if(Buffer.byteLength(JSON.stringify(messages))>131072)throw new CallerEnd('context_limit');
     const g:CallerGeneration={id:activeGeneration,index,recipeRef,recipeSha:recipeRef.sha256,wireSha:workspaceHash('not-dispatched'),providerSelectionSha:callerHash(selection),dispatch:'not_attempted',settlement:'pending',responseSha:null,responseKind:null,responseRef:null,tokenAdmission:{counterRequestId:callerId('tc'),counterDispatch:'not_attempted',counterSettlement:'pending',inputTokens:null,capacity:null,outputReserve:selection.maxTokens,wireBytes:0,templateIdentity:null},startedAt:Date.now(),settledAt:null};
     await owner.updateCaller(sessionId,(s)=>{s.generations.push(g);s.budget.generations++;});await syncBudget();
     const counted=await owner.trackCallerCheck(sessionId,async()=>{fence();await owner.updateCaller(sessionId,s=>{s.generations.at(-1)!.tokenAdmission.counterDispatch='attempted';});return provider.countCallerTokens!(messages,selection,signal);});
     if(Number.isSafeInteger(counted.promptTokens)&&counted.promptTokens>=0)await owner.updateCaller(sessionId,s=>{const t=s.generations.at(-1)!.tokenAdmission;t.counterSettlement='confirmed';t.inputTokens=counted.promptTokens;t.capacity=Number.isSafeInteger(counted.contextWindowTokens)&&counted.contextWindowTokens!>=0?counted.contextWindowTokens!:null;});
     fence();
     if(!Number.isSafeInteger(counted.promptTokens)||!Number.isSafeInteger(counted.contextWindowTokens)||counted.promptTokens<0||counted.promptTokens+selection.maxTokens>counted.contextWindowTokens!)throw new CallerEnd('context_limit');
     // Conservatively bound the entire known prompt to the accepted selected-
     // evidence token ceiling; the deeper capacity matrix remains Run36.
     if(counted.promptTokens>24576)throw new CallerEnd('context_limit');
     let wire:string|null=null,dispatched=false;
     const reply=await owner.trackCallerCheck(sessionId,()=>provider.generateCaller!(messages,selection,signal,{inspectWire:value=>{must(typeof value==='string'&&Buffer.byteLength(value)<=131072&&!dispatched,'WIRE');wire=value;},beforeDispatch:async()=>{fence();must(wire!==null&&!dispatched,'WIRE_HOOK');await owner.updateCaller(sessionId,(s,event)=>{const current=s.generations.at(-1)!;current.wireSha=workspaceHash(wire!);current.tokenAdmission.wireBytes=Buffer.byteLength(wire!);current.dispatch='attempted';event('MODEL_REQUESTED','call_requested');});dispatched=true;fence();},contextAdmission:{beforeDispatch:async()=>{fence();},settled:()=>{}}}));
     must(dispatched,'PROVIDER_REPLY_DISPATCH');
     // Receipt is known before a later Stop/authority fence. No tool is admitted here.
     await owner.updateCaller(sessionId,(s,event)=>{const g=s.generations.at(-1)!;g.settlement='protocol_failed';g.responseSha=workspaceHash(reply.text);g.settledAt=Date.now();event('MODEL_RETURNED','canonical_result');});
     must(dispatched&&reply.provider===selection.provider&&reply.model===selection.model&&reply.runtime===selection.runtime&&reply.mode===selection.mode,'PROVIDER_REPLY_IDENTITY');
     let response:CallerResponse;try{response=decodeCallerResponse(reply.text,token,[...delivered],index===16);}catch(error){if(error instanceof Error&&error.message==='CALLER_BUDGET_FINAL_ONLY')throw new CallerEnd('budget_exhausted');throw error;}
     // Raw response/private fields are never stored. EDIT replacement occurs once.
     let normalized:unknown=response;
     if(response.type==='CALL'&&response.request.family==='EDIT'){const {text,...request}=response.request;const replacementContentRef=await allocateCallerContent(root,id,text,'caller-evidence');normalized={kind:response.kind,version:1,type:'CALL',token:response.token,request:{...request,replacementContentRef}};}
     const responseRef=response.type==='FINAL'?await allocateCallerContent(root,id,response.text,'caller-text',true):response.type==='CONTINUATION_NEEDED'?await allocateCallerContent(root,id,response.summary,'caller-text',true):await allocateCallerContent(root,id,JSON.stringify(normalized),'caller-evidence');
     await owner.updateCaller(sessionId,(s)=>{const g=s.generations.at(-1)!;g.settlement='returned';g.responseSha=workspaceHash(reply.text);g.responseKind=response.type;g.responseRef=responseRef;g.settledAt=Date.now();});await syncBudget();fence();
     if(response.type==='FINAL'){await publish('completed',response);return;}
     if(response.type==='CONTINUATION_NEEDED'){await publish('stopped',response);return;}
     requestRef=responseRef;
     if(e.budget.tools>=15||response.request.family==='CHECK'&&e.budget.checks>=3)throw new CallerEnd('budget_exhausted');
     let result:TrustedCallerResult;
     try{result=await broker(response.request);}catch(error){if(controller.signal.aborted||owner.executionSignal(sessionId).aborted)throw error;throw new CallerEnd('failed');}
     must(Buffer.byteLength(JSON.stringify(result))<=24576,'TRUSTED_RESULT_SIZE');results.push(await allocateCallerContent(root,id,JSON.stringify(result),'caller-evidence'));if(result.evidenceIds.length){const c=await coding.readCodingWorkspaceStore(root);for(const ev of c.caller!.evidence.filter(ev=>result.evidenceIds.includes(ev.id)))results.push(...ev.contentRefs);}
     if(result.outcome==='cancelled'){await publish('stopped');return;}
     if(result.outcome==='pending_access'){await publish('awaiting_access');return;}
     if(['unknown','conflict','unavailable'].includes(result.outcome)){await publish(result.outcome==='unknown'?'interrupted_uncertain':'failed');return;}
    }
    throw new CallerEnd('budget_exhausted');
   }catch(error){
    const state=await owner.callerSnapshot(),s=state!.sessions.find(s=>s.id===sessionId);must(isCallerSession(s),'RUNTIME');
    const failure=error as {cancelled?:boolean;workerRetired?:boolean;notStarted?:boolean},retired=failure.cancelled===true||failure.workerRetired===true||failure.notStarted===true;
    const pending=s.generations.at(-1);if(pending?.settlement==='pending')await owner.updateCaller(sessionId,(v)=>{const g=v.generations.at(-1)!;g.settlement=g.dispatch==='attempted'&&!retired?'unknown':'cancelled_confirmed';g.settledAt=Date.now();if(g.tokenAdmission.counterSettlement==='pending')g.tokenAdmission.counterSettlement=g.tokenAdmission.counterDispatch==='not_attempted'||retired?'cancelled_confirmed':'unknown';});
    for(const call of s.calls.filter(c=>c.settlement==='pending'&&c.dispatch==='not_attempted'&&c.family==='ACCESS')){
     const code=await coding.readCodingWorkspaceStore(root);
     if(!code.caller!.access.some(a=>a.callId===call.id)){
      coding.assertWorkspaceDataRoot(dataRoot);
      const result:TrustedCallerResult={callId:call.id,attempted:false,settlement:'not_started',outcome:'cancelled',evidenceIds:[],data:{}};
      await settle(call.id,await allocateCallerContent(root,id,JSON.stringify(result),'caller-evidence'));
     }
    }
    if(s.calls.some(c=>c.settlement==='pending'))await owner.updateCaller(sessionId,(v,event)=>{for(const c of v.calls.filter(c=>c.settlement==='pending')){if(c.dispatch==='attempted'){c.settlement='unknown';event('UNKNOWN','process_interrupted',c.id);}else throw new Error('CALLER_UNSETTLED_UNDISPATCHED');}});
    await publish(controller.signal.aborted||owner.executionSignal(sessionId).aborted?'stopped':error instanceof CallerEnd?error.outcome:'failed');
   }
  }
  done=loop().catch(error=>{handle.error=error instanceof Error?error.message:'CALLER_PUBLICATION_UNCONFIRMED';ordinaryOperations.failFinalization('Caller required publication failed.');});handle.done=done;
  void done.then(()=>{if(released)live.delete(id);});return {duplicate:false as const,executionId:id,threadId:thread.id,turnId,sessionId,incarnation};
 }
 async function stop(target:{executionId:string;sessionId:string;incarnation:string}){
  const handle=live.get(target.executionId);if(!handle){const historical=await status(target.executionId);must(historical.sessionId===target.sessionId&&historical.incarnation===target.incarnation&&historical.outcome==='stopped'&&historical.publicationAcknowledged,'STOP_TARGET');return historical;}must(handle.sessionId===target.sessionId&&handle.incarnation===target.incarnation,'STOP_TARGET');handle.controller.abort();const owner=await openCodingAgentSessions(root);await owner.cancelCaller(target);await handle.done;return status(target.executionId);
 }
 async function decide(input:Parameters<typeof permissions.decideCallerAccess>[1]){
  return decideAndAcknowledgeCallerAccess(root,input);
 }
 return {liveTarget:(id:string)=>{const h=live.get(id);return h?{executionId:id,sessionId:h.sessionId,incarnation:h.incarnation}:null;},submit,status,poll,stop,continue:(input:CallerSubmit)=>submit(input,true),decide,wait:async(id:string)=>{await live.get(id)?.done;return status(id);},validate:()=>validateCallerFoundation(root)};
}
export type CodingCallerBackend=ReturnType<typeof createCodingCallerBackend>;

export async function readCallerStatus(root:string,executionId:string){
  const code=await coding.readCodingWorkspaceStore(root),e=code.caller?.executions.find(e=>e.id===executionId);must(e,'EXECUTION');
  const owner=await openCodingAgentSessions(root),runtime=await owner.callerSnapshot(),s=runtime?.sessions.find(s=>s.id===e.sessionId);must(isCallerSession(s),'RUNTIME');
  let answer:string|null=null;if(e.phase==='terminal'&&e.outcome==='completed'&&e.publication.acknowledged){const a=code.artifacts.find(a=>a.sha256===e.publicAnswerRef!.sha256)!;answer=await read(root,a.relative);must(answer!==null&&workspaceHash(answer)===a.sha256,'ANSWER');}
  return {executionId:e.id,threadId:e.threadId,turnId:e.turnId,sessionId:e.sessionId,incarnation:e.incarnation,phase:e.phase,outcome:e.outcome,budget:e.budget,publicationAcknowledged:e.publication.acknowledged,answer,pendingAccess:e.pendingAccessId?code.caller!.access.find(a=>a.id===e.pendingAccessId):null,live:false,error:null as string|null,runtimeRevision:s.revision};
 }
export async function pollCallerActivity(root:string,executionId:string,cursor:string|null){
  const state=await readCallerStatus(root,executionId),owner=await openCodingAgentSessions(root),runtime=await owner.callerSnapshot(),s=runtime!.sessions.find(s=>s.id===state.sessionId);must(isCallerSession(s),'RUNTIME');
  const identity=await rootIdentity(root),binding=callerHash({identity,executionId,threadId:state.threadId,sessionId:s.id,incarnation:s.incarnation});let offset=0;
  if(cursor!==null){const parts=cursor.split(':');must(parts.length===2&&parts[0]===binding&&/^\d+$/.test(parts[1]),'POLL_CURSOR');offset=Number(parts[1]);must(offset<=s.revision,'POLL_REVISION');}
  const activities=projectCallerActivities(s,state.phase,state.outcome,offset);
  must(Buffer.byteLength(JSON.stringify(activities))<=32768,'ACTIVITY_BYTES');return {state,activities,cursor:binding+':'+(activities.at(-1)?.order??offset)};
 }
