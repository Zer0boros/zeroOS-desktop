import assert from 'node:assert/strict';
import test, {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
// This standalone store has no AppShell to initialize the synthetic access context.
before(disabledIdentityPresentation);
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConversationDurability, type WorkspacePayload } from '../src/lib/zeroos/conversationDurability';
import { SaveNotice } from '../src/components/zeroos/ConversationSaveNotice';
import type { Conversation } from '../src/lib/zeroos/types';
const chat=(id:string):Conversation=>({id,title:id,createdAt:1,updatedAt:1,messages:[{id:'m'+id,role:'user',content:id,createdAt:1}]});
const workspace=(revision=0,conversations:Conversation[]=[]):WorkspacePayload=>({schemaVersion:1,access:'user',revision,conversations,currentId:conversations[0]?.id??'',savedAt:1});
function deferred<T>(){let resolve!:(v:T)=>void;let reject!:(v:unknown)=>void;const promise=new Promise<T>((r,j)=>{resolve=r;reject=j;});return {promise,resolve,reject};}
function storage(){const map=new Map<string,string>();return {getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};}

test('independent page clients conflict, retain latest edits, pause dependent saves, survive reload, resolve and save fresh work',async()=>{
 let canonical=workspace();let calls=0;
 const send=async(_a:unknown,conversations:Conversation[],currentId:string,revision:number)=>{calls++;if(revision!==canonical.revision)throw Object.assign(new Error('Conflict'),{status:409});canonical={...canonical,conversations,currentId,revision:revision+1};return structuredClone(canonical);};
 const a=new ConversationDurability(send), saved=storage(), b=new ConversationDurability(send,saved);
 a.accept('user',workspace(),0);b.accept('user',workspace(),0);
 await a.save('user',[chat('newer')],'newer');
 const first=b.save('user',[chat('stale')],'stale');const last=b.save('user',[chat('stale'),chat('latest')],'latest');
 await Promise.all([first,last]);assert.equal(calls,2);assert.equal(b.get('user').status,'conflict');assert.deepEqual(canonical.conversations,[chat('newer')]);
 assert.ok(b.export('user').includes('latest'));assert.equal(b.needsUnloadWarning(),true);
 const restarted=new ConversationDurability(send,saved);assert.equal(restarted.get('user').status,'conflict');assert.ok(restarted.export('user').includes('latest'));
 assert.equal(restarted.accept('user',canonical,0),false);
 await b.resolve('user',async()=>canonical);assert.ok(b.export('user').includes('latest'));
 await b.save('user',[...canonical.conversations,chat('fresh')],'fresh');assert.equal(b.get('user').status,'saved');assert.ok(b.export('user').includes('latest'));
 b.discardRecovery('user');assert.equal(b.needsUnloadWarning(),false);
});

test('delayed acknowledgements preserve ordered later edits and cannot mark them saved',async()=>{
 const first=deferred<WorkspacePayload>(),second=deferred<WorkspacePayload>();const started=deferred<void>();const revisions:number[]=[];const contents:string[][]=[];
 const c=new ConversationDurability(async(_a,conversations,_id,revision)=>{revisions.push(revision);contents.push(conversations.map(c=>c.id));started.resolve();return revisions.length===1?first.promise:second.promise;});c.accept('user',workspace(),0);
 const p=c.save('user',[chat('one')],'one');await started.promise;const q=c.save('user',[chat('one'),chat('two')],'two');
 first.resolve(workspace(1,[chat('one')]));await p;
 assert.equal(c.get('user').status,'saving');assert.ok(c.get('user').candidate?.conversations.some(c=>c.id==='two'));
 second.resolve(workspace(2,[chat('one'),chat('two')]));await q;
 assert.deepEqual(revisions,[0,1]);assert.deepEqual(contents,[['one'],['one','two']]);assert.equal(c.get('user').candidate,null);assert.equal(c.get('user').status,'saved');
});

