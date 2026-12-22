/** Inert Coding product reads. All public values are explicit projections. */
import path from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {callerHash} from './callerContracts.js';
import {workspaceScopeBlocked,workspaceScopeIsolated} from './codingWorkspaceForms.js';
import {openProductSource,type ProductIO} from './codingProductSource.js';
import {productPage,productMust,ProductError,clipProductText,PRODUCT_BYTES,productSize,type ProductQuery,type ProductRoute} from './codingProductForms.js';
import {codingPermissionView} from './codingProductPermissions.js';
import {readCallerProfileDescriptions,type ProductProfile} from './codingCallerProfileRead.js';
import {productExecutionView,productActivityView,productEvidenceRows,validateProductRecoverySources} from './codingProductExecution.js';
import {evidenceMetadata,evidenceDetail,writeViews,checkViews} from './codingProductReceipts.js';
export type ProductReadOptions={io?:ProductIO;profiles?:()=>Promise<ProductProfile[]>;liveTarget?:(root:string,id:string)=>{executionId:string;sessionId:string;incarnation:string}|null};
export function createProductRead(options:ProductReadOptions={}){
 return async(root:string,route:ProductRoute,q:ProductQuery):Promise<unknown>=>{
  const s=await openProductSource(root,options.io);let result:unknown;
  const page=<T>(rows:T[],filter:unknown,collection:unknown)=>productPage(rows,q,{route,filter,root:callerHash(s.identity),collection});
  if(route==='workspaces'){
   validateProductRecoverySources(s);
   s.watch(v=>({workspaces:v.code.workspaces,projects:v.code.projects,grants:v.pe.callerGrants,old:v.pe.workspaceGrants,approvals:v.pe.grants,reservations:v.code.reservations,resolutions:v.code.resolutions,caller:v.code.caller}));
   const rows:any[]=s.code.workspaces.map(w=>{const grants=[...(s.pe.callerGrants??[]),...(s.pe.workspaceGrants??[])].filter(g=>g.workspaceId===w.id&&equal(g.root,w.root)),active=grants.filter(g=>g.revokedAt===null);return {kind:'workspace',id:w.id,label:clipProductText(path.basename(w.root.path),240),registeredAt:w.registeredAt,rootBinding:callerHash(w.root),matchingCodingProjectIds:s.code.projects.filter(p=>p.realPath===w.root.path).map(p=>p.id),grantIds:active.slice(0,8).map(g=>g.id),grantCount:active.length,grantIdsTruncated:active.length>8,authorityState:active.length?'active':grants.length?'revoked':'none',workState:workspaceScopeIsolated(s.code,w.root)?'isolated':workspaceScopeBlocked(s.code,w.root,w.id)?'blocked':'available'};});
   for(const p of s.code.projects){const grant=s.pe.grants.find(g=>g.projectId===p.id&&!g.revokedAt&&g.path===p.realPath&&equal([...g.allowedRoots].sort(),[...p.allowedRoots].sort()));if(!grant||s.code.workspaces.some(w=>w.root.path===p.realPath))continue;rows.push({kind:'coding-project',id:p.id,label:clipProductText(p.name,240),registeredAt:p.registeredAt,allowedRoots:p.allowedRoots,approvalBinding:callerHash({project:p,grant}),workState:'unverified'});}
   rows.sort((a,b)=>a.kind<b.kind?-1:a.kind>b.kind?1:a.id<b.id?-1:a.id>b.id?1:0);result=page(rows,null,{workspaces:s.code.workspaces,projects:s.code.projects,grants:s.pe.callerGrants,old:s.pe.workspaceGrants,approvals:s.pe.grants,reservations:s.code.reservations,resolutions:s.code.resolutions});
  }else if(route==='threads'){
   productMust(s.code.workspaces.some(w=>w.id===q.workspaceId),'NOT_FOUND');s.watch(v=>({workspace:v.code.workspaces.find(w=>w.id===q.workspaceId),threads:v.code.threads.filter(t=>t.workspaceId===q.workspaceId),executions:v.code.caller.executions.filter(e=>v.code.threads.some(t=>t.id===e.threadId&&t.workspaceId===q.workspaceId))}));
   result=page(s.code.threads.filter(t=>t.workspaceId===q.workspaceId).map(t=>({id:t.id,workspaceId:t.workspaceId,revision:t.revision,turnCount:t.turns.length,lastTurnId:t.turns.at(-1)?.id??null,lastExecutionId:s.code.caller.executions.filter(e=>e.threadId===t.id).at(-1)?.id??null})),q.workspaceId,{threads:s.code.threads.filter(t=>t.workspaceId===q.workspaceId),executions:s.code.caller.executions.filter(e=>s.code.threads.some(t=>t.id===e.threadId&&t.workspaceId===q.workspaceId))});
  }else if(route==='executions'){
   const t=s.code.threads.find(t=>t.id===q.threadId);productMust(t,'NOT_FOUND');s.watch(v=>({thread:v.code.threads.find(t=>t.id===q.threadId),executions:v.code.caller.executions.filter(e=>e.threadId===q.threadId)}));
   result=page(t.turns.map(u=>{const e=s.code.caller.executions.find(e=>e.turnId===u.id);const preview=clipProductText(u.requestText,512);return {turnId:u.id,executionId:e?.id??null,threadId:t.id,turnState:u.state,phase:e?.phase??null,outcome:e?.outcome??null,publicationAcknowledged:e?.publication.acknowledged??false,previousExecutionId:e?.previousExecutionRef?.id??null,requestPreview:preview,requestPreviewTruncated:preview!==u.requestText};}),t.id,{thread:t,executions:s.code.caller.executions.filter(e=>e.threadId===t.id)});
  }else if(route==='execution')result=await productExecutionView(s,q.executionId!,options);
  else if(route==='activity')result=await productActivityView(s,q.executionId!,q.cursor);
  else if(route==='evidence'){const rows=await productEvidenceRows(s,q.executionId!);if(q.evidenceId){const row=rows.find(r=>r.id===q.evidenceId);productMust(row,'NOT_FOUND');result=await evidenceDetail(s,row);}else result=page(rows.map(evidenceMetadata),q.executionId,rows);}
  else if(route==='writes'){const rows=await writeViews(s,q.executionId!,q.content==='pair'?q.writeId:undefined);if(q.writeId){result=rows.find(r=>r.id===q.writeId);productMust(result,'NOT_FOUND');}else result=page(rows,q.executionId,{rows,canonical:s.code.writes.filter(w=>w.turnId===s.code.caller.executions.find(e=>e.id===q.executionId)?.turnId)});}
  else if(route==='checks'){const rows=await checkViews(s,q.executionId!,q.jobId);if(q.jobId){result=rows.find(r=>r.jobId===q.jobId);productMust(result,'NOT_FOUND');}else result=page(rows,q.executionId,{rows,canonical:s.code.caller.checkJobs.filter(j=>j.executionId===q.executionId),recoveries:s.code.caller.checkRecoveries.filter(r=>r.executionId===q.executionId)});}
  else if(route==='permissions')result=codingPermissionView(s,q,await (options.profiles??readCallerProfileDescriptions)());
  else throw new ProductError('SOURCE_UNAVAILABLE');
  productMust(productSize(result)<=PRODUCT_BYTES);await s.finish();return result;
 };
}
export type CodingProductRead=ReturnType<typeof createProductRead>;
