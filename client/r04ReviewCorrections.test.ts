import {establishAttachmentSession} from './fixtures/attachmentStudioSession';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationDurability, type WorkspacePayload } from '../src/lib/zeroos/conversationDurability';
import type { AccessLevel, Conversation } from '../src/lib/zeroos/types';
const data=new Map<string,string>();const storage={getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>{data.set(k,v);},removeItem:(k:string)=>{data.delete(k);}};
Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage});
Object.defineProperty(globalThis,'window',{configurable:true,value:{localStorage:storage,sessionStorage:storage,addEventListener:()=>{}}});
const chat=(id:string,projectId?:string):Conversation=>({id,title:id,createdAt:1,updatedAt:1,messages:[],...(projectId?{projectId}:{})});
const remote=(access:AccessLevel='user',conversations:Conversation[]=[chat('chat')]):WorkspacePayload=>({schemaVersion:1,access,revision:0,conversations,currentId:conversations[0]?.id??'',savedAt:1});
const withPrompt=(text:string)=>[{...chat('chat'),messages:[{id:text,role:'user' as const,content:text,createdAt:1}]}];
const offline=async()=>{throw Object.assign(new Error('conflict'),{status:409});};
const previous=new ConversationDurability(offline,storage);previous.accept('user',remote(),0);await previous.save('user',withPrompt('older recovery'),'chat');await previous.resolve('user',async()=>remote());await previous.save('user',withPrompt('latest restored'),'chat');
const {useZeroOS}=await import('../src/lib/zeroos/store/index');
const {conversationDurability:c}=await import('../src/lib/zeroos/conversationApi');
const nav=await import('../src/lib/zeroos/chatNavigation');
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return{promise,resolve};}
const response=(value:unknown)=>new Response(JSON.stringify({ok:true,data:value}),{status:200});
async function drain(access:AccessLevel='user'){if(!c.get(access).pending)return;await new Promise<void>(r=>{const off=c.subscribe(()=>{if(!c.get(access).pending){off();r();}});});}
async function reset(){for(const access of ['user','advanced','admin'] as const){await drain(access);c.discardRecovery(access);await c.resolve(access,async()=>remote(access,[]));c.discardRecovery(access);}useZeroOS.setState({access:'user',conversations:[],currentId:'',workspaces:{user:{conversations:[],currentId:''},advanced:{conversations:[],currentId:''},admin:{conversations:[],currentId:''}},projects:[],sending:false});nav.clearNewChatSelection();}

test('R04-A restored slots survive production content actions from a fresh empty page until explicit resolution',async(t)=>{
 t.mock.method(globalThis,'fetch',async()=>response({exists:true,workspace:remote()}));
 const original=c.export('user');const bytes=storage.getItem('zeroos-chat-recovery-user');assert.ok(original.includes('older recovery'));assert.ok(original.includes('latest restored'));
 assert.deepEqual(useZeroOS.getState().conversations,[]);await useZeroOS.getState().hydrateConversations('user');
 useZeroOS.getState().newConversation('p');assert.equal(useZeroOS.getState().pushUser('fresh unrelated',[]),'');useZeroOS.getState().pushAssistant('unrelated reply',{},'chat');useZeroOS.getState().renameConversation('chat','rename');useZeroOS.getState().pinConversation('chat',true);useZeroOS.getState().deleteConversation('chat');useZeroOS.getState().moveConversationToProject('chat',null);
 await c.save('user',withPrompt('direct unrelated'),'chat');c.retain('user',withPrompt('retain unrelated'),'chat');
 assert.equal(c.export('user'),original);assert.equal(storage.getItem('zeroos-chat-recovery-user'),bytes);assert.deepEqual(useZeroOS.getState().conversations,[]);assert.equal(c.beginGeneration('user'),null);
 c.discardRecovery('user');await useZeroOS.getState().resolveConversations('user');assert.equal(c.get('user').restored,false);assert.ok(c.export('user').includes('latest restored'));
 t.mock.method(globalThis,'fetch',async(_url:RequestInfo|URL,init?:RequestInit)=>{const body=JSON.parse(String(init?.body)) as {expectedRevision:number;conversations:Conversation[];currentId:string};return response({workspace:{...remote(),revision:body.expectedRevision+1,conversations:body.conversations,currentId:body.currentId}});});
 assert.ok(useZeroOS.getState().pushUser('new work after resolution',[]));await drain();assert.equal(c.get('user').status,'saved');assert.ok(c.export('user').includes('latest restored'));assert.equal(useZeroOS.getState().conversations[0].messages[0].content,'new work after resolution');
});

