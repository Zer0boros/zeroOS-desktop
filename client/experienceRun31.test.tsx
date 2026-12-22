import {establishAttachmentSession} from './fixtures/attachmentStudioSession';
import assert from 'node:assert/strict';
import test from 'node:test';
test.before(establishAttachmentSession);
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {ConversationClient} from '../src/zer0/api/conversationClient';
import {ConversationController} from '../src/zer0/state/conversationController';
import {useZeroOS} from '../src/lib/zeroos/store';
import {conversationDurability} from '../src/lib/zeroos/conversationApi';

/** Run 3.1 review findings R3-1/R3-2. Synthetic rows and server-shaped responses only. */
const storage=new Map<string,string>();
Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)}});
const row=(id:string,experience?:'zeroos'|'zer0',state?:'active'|'archived')=>({id,title:id,createdAt:1,updatedAt:1,...(experience?{experience}:{}),...(state?{state}:{}),messages:[{id:id+'-u',role:'user' as const,content:'Synthetic '+id,createdAt:1}]});

async function lifecycle(t:import('node:test').TestContext,action:'archived'|'active',remoteCurrentId:string){
 const plain=row('plain','zeroos',action==='active'?'archived':'active'),other=row('other','zeroos'),code=row('code','zer0');
 const remote={schemaVersion:5,access:'user' as const,revision:10,currentId:remoteCurrentId,conversations:[plain,other,code],savedAt:1};
 await conversationDurability.resolve('user',async()=>remote);
 useZeroOS.setState({access:'user',projects:[],conversations:structuredClone(remote.conversations),currentId:'plain',workspaces:{...useZeroOS.getState().workspaces,user:{conversations:structuredClone(remote.conversations),currentId:'plain'}}});
 storage.set('zeroos-chat-selection-user','plain');let calls=0;
 t.mock.method(globalThis,'fetch',async(url:unknown,init:RequestInit)=>{calls++;
  assert.equal(String(url),'http://127.0.0.1:8787/conversations/'+(action==='archived'?'archive':'restore'));
  const body=JSON.parse(String(init.body));assert.equal(body.conversationId,'plain');assert.equal(body.expectedRevision,10);
  return new Response(JSON.stringify({ok:true,data:{workspace:{...remote,revision:11,conversations:[{...plain,state:action},other,code]}}}));
 });
 assert.equal(await useZeroOS.getState().transitionConversation('plain',action),true);assert.equal(calls,1);
 const s=useZeroOS.getState();assert.deepEqual(s.conversations.map(c=>c.id),['plain','other','code'],'the complete server workspace is adopted');
 return s;
}
for(const action of ['archived','active'] as const){
 test(`R3-1 ordinary ${action} response with a foreign canonical currentId keeps the ordinary selection`,async t=>{
  const s=await lifecycle(t,action,'code');assert.equal(s.currentId,'plain');assert.equal(s.workspaces.user.currentId,'plain');
 });
 test(`R3-1 ordinary ${action} response still adopts an ordinary canonical currentId`,async t=>{
  const s=await lifecycle(t,action,'other');assert.equal(s.currentId,'other');
 });
}
test('R3-1 with no eligible ordinary selection the lifecycle response chooses the blank Chat view',async t=>{
 const s=await (async()=>{const code=row('code','zer0'),plain=row('plain','zeroos');
  const remote={schemaVersion:5,access:'user' as const,revision:10,currentId:'code',conversations:[plain,code],savedAt:1};
  await conversationDurability.resolve('user',async()=>remote);
  useZeroOS.setState({access:'user',projects:[],conversations:structuredClone(remote.conversations),currentId:'',workspaces:{...useZeroOS.getState().workspaces,user:{conversations:structuredClone(remote.conversations),currentId:''}}});
  t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({ok:true,data:{workspace:{...remote,revision:11,conversations:[{...plain,state:'archived'},code]}}})));
  assert.equal(await useZeroOS.getState().transitionConversation('plain','archived'),true);return useZeroOS.getState();})();
 assert.equal(s.currentId,'');
});

