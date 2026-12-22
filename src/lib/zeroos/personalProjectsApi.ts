import {checkContentBrowserScope,type ContentBrowserScope} from './contentBrowserScope';
import {createPersonalConversationClient} from './conversationApi';
import type {ProjectRecord} from '../../../server/projects';
/** Fixture-only consumer. Never hydrates the Studio singleton or browser transcript. */
export function createPersonalProjectsClient(scope:ContentBrowserScope,requestFetch:typeof fetch=fetch){
 const check=()=>checkContentBrowserScope(scope);check();
 const conversations=createPersonalConversationClient(scope,requestFetch);
 async function call<T>(route:string,method='GET',body?:unknown):Promise<T>{
  check();const response=await requestFetch('http://127.0.0.1:8787'+route,{method,credentials:'include',cache:'no-store',...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  check();const value=await response.json();check();if(!response.ok||value?.ok!==true)throw Error('Personal Project request refused.');return value.data;
 }
 const list=()=>call<{revision:number;projects:ProjectRecord[]}>('/projects');
 return Object.freeze({list,
  create:(name:string,note:string,expectedRevision:number)=>call<ProjectRecord>('/projects/create','POST',{name,note,expectedRevision}),
  update:(id:string,name:string,note:string,expectedRevision:number)=>call<ProjectRecord>('/projects/'+encodeURIComponent(id),'PATCH',{name,note,expectedRevision}),
  createConversation:(projectId:string,operationId:string,expectedRevision:number)=>conversations.create(operationId,expectedRevision,projectId),
  async select(id:string){
   const projects=await list();if(!projects.projects.some(p=>p.id===id))throw Error('Personal Project unavailable.');
   const workspace=await conversations.load();check();
   const rows=workspace.conversations.filter(c=>c.projectId===id);
   return {projectId:id,workspace:{...workspace,conversations:rows,currentId:rows.some(c=>c.id===workspace.currentId)?workspace.currentId:''}};
  },
 });
}
