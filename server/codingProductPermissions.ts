/** PE-owned read projection; never issues, mutates or freezes grants. */
import {boundCallerAccessDecision} from './permissions.js';
import {callerHash} from './callerContracts.js';
import type {ProductSource} from './codingProductSource.js';
import {productPage,productMust,type ProductQuery} from './codingProductForms.js';
import type {ProductProfile} from './codingCallerProfileRead.js';
import type {CallerAccess} from './codingCallerForms.js';
export function codingPermissionView(s:ProductSource,q:ProductQuery,profiles:ProductProfile[]){
 const workspace=s.code.workspaces.find(w=>w.id===q.workspaceId);productMust(workspace,'NOT_FOUND');
 const select=(v:typeof s)=>({workspace:v.code.workspaces.find(w=>w.id===workspace.id),grants:[...(v.pe.callerGrants??[]),...(v.pe.workspaceGrants??[])].filter(g=>g.workspaceId===workspace.id),revision:v.pe.revision});s.watch(v=>select(v as typeof s));
 const rows=[...(s.pe.callerGrants??[]).filter(g=>g.workspaceId===workspace.id).map(g=>({id:g.id,source:'caller' as const,revision:g.revision,operations:g.operations,scopes:g.scopes,checkProfiles:g.checkProfiles.map(({id,revision,sha256,inputScopeIds})=>({id,revision,sha256,inputScopeIds})),grantedAt:g.grantedAt,revokedAt:g.revokedAt})),...(s.pe.workspaceGrants??[]).filter(g=>g.workspaceId===workspace.id).map(g=>({id:g.id,source:'workspace' as const,revision:g.revision,operations:g.operations,scopes:g.scopes.map(p=>({id:null,...p})),checkProfiles:[],grantedAt:g.grantedAt,revokedAt:g.revokedAt}))];
 const outer={workspaceId:workspace.id,peRevision:s.pe.revision!,rootBinding:callerHash(workspace.root),profiles,profileAvailability:profiles.length===2?'available' as const:'unavailable' as const};
 return {...outer,grants:productPage(rows,q,{route:'permissions',filter:workspace.id,root:callerHash(s.identity),collection:{source:select(s),profiles}},grants=>({...outer,grants}))};
}
export function codingAccessView(s:ProductSource,a:CallerAccess,profiles:ProductProfile[]){
 const ws=s.code.workspaces.find(w=>w.id===s.code.threads.find(t=>t.id===a.threadId)?.workspaceId);productMust(ws);
 const prior=boundCallerAccessDecision(s.pe,a,ws.id),completionPending=!!s.pe.callerDecisions?.some(d=>d.requestId===a.id);
 s.watch(v=>({revision:v.pe.revision,decisions:v.pe.callerDecisions?.filter(d=>d.requestId===a.id),grants:v.pe.callerGrants}));
 let decisionPreview:null|{peRevision:number;operations:string[];scopes:Array<{id:string;kind:string;path:string}>;checkProfiles:Array<{id:string;revision:number;sha256:string;inputScopeIds:string[]}>;previewDigest:string}=null;
 if(a.state==='pending'&&!prior&&s.pe.revision!>=a.sourcePeRevision){
  const profile=profiles.find(p=>p.available&&p.id===a.profileId);
  if(a.operation!=='check'||profile){const body={operations:[a.operation],scopes:[{id:a.id,kind:a.extent,path:a.target.relative}],checkProfiles:a.operation==='check'?[{id:profile!.id,revision:profile!.revision,sha256:profile!.sha256,inputScopeIds:[a.id]}]:[]};decisionPreview={...body,peRevision:s.pe.revision!,previewDigest:callerHash({request:a.requestDigest,workspace:ws.id,peRevision:s.pe.revision,...body})};}
 }
 return {requestId:a.id,executionId:a.executionId,relativePath:a.target.relative,operation:a.operation,extent:a.extent,profileId:a.profileId,reason:a.reason,sourcePeRevision:a.sourcePeRevision,state:a.state,acknowledged:a.ackDigest!==null,peRevision:s.pe.revision!,decision:prior?.decision??null,acknowledgementPending:!!prior&&a.ackDigest===null,completionPending,decisionPreview};
}
