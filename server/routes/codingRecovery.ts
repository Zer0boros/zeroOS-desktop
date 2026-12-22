import {checkIdentityBodyBytes} from '../identityHttp.js';
import { parseCallerId } from '../callerContracts.js';
import type { RouteHandler } from './types.js';
import { validateSessionCredential } from '../requestGuard.js';
import { workspaceObject, workspaceId } from '../codingWorkspaceForms.js';
import { withWorkspaceRecovery } from '../supervisor.js';
import { checkWorkspaceRecovery, confirmWorkspaceRecovery } from '../codingWorkspaceRecovery.js';
import { isWorkspaceRecoveryRoute } from './codingRecoveryRoute.js';

export const handle:RouteHandler=async({req,res,url,sessionSecret,sendJson})=>{
 if(!isWorkspaceRecoveryRoute(req.method,url))return false;
 if(!validateSessionCredential(req.headers,sessionSecret).ok){sendJson(res,401,{ok:false,code:'RECOVERY_AUTHORITY_DENIED'});return true;}
 try {
  const chunks:Buffer[]=[];let bytes=0;
  for await(const chunk of req){const b=Buffer.from(chunk);bytes+=b.length;if(bytes>4096)throw new Error('RECOVERY_BODY_INVALID');chunks.push(b);}
  checkIdentityBodyBytes(req,Buffer.concat(chunks));
  const value:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const callerSettlement=url.pathname.includes('/caller/');const jobRecovery=url.pathname.includes('/check-job/');const check=url.pathname.endsWith('/check'),body=workspaceObject(value,check?[callerSettlement?'executionId':jobRecovery?'jobId':'turnId','consent']:['ticket','action','idempotencyId','consent']);
  if(body.consent!==true)throw new Error('RECOVERY_AUTHORITY_DENIED');
  let result:unknown;
  if(callerSettlement){const {checkCallerSettlement,confirmCallerSettlement}=await import('../codingCallerSettlement.js');if(check){parseCallerId(body.executionId);result=await withWorkspaceRecovery(root=>checkCallerSettlement(root,String(body.executionId),sessionSecret));}else{if(typeof body.ticket!=='string'||!/^[a-f0-9-]{36}$/.test(body.ticket)||typeof body.idempotencyId!=='string'||!body.idempotencyId||Buffer.byteLength(body.idempotencyId)>128||body.action!=='settle_inert')throw new Error('RECOVERY_BODY_INVALID');result=await withWorkspaceRecovery(root=>confirmCallerSettlement(root,{ticket:String(body.ticket),action:'settle_inert',idempotencyId:String(body.idempotencyId)},sessionSecret));}}
  else if(jobRecovery){const {checkDjobRecovery,confirmDjobRecovery}=await import('../codingDjobRecovery.js');if(check){parseCallerId(body.jobId);result=await withWorkspaceRecovery(root=>checkDjobRecovery(root,String(body.jobId),sessionSecret));}else{if(typeof body.ticket!=='string'||!/^[a-f0-9-]{36}$/.test(body.ticket)||typeof body.idempotencyId!=='string'||!body.idempotencyId||Buffer.byteLength(body.idempotencyId)>128||!['resolve','isolate'].includes(String(body.action)))throw new Error('RECOVERY_BODY_INVALID');const input={ticket:body.ticket,action:body.action as 'resolve'|'isolate',idempotencyId:body.idempotencyId};result=await withWorkspaceRecovery(root=>confirmDjobRecovery(root,input,sessionSecret));}}
  else if(check){workspaceId(body.turnId);const turnId=String(body.turnId);result=await withWorkspaceRecovery(root=>checkWorkspaceRecovery(root,turnId,sessionSecret));}
  else {
   if(typeof body.ticket!=='string'||!/^[a-f0-9-]{36}$/.test(body.ticket)||typeof body.idempotencyId!=='string'||!body.idempotencyId||Buffer.byteLength(body.idempotencyId)>128||!['continue_from_verified_current_files','keep_workspace_isolated'].includes(String(body.action)))throw new Error('RECOVERY_BODY_INVALID');
   const input={ticket:body.ticket,action:body.action as 'continue_from_verified_current_files'|'keep_workspace_isolated',idempotencyId:body.idempotencyId};
   result=await withWorkspaceRecovery(root=>confirmWorkspaceRecovery(root,input,sessionSecret));
  }
  sendJson(res,200,{ok:true,data:result});
 }catch(error){const message=error instanceof Error?error.message:'Recovery refused';sendJson(res,message.includes('AUTHORITY_DENIED')?403:409,{ok:false,code:message.split(':')[0],error:{message}});}
 return true;
};