const legacy={id:'legacy-source',title:'Historical work',createdAt:1,updatedAt:1,codingProjectRef:{version:1 as const,codingProjectId:'project-1'},messages:[{id:'old-user',role:'user' as const,content:'Build a counter app',createdAt:1,workRef:{version:1 as const,requestId:'old-request',taskId:'old-task',draftId:'old-draft',expectedDraftRevision:0,userTextSha256:'0'.repeat(64)}}]};
const copied={id:'seed-copy',title:'Save elsewhere copy',experience:'zer0' as const,createdAt:2,updatedAt:2,messages:[{id:'seed_request',role:'user' as const,content:'Save elsewhere: copy',createdAt:2,workRef:{version:1 as const,requestId:'seed-operation',taskId:'seed-task',draftId:'seed-draft',expectedDraftRevision:0,userTextSha256:'0'.repeat(64)}}]};
const unrelated={...row('unrelated-code','zer0')};
type CheckCopy = (chat: ConversationController, reply: Response, navigation: Awaited<ReturnType<typeof conversationFixture>>['navigation']) => Promise<Response>;
async function seed(lost:boolean,recorded=true,checkCopy?:CheckCopy){
 let checked=false;
 const f=await conversationFixture();let posts=0,gets=0;
 f.setWorkspace({schemaVersion:5,access:'user',revision:3,currentId:legacy.id,conversations:[structuredClone(legacy),structuredClone(unrelated)],savedAt:1});
 f.setTask(conversationView('old-task',{draft:{id:'old-draft',revision:1,conversationId:legacy.id,access:'user',headId:'old-task'}}));
 const fetcher=(async(input:RequestInfo|URL,init:RequestInit={})=>{
  if(new URL(String(input)).pathname==='/coding/save-elsewhere'){
   if(init.method==='POST'){posts++;
    if(recorded){f.setWorkspace({...f.workspace(),revision:4,currentId:copied.id,conversations:[structuredClone(legacy),structuredClone(unrelated),structuredClone(copied)]});
     f.setTask(conversationView('seed-task',{draft:{id:'seed-draft',revision:1,conversationId:copied.id,access:'user',headId:'seed-task'}}));}
    if(lost)throw new TypeError('Synthetic lost response after success');
   }else gets++;
   return new Response(JSON.stringify({ok:true,data:{state:'recorded',newConversationId:copied.id,taskId:'seed-task'}}));
  }
  const url=new URL(String(input));
  if(checkCopy && posts && !checked && url.pathname==='/conversations' && url.searchParams.get('experience')==='zer0'){
   checked=true;
   return checkCopy(chat,await f.fetcher(input,init),f.navigation);
  }
  return f.fetcher(input,init);
 }) as typeof fetch;
 const chat=new ConversationController(f.navigation,f.build,new ConversationClient(fetcher));
 await chat.setExperience('zeroos');await chat.refresh();await chat.select(legacy.id);f.navigation.setDraft('Legacy follow-up draft');
 await chat.saveElsewhere({operationId:'seed-operation',source:{taskId:'old-task',submission:'a'.repeat(64)}},'copy');
 if(lost){assert.equal(chat.getSnapshot().phase,'uncertain');await chat.reconcileSeed();}
 return {f,chat,posts:()=>posts,gets:()=>gets};
}
for(const lost of [false,true])test(`R3-2 Legacy Save elsewhere ${lost?'lost-response reconciliation':'success'} opens the exact new Coding draft once`,async()=>{
 const {f,chat,posts,gets}=await seed(lost);try{
  const s=chat.getSnapshot();assert.equal(s.experienceForNew,'zer0');assert.equal(s.selectedId,copied.id);assert.equal(f.build.getSnapshot().taskId,'seed-task');
  assert.match(s.notice??'',/^New draft recorded\. Inspect/);assert.equal(posts(),1);if(lost)assert.equal(gets(),1);
  assert.deepEqual(f.workspace().conversations[0],legacy,'the Legacy source and its recorded work are unchanged');
  await chat.select(unrelated.id);assert.equal(chat.getSnapshot().selectedId,unrelated.id,'legitimate Coding selection still works in ZER0 mode');
  await chat.setExperience('zeroos');assert.equal(chat.getSnapshot().selectedId,legacy.id);assert.equal(f.navigation.getSnapshot().draft,'Legacy follow-up draft');
  await chat.select(copied.id);await chat.select(unrelated.id);assert.equal(chat.getSnapshot().selectedId,legacy.id,'foreign Coding IDs stay rejected in zeroOS mode');
  assert.equal(posts(),1);
 }finally{chat.dispose();f.dispose();}
});
test('R3-2 a recorded result that the read does not return is reported accurately, never as opened',async()=>{
 const {f,chat,posts}=await seed(false,false);try{
  const s=chat.getSnapshot();assert.equal(s.experienceForNew,'zeroos');assert.equal(s.selectedId,legacy.id);
  assert.match(s.notice??'',/could not be opened here/);assert.equal(posts(),1);
 }finally{chat.dispose();f.dispose();}
});


