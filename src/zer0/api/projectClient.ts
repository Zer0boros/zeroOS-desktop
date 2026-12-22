import type {ConversationExperience} from '../../../shared/contracts/conversationExperience';
import type {WorkspacePayload} from '../../lib/zeroos/conversationDurability';
import {boundedJsonRead} from '../../lib/zeroos/boundedJsonRead';
import {localBackendTransport} from './localTransport';
import type {CodingProjectInspection} from '../../lib/zeroos/codingApi';
export type OrganizationProject={id:string;name:string;note:string;state:'active'|'archived'|'deleted';sourceLinks?:{id:string;codingProjectId:string;label:string}[];primarySourceId?:string|null};
export type ProjectList={revision:number;projects:OrganizationProject[]};
export type ScopedAccessView={peRevision:number;revokedProjectIds:string[];needsReapproval?:string[];locations:{id:string;kind:'recursive-parent'|'exact-project';directory:{path:string};revokedAt:number|null}[];bindings:{projectId:string;locationId:string;revokedAt:number|null}[]};
export class ProjectClient{
 private experience:ConversationExperience='zer0';
 setExperience(experience:ConversationExperience){this.experience=experience;}

 scopedSave(){return this.request<{version:1;peRevision:number;consents:{id:string;locationId:string;revokedAt:number|null}[]}>('/coding/scoped-save');}
 scopedSaveControl(body:object){return this.request<unknown>('/coding/scoped-save',body);}
 scopedAccess(){return this.request<ScopedAccessView>('/coding/scoped-access');}
 scopedControl(body:object){return this.request<unknown>('/coding/scoped-access',body);}
 enroll(path:string,locationId:string,expectedPeRevision:number,reallow=false){return this.request<{id:string}>('/coding/projects/enroll',{version:1,path,locationId,expectedPeRevision,...(reallow?{reallow:true}:{})});}
 constructor(private readonly requestFetch:typeof fetch=(...args)=>fetch(...args)){}
 private async request<T>(path:string,body?:object,timeoutMs=15000,method=body?'POST':'GET'){if(path.startsWith('/projects')||path.startsWith('/conversations'))path+=(path.includes('?')?'&':'?')+'experience='+this.experience;const r=await boundedJsonRead<{ok:boolean;data:T;error?:{message?:string;code?:string}}>(localBackendTransport.origin+path,{method,credentials:'include',cache:'no-store',redirect:'error',...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})},{timeoutMs},'Projects',this.requestFetch);if(!r.response.ok||!r.body.ok)throw new ProjectRequestError(r.body.error?.message??'Project operation unavailable.',r.response.status,r.body.error?.code);return r.body.data;}
 update(id:string,name:string,note:string,expectedRevision:number){return this.request<OrganizationProject>('/projects/'+encodeURIComponent(id),{name,note,expectedRevision},15000,'PATCH');}
 workspace(access='user'){return this.request<{workspace:WorkspacePayload}>('/conversations?access='+encodeURIComponent(access));}
 members(projectId:string){return this.request<{members:ProjectMember[]}>('/projects/members?projectId='+encodeURIComponent(projectId));}
 organize(body:object){return this.request<{workspace:WorkspacePayload}>('/conversations/organize',body);}
 transition(member:Pick<ProjectMember,'access'|'id'|'projectId'>,state:'archived'|'active',expectedRevision:number){return this.request<{workspace:WorkspacePayload}>('/conversations/'+(state==='archived'?'archive':'restore'),{access:member.access,conversationId:member.id,expectedProjectId:member.projectId,expectedRevision});}
 archiveEmpty(id:string,expectedRevision:number){return this.request<OrganizationProject>('/projects/'+encodeURIComponent(id)+'/archive-empty',{confirm:true,expectedRevision});}
 restore(id:string){return this.request<unknown>('/projects/'+encodeURIComponent(id)+'/restore',{});}
 reveal(projectId:string,sourceId:string,expectedRevision:number){return this.request<{revealed:boolean}>('/projects/reveal',{version:1,projectId,sourceId,expectedRevision,confirm:true});}
 async archiveMembers(members:ProjectMember[],result:(text:string)=>void){
  for(const member of members.filter(m=>m.state==='active')){
   const {workspace}=await this.workspace(member.access);
   try{await this.transition(member,'archived',workspace.revision);result(`${member.title}: archived; Project membership retained.`);}
   catch(error){if(!(error instanceof ProjectRequestError)||error.status!==409)throw error;result(`${member.title}: refused — ${error.message}`);}
  }
 }
 /** Moves each member out; only an exact no-write refusal of one chat's own work lets the others continue. Anything else throws. */
 async removeProjectMembers(projectId:string,result:(text:string)=>void){
  const observed=await this.members(projectId);let kept=0;
  for(const member of observed.members){
   const {workspace}=await this.workspace(member.access);
   try{await this.organize({version:1,operationId:crypto.randomUUID(),access:member.access,expectedOrganizationRevision:workspace.organization?.revision??0,op:'remove-member',conversationId:member.id,expectedRevision:workspace.revision,expectedProjectId:projectId,projectId:null});}
   catch(error){if(!memberRemovalRefusal(error))throw error;kept++;result(`${member.title}: not moved — ${error.message}`);continue;}
   result(`${member.title}: moved to standalone; work retained.`);
  }
  if(kept){result(`Project kept: ${kept} chat${kept===1?'':'s'} could not be moved. Try again when the work has finished or been resolved.`);return;}
  const latest=await this.list();await this.archiveEmpty(projectId,latest.revision);
  result('Empty Project archived. Chats, files and grants retained.');
 }
 list(){return this.request<ProjectList>('/projects');}
 create(id:string,name:string,expectedRevision:number){return this.request<OrganizationProject>('/projects/create',{id,name,expectedRevision});}
 browse(){return this.request<{cancelled:boolean;project?:CodingProjectInspection}>('/coding/projects/browse',undefined,130000);}
 status(){return this.request<{projects:{id:string;realPath:string;allowedRoots:string[];name:string;approvalScope:string|null}[]}>('/coding/status');}
 register(project:CodingProjectInspection,allowedRoots:string[]){return this.request<{id:string}>('/coding/projects/register',{name:project.name,path:project.path,allowedRoots});}
 sources(body:object){return this.request<{project:OrganizationProject;revision:number}>('/projects/sources',body);}
}

