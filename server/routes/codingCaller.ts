import {checkIdentityBodyBytes} from '../identityHttp.js';
import type {RouteHandler} from './types.js';
import {validateSessionCredential} from '../requestGuard.js';
import {readConfig} from '../config.js';
import {callerObject as object,callerRequire as must,parseCallerId,callerInteger,parseCallerSelection} from '../callerContracts.js';
import {parseCallerGrant} from '../callerAuthorityForms.js';
import {strictCallerJson} from '../codingCallerProtocol.js';
import {readCallerStatus,pollCallerActivity,type CodingCallerBackend,type CallerSubmit} from '../codingCaller.js';
import {codingCallerBackend,existingCodingCallerBackend} from '../codingCallerBootstrap.js';
const posts=new Set(['submit','continue','stop','access-decision']);
export function isCallerStopRoute(method:string|undefined,url:URL){return method==='POST'&&url.pathname==='/coding/caller/stop'&&!url.search;}
/** Resolve only the existing backend for observation/control. Submit/Continue
 * may instantiate a new owner; no read or Stop reconstructs execution. */
export function createCallerRoute(resolve:(root:string,admit:boolean)=>Promise<CodingCallerBackend|undefined>):RouteHandler{return async({req,res,url,sessionSecret,sendJson})=>{
 const action=url.pathname.startsWith('/coding/caller/')?url.pathname.slice('/coding/caller/'.length):'';
 if(!((req.method==='POST'&&posts.has(action))||(req.method==='GET'&&['status','poll'].includes(action))))return false;
 if(!validateSessionCredential(req.headers,sessionSecret).ok){sendJson(res,401,{ok:false,code:'CALLER_AUTHORITY_DENIED'});return true;}
 try{
  const root=(await readConfig()).dataRoot;
  if(req.method==='GET'){
   const keys=[...url.searchParams.keys()];must(keys.length===(action==='status'?1:keys.includes('cursor')?2:1)&&new Set(keys).size===keys.length&&keys.every(k=>k==='executionId'||action==='poll'&&k==='cursor'),'QUERY');
   const id=parseCallerId(url.searchParams.get('executionId')),backend=await resolve(root,false);
   const result=action==='status'?backend?await backend.status(id):await readCallerStatus(root,id):backend?await backend.poll(id,url.searchParams.get('cursor')):await pollCallerActivity(root,id,url.searchParams.get('cursor'));sendJson(res,200,{ok:true,data:result});return true;
  }
  must(!url.search,'QUERY');const chunks:Buffer[]=[];let size=0;for await(const chunk of req){const b=Buffer.from(chunk);size+=b.length;must(size<=65536,'BODY_BYTES');chunks.push(b);}checkIdentityBodyBytes(req,Buffer.concat(chunks));const raw=strictCallerJson(Buffer.concat(chunks).toString('utf8'));
  const backend=await resolve(root,action==='submit'||action==='continue');must(backend,'CALLER_BACKEND_UNAVAILABLE');
  let result:unknown;
  if(action==='submit'||action==='continue'){
   const v=object(raw,['threadId','expectedRevision','idempotencyId','requestText','selection','grantIds','priorEvidenceIds','previousExecutionId']);parseCallerId(v.threadId);callerInteger(v.expectedRevision);parseCallerSelection(v.selection);must(Array.isArray(v.grantIds)&&v.grantIds.length<=8,'GRANTS');v.grantIds.forEach(parseCallerId);must(Array.isArray(v.priorEvidenceIds)&&v.priorEvidenceIds.length<=64,'EVIDENCE');v.priorEvidenceIds.forEach(parseCallerId);if(v.previousExecutionId!==null)parseCallerId(v.previousExecutionId);result=await (action==='submit'?backend.submit(raw as CallerSubmit):backend.continue(raw as CallerSubmit));
  }else if(action==='stop'){
   const v=object(raw,['executionId','sessionId','incarnation']);Object.values(v).forEach(parseCallerId);result=await backend.stop(raw as Parameters<CodingCallerBackend['stop']>[0]);
  }else{
   const v=object(raw,['requestId','decision','expectedRevision','grant']);parseCallerId(v.requestId);callerInteger(v.expectedRevision);must(['accept','decline'].includes(String(v.decision)),'DECISION');if(v.grant!==null)parseCallerGrant(v.grant);must((v.decision==='accept')===(v.grant!==null),'DECISION_GRANT');result=await backend.decide(raw as Parameters<CodingCallerBackend['decide']>[0]);
  }
  sendJson(res,action==='submit'||action==='continue'?202:200,{ok:true,data:result});
 }catch(error){sendJson(res,409,{ok:false,code:'CALLER_REFUSED',error:{message:error instanceof Error?error.message:'Caller unavailable'}});}return true;
};}
export const handle=createCallerRoute(async(root,admit)=>admit?codingCallerBackend(root):existingCodingCallerBackend(root));
