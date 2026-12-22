import {isPersonalPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {conversationPartitionAccess,type ContentScope} from './contentPartition.js';
import {createProjectsService,type ProjectRecord} from './projects.js';
import {createConversationOwner} from './conversations.js';
import {serializePersonalContent} from './personalContentQueue.js';

export function createPersonalProjects(scope:ContentScope){
 const binding=conversationPartitionAccess(scope);if(!isPersonalPrincipal(scope.principal))throw Error('Personal scope required.');
 const check=()=>{conversationPartitionAccess(scope);};
 const service=createProjectsService(async()=>{check();return binding.root;},{strict:true,check,serialize:work=>serializePersonalContent(scope,work)});
 const read=async()=>{check();const data=await service.list();check();return data;};
 return Object.freeze({
  async list(){return serializePersonalContent(scope,async()=>{
   const data=await read(),workspace=await createConversationOwner(scope).loadWorkspace('user');data.validate?.();check();
   return {revision:data.revision,projects:data.projects.map(p=>({...p,chats:workspace.workspace.conversations.filter(c=>c.projectId===p.id).length,files:0,memory:0,agents:0,tasks:0}))};
  });},
  create(input:Partial<ProjectRecord>,revision:number){
   if(Object.keys(input).some(k=>!['id','name','note'].includes(k))||!Number.isSafeInteger(revision)||revision<0)throw Error('Unsupported Personal Project input.');
   return service.create(input,revision);
  },
  update(id:string,patch:{name?:unknown;note?:unknown},revision:number){
   if(Object.keys(patch).some(k=>!['name','note'].includes(k))||!Number.isSafeInteger(revision)||revision<0)throw Error('Unsupported Personal Project input.');
   return service.update(id,patch,revision);
  },
  async members(id:string){return serializePersonalContent(scope,async()=>{
   const data=await read();if(!data.projects.some(p=>p.id===id))throw Error('Project unavailable.');
   const {workspace}=await createConversationOwner(scope).loadWorkspace('user');data.validate?.();check();
   return {members:workspace.conversations.filter(c=>c.projectId===id).map(c=>({access:'user',id:c.id,title:c.title,projectId:id,revision:workspace.revision}))};
  });},
  /** Caller already owns the shared partition turn. Recheck at conversation rename. */
  async validateReferences(ids:string[]){
   const data=await read();if(ids.some(id=>!data.projects.some(p=>p.id===id&&p.state==='active')))throw Error('Project unavailable.');
   return ()=>{check();data.validate?.();};
  },
 });
}
