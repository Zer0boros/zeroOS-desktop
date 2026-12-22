/** Source-bound caller history and safe public text. No owner reconstruction. */
import {isDeepStrictEqual as equal} from 'node:util';
import {callerHash,parseCallerRef} from './callerContracts.js';
import {callerSubmissionSha,callerProposalSha,parseCallerCheckpoint,callerPublicText} from './codingCallerForms.js';
import {callerHistoryInert} from './codingCallerSettlementForms.js';
import {checkConflictBlocked} from './codingDjobRecoveryForms.js';
import {effectiveWorkspaceDisposition,workspaceScopeBlocked,workspaceScopeIsolated} from './codingWorkspaceForms.js';
import {productMust} from './codingProductForms.js';
import {productUtf8,type ProductSource} from './codingProductSource.js';
import {codingAccessView} from './codingProductPermissions.js';
import type {ProductReadOptions} from './codingProductRead.js';
import {readCallerProfileDescriptions} from './codingCallerProfileRead.js';
import type {TrustedCallerResult} from './codingCaller.js';
import type {CallerTool} from './codingCallerRuntimeForms.js';
import {projectCallerActivities} from './codingCallerActivity.js';
export function bindProductExecution(s:ProductSource,id:string,watchSession=true){
 const e=s.code.caller.executions.find(e=>e.id===id);productMust(e,'NOT_FOUND');const t=s.code.threads.find(t=>t.id===e.threadId)!,u=t.turns.find(u=>u.id===e.turnId)!,w=s.code.workspaces.find(w=>w.id===t.workspaceId)!,rt=s.sessions.find(v=>v.id===e.sessionId);productMust(rt);
 productMust(rt.origin.executionId===id&&rt.origin.workspaceId===w.id&&rt.origin.threadId===t.id&&rt.origin.turnId===u.id&&rt.origin.requestSha===u.requestSha&&rt.origin.submissionSha===callerSubmissionSha(u.requestSha,e.selection)&&rt.incarnation===e.incarnation&&rt.provider.selectionSha===callerHash(e.selection));
 productMust(equal(rt.envelope.capabilities[0].maximum.root,w.root)&&e.frozenAuthorityRef.id===rt.id&&e.frozenAuthorityRef.sha256===callerHash(rt.envelope.capabilities[0].maximum));
 productMust(rt.calls.every(c=>equal(c.authorityRef,e.frozenAuthorityRef)));
 if(e.publication.acknowledged){const terminal=rt.terminalResult;productMust(terminal&&terminal.executionId===e.id&&terminal.outcome===e.outcome&&terminal.codingProposalSha===callerProposalSha(e)&&callerHash(terminal)===e.publication.runtimeTerminalSha&&equal(terminal.publicAnswerRef,e.publicAnswerRef)&&equal(terminal.checkpointRef,e.checkpointRef)&&equal(terminal.counters,e.budget));}
 s.watch(v=>({execution:v.code.caller.executions.find(x=>x.id===id),thread:v.code.threads.find(x=>x.id===t.id),workspace:v.code.workspaces.find(x=>x.id===w.id),...(watchSession?{session:v.sessions.find(x=>x.id===rt.id)}:{})}));return {e,t,u,w,rt};
}
export function validateProductRecoverySources(s:ProductSource){
 for(const r of s.code.caller.settlements??[])productMust(callerHash(s.runtime?.sessions.find(rt=>rt.id===r.sources.runtimeSession.id)??null)===r.sources.runtimeSession.sha256);
 for(const r of s.code.caller.checkRecoveries)productMust(callerHash(s.runtime?.sessions.find(rt=>rt.id===r.sources.runtimeSession.id)??null)===r.sources.runtimeSession.sha256);
 for(const r of s.code.resolutions){const turn=s.code.threads.flatMap(t=>t.turns).find(t=>t.id===r.turnId)!;productMust(callerHash(s.runtime?.sessions.find(rt=>rt.id===turn.sessionId)??null)===r.sources.runtime);}
 s.watch(v=>({resolutions:v.code.resolutions,settlements:v.code.caller.settlements??[],recoveries:v.code.caller.checkRecoveries,sources:[...v.code.resolutions.map(r=>{const u=v.code.threads.flatMap(t=>t.turns).find(t=>t.id===r.turnId);return v.runtime?.sessions.find(rt=>rt.id===u?.sessionId)??null;}),...(v.code.caller.settlements??[]).map(r=>v.runtime?.sessions.find(rt=>rt.id===r.sources.runtimeSession.id)??null),...v.code.caller.checkRecoveries.map(r=>v.runtime?.sessions.find(rt=>rt.id===r.sources.runtimeSession.id)??null)]}));
}
export async function productExecutionView(s:ProductSource,id:string,options:ProductReadOptions){
 const {e,t,u,w,rt}=bindProductExecution(s,id);validateProductRecoverySources(s);
 s.watch(v=>({caller:v.code.caller,reservations:v.code.reservations,writes:v.code.writes,access:v.code.caller.access,peRevision:v.pe.revision}));
 let answer:string|null=null,pause:{reason:string;summary:string|null;nextAction:string}|null=null;
 if(e.phase==='terminal'&&e.outcome==='completed'&&e.publication.acknowledged){productMust(e.publicAnswerRef);answer=productUtf8(await s.content(e.publicAnswerRef));callerPublicText(answer);}
 else if(e.checkpointRef){const checkpoint=parseCallerCheckpoint(JSON.parse(productUtf8(await s.content(e.checkpointRef,16384))));let summary:string|null=null;if(checkpoint.summaryRef){summary=productUtf8(await s.content(checkpoint.summaryRef));callerPublicText(summary);}pause={reason:checkpoint.reason,summary,nextAction:checkpoint.nextAction};}
 const stopTarget=options.liveTarget?.(s.root,id)??null;productMust(!stopTarget||stopTarget.executionId===id&&stopTarget.sessionId===e.sessionId&&stopTarget.incarnation===e.incarnation);
 const workspaceAction=effectiveWorkspaceDisposition(s.code,e.turnId)?.action??null,historyInert=callerHistoryInert(s.code.caller,e.id,s.code);
 const access=e.pendingAccessId?s.code.caller.access.find(a=>a.id===e.pendingAccessId):null;
 if(access)productMust(rt.calls.some(c=>c.id===access.callId&&c.family==='ACCESS'&&c.requestRef.id===access.id&&c.requestSha===access.requestDigest));
 const profiles=access?.operation==='check'?await (options.profiles??readCallerProfileDescriptions)():[];
 return {executionId:e.id,threadId:t.id,turnId:u.id,threadRevision:t.revision,requestText:u.requestText,phase:e.phase,outcome:e.outcome,publicationAcknowledged:e.publication.acknowledged,previousExecutionId:e.previousExecutionRef?.id??null,selection:e.selection,budget:e.budget,answer,pause,live:stopTarget!==null,stopTarget,historyInert,workspaceIsolated:workspaceScopeIsolated(s.code,w.root),scopeBlocked:workspaceScopeBlocked(s.code,w.root,w.id),recovery:{callerSettled:!!s.code.caller.settlements?.some(r=>r.executionId===id),workspaceAction,checkBlocked:checkConflictBlocked(s.code.caller),requiresOwnerReview:!historyInert&&(e.phase==='settling'||!stopTarget&&e.phase!=='terminal'||e.outcome==='interrupted_uncertain'||s.code.reservations.some(r=>r.turnId===e.turnId&&r.state==='blocked'))},pendingAccess:access?codingAccessView(s,access,profiles):null};
}
type ReadOutcome=Extract<TrustedCallerResult['outcome'],'ok'|'denied'|'cancelled'|'stale'|'unknown'>;
/** Adjacent public projection only: Runtime settlement remains independent of outcome. */
async function productReadOutcome(s:ProductSource,turnId:string,call:CallerTool):Promise<{version:1;outcome:ReadOutcome}>{
 const unknown={version:1 as const,outcome:'unknown' as const},ref=call.resultRef;
 productMust(call.settlement==='confirmed'&&ref&&ref.owner==='coding'&&ref.id===ref.sha256&&call.resultSha===ref.sha256);
 const artifact=s.code.artifacts.find(a=>a.sha256===ref.sha256);
 // Watch absence too: a concurrently published historical allocation needs a fresh read.
 s.watch(v=>v.code.artifacts.find(a=>a.sha256===ref.sha256)??null);
 if(!artifact)return unknown;
 productMust(artifact.kind==='caller-evidence'&&artifact.allocation?.turnId===turnId&&artifact.allocation.state!=='reserved');
 const text=productUtf8(await s.content(ref,24576));let raw:unknown;
 try{raw=JSON.parse(text);}catch{productMust(false);}
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return unknown;
 const value=raw as Record<string,unknown>;
 if(typeof value.callId!=='string')return unknown;
 productMust(value.callId===call.id);
 if(typeof value.attempted!=='boolean'||!['confirmed','not_started','unknown'].includes(String(value.settlement))||!Array.isArray(value.evidenceIds)||!value.evidenceIds.every(id=>typeof id==='string')||!value.data||typeof value.data!=='object'||Array.isArray(value.data))return unknown;
 productMust(value.attempted===(call.dispatch==='attempted')&&value.settlement===(value.attempted?'confirmed':'not_started'));
 if(value.outcome==='ok'){productMust(value.attempted);return {version:1,outcome:'ok'};}
 return {version:1,outcome:value.outcome==='denied'||value.outcome==='cancelled'||value.outcome==='stale'?value.outcome:'unknown'};
}
export async function productActivityView(s:ProductSource,id:string,cursor:string|null){
 const {e,t,rt}=bindProductExecution(s,id,false),binding=callerHash({identity:s.identity,executionId:id,threadId:t.id,sessionId:rt.id,incarnation:rt.incarnation});let offset=0;
 if(cursor!==null){const parts=cursor.split(':');productMust(parts.length===2&&parts[0]===binding&&/^\d+$/.test(parts[1]),'INVALID_REQUEST');offset=Number(parts[1]);productMust(Number.isSafeInteger(offset)&&offset<=rt.revision,'INVALID_REQUEST');}
 const activities=await Promise.all(projectCallerActivities(rt,e.phase,e.outcome,offset).map(async ev=>{
  const call=rt.calls.find(c=>c.id===ev.callId);
  return ev.event==='COMPLETED'&&call?.family==='READ'?{...ev,readOutcome:await productReadOutcome(s,e.turnId,call)}:ev;
 }));productMust(Buffer.byteLength(JSON.stringify(activities))<=32768);
 const revision=rt.revision;s.watch(v=>{const r=v.sessions.find(r=>r.id===rt.id);return r?{origin:r.origin,events:r.events.slice(0,revision),calls:r.calls.filter(c=>rt.calls.some(old=>old.id===c.id))}:null;});
 return {executionId:id,activities:activities.map(ev=>({id:id+':'+ev.order,...ev})),cursor:binding+':'+(activities.at(-1)?.order??offset)};
}
export async function productEvidenceRows(s:ProductSource,id:string){
 const {e,t,w,rt}=bindProductExecution(s,id);const own=s.code.caller.evidence.filter(row=>row.turnId===e.turnId);
 s.watch(v=>v.code.caller.evidence.filter(row=>v.code.caller.executions.some(x=>x.threadId===t.id&&x.turnId===row.turnId)));
 const candidates=s.code.caller.evidence.filter(row=>row.turnId!==e.turnId&&s.code.caller.executions.some(x=>x.threadId===t.id&&x.turnId===row.turnId)&&row.source.rootRef.id===w.id);
 const prior=new Set<string>();
 // Only generation 1 predates this execution's own READ results. Later recipes
 // cannot establish Owner-selected prior provenance from shared content bytes.
 if(candidates.length)for(const g of rt.generations.filter(g=>g.index===1)){
  productMust(g.recipeRef.owner==='coding'&&g.recipeRef.sha256===g.recipeSha);const raw=JSON.parse(productUtf8(await s.content(g.recipeRef,32768))) as Record<string,unknown>;
  const keys=['kind','version','threadId','turnId','executionId','generationId','token','framing','ownerRequestRef','orderedRefs','omittedHistoryIds','selectionSha'];productMust(Object.keys(raw).length===keys.length&&keys.every(k=>Object.hasOwn(raw,k))&&raw.kind==='caller-context-recipe'&&raw.version===1&&raw.threadId===t.id&&raw.turnId===e.turnId&&raw.executionId===id&&raw.generationId===g.id&&raw.selectionSha===callerHash(e.selection)&&raw.framing==='caller-protocol/v1');
  productMust(equal(parseCallerRef(raw.ownerRequestRef,'coding'),{owner:'coding',id:e.turnId,sha256:t.turns.find(u=>u.id===e.turnId)!.requestSha}));productMust(Array.isArray(raw.orderedRefs)&&raw.orderedRefs.length<=64&&Array.isArray(raw.omittedHistoryIds));const refs=raw.orderedRefs.map(r=>parseCallerRef(r,'coding'));
  for(const row of candidates){if(row.contentRefs.length&&row.contentRefs.every(r=>refs.some(p=>equal(p,r)))){const matches=candidates.filter(other=>equal(other.contentRefs,row.contentRefs));if(matches.length===1)prior.add(row.id);}}
 }
 const rows=s.code.caller.evidence.filter(row=>own.includes(row)||prior.has(row.id));
 for(const row of rows){const sourceExecution=s.code.caller.executions.find(x=>x.turnId===row.turnId)!;const bound=sourceExecution.id===e.id?{rt}:bindProductExecution(s,sourceExecution.id);productMust(row.source.rootRef.id===w.id&&row.source.rootRef.sha256===callerHash(w.root));productMust(sourceExecution.evidenceRefs.some(r=>r.id===row.id&&r.sha256===callerHash(row)));const max=bound.rt.envelope.capabilities[0].maximum;productMust(max.grants.some(f=>f.grant.id===row.scopeRef.id&&callerHash(f.grant)===row.scopeRef.sha256&&f.grant.operations.includes('read')&&f.grant.scopes.some(scope=>scope.kind==='root'||scope.path===row.source.relative||scope.kind==='subtree'&&row.source.relative.startsWith(scope.path+'/'))));}
 return rows;
}