for (const mismatch of ['access','mode','archived','replaced','other task','read error'] as const) {
 test('Save elsewhere leaves the Legacy draft intact on Coding copy mismatch: '+mismatch,async()=>{
  let checks=0;
  const {f,chat,posts}=await seed(false,true,async (_chat,response)=>{
   checks++;
   if(mismatch==='read error')throw new Error('Interrupted copy lookup');
   const body=await response.json();
   const workspace=body.data.workspace;
   const row=workspace.conversations.find((c:{id:string})=>c.id===copied.id);
   if(mismatch==='access')workspace.access='admin';
   if(mismatch==='mode')row.experience='zeroos';
   if(mismatch==='archived')row.state='archived';
   if(mismatch==='replaced')row.id='different';
   if(mismatch==='other task')row.messages[0].workRef.taskId='unrelated';
   return Response.json(body);
  });
  try{
   const state=chat.getSnapshot();
   assert.equal(checks,1);assert.equal(posts(),1);
   assert.equal(state.experienceForNew,'zeroos');assert.equal(state.selectedId,legacy.id);
   assert.deepEqual(state.workspace?.conversations.map(c=>c.id),[legacy.id]);
   assert.equal(f.navigation.getSnapshot().draft,'Legacy follow-up draft');
   assert.match(state.notice??'',/could not be opened here/);
  }finally{chat.dispose();f.dispose();}
 });
}

test('a new selection wins over a late Coding copy lookup',async()=>{
 let checks=0;
 const {f,chat,posts}=await seed(false,true,async (controller,response,navigation)=>{
  checks++;
  await controller.select(legacy.id);
  navigation.setDraft('new draft ☕ 👍🏽 ');
  return response;
 });
 try{
  assert.equal(checks,1);assert.equal(posts(),1);
  assert.equal(chat.getSnapshot().experienceForNew,'zeroos');
  assert.equal(chat.getSnapshot().selectedId,legacy.id);
  assert.equal(f.navigation.getSnapshot().draft,'new draft ☕ 👍🏽 ');
 }finally{chat.dispose();f.dispose();}
});

test('edits made during the copy check survive returning from Coding',async()=>{
 const {f,chat,posts}=await seed(true,true,async (_chat,response,navigation)=>{
  navigation.setDraft('edited during confirmation ☕ 👍🏽 ');
  return response;
 });
 try{
  assert.equal(posts(),1);
  assert.equal(chat.getSnapshot().selectedId,copied.id);
  await chat.setExperience('zeroos');
  assert.equal(chat.getSnapshot().selectedId,legacy.id);
  assert.equal(f.navigation.getSnapshot().draft,'edited during confirmation ☕ 👍🏽 ');
 }finally{chat.dispose();f.dispose();}
});