test('lost success response pauses resends until explicit recovery; access and late GET cannot overwrite candidates',async()=>{
 let calls=0;const c=new ConversationDurability(async()=>{calls++;throw new Error('Response lost');});c.accept('user',workspace(),0);
 const ticket=c.ticket('user');await c.save('user',[chat('unsaved')],'unsaved');await c.save('user',[chat('newest')],'newest');
 assert.equal(calls,1);assert.equal(c.get('user').status,'error');assert.equal(c.accept('user',workspace(7),ticket),false);
 c.accept('admin',{...workspace(3),access:'admin'},0);assert.ok(c.export('user').includes('newest'));
 const html=renderToStaticMarkup(createElement(SaveNotice,{state:c.get('user'),onLoad:()=>{},onExport:()=>{},onDiscard:()=>{}}));
 assert.match(html,/Response lost/);assert.match(html,/Export local copy/);assert.match(html,/Load server version/);
 await c.resolve('user',async()=>workspace(1));assert.equal(c.get('user').revision,1);
});

test('explicit reload cannot erase edits made during its fetch; recovery storage failure remains visible',async()=>{
 const c=new ConversationDurability(async()=>{throw new Error('offline');},{getItem:()=>null,setItem:()=>{throw new Error('quota');},removeItem:()=>{}});
 c.accept('user',workspace(),0);await c.save('user',[chat('one')],'one');assert.equal(c.get('user').storageWarning,true);
 const response=deferred<WorkspacePayload>();const loading=c.resolve('user',()=>response.promise);await c.save('user',[chat('two')],'two');response.resolve(workspace(1));await assert.rejects(loading,/Local work changed/);assert.ok(c.export('user').includes('two'));
});

// Exercise actual store/API paths with a fetch fake. No request can reach a listener.
test('production store navigation, hydration, server responses, access changes and recovery preserve lineage',async(t)=>{
 const storageFake=storage();Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storageFake});
 const {useZeroOS}=await import('../src/lib/zeroos/store/index');
 const {conversationDurability:c}=await import('../src/lib/zeroos/conversationApi');
 let canonical=workspace(10,[chat('a'),chat('b')]);let saves=0;const delayed: { get?: ReturnType<typeof deferred<Response>> } = {};
 const response=(data:unknown)=>new Response(JSON.stringify({ok:true,data}),{status:200,headers:{'Content-Type':'application/json'}});
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
   const url=String(input);
   if(url.includes('/conversations?'))return delayed.get?delayed.get.promise:response({exists:true,workspace:canonical});
   if(url.endsWith('/conversations/save')){saves++;const body=JSON.parse(String(init?.body)) as {expectedRevision:number;conversations:Conversation[];currentId:string};assert.equal(body.expectedRevision,canonical.revision);canonical={...canonical,conversations:body.conversations,currentId:body.currentId,revision:canonical.revision+1};return response({workspace:canonical});}
   throw new Error('Unexpected mocked request: '+url);
 });
 await useZeroOS.getState().hydrateConversations('user');useZeroOS.getState().selectConversation('b');assert.equal(saves,0);
 useZeroOS.setState({projects:[{id:'project',name:'Project',note:'',updatedAt:1,chats:0,files:0,memory:0,agents:0,tasks:0,state:'active'}]});
 useZeroOS.getState().newConversation('project');assert.equal(saves,0);assert.equal(useZeroOS.getState().conversations[0].projectId,'project');
 // A late GET must leave the latest local rename intact, even after its save ACK.
 delayed.get=deferred<Response>();const hydration=useZeroOS.getState().hydrateConversations('user');
 useZeroOS.getState().renameConversation('a','edited');
 useZeroOS.getState().setAccess('admin');
 delayed.get.resolve(response({exists:true,workspace:workspace(10,[chat('a')])}));await hydration;
 assert.equal(useZeroOS.getState().access,'admin');assert.equal(useZeroOS.getState().workspaces.user.conversations.find(c=>c.id==='a')?.title,'edited');
 // Drain through a descendant save, without fetching/rebasing its revision.
 await c.save('user',useZeroOS.getState().workspaces.user.conversations.filter(c=>c.messages.length>0),'a');
 assert.equal(c.get('user').status,'saved');assert.equal(saves,2);
});

