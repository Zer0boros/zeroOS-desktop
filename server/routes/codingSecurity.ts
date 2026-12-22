import type {RouteHandler} from './types.js';
import {validateSessionCredential} from '../requestGuard.js';
import {callerObject,callerRequire as must} from '../callerContracts.js';
import * as coding from '../codingAgent.js';
import * as conversations from '../conversations.js';
import * as supervisor from '../supervisor.js';
import {runScopedSecurity} from '../securityRuntime.js';
import {SECURITY_REFUSAL,SECURITY_LIMITATION,securityFailureMessage,type CodingSecurityView} from '../../shared/codingSecurity.js';

/** Dispatcher owns root/ordinary lease. Coding owns exact task Stop and drain. */
export const handle:RouteHandler=async({req,res,url,sessionSecret,ordinaryLease,readJson,sendJson})=>{
 if(req.method!=='POST'||url.pathname!=='/coding/build/security-check')return false;
 if(!validateSessionCredential(req.headers,sessionSecret).ok){sendJson(res,401,{ok:false,error:{message:SECURITY_REFUSAL}});return true;}
 const abort=new AbortController(),closed=()=>{if(!res.writableEnded)abort.abort();};res.once('close',closed);
 try{
  must(ordinaryLease&&!url.search,'SECURITY_ADMISSION');
  const v=callerObject(await readJson(req),['version','id','projectId','access','conversationId','revision','candidateDigest']);
  must(v.version===2&&typeof v.id==='string'&&typeof v.projectId==='string'&&typeof v.conversationId==='string'&&typeof v.revision==='string'&&typeof v.candidateDigest==='string','SECURITY_TARGET');
  const id=v.id,access=conversations.parseConversationAccess(v.access),conversationId=v.conversationId;
  const view=await coding.withCodingAdvisoryReview(id,abort.signal,async signal=>{
   const input=await coding.buildCodingSecurityInput(id),s=input.grant.scope,o=s.origin;
   must(s.projectId===v.projectId&&o.access===access&&o.conversationId===conversationId,'SECURITY_CONVERSATION');
   const current=async()=>{
    signal.throwIfAborted();must(supervisor.canAcceptAIRequests(),'SECURITY_LIFECYCLE');
    const {conversations:rows}=await conversations.servingConversations(access,'active'),c=rows.find(c=>c.id===conversationId),ref=c?.messages.find(m=>m.id===o.userMessageId)?.workRef;
    must(c?.experience==='zer0'&&c.codingProjectRef?.codingProjectId===s.projectId&&ref&&ref.taskId===id&&ref.draftId===s.draft.id&&ref.requestId===o.requestId&&ref.userTextSha256===o.userTextSha256,'SECURITY_CONVERSATION');
    const result=await coding.getCodingBuildResult(id);must(result.state==='draft'&&result.revision===v.revision&&result.candidateDigest===v.candidateDigest,'SECURITY_STALE');signal.throwIfAborted();
   };
   await current();const {sessionId,report}=await runScopedSecurity(input,signal,current);await current();
   const response:CodingSecurityView={version:2,access,conversationId,resultRevision:v.revision as string,report:{kind:'coding-security-advisory',version:2,sessionId,reportId:report.id,sha256:report.sha256,identity:{taskId:id,projectId:s.projectId,submission:s.submission,bindingDigest:s.bindingDigest,contentDigest:s.contentDigest,fingerprint:input.candidate.fingerprint,requestId:o.requestId},checkSetVersion:2,coverage:report.coverage,findings:report.findings,outcome:report.findings.length?'findings':'no_findings',limitation:SECURITY_LIMITATION}};
   must(Buffer.byteLength(JSON.stringify(response))<=32768,'SECURITY_VIEW_BOUND');signal.throwIfAborted();return response;
  });
  if(!abort.signal.aborted)sendJson(res,200,{ok:true,data:view});
 }catch(error){if(!abort.signal.aborted)sendJson(res,409,{ok:false,error:{message:securityFailureMessage(error)}});}
 finally{res.removeListener('close',closed);}
 return true;
};
