/** Retained evidence/WRITE/CHECK presentation. Never observes today's workspace. */
import {isDeepStrictEqual as equal} from 'node:util';
import {callerHash,type CallerRef} from './callerContracts.js';
import {workspaceWriteNotStarted,workspaceHash,effectiveWorkspaceDisposition,type WorkspaceWrite} from './codingWorkspaceForms.js';
import type {CallerEvidence} from './codingCallerForms.js';
import {parseWorkspaceCheckSnapshot,checkJobSourceDigest,type CheckJob} from './codingDjobForms.js';
import {projectDjobRows,parseCanonicalCheckReceipt} from './codingDjobRecovery.js';
import type {CheckReceipt} from './codingCheckRunner.js';
import {productMust,ProductError,productSize,PRODUCT_BYTES} from './codingProductForms.js';
import {productUtf8,type ProductSource} from './codingProductSource.js';
import {bindProductExecution,validateProductRecoverySources} from './codingProductExecution.js';
export const evidenceMetadata=(row:CallerEvidence)=>({id:row.id,turnId:row.turnId,relativePath:row.source.relative,sourceSha256:row.source.sha256,sourceBytes:row.source.size,extractionKind:row.extraction.kind,extractionSha256:row.extraction.sha256,coverage:row.coverage,limitations:row.limitations,createdAt:row.createdAt});
export async function evidenceDetail(s:ProductSource,row:CallerEvidence){
 productMust(row.contentRefs.length===1);const bytes=await s.content(row.contentRefs[0],16384),text=productUtf8(bytes);let content:{kind:'text'|'directory';text:string|null;entries:Array<{name:string;kind:string}>|null};
 if(row.coverage.kind==='directory-page'){
  const entries=JSON.parse(text);productMust(Array.isArray(entries)&&entries.length<=200&&entries.length===row.coverage.end-row.coverage.start);
  for(const item of entries)productMust(item&&Object.keys(item).length===2&&typeof item.name==='string'&&!/[\x00-\x1f\x7f/]/.test(item.name)&&['file','directory','unsupported-symlink','unsupported'].includes(item.kind));content={kind:'directory',text:null,entries};
 }else{productMust(bytes.length===row.coverage.end-row.coverage.start);content={kind:'text',text,entries:null};}
 return {...evidenceMetadata(row),content,contentSha256:workspaceHash(bytes)};
}
type Comparison={kind:'before-after';beforeText:string|null;afterText:string|null;beforeAbsent:boolean;complete:boolean;unavailableReason:null|'missing'|'too_large'|'invalid_text'};
async function writeComparison(s:ProductSource,w:WorkspaceWrite):Promise<Comparison>{
 const beforeAbsent='absent' in w.expected,empty:Comparison={kind:'before-after',beforeText:null,afterText:null,beforeAbsent,complete:false,unavailableReason:'missing'};
 const after=s.code.artifacts.find(a=>a.sha256===w.newSha256),before=!beforeAbsent?s.code.artifacts.find(a=>a.sha256===('sha256' in w.expected?w.expected.sha256:'')):null;
 if(!after||!beforeAbsent&&!before||after.allocation?.state==='reserved'||before?.allocation?.state==='reserved')return empty;
 if(after.bytes+(before?.bytes??0)>32768)return {...empty,unavailableReason:'too_large'};
 const ref=(sha:string):CallerRef=>({owner:'coding',id:sha,sha256:sha});let a:Buffer,b:Buffer;
 try{a=await s.content(ref(after.sha256));b=before?await s.content(ref(before.sha256)):Buffer.alloc(0);}catch(error){if(error instanceof ProductError&&error.code==='STALE_VIEW')throw error;return empty;}
 let beforeText:string,afterText:string;try{beforeText=productUtf8(b);afterText=productUtf8(a);}catch{return {...empty,unavailableReason:'invalid_text'};}
 const comparison:Comparison={kind:'before-after',beforeText,afterText,beforeAbsent,complete:true,unavailableReason:null};if(productSize({comparison})>PRODUCT_BYTES-8192)return {...empty,unavailableReason:'too_large'};return comparison;
}
export async function writeViews(s:ProductSource,executionId:string,pairId?:string){
 const {e,w:workspace,rt}=bindProductExecution(s,executionId);validateProductRecoverySources(s);
 s.watch(v=>({writes:v.code.writes.filter(w=>w.turnId===e.turnId),resolutions:v.code.resolutions,artifacts:v.code.artifacts.filter(a=>v.code.writes.some(w=>w.turnId===e.turnId&&(w.newSha256===a.sha256||'sha256'in w.expected&&w.expected.sha256===a.sha256)))}));
 const rows=s.code.writes.filter(w=>w.turnId===e.turnId);productMust(rows.length<=15);
 const result=[];
 for(const w of rows){productMust(equal(w.root,workspace.root));const call=rt.calls.find(c=>c.id===w.callId&&c.family==='EDIT');productMust(call&&equal(call.authorityRef,e.frozenAuthorityRef));const settled=w.helper?.settled===true,notStarted=workspaceWriteNotStarted(w);let state:string;
  if(notStarted)state='NOT_APPLIED';else if(w.state==='unknown')state='UNKNOWN';else if(['intended','prepared','authorized'].includes(w.state))state='PENDING';else if(w.state==='no_change')state='NO_CHANGE';else {productMust(settled&&w.observed?.state===w.state&&call.settlement==='confirmed'&&call.resultRef?.id===w.id&&call.resultRef.sha256===callerHash(w));state=w.state.toUpperCase();}
  if(w.state==='no_change')productMust(call.settlement==='confirmed'&&call.resultRef?.id===w.id&&call.resultRef.sha256===callerHash(w));
  const comparison=await writeComparison(s,w);result.push({id:w.id,turnId:w.turnId,callId:w.callId,operation:w.op,relativePath:w.relative,historicalState:w.state,result:state,helperSettled:settled,notStarted,beforeSha256:'sha256'in w.expected?w.expected.sha256:null,proposedAfterSha256:w.newSha256,observedAfterSha256:settled&&w.observed?.state===w.state?w.observed.visibleSha??null:null,recoveryDisposition:effectiveWorkspaceDisposition(s.code,w.turnId)?.action??null,comparisonAvailable:comparison.complete,...(pairId===w.id?{comparison}:{})});
 }return result;
}
const checkResults:Record<string,string>={CONFIRMED_PASSED:'PASS',CONFIRMED_FAILED:'FAIL',CANCELLED_CONFIRMED:'CANCELLED',NOT_STARTED:'NOT_STARTED',UNAVAILABLE:'UNAVAILABLE',UNKNOWN:'UNKNOWN'};
export function safeCheckStream(stream:CheckReceipt['stdout'],prefixes:string[]){
 let text=stream.text.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g,'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'');
 for(const prefix of [...new Set(prefixes.filter(p=>p.startsWith('/')))].sort((a,b)=>b.length-a.length))text=text.split(prefix).join('[local]');
 text=text.split('\n').map(line=>/(?:^|[^A-Za-z0-9_.~\]-])(?:\/(?!\/)[^ \t\r\n]|[A-Za-z]:[\\/]|file:\/\/)/.test(line)?'[diagnostic line redacted]':line).join('\n');
 while(Buffer.byteLength(JSON.stringify(text))>16384)text=text.slice(0,-1);if(/[\ud800-\udbff]$/.test(text))text=text.slice(0,-1);
 return {text,bytes:stream.bytes,retainedBytes:stream.retainedBytes,omittedBytes:stream.omittedBytes,sha256:stream.sha256,redacted:text!==stream.text};
}
async function checkEvidence(s:ProductSource,j:CheckJob,ref:CallerRef|null){
 if(!ref)return null;
 try{
  const raw=JSON.parse(productUtf8(await s.content(ref,131072)));productMust(raw&&raw.kind==='check-evidence'&&raw.version===1&&raw.jobId===j.id&&raw.sourceSha===checkJobSourceDigest(j)&&equal(raw.profileRef,j.profileRef)&&equal(raw.snapshotRef,j.snapshotRef)&&equal(raw.resourceRef,j.resourceRef)&&equal(raw.release,j.release)&&equal(raw.custody,j.custody)&&checkResults[raw.status]);
  const receipt=parseCanonicalCheckReceipt(raw.receipt);productMust(receipt.binding.jobId===j.id&&receipt.binding.profileId===j.profileRef.id);productMust(typeof raw.attempted==='boolean'&&typeof raw.runSent==='boolean'&&raw.retirement&&typeof raw.retirement.custodian==='boolean'&&typeof raw.retirement.group==='boolean');
  if(raw.status!=='UNKNOWN')productMust(raw.retirement.custodian&&raw.retirement.group&&receipt.settlement!=='unknown');
  if(raw.status==='CONFIRMED_PASSED')productMust(receipt.status==='passed'&&receipt.exitCode===0&&receipt.settlement==='confirmed_foreground'&&receipt.inputsUnchanged&&receipt.cleanup.rootExitObserved&&!receipt.cleanup.monitoringLost&&receipt.cleanup.knownUnresolved.length===0);
  if(raw.status==='CONFIRMED_FAILED')productMust(['failed','timed_out','limit_exceeded','unavailable'].includes(receipt.status)&&receipt.settlement==='confirmed_foreground');
  if(raw.status==='UNAVAILABLE')productMust(receipt.status==='unavailable');
  if(raw.status==='NOT_STARTED')productMust(receipt.settlement==='not_started');
  if(raw.status==='CANCELLED_CONFIRMED')productMust(receipt.status==='cancelled'&&receipt.settlement==='confirmed_foreground');
  return {raw,receipt};
 }catch(error){if(error instanceof ProductError&&error.code==='STALE_VIEW')throw error;return null;}
}
export async function checkViews(s:ProductSource,executionId:string,detailId?:string){
 const {e,w,rt}=bindProductExecution(s,executionId);validateProductRecoverySources(s);
 s.watch(v=>({jobs:v.code.caller.checkJobs.filter(j=>j.executionId===executionId),recoveries:v.code.caller.checkRecoveries.filter(r=>r.executionId===executionId),resources:v.code.caller.resources.filter(r=>r.turnId===e.turnId)}));
 const history=projectDjobRows(s.code).filter(j=>j.executionId===executionId),rows=[];
 for(const h of history){const j=s.code.caller.checkJobs.find(j=>j.id===h.jobId)!;const snap=parseWorkspaceCheckSnapshot(JSON.parse(productUtf8(await s.content(j.snapshotRef))));productMust(snap.workspace.id===w.id&&equal({path:snap.workspace.path,dev:snap.workspace.dev,ino:snap.workspace.ino},w.root)&&equal(snap.origin,{threadId:e.threadId,turnId:e.turnId,executionId:e.id,sessionId:e.sessionId,incarnation:e.incarnation})&&snap.authority.frozenSha===e.frozenAuthorityRef.sha256&&equal(snap.authority.profile.ref,j.profileRef));
  let manifestBytes=0;const manifest:unknown[]=[];for(const ref of snap.manifestRef){const text=productUtf8(await s.content(ref));manifestBytes+=Buffer.byteLength(text);const values=JSON.parse(text);productMust(Array.isArray(values));manifest.push(...values);}productMust(manifestBytes<=524288&&manifest.length<=4096&&callerHash(manifest)===snap.manifestSha);
  const call=j.release?rt.calls.find(c=>c.id===j.release!.runtimeCallId&&c.family==='CHECK'&&c.requestRef.id===j.id):null;if(j.release)productMust(call&&call.requestSha===checkJobSourceDigest(j)&&equal(call.authorityRef,j.authorityRef)&&call.dispatch==='attempted');
  const original=await checkEvidence(s,j,j.resultRef),current=equal(h.resultRef,j.resultRef)?original:await checkEvidence(s,j,h.resultRef??null),recovery=s.code.caller.checkRecoveries.filter(r=>r.jobId===j.id).at(-1);
  if(current&&recovery?.phase==='applied')productMust(callerHash(current.receipt)===recovery.facts.result.receiptSha&&current.receipt.status===recovery.facts.result.status);
  if(original&&j.state==='settled')productMust(call&&call.settlement==='confirmed'&&equal(call.resultRef,j.resultRef));
  const originalResult=j.resultRef?original?checkResults[original.raw.status]:'UNKNOWN':j.state==='unknown'?'UNKNOWN':null;
  let effectiveResult=current?checkResults[current.raw.status]:h.resultRef?'UNKNOWN':originalResult;
  if(recovery?.phase==='pending'||recovery?.action==='isolate')effectiveResult='UNKNOWN';
  if(recovery?.phase==='applied'&&recovery.action==='resolve'){const expected={CONFIRMED_COMPLETED:'PASS',CONFIRMED_FAILED:'FAIL',CANCELLED_CONFIRMED:'CANCELLED',NOT_STARTED:'NOT_STARTED',UNKNOWN:'UNKNOWN'}[recovery.outcome];effectiveResult=current&&effectiveResult===expected?expected:recovery.outcome==='NOT_STARTED'&&!h.resultRef?'NOT_STARTED':'UNKNOWN';}
  const prefixes=[s.root,w.root.path,snap.dependencies.installation.path,...Object.values(snap.toolchain.images).map(i=>i.path),...s.code.caller.resources.filter(r=>r.jobId===j.id).flatMap(r=>[r.parentIdentity.path,...r.rootIdentities.map(r=>r.identity.path)])];
  const receipt=current?.receipt;const output=receipt?{exitCode:receipt.exitCode,exitSignal:receipt.exitSignal&&/^SIG[A-Z0-9]{1,16}$/.test(receipt.exitSignal)?receipt.exitSignal:null,startedAt:receipt.startedAt,finishedAt:receipt.finishedAt,durationMs:receipt.durationMs,reasonCode:['completed','exit_nonzero','stop_before_start','cancelled','timeout','wall','output','processes','generated','sandbox_start_refused'].includes(receipt.reason)?receipt.reason:'retained_result',stdout:safeCheckStream(receipt.stdout,prefixes),stderr:safeCheckStream(receipt.stderr,prefixes),limitations:[...receipt.limitations.slice(0,16).map(text=>safeCheckStream({text,bytes:0,retainedBytes:0,omittedBytes:0,sha256:'0'.repeat(64)},prefixes).text),'Historical result; current files have not been checked.'].slice(-16)}:null;
  rows.push({jobId:j.id,executionId:j.executionId,turnId:j.turnId,callId:call?.id??null,profileId:j.profileRef.id,checkKind:j.profileRef.id==='offline-node24-ts59/v1'?'typecheck':'tests',historicalState:h.historicalState,originalResult,effectiveResult,progress:effectiveResult==='UNKNOWN'?'unknown':effectiveResult===null?'pending':'terminal',recovery:h.recovery,checkBlocked:h.checkBlocked,freshness:'unverified' as const,runnable:false as const,...(j.id===detailId?{output}:{})});
 }return rows;
}
