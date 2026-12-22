/** Existing decision -> durable PE -> Coding ACK -> PE prune handoff, without a provider. */
import * as coding from './codingAgent.js';import * as permissions from './permissions.js';import {callerRequire as must,callerHash} from './callerContracts.js';import {observeCallerTarget} from './codingCallerEvidence.js';import {acknowledgeCallerDecision} from './codingCallerFoundation.js';
export async function decideAndAcknowledgeCallerAccess(root:string,input:Parameters<typeof permissions.decideCallerAccess>[1]){const c=await coding.readCodingWorkspaceStore(root),a=c.caller?.access.find(a=>a.id===input.requestId);must(a,'ACCESS');const receipt=await permissions.decideCallerAccess(root,input,()=>observeCallerTarget(a.target.rootIdentity,a.target.relative));await acknowledgeCallerDecision(root,receipt);await permissions.pruneCallerDecision(root,a.id,callerHash(receipt));return receipt;}

import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {read,rootIdentity} from './lifecycleStoreIO.js';
import {parseAgentSessionStore} from './agentSessionContracts.js';
import {isCallerSession} from './codingCallerRuntimeForms.js';
import {assertNoThreadExpiry} from './codingWorkspaceExpiryForms.js';
import {observeWorkspaceRetirement} from './codingWorkspaceRecovery.js';
import {callerSettlementSources} from './codingCallerSettlementForms.js';
import {validateCallerFoundation} from './codingCallerFoundation.js';
import {callerText,callerObject} from './callerContracts.js';
import {workspaceHash} from './codingWorkspaceForms.js';
type IncidentAction='decline_access'|'complete_access';
type AccessTicket={root:Awaited<ReturnType<typeof rootIdentity>>;sessionSha:string;executionId:string;requestId:string;sourcesSha:string;decisionSha:string|null;action:IncidentAction;expires:number;confirmation?:string;result?:{duplicate:boolean;decision:'accept'|'decline'}};
const accessTickets=new Map<string,AccessTicket>();
/** Read-only evidence. The caller must separately own the Supervisor incident barrier to publish. */
export async function observeRetiredCallerAccess(root:string,executionId:string){
 must(!coding.workspaceRecoveryOwnerFailed(),'OWNER_REOPEN_REQUIRED');
 await validateCallerFoundation(root);
 const code=await coding.readCodingWorkspaceStore(root);assertNoThreadExpiry(code);
 must(code.schemaVersion===5&&code.caller,'ACCESS_INCIDENT_VERSION');
 const e=code.caller.executions.find(e=>e.id===executionId);must(e&&e.outcome!=='completed','ACCESS_INCIDENT_EXECUTION');
 const a=code.caller.access.find(a=>a.id===e.pendingAccessId),thread=code.threads.find(t=>t.id===e.threadId);
 must(a&&thread&&a.executionId===e.id&&a.threadId===thread.id&&a.turnId===e.turnId,'ACCESS_INCIDENT_REQUEST');
 const bytes=await read(root,'agent-sessions/store.json');must(bytes!==null,'ACCESS_INCIDENT_RUNTIME');
 const runtime=parseAgentSessionStore(JSON.parse(bytes)),s=runtime.sessions.find(s=>s.id===e.sessionId);
 const identity=await rootIdentity(root);coding.assertWorkspaceDataRoot(identity);
 must(isCallerSession(s)&&equal(s.origin.dataRoot,identity),'ACCESS_INCIDENT_ROOT');
 const call=s.calls.find(c=>c.id===a.callId);
 must(call&&call.family==='ACCESS'&&call.operation==='propose'&&call.requestRef.owner==='coding'&&call.requestRef.id===a.id&&call.requestRef.sha256===a.requestDigest&&call.requestSha===a.requestDigest&&equal(call.authorityRef,e.frozenAuthorityRef),'ACCESS_INCIDENT_CALL');
 const generation=s.generations.find(g=>g.id===call.generationId);must(generation&&generation.settlement==='returned'&&generation.responseKind==='CALL','ACCESS_INCIDENT_GENERATION');
 const pe=await permissions.readCallerPermissions(root);must(pe.schemaVersion===3,'ACCESS_INCIDENT_PE');
 const decision=permissions.boundCallerAccessDecision(pe,a,thread.workspaceId);
 const normal=e.phase==='terminal'&&e.outcome==='awaiting_access'&&e.publication.acknowledged;
 if(!normal){
  must(call.dispatch==='not_attempted'&&['pending','confirmed'].includes(call.settlement),'ACCESS_INCIDENT_EFFECT');
  must(!decision||decision.decision==='decline'&&decision.grantRef===null,'ACCESS_INCIDENT_ACCEPT');
  if(call.settlement==='confirmed'){
   const ref=call.resultRef,artifact=ref&&code.artifacts.find(a=>a.sha256===ref.sha256&&a.sha256===ref.id);
   must(ref&&artifact&&artifact.allocation?.state==='present','ACCESS_INCIDENT_RESULT');
   const bytes=await read(root,artifact.relative);must(bytes!==null&&Buffer.byteLength(bytes)===artifact.bytes&&workspaceHash(bytes)===ref.sha256,'ACCESS_INCIDENT_RESULT');
   const result=callerObject(JSON.parse(bytes),['callId','attempted','settlement','outcome','evidenceIds','data']);
   must(result.callId===call.id&&result.attempted===false&&result.settlement==='not_started'&&result.outcome==='pending_access'&&equal(result.evidenceIds,[])&&equal(result.data,{requestId:a.id}),'ACCESS_INCIDENT_RESULT');
  }
 }
 if(!decision)must(a.state==='pending'&&a.decisionRef===null&&a.ackDigest===null,'ACCESS_INCIDENT_PENDING');
 await permissions.inspectWorkspaceRecoveryConsent(root,e.turnId);
 const sources=callerSettlementSources(code,code.caller,e.id),slot=code.recoverySlots!.find(s=>s.turnId===e.turnId)!;
 const retired=await observeWorkspaceRetirement(slot.observer,slot.producer,[]);retired.proof(slot.producer);
 const {state:_state,decisionRef:_decision,ackDigest:_ack,...immutable}=a;
 return {root:identity,access:a,decision,peRevision:pe.revision!,sourcesSha:callerHash({sources,runtime:s,request:immutable}),completionPending:!!decision&&(a.ackDigest===null||pe.callerDecisions!.some(d=>d.requestId===a.id))};
}
export async function checkCallerAccessIncident(root:string,executionId:string,session:string){
 const code=await coding.readCodingWorkspaceStore(root),e=code.caller?.executions.find(e=>e.id===executionId),a=code.caller?.access.find(a=>a.id===e?.pendingAccessId);
 if(!a)return null;
 const pe=await permissions.readCallerPermissions(root);
 if(a.state!=='pending'&&a.ackDigest!==null&&!pe.callerDecisions?.some(d=>d.requestId===a.id))return null;
 const state=await observeRetiredCallerAccess(root,executionId),action:IncidentAction=state.decision?'complete_access':'decline_access';
 for(const[id,t]of accessTickets)if(t.expires<Date.now())accessTickets.delete(id);
 must(accessTickets.size<128,'ACCESS_INCIDENT_BUSY');const ticket=randomUUID();
 accessTickets.set(ticket,{root:state.root,sessionSha:callerHash(session),executionId,requestId:a.id,sourcesSha:state.sourcesSha,decisionSha:state.decision?callerHash(state.decision):null,action,expires:Date.now()+60000});
 return {ticket,action,decision:state.decision?.decision??null};
}
export async function confirmCallerAccessIncident(root:string,input:{ticket:string;action:IncidentAction;idempotencyId:string},session:string){
 callerText(input.idempotencyId);const t=accessTickets.get(input.ticket);
 must(t&&t.expires>=Date.now()&&t.sessionSha===callerHash(session)&&equal(t.root,await rootIdentity(root))&&t.action===input.action,'ACCESS_INCIDENT_TICKET');
 must(!t.confirmation||t.confirmation===input.idempotencyId,'ACCESS_INCIDENT_CONFLICT');
 for(const other of accessTickets.values())must(other===t||other.confirmation!==input.idempotencyId||other.executionId===t.executionId&&other.requestId===t.requestId,'ACCESS_INCIDENT_CONFLICT');
 const state=await observeRetiredCallerAccess(root,t.executionId);must(state.access.id===t.requestId&&state.sourcesSha===t.sourcesSha,'ACCESS_INCIDENT_CHANGED');
 if(t.decisionSha!==null)must(state.decision!==null&&callerHash(state.decision)===t.decisionSha,'ACCESS_INCIDENT_DECISION');
 else must(!state.decision||state.decision.decision==='decline','ACCESS_INCIDENT_DECISION');
 if(t.result){must(state.decision!==null&&!state.completionPending&&state.decision.decision===t.result.decision,'ACCESS_INCIDENT_CHANGED');return {...t.result,duplicate:true};}
 t.confirmation=input.idempotencyId;
 const receipt=await permissions.resolveIncidentCallerAccess(root,t.executionId,t.requestId,state.decision?callerHash(state.decision):null);
 await acknowledgeCallerDecision(root,receipt);
 await permissions.pruneIncidentCallerAccess(root,t.executionId,t.requestId,callerHash(receipt));
 const after=await observeRetiredCallerAccess(root,t.executionId);must(!after.completionPending&&after.decision!==null&&callerHash(after.decision)===callerHash(receipt)&&after.sourcesSha===t.sourcesSha,'ACCESS_INCIDENT_INCOMPLETE');
 t.decisionSha=callerHash(receipt);t.result={duplicate:state.decision!==null,decision:receipt.decision};return t.result;
}
