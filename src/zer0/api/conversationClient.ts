import {bindCodingWorkspace} from './draftScope';
import {MANAGED_AREA_COLLISION} from '../../../shared/contracts/managedCoding';
import type {RouteV2Result} from '../../../shared/contracts/conversationRoute';
import type {ManagedArea,ManagedLimits,ManagedVolume} from '../../../shared/contracts/managedCoding';
import {boundedJsonRead} from '../../lib/zeroos/boundedJsonRead';
import {localBackendTransport} from './localTransport';
import type {WorkspacePayload} from '../../lib/zeroos/conversationDurability';
import type {ConversationExperience} from '../../../shared/contracts/conversationExperience';
import type {AccessLevel} from '../../lib/zeroos/types';
import type {Conversation} from '../../lib/zeroos/types';
import type {ChatRequestSnapshot} from '../../../shared/contracts/chatRequest';
import type {CodingModelChoices} from '../../../shared/contracts/modelLibrary';
import type {CodingProposal} from '../../../shared/contracts/conversationCoding';
export type TurnRequest={version:1|2;access:AccessLevel;conversationId:string;userMessageId:string;requestId:string;expectedRevision:number;repairTaskId?:string};
export type RouteReply={version:1;proposal:CodingProposal;needsProject?:true;task?:{id:string;projectId:string;status:string}};
export type Consent={projectId:string}|{name:string}|{useManaged:true};
export class ConversationRefusal extends Error {constructor(message:string,readonly definite:boolean,readonly code?:string){super(message);}}
/** Authenticated existing owner routes. Each mutation is sent once; reads never resend it. */
export class ConversationClient {
 private experience:ConversationExperience='zer0';
 setExperience(experience:ConversationExperience){this.experience=experience;}
 constructor(private readonly requestFetch:typeof fetch=(...args)=>fetch(...args),readonly access:AccessLevel='user'){}
 private async request<T>(path:string,body?:object,timeoutMs=15000):Promise<T>{
  if(path.startsWith('/conversations'))path+=(path.includes('?')?'&':'?')+'experience='+this.experience;
  const result=await boundedJsonRead<T&{ok?:boolean;code?:unknown;error?:string|{message?:string;code?:string}}>(localBackendTransport.origin+path,{method:body?'POST':'GET',credentials:'include',cache:'no-store',redirect:'error',...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})},{timeoutMs},'ZER0 conversation request',this.requestFetch);
  if(!result.response.ok||result.body.ok===false)throw new ConversationRefusal(typeof result.body.error==='string'?result.body.error:result.body.error?.message??'Conversation source unavailable.',result.response.status>=400&&result.response.status<500&&(path!=='/coding/managed-area'||result.body.code===MANAGED_AREA_COLLISION),result.response.status===409&&typeof result.body.error==='object'?result.body.error?.code:undefined);
  bindCodingWorkspace((result.body as {data?:unknown}).data,!body&&path.startsWith('/conversations?'));
  return result.body;
 }
 async codingModelChoices(conversationId:string|null){
  const query=new URLSearchParams({access:this.access});
  if(conversationId)query.set('conversationId',conversationId);
  return (await this.request<{data:CodingModelChoices}>('/conversations/models?'+query)).data;
 }
 async setCodingModel(conversationId:string,modelId:string|null,selectionRevision:string){
  return (await this.request<{data:CodingModelChoices}>('/conversations/models',
   {access:this.access,conversationId,modelId,selectionRevision})).data;
 }
 async seedProposal(conversationId:string,taskId:string){return (await this.request<{data:{operationId:string;source:{taskId:string;submission:string}|{commit:string}}}>('/coding/save-elsewhere?'+new URLSearchParams({access:this.access,conversationId,taskId}))).data;}
 async saveElsewhere(body:object){return (await this.request<{data:{cancelled:true}|{newConversationId:string;taskId?:string}}>('/coding/save-elsewhere',{...body,version:2,access:this.access},150000)).data;}
 async seedOutcome(operationId:string){return (await this.request<{data:{state:string;newConversationId?:string;taskId?:string}}>('/coding/save-elsewhere?'+new URLSearchParams({access:this.access,operationId}))).data;}
 async inspectRestoredCapture(captureId:string,codingProjectId:string){return (await this.request<{data:{label:string;filesDigest:string;files:{path:string;text:string}[]}}>('/coding/restored-captures?'+new URLSearchParams({access:this.access,captureId,codingProjectId}),undefined,120000)).data;}
 async folderApproval(conversationId:string){return (await this.request<{data:import('../../../shared/contracts/managedFolderApproval').ConversationFolderApproval}>('/conversations/coding-project/approval?access='+this.access+'&conversationId='+encodeURIComponent(conversationId))).data;}
 async approveFolder(view:import('../../../shared/contracts/managedFolderApproval').ConversationFolderApproval){return (await this.request<{data:import('../../../shared/contracts/managedFolderApproval').ConversationFolderApproval}>('/conversations/coding-project/approval',{...view,access:this.access,confirm:true})).data;}
 async restoredCaptures(){return (await this.request<{data:{captureId:string|null;locations:{codingProjectId:string;head:string;name:string}[];failed:{taskId:string;candidateDigest:string}[];excluded:{taskId:string;reason:string}[];unavailableLocations:{codingProjectId:string;allocationKey:string;path:string;reason:string}[];areaExclusions:{areaId:string;path:string;reason:string}[];external:string[]}}>('/coding/restored-captures?access='+this.access,undefined,120000)).data;}
 async adoptionProposal(captureId:string,codingProjectId:string){return (await this.request<{data:{operationId:string}}>('/coding/restored-captures/adopt?'+new URLSearchParams({access:this.access,captureId,codingProjectId}),undefined,120000)).data;}
 async adoptCapture(body:object){return (await this.request<{data:{newConversationId:string;taskId?:string}}>('/coding/restored-captures/adopt',{...body,version:1,access:this.access},120000)).data;}
 async managedArea(parent?:string){return (await this.request<{data:{area:ManagedArea|null;areas?:ManagedArea[];needsReapproval?:string[];defaultAreaId?:string|null;peRevision:number;volume:ManagedVolume;defaults:{parentPath:string;limits:ManagedLimits}}}>('/coding/managed-area'+(parent?'?parent='+encodeURIComponent(parent):''))).data;}
 async changeManagedArea(body:object){return (await this.request<{data:{area:ManagedArea;peRevision:number}}>('/coding/managed-area',body)).data;}
 // Keep the current client's mode unchanged while looking up a reported copy.
 async loadCodingHistory(){
  const coding=new ConversationClient(this.requestFetch,this.access);
  coding.setExperience('zer0');
  return coding.load();
 }
 async load(){return (await this.request<{data:{workspace:WorkspacePayload}}>('/conversations?access='+this.access)).data.workspace;}
 async pollHistory(){
  const {data}=await this.request<{data:{workspace:WorkspacePayload}|{deferred:true}}>('/conversations?access='+this.access+'&refresh=scheduled');
  if('deferred' in data&&data.deferred===true&&Object.keys(data).length===1)return null;
  if('workspace' in data&&data.workspace)return data.workspace;
  throw new Error('Conversation history unavailable.');
 }
 async organize(body:object){return (await this.request<{data:{workspace:WorkspacePayload}}>('/conversations/organize',body)).data.workspace;}
 async transition(conversationId:string,state:'deleted'|'active',expectedRevision:number,expectedProjectId:string|null){return (await this.request<{data:{workspace:WorkspacePayload}}>('/conversations/'+(state==='deleted'?'delete':'restore'),{access:this.access,conversationId,expectedRevision,...(expectedProjectId?{expectedProjectId}:{})})).data.workspace;}
 async save(conversations:Conversation[],currentId:string,expectedRevision:number){return (await this.request<{data:{workspace:WorkspacePayload}}>('/conversations/save',{access:this.access,conversations,currentId,expectedRevision})).data.workspace;}
 async research(conversation:Conversation,userMessageId:string,requestId:string){
  const {attachmentTransport}=await import('../../../shared/contracts/chatAttachments');const selected=conversation.messages.find(m=>m.id===userMessageId)?.attachments??[];
  const attachmentSelection=await Promise.all(selected.map(async a=>({messageId:userMessageId,attachmentId:a.id,transportSha256:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(attachmentTransport(a))))).map(n=>n.toString(16).padStart(2,'0')).join('')})));
  return this.request<{request:ChatRequestSnapshot}>('/ai-runtime/research',{requestId,conversationId:conversation.id,userMessageId,access:this.access,capability:'research',projectId:conversation.projectId,messages:conversation.messages.filter(m=>m.role!=='system').map(({id,role,content})=>({id,role,content})),attachmentSelection},120000);
 }
 async sourceTurn(conversationId:string,userMessageId:string,expectedRevision:number,selectedSourceId:string|null=null){return (await this.request<{data:{status:'ready'|'needs-source';options:{id:string;label:string}[];workspace:WorkspacePayload}}>('/conversations/turn',{version:1,access:this.access,conversationId,userMessageId,expectedRevision,selectedSourceId})).data;}
 async create(operationId:string,expectedRevision:number,experience:ConversationExperience,projectId:string|null=null){return (await this.request<{data:{conversationId:string;revision:number}}>('/conversations/create',{version:1,operationId,access:this.access,expectedRevision,experience,projectId})).data;}
 async chooseWorkingFolder(conversationId:string|null,expectedRevision:number,operationId:string){
  return (await this.request<{data:{cancelled:true}|{cancelled:false;conversationId:string;revision:number}}>('/coding/working-folder/choose',{version:1,access:this.access,conversationId,expectedRevision,operationId},150000)).data;
 }
 async prepareDefaultWorkingFolder(conversationId:string,expectedRevision:number,operationId:string){
  return (await this.request<{data:{available:boolean;revision:number}}>('/coding/working-folder/default',{version:1,access:this.access,conversationId,expectedRevision,operationId},120000)).data;
 }
 async workingLocation(){return (await this.request<{data:{name:string|null}}>('/coding/working-folder/location')).data;}
 async sessionSaveCatalog(){return (await this.request<{data:import('../../../shared/contracts/managedAutoSave').SessionSaveCatalog}>('/coding/working-folder/location?setting=session-saving')).data;}
 async setSessionSaving(view:import('../../../shared/contracts/managedAutoSave').SessionSaveSetting,enabled:boolean){
  return (await this.request<{data:import('../../../shared/contracts/managedAutoSave').SessionSaveCatalog}>('/coding/working-folder/location',{version:3,enabled,areaId:view.areaId,areaRevision:view.areaRevision,peRevision:view.peRevision})).data;
 }
 async currentWorkingFolder(conversationId:string){
  return (await this.request<{data:{name:string|null}}>('/coding/working-folder/current?'+new URLSearchParams({access:this.access,conversationId}))).data.name;
 }
 async chooseWorkingLocation(choice?:{turn:TurnRequest;source:'suggested'|'pick';remember:boolean}){
  return (await this.request<{data:{cancelled:true;reason?:'timeout'}|{cancelled:false;name:string}}>('/coding/working-folder/location',choice?{...choice.turn,source:choice.source,remember:choice.remember}:{version:1},150000)).data;
 }
 route(body:TurnRequest,confirmBuild?:true){return this.request<{data?:RouteReply;request?:ChatRequestSnapshot;dataV2?:RouteV2Result}>('/conversations/route',confirmBuild?{...body,confirmBuild}:body,120000);}
 async consent(turn:TurnRequest,choice:Consent){return (await this.request<{data:{workspace:WorkspacePayload}}>('/conversations/coding-project',{...turn,...choice,confirm:true},'name' in choice?150000:15000)).data.workspace;}
 requests(requestId?:string){return this.request<{requests:ChatRequestSnapshot[];sessionId:string;unknown?:boolean}>('/ai-runtime/requests'+(requestId?'?'+new URLSearchParams({requestId}):''));}
 stop(requestId:string,sessionId:string){return this.request<{cancelled:boolean;codingHandoff?:{taskId:string;submission:string}}>('/ai-runtime/cancel',{requestId,sessionId});}
}