for(const exists of [true,false])test(`R04-B delayed AI response protects its prompt when canonical chat is ${exists?'present':'absent'}`,async(t)=>{
 await reset();const base=remote();useZeroOS.setState({conversations:base.conversations,currentId:'chat',workspaces:{...useZeroOS.getState().workspaces,user:{conversations:base.conversations,currentId:'chat'}}});
 let gets=0;t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{if(String(input).includes('/conversations?')){gets++;return response({exists:true,workspace:remote('user',exists?[chat('chat')]:[])});}return new Response(JSON.stringify({error:{message:'conflict'}}),{status:409});});
 const answer=deferred<string>();const finish=c.beginGeneration('user');assert.ok(finish);useZeroOS.getState().pushUser('prompt producing the response',[]);
 const generation=(async()=>{try{useZeroOS.getState().pushAssistant(await answer.promise,{},'chat');}finally{finish();}})();
 await drain();assert.equal(c.get('user').pending,0);assert.equal(c.get('user').status,'conflict');
 await assert.rejects(useZeroOS.getState().resolveConversations('user'),/outstanding chat response/);assert.equal(gets,0);
 answer.resolve('delayed response');await generation;await drain();
 assert.deepEqual(useZeroOS.getState().conversations[0].messages.map(m=>m.content),['prompt producing the response','delayed response']);assert.ok(c.export('user').includes('prompt producing the response'));assert.ok(c.export('user').includes('delayed response'));
 await useZeroOS.getState().resolveConversations('user');assert.equal(gets,1);assert.ok(c.export('user').includes('delayed response'));assert.equal(useZeroOS.getState().conversations.length,exists?1:0);
});

test('R04-B new generation is denied during recovery fetch and during actual store replacement',async(t)=>{
 await reset();const arrived=deferred<void>(),read=deferred<Response>();t.mock.method(globalThis,'fetch',async()=>{arrived.resolve();return read.promise;});
 const resolving=useZeroOS.getState().resolveConversations('user');await arrived.promise;
 assert.equal(c.beginGeneration('user'),null);assert.equal(useZeroOS.getState().pushUser('must not start yet',[]),'');assert.deepEqual(useZeroOS.getState().conversations,[]);
 let checked=false;const unsubscribe=useZeroOS.subscribe(state=>{if(state.currentId==='chat'){checked=true;assert.equal(c.get('user').resolving,true);assert.equal(c.beginGeneration('user'),null);}});
 read.resolve(response({exists:true,workspace:remote()}));await resolving;unsubscribe();assert.equal(checked,true);const end=c.beginGeneration('user');assert.ok(end);end();
});

const reviewedDelete = {project:{id:'p',name:'P',state:'active' as const},token:'fixture',members:[],revisions:{user:0,advanced:0,admin:0}};
for(const deleteChats of [false,true])test(`R04-C ${deleteChats?'retain recoverably':'detach'} empty project drafts across accesses without resurrecting marker on reload/send`,async(t)=>{
 await reset();const revisions={user:0,advanced:0,admin:0};
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  if(String(input).endsWith('/projects/delete'))return response({id:'p',state:'deleted'});
  if(String(input).includes('/conversations?')){const access=new URL(String(input)).searchParams.get('access') as AccessLevel;return response({exists:true,workspace:{...remote(access,[]),revision:revisions[access]}});}
  const body=JSON.parse(String(init?.body)) as {access:AccessLevel;expectedRevision:number;conversations:Conversation[];currentId:string};assert.ok(body.conversations.every(conv=>conv.projectId!=='p'));revisions[body.access]=body.expectedRevision+1;return response({workspace:{...remote(body.access,body.conversations),currentId:body.currentId,revision:revisions[body.access]}});
 });
 useZeroOS.setState({projects:[{id:'p',name:'P',note:'',updatedAt:1,chats:0,files:0,memory:0,agents:0,tasks:0,state:'active'},
  {id:'unrelated',name:'Unrelated',note:'',updatedAt:1,chats:0,files:0,memory:0,agents:0,tasks:0,state:'active'}]});
 const ids:Partial<Record<AccessLevel,string>>={};
 for(const access of ['user','advanced','admin'] as const){useZeroOS.getState().setAccess(access);useZeroOS.getState().newConversation('unrelated');ids[access]=useZeroOS.getState().currentId;useZeroOS.getState().newConversation('p');}
 nav.setNewChatProjectSelection('p');assert.equal(await useZeroOS.getState().deleteProject('p',deleteChats,reviewedDelete),true);assert.equal(nav.newChatProjectId(),undefined);
 for(const access of ['user','advanced','admin'] as const){useZeroOS.getState().setAccess(access);await useZeroOS.getState().hydrateConversations(access);const list=useZeroOS.getState().conversations;assert.ok(list.some(conv=>conv.id===ids[access]&&conv.projectId==='unrelated'));assert.ok(list.every(conv=>conv.projectId!=='p'));assert.equal(list.length,2);assert.ok(useZeroOS.getState().pushUser('first send after deletion',[]));await drain(access);}
 // Fresh empty browser view + retained session marker + canonical hydration.
 useZeroOS.setState({conversations:[],currentId:'',workspaces:{...useZeroOS.getState().workspaces,admin:{conversations:[],currentId:''}}});await useZeroOS.getState().hydrateConversations('admin');useZeroOS.getState().pushUser('first send after reload',[]);await drain('admin');assert.ok(useZeroOS.getState().conversations.every(conv=>conv.projectId!=='p'));
});