test('production continuation and project deletion responses cannot replace pending edits or another access view',async(t)=>{
 const {useZeroOS}=await import('../src/lib/zeroos/store/index');
 const {conversationDurability:c}=await import('../src/lib/zeroos/conversationApi');
 const json=(data:unknown)=>new Response(JSON.stringify({ok:true,data}),{status:200});
 const remote=workspace(30,[chat('source')]);
 await c.resolve('user',async()=>remote);
 useZeroOS.setState({access:'user',conversations:remote.conversations,currentId:'source',workspaces:{...useZeroOS.getState().workspaces,user:{conversations:remote.conversations,currentId:'source'}}});
 const continuation=deferred<Response>(),entered=deferred<void>();const saveResponse=deferred<Response>();
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
  if(String(input).endsWith('/conversations/continue')){entered.resolve();return continuation.promise;}
  if(String(input).endsWith('/conversations/save'))return saveResponse.promise;
  throw new Error('Unexpected request');
 });
 const operation=useZeroOS.getState().continueConversation('source');await entered.promise;
 useZeroOS.getState().renameConversation('source','pending rename');
 useZeroOS.getState().setAccess('admin');
 continuation.resolve(json({workspace:workspace(31,[chat('continuation'),chat('source')]),conversation:chat('continuation')}));
 assert.equal(await operation,false);assert.equal(useZeroOS.getState().access,'admin');
 assert.equal(useZeroOS.getState().workspaces.user.conversations[0].title,'pending rename');assert.ok(c.export('user').includes('pending rename'));
 saveResponse.resolve(new Response(JSON.stringify({ok:false,error:{message:'Conflict'}}),{status:409}));
 // Wait for the actual chain to settle through its subscription, not a timer.
 if(c.get('user').pending)await new Promise<void>(resolve=>{const off=c.subscribe(()=>{if(!c.get('user').pending){off();resolve();}});});
 c.discardRecovery('user');await c.resolve('user',async()=>remote);c.discardRecovery('user');
 for(const access of ['admin','advanced'] as const)await c.resolve(access,async()=>({...workspace(),access}));
 useZeroOS.setState({access:'user',conversations:remote.conversations,currentId:'source',projects:[{id:'p',name:'P',note:'',updatedAt:1,chats:0,files:0,memory:0,agents:0,tasks:0}],workspaces:{...useZeroOS.getState().workspaces,user:{conversations:remote.conversations,currentId:'source'}}});
 const deletion=deferred<Response>(),deletionEntered=deferred<void>(),projectSave=deferred<Response>();
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
  if(String(input).endsWith('/projects/delete')){deletionEntered.resolve();return deletion.promise;}
  if(String(input).endsWith('/conversations/save'))return projectSave.promise;
  if(String(input).includes('/conversations?'))return json({exists:true,workspace:{...workspace(2),access:String(input).includes('admin')?'admin':'advanced'}});
  throw new Error('Unexpected request');
 });
 const deleting=useZeroOS.getState().deleteProject('p',true,{project:{id:'p',name:'P',state:'active'},token:'fixture',members:[],revisions:{user:0,advanced:0,admin:0}});await deletionEntered.promise;
 useZeroOS.getState().renameConversation('source','edit during deletion');
 deletion.resolve(json({id:'p',state:'deleted'}));assert.equal(await deleting,true);
 assert.equal(useZeroOS.getState().conversations[0].title,'edit during deletion');assert.equal(c.get('user').status,'conflict');
 projectSave.resolve(new Response(JSON.stringify({ok:false,error:{message:'Conflict'}}),{status:409}));
 if(c.get('user').pending)await new Promise<void>(resolve=>{const off=c.subscribe(()=>{if(!c.get('user').pending){off();resolve();}});});
 assert.ok(c.export('user').includes('edit during deletion'));
});

test('reload preserves both an older recovery copy and newer unsaved work',async()=>{
 const disk=storage();const failed=async()=>{throw new Error('offline');};
 const c=new ConversationDurability(failed,disk);c.accept('user',workspace(),0);
 await c.save('user',[chat('first-recovery')],'first-recovery');await c.resolve('user',async()=>workspace(1));
 await c.save('user',[chat('second-unsaved')],'second-unsaved');
 const reloaded=new ConversationDurability(failed,disk);
 assert.ok(reloaded.export('user').includes('first-recovery'));assert.ok(reloaded.export('user').includes('second-unsaved'));
 await assert.rejects(reloaded.resolve('user',async()=>workspace(2)),/previous recovery copy/);
 reloaded.discardRecovery('user');assert.ok(reloaded.export('user').includes('second-unsaved'));
 await reloaded.resolve('user',async()=>workspace(2));assert.ok(reloaded.export('user').includes('second-unsaved'));
});
