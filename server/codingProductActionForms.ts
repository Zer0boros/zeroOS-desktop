/** Closed Owner requests. IDs/digests express request identity, never authority. */
import path from 'node:path';
import {callerObject as obj,callerText,callerInteger,callerDigest,parseCallerId} from './callerContracts.js';
import {parseCallerGrant,type CallerGrant} from './callerAuthorityForms.js';
import {ProductError,productMust as must} from './codingProductForms.js';
export type GrantRequest={workspaceId:string;grantId:string;expectedRevision:number;rootBinding:string;operations:CallerGrant['operations'];scopes:CallerGrant['scopes'];checkProfiles:Array<Omit<CallerGrant['checkProfiles'][number],'dependencyApprovalRefs'>>;confirm:true};
export type RevokeRequest={workspaceId:string;grantId:string;expectedRevision:number;confirm:true};
export type AccessRequest={requestId:string;decision:'accept'|'decline';expectedRevision:number;previewDigest:string|null;confirm:true};
export type RecoveryKind='workspace'|'check-job'|'caller';
export type RecoveryCheck={kind:RecoveryKind;targetId:string;consent:true};
export type RecoveryConfirm={reviewId:string;action:string;idempotencyId:string;consent:true};
export function productId(v:unknown,prefix:string){const id=parseCallerId(v);must(id.startsWith(prefix+'_'),'INVALID_REQUEST');return id;}
export function parseProductAction(action:string,raw:unknown):Record<string,unknown>{try{
 let v:Record<string,unknown>;
 switch(action){
 case 'workspace-selection':v=obj(raw,['projectId']);if(v.projectId!==null)callerText(v.projectId);break;
 case 'workspaces':v=obj(raw,['selectionId','confirm']);productId(v.selectionId,'ps');break;
 case 'threads':v=obj(raw,['workspaceId','threadId','confirm']);productId(v.workspaceId,'ws');productId(v.threadId,'wt');break;
 case 'grants':{v=obj(raw,['workspaceId','grantId','expectedRevision','rootBinding','operations','scopes','checkProfiles','confirm']);productId(v.workspaceId,'ws');productId(v.grantId,'cg');callerInteger(v.expectedRevision);callerDigest(v.rootBinding);must(Array.isArray(v.checkProfiles),'INVALID_REQUEST');const profiles=v.checkProfiles.map(p=>{const q=obj(p,['id','revision','sha256','inputScopeIds']);return{...q,dependencyApprovalRefs:[]};});const grant=parseCallerGrant({kind:'caller-grant',version:1,id:v.grantId,workspaceId:v.workspaceId,root:{path:'/synthetic-form',dev:1,ino:1},operations:v.operations,scopes:v.scopes,checkProfiles:profiles,revision:1,grantedAt:1,revokedAt:null});must(grant.scopes.every(s=>!/[\\*?\[\]{}]/.test(s.path)&&!path.win32.isAbsolute(s.path)),'INVALID_REQUEST');break;}
 case 'revoke-grant':v=obj(raw,['workspaceId','grantId','expectedRevision','confirm']);productId(v.workspaceId,'ws');productId(v.grantId,'cg');callerInteger(v.expectedRevision);break;
 case 'stop':v=obj(raw,['executionId','sessionId','incarnation']);Object.values(v).forEach(parseCallerId);break;
 case 'access-decision':v=obj(raw,['requestId','decision','expectedRevision','previewDigest','confirm']);parseCallerId(v.requestId);callerInteger(v.expectedRevision);must(v.decision==='accept'||v.decision==='decline','INVALID_REQUEST');if(v.decision==='accept'){if(v.previewDigest!==null)callerDigest(v.previewDigest);}else must(v.previewDigest===null,'INVALID_REQUEST');break;
 case 'recovery/check':v=obj(raw,['kind','targetId','consent']);must(['workspace','check-job','caller'].includes(String(v.kind)),'INVALID_REQUEST');productId(v.targetId,v.kind==='workspace'?'wu':v.kind==='check-job'?'cj':'ce');break;
 case 'recovery/confirm':v=obj(raw,['reviewId','action','idempotencyId','consent']);productId(v.reviewId,'pr');callerText(v.idempotencyId);must(['continue_from_verified_current_files','keep_workspace_isolated','resolve','isolate','settle_inert','decline_access','complete_access'].includes(String(v.action)),'INVALID_REQUEST');break;
 default:throw new ProductError('INVALID_REQUEST');
 }
 if('confirm'in v)must(v.confirm===true,'INVALID_REQUEST');if('consent'in v)must(v.consent===true,'INVALID_REQUEST');return v;
 }catch{throw new ProductError('INVALID_REQUEST');}}
