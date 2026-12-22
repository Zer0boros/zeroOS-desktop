import type {CodingSecurityView} from '../../../shared/codingSecurity';
import type {CodingReviewView} from '../../../shared/codingReviewView';
import {boundedJsonRead} from '../../lib/zeroos/boundedJsonRead';
import {localBackendTransport} from './localTransport';
import type {BuildCatalog,BuildTaskPage,BuildCandidatePage,BuildPreviewReceipt,BuildProjectView,BuildResultView} from '../../../shared/buildObservation';
import {RESULT_VERIFY_TIMEOUT_MS} from '../review/verifyTimeout';
/** Run60: this client understands automatic-save observations (contract §7). */
const OBSERVATION={observationVersion:'3'} as const;
/** B2: the default transport bound; a long-poll's bound sits 5 s past its wait. */
const REQUEST_TIMEOUT_MS=15000;
/** B2 (BE 67cad67): the task read, optionally as a bounded long-poll. `wait` is sent only with a revision and never with
 * a cursor (the server ignores it there); wait 0 is the unchanged legacy read. */
export function buildTaskRequest(id:string,cursor:string|null=null,revision:string|null=null,wait=0){
 const poll=wait>0&&!cursor&&!!revision;
 return {path:`/coding/build/task?${new URLSearchParams({...OBSERVATION,id,...(cursor?{cursor}:{}),...(revision?{revision}:{}),...(poll?{wait:String(wait)}:{})})}`,timeoutMs:poll?wait+5000:REQUEST_TIMEOUT_MS};
}
export class BuildRefusal extends Error {constructor(message:string,readonly definite:boolean){super(message);}}
/** Existing authenticated Coding transport; no caller activation or retry of mutations. */
export class BuildClient {
 constructor(private readonly requestFetch:typeof fetch=(...args)=>fetch(...args)){}
 private async request<T>(path:string,body?:object,signal?:AbortSignal,timeoutMs=REQUEST_TIMEOUT_MS):Promise<T>{
  const {response,body:envelope}=await boundedJsonRead<{ok:boolean;data:T;error?:string|{message?:string}}>(`${localBackendTransport.origin}${path}`,{method:body?'POST':'GET',credentials:'include',cache:'no-store',redirect:'error',...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})},{signal,timeoutMs},'ZER0 Build request',this.requestFetch);
  if(!response.ok||envelope.ok!==true||!Object.hasOwn(envelope,'data'))throw new BuildRefusal(typeof envelope.error==='string'?envelope.error:envelope.error?.message??'Build request unavailable.',response.status>=400&&response.status<500);
  return envelope.data;
 }
 catalog(cursor:string|null=null,signal?:AbortSignal){return this.request<BuildCatalog>(`/coding/build/catalog?${new URLSearchParams({...OBSERVATION,...(cursor?{cursor}:{})})}`,undefined,signal);}
 task(id:string,cursor:string|null=null,revision:string|null=null,signal?:AbortSignal,wait=0){const {path,timeoutMs}=buildTaskRequest(id,cursor,revision,wait);return this.request<BuildTaskPage>(path,undefined,signal,timeoutMs);}
 /** Codex pass: the server's candidate read first runs the full result verification (server/codingAgent.ts:4272,
  * getCodingBuildResult), so it gets the same bound as a result read, not the 15 s default (which cut it off on a slow Mac). */
 candidate(id:string,cursor:string|null=null,signal?:AbortSignal){return this.request<BuildCandidatePage>(`/coding/build/candidate?${new URLSearchParams({...OBSERVATION,id,...(cursor?{cursor}:{})})}`,undefined,signal,RESULT_VERIFY_TIMEOUT_MS+5000);}
 /** Result reads: BuildController.loadResult owns the RESULT_VERIFY_TIMEOUT_MS bound; the transport bound sits just past it. */
 result(id:string,path?:string,signal?:AbortSignal,sourceDiff=false){return this.request<BuildResultView>(`/coding/build/result?${new URLSearchParams({...OBSERVATION,id,...(path?{path}:{}),...(sourceDiff?{sourceDiff:"1"}:{})})}`,undefined,signal,RESULT_VERIFY_TIMEOUT_MS+5000);}
 securityCheck(id:string,projectId:string,access:string,conversationId:string,revision:string,candidateDigest:string,signal:AbortSignal){return this.request<CodingSecurityView>('/coding/build/security-check',{version:2,id,projectId,access,conversationId,revision,candidateDigest},signal,300000);}
 advisoryReview(id:string,access:string,conversationId:string,revision:string,candidateDigest:string,signal:AbortSignal){return this.request<CodingReviewView>('/coding/build/advisory-review',{version:1,id,access,conversationId,revision,candidateDigest},signal,300000);}
 /** B20 (BE 8ca6c01): read-only folder check after an unknown Apply. Only a press calls it (FolderCheckFlow). */
 folderCheck(id:string,candidateDigest:string){return this.request<unknown>(`/coding/build/folder-check?${new URLSearchParams({id,candidateDigest})}`);}
 openSource(id:string,revision:string,path:string,destination?:'browser'){
  // A browser copy re-verifies the result after staging and makes two native calls.
  const timeoutMs=destination==='browser'?2*RESULT_VERIFY_TIMEOUT_MS+15000:undefined;
  return this.request<{opened:true;taskId:string;revision:string;path:string}>('/coding/build/open-source',{version:1,id,revision,path,confirm:true,...(destination?{destination}:{})},undefined,timeoutMs);
 }
 reveal(id:string,revision:string){return this.request<{revealed:true;taskId:string;directory:string}>('/coding/build/reveal',{version:1,id,revision,confirm:true});}
 destination(){return this.request<{path:string;scope:'app'}>('/coding/projects/build-destination');}
 browseDestination(){return this.request<{cancelled:boolean;path?:string}>('/coding/projects/build-destination/browse',{},undefined,130000);}
 /** B7: one-time OK for foreign project instructions. Sets the instructions-approved stamp only; never folder-allow or a grant change. */
 approveProjectInstructions(projectId:string){return this.request<{projectId:string;foreign:boolean;ownerOk:boolean;instructionsOwnerOkAt:number|null;allowedRoots:string[];approvalScope:string|null;grantsUnchanged:boolean}>('/coding/projects/instructions-approve',{projectId,confirm:true});}
 create(destination:string,name:string){return this.request<BuildProjectView>('/coding/projects/build',{destination,name,confirm:true});}
 submit(projectId:string,prompt:string){return this.request<{id:string}>('/coding/tasks/build',{projectId,prompt});}
 control(action:string,body:object){return this.request<{
  id?:string; status?:string; changedFiles?:string[]; binding?:{digest?:string};
  review?:{candidateDigest?:string;sourceCandidateDigest?:string}
 }>(`/coding/tasks/${action}`,body);}
 preview(id:string){return this.request<BuildPreviewReceipt>('/coding/tasks/preview',{id,confirm:true});}
}
