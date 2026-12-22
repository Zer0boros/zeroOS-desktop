import {coding,fs,path,home,responses,permissions} from './codingBuild.fixture.js';
const c=await import('./conversations.js');
/** Run58 managed automatic saving: scripted provider, disposable roots only. */
export async function area(key:string){
 let state=(await permissions.readManagedArea()).area;
 if(!state){const parent=await fs.mkdtemp(path.join(home,'autosave-area-'));state=(await coding.managedAreaControl({version:1,operationId:key+'-area',expectedPeRevision:(await permissions.readManagedArea()).peRevision,op:'allow',parent:{path:parent}})).area;}
 return state;
}
/**
 * zer0a-gates (Owner 17 Nov): managed automatic saving was removed. There is no enable control any more.
 * This writes the consent record a pre-removal build would have left in permissions/store.json, so tests
 * can prove an OLD consent is inert: its folders' drafts stop at review_ready for Review/Apply.
 */
export async function legacyConsent(key:string,target?:{id:string}){
 const a=target?(await permissions.readManagedArea(undefined,target.id)).area!:await area(key);
 const file=path.join(a.dataRoot.path,'permissions/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
 const revision=(store.revision??0)+1,hex=(n:number)=>n.toString(16).padStart(12,'0');
 const consent={version:1,id:`asc_00000000-0000-4000-8000-${hex((store.autoSaveConsents?.length??0)+1)}`,operationId:key+'-consent',scope:'managed-area-folders',
  area:{id:a.id,revision:a.revision,path:a.path,dev:a.dev,ino:a.ino,...(a.volume?{volume:a.volume}:{})},dataRoot:a.dataRoot,issuedAt:Date.now(),issuedAtRevision:revision,excludedProjects:[],revokedAt:null,revocationReason:null};
 await fs.writeFile(file,JSON.stringify({...store,schemaVersion:store.schemaVersion>=6?store.schemaVersion:5,revision,autoSaveConsents:[...(store.autoSaveConsents??[]).filter((c:{area:{id:string}})=>c.area.id!==a.id),consent]}));
 return consent;
}
/** Kept name for older tests: now writes an inert legacy consent (see legacyConsent). */
export async function enable(key:string){return legacyConsent(key);}
export async function chat(key:string){
 const w=(await c.loadWorkspace('user')).workspace;const created=await c.createConversation({version:1,operationId:key,access:'user',expectedRevision:w.revision,experience:'zer0',projectId:null});
 return created.conversationId;
}
export async function turn(chatId:string,key:string,project?:import('./codingAgent.js').CodingProject){
 let w=(await c.loadWorkspace('user')).workspace;const rows=structuredClone(w.conversations);rows.find(x=>x.id===chatId)!.messages.push({id:key+'-turn',role:'user',content:'Build a simple app',createdAt:Date.now()});w=await c.saveWorkspace('user',rows,chatId,w.revision);
 const input={access:'user' as const,conversationId:chatId,userMessageId:key+'-turn',requestId:key+'-request',expectedRevision:w.revision};
 if(!project){const a=(await permissions.readManagedArea()).area!;project=await coding.allocateManagedLocation({area:a,access:'user',conversationId:chatId},async p=>p);w=await c.associateConversationCodingProject(input,project.id);input.expectedRevision=w.revision;}
 const head=await coding.conversationCodingDraftHead(project.id,'user',chatId);
 return {project,issued:await c.publishConversationCodingWork(input,head)};
}
export const script=(text:string)=>responses.push({action:'CREATE',path:'app/index.html',text},{action:'FINAL',summary:'done'});