test('R04-C only matching markers change; pending transcripts survive delayed deletion response',async(t)=>{
 await reset();nav.setNewChatProjectSelection('other');nav.clearDeletedProjectSelection('p');assert.equal(nav.newChatProjectId(),'other');
 const entered=deferred<void>(),deleted=deferred<Response>();t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{if(String(input).endsWith('/projects/delete')){entered.resolve();return deleted.promise;}if(String(input).includes('/conversations?'))return response({exists:true,workspace:remote('admin',[])});return new Response(JSON.stringify({error:{message:'conflict'}}),{status:409});});
 useZeroOS.setState({projects:[{id:'p',name:'P',note:'',updatedAt:1,chats:0,files:0,memory:0,agents:0,tasks:0,state:'active'}]});useZeroOS.getState().newConversation('p');
 const operation=useZeroOS.getState().deleteProject('p',true,reviewedDelete);await entered.promise;useZeroOS.getState().pushUser('pending real work',[]);await drain();const exported=c.export('user');deleted.resolve(response({id:'p',state:'deleted'}));assert.equal(await operation,true);assert.equal(c.export('user'),exported);assert.equal(useZeroOS.getState().conversations[0].messages[0].content,'pending real work');assert.equal(nav.newChatProjectId(),undefined); // pushUser consumed the unrelated marker normally.
});

test('R04-C successful deletion preserves an unrelated project marker through a fresh view and first send',async(t)=>{
 await reset();t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  if(String(input).endsWith('/projects/delete'))return response({id:'p',state:'deleted'});
  if(String(input).includes('/conversations?'))return response({exists:true,workspace:remote(new URL(String(input)).searchParams.get('access') as AccessLevel,[])});
  const body=JSON.parse(String(init?.body)) as {expectedRevision:number;conversations:Conversation[];currentId:string};return response({workspace:{...remote('user',body.conversations),revision:body.expectedRevision+1,currentId:body.currentId}});
 });
 useZeroOS.setState({projects:[{id:'p',name:'P',note:'',updatedAt:1,chats:0,files:0,memory:0,agents:0,tasks:0,state:'active'},
  {id:'other',name:'Other',note:'',updatedAt:1,chats:0,files:0,memory:0,agents:0,tasks:0,state:'active'}]});useZeroOS.getState().newConversation('other');const id=useZeroOS.getState().currentId;nav.setNewChatProjectSelection('other');
 assert.equal(await useZeroOS.getState().deleteProject('p',true,reviewedDelete),true);assert.equal(useZeroOS.getState().currentId,id);assert.equal(nav.newChatProjectId(),'other');
 useZeroOS.setState({conversations:[],currentId:'',workspaces:{...useZeroOS.getState().workspaces,user:{conversations:[],currentId:''}}});await useZeroOS.getState().hydrateConversations('user');useZeroOS.getState().pushUser('unrelated project first send',[]);await drain();assert.equal(useZeroOS.getState().conversations[0].projectId,'other');
});

test.before(establishAttachmentSession);