export type ProjectMember={access:'user'|'advanced'|'admin';id:string;title:string;state:'active'|'archived'|'deleted';revision:number;projectId:string};

export class ProjectRequestError extends Error{constructor(message:string,readonly status:number,readonly code?:string){super(message);}}

/**
 * Exact Supervisor refusals of one chat's `remove-member` that are raised before any write and concern only that chat's
 * own work, so the rest of Remove project may continue (ZER0-PROJECT-REMOVE-PARTIAL-01). CODING_CONTROL_REFUSED also
 * wraps Coding-wide faults (store, owner, root or generation changes) and PROJECT_ARCHIVED covers other Project-state
 * refusals, so only these exact messages qualify. Anything else, including stale revisions, changed membership, other
 * codes, 400, 5xx and transport failures, stops the batch for a current-state read.
 */
const CONTINUABLE_REMOVAL_REFUSALS:Readonly<Record<string,readonly string[]>>={
 CODING_CONTROL_REFUSED:['Linked Coding work is active.','Linked Coding work is live or unresolved.','Coding interruption Runtime work remains live or unconfirmed.'],
 PROJECT_ARCHIVED:['An active reply must finish before removing this chat from its Project.'],
};
export function memberRemovalRefusal(error:unknown):error is ProjectRequestError{
 return error instanceof ProjectRequestError&&error.status===409&&!!error.code&&Object.hasOwn(CONTINUABLE_REMOVAL_REFUSALS,error.code)
  &&CONTINUABLE_REMOVAL_REFUSALS[error.code].includes(error.message);
}
