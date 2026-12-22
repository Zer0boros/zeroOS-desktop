import type {RouteHandler} from './types.js';
import {validateSessionCredential} from '../requestGuard.js';
import {callerObject,callerRequire as must,parseCallerSelection} from '../callerContracts.js';
import * as coding from '../codingAgent.js';
import * as conversations from '../conversations.js';
import * as supervisor from '../supervisor.js';
import {openRoleModel,studioModelScope} from '../roleModels.js';
import {runCodingReview} from '../codingReviewer.js';
import type {CodingReviewView} from '../../shared/codingReviewView.js';

/** Awaited ordinary route: dispatcher owns root pin/lease; Coding owns cancellation. */
export const handle:RouteHandler=async({req,res,url,sessionSecret,ordinaryLease,readJson,sendJson})=>{
 if(req.method!=='POST'||url.pathname!=='/coding/build/advisory-review')return false;
 if(!validateSessionCredential(req.headers,sessionSecret).ok){sendJson(res,401,{ok:false,error:{message:'Authenticated review required.'}});return true;}
 const abort=new AbortController(),closed=()=>{if(!res.writableEnded)abort.abort(new Error('Review connection closed.'));};
 res.once('close',closed);
 try{
  must(ordinaryLease&&!url.search,'REVIEW_ADMISSION');
  const v=callerObject(await readJson(req),['version','id','access','conversationId','revision','candidateDigest']);
  must(v.version===1&&typeof v.id==='string'&&typeof v.conversationId==='string'&&typeof v.revision==='string'&&typeof v.candidateDigest==='string','REVIEW_TARGET');
  const id=v.id,conversationId=v.conversationId,access=conversations.parseConversationAccess(v.access);
  const value=await coding.withCodingAdvisoryReview(id,abort.signal,async signal=>{
   const input=await coding.buildCodingReviewInput(id),origin=input.identity.origin;
   must(origin&&origin.access===access&&origin.conversationId===conversationId,'REVIEW_CONVERSATION');
   async function current(){
    signal.throwIfAborted();must(supervisor.canAcceptAIRequests(),'REVIEW_SUPERVISOR');
    const {conversations:rows}=await conversations.servingConversations(access,'active');
    const c=rows.find(c=>c.id===conversationId),ref=c?.messages.find(m=>m.id===origin!.userMessageId)?.workRef;
    must(c?.experience==='zer0'&&c.codingProjectRef?.codingProjectId===input.identity.projectId&&ref&&ref.draftId===input.identity.draft?.id&&ref.requestId===origin!.requestId&&ref.userTextSha256===origin!.userTextSha256,'REVIEW_CONVERSATION');
    const result=await coding.getCodingBuildResult(id);
    must(result.state==='draft'&&result.revision===v.revision&&result.candidateDigest===v.candidateDigest,'REVIEW_STALE_RESULT');
    signal.throwIfAborted();must(supervisor.canAcceptAIRequests(),'REVIEW_SUPERVISOR');
   }
   // N106 A: the advisory review reads the configured Coding role for this conversation, never the fixed worker.
   await current();const lease=await openRoleModel('coding',signal,{access,conversationId,scopeKey:studioModelScope(input.identity.dataRoot)});
   try{
   const provider=lease.provider,status=provider.status();
   must(status.loaded&&status.state==='ready','REVIEW_MODEL_UNAVAILABLE');
   const selection=parseCallerSelection({provider:provider.id,model:status.model,runtime:status.runtime,mode:'coding',maxTokens:2048,temperature:0.2});
   must(supervisor.beginAIRequest('Coding advisory review'),'REVIEW_SUPERVISOR');
   try{
    const checked={id:provider.id,status:()=>{signal.throwIfAborted();must(supervisor.canAcceptAIRequests(),'REVIEW_SUPERVISOR');return provider.status();},
     countCallerTokens:async(...args:Parameters<NonNullable<typeof provider.countCallerTokens>>)=>{await current();must(provider.countCallerTokens,'REVIEW_MODEL_UNAVAILABLE');return provider.countCallerTokens(...args);},
     generateCaller:async(...args:Parameters<NonNullable<typeof provider.generateCaller>>)=>{await current();must(provider.generateCaller,'REVIEW_MODEL_UNAVAILABLE');const [messages,selection,signal,hooks]=args;return provider.generateCaller(messages,selection,signal,{...hooks,beforeDispatch:async()=>{await current();await hooks.beforeDispatch();},contextAdmission:{...hooks.contextAdmission,beforeDispatch:async()=>{await current();await hooks.contextAdmission.beforeDispatch();}}});}};
    const report=await runCodingReview(id,selection,checked,signal);await current();
    const references=report.findings.map(f=>({text:input.candidate.entries.find(e=>e.path===f.location.path)![f.location.side==='before'?'before':'after']!.text.split('\n')[f.location.line-1],
     evidence:f.evidence.map(ref=>{const item=input.evidence[ref.source==='checks'?'checks':'runs'].records[ref.index];return {source:ref.source,index:ref.index,label:'label' in item.record?item.record.label:item.record.argv.join(' '),outcome:item.outcome,detail:'detail'in item.record?item.record.detail:JSON.stringify(item.record.result??null)};})}));
    const view:CodingReviewView={version:1,access,conversationId,resultRevision:v.revision as string,report,references};
    must(Buffer.byteLength(JSON.stringify(view))<=131072,'REVIEW_VIEW_BYTES');signal.throwIfAborted();return view;
   }finally{supervisor.endAIRequest();}
   }finally{await lease.release();}
  });
  if(!abort.signal.aborted)sendJson(res,200,{ok:true,data:value});
 }catch(error){if(!abort.signal.aborted)sendJson(res,409,{ok:false,error:{message:error instanceof Error?error.message:'Advisory review unavailable.'}});}
 finally{res.removeListener('close',closed);}
 return true;
};
