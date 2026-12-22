import assert from 'node:assert/strict';
import test from 'node:test';
import {createStore} from 'zustand/vanilla';
const memory=new Map<string,string>();
const storage={getItem:(k:string)=>memory.get(k)??null,setItem:(k:string,v:string)=>{memory.set(k,v);},removeItem:(k:string)=>{memory.delete(k);}};
Object.assign(globalThis,{localStorage:storage});
const {useZeroOS}=await import('../src/lib/zeroos/store');
const {ConversationDurability}=await import('../src/lib/zeroos/conversationDurability');
const {createChatRequestClient}=await import('../src/lib/zeroos/chatRequest');

for(const mode of ['timeout','detach','body-timeout'] as const)test(`canonical recovery read is bounded: ${mode}`,async()=>{
 const origin={id:'request',access:'user' as const,conversationId:'chat',userMessageId:'question',mode:'chat' as const,capability:'auto' as const};
 const blank={conversations:[],currentId:''};
 const current={...blank,currentId:origin.conversationId};
 const store=createStore(()=>({...useZeroOS.getState(),access:'user' as const,sending:false,...current,workspaces:{user:current,advanced:blank,admin:blank}}));
 let entered!:()=>void,release!:()=>void;const reached=new Promise<void>(r=>{entered=r;}),held=new Promise<void>(r=>{release=r;});let signal:AbortSignal|null=null;let posts=0;
 const fetcher:typeof fetch=async(input,init)=>{if(init?.method==='POST')posts++;const route=new URL(String(input)).pathname;
  if(route==='/ai-runtime/requests')return Response.json({ok:true,requests:[{origin,status:'running'}],sessionId:'session'});
  assert.equal(route,'/conversations');signal=init?.signal??null;entered();
  const body={ok:true,data:{workspace:{schemaVersion:4,access:'user',revision:1,currentId:'',conversations:[],savedAt:1}}};
  if(mode==='body-timeout')return {ok:true,status:200,json:async()=>{await held;return body;}} as Response;
  await held;return Response.json(body);
 };
 const client=createChatRequestClient({store,durability:new ConversationDurability(async()=>{throw Error('Writes forbidden');},storage),fetch:fetcher,storage,readTimeoutMs:20});
 const recovery=client.recoverChatRequest().then(()=>({settled:true,error:''}),e=>({settled:true,error:String(e)}));
 await reached;if(mode==='detach')client.setObservationEnabled(false);
 try{const outcome=await Promise.race([recovery,new Promise<{settled:boolean,error:string}>(r=>setTimeout(()=>r({settled:false,error:''}),250))]);assert.equal(outcome.settled,true,'stalled workspace must settle within its read boundary');assert.match(outcome.error,mode==='detach'?/cancelled/:/did not complete/);assert.equal((signal as AbortSignal|null)?.aborted,true);assert.equal(posts,0);assert.equal(store.getState().sending,false);}finally{client.setObservationEnabled(false);release();await recovery;}
});


for (const mode of ['timeout', 'detach'] as const) test(`terminal canonical read retains ownership and retries by read only: ${mode}`, async () => {
 const wireOrigin={id:'completion-'+mode,access:'user' as const,conversationId:'chat',userMessageId:'question',mode:'chat' as const,capability:'auto' as const};
 const workspace={schemaVersion:2 as const,access:'user' as const,revision:1,currentId:'chat',conversations:[{id:'chat',title:'Synthetic',createdAt:1,updatedAt:1,messages:[{id:'question',role:'user' as const,content:'Synthetic',createdAt:1}]}],savedAt:1};
 const store=createStore(()=>({...useZeroOS.getState(),...workspace,sending:false}));
 const durability=new ConversationDurability(async()=>{throw Error('Writes forbidden');},storage);durability.acceptGeneration('user',workspace);
 let block=false,posts=0,entered!:()=>void,release!:()=>void;
 const reached=new Promise<void>(r=>{entered=r;}),held=new Promise<void>(r=>{release=r;});
 const fetcher:typeof fetch=async(input,init)=>{
  if(init?.method==='POST')posts++;
  if(new URL(String(input)).pathname==='/ai-runtime/requests')return Response.json({requests:[{origin:wireOrigin,status:'running'}],sessionId:'session'});
  if(block){entered();await held;}
  return Response.json({data:{workspace}});
 };
 const client=createChatRequestClient({store,durability,fetch:fetcher,readTimeoutMs:20,pollMs:10000});
 await client.recoverChatRequest();const origin=client.chatRequestView.get().active!;assert.ok(origin);block=true;
 const snapshot={origin,status:'completed' as const};const completing=client.completeChatRequest(origin,snapshot);await reached;
 if(mode==='detach')client.setObservationEnabled(false);
 try {
  assert.equal(await completing,false);assert.equal(client.chatRequestView.get().active,origin);assert.equal(client.chatRequestView.get().terminal,null);
  assert.equal(store.getState().sending,true);assert.equal(posts,0);
  block=false;release();await new Promise(r=>setImmediate(r));assert.equal(client.chatRequestView.get().terminal,null,'late read cannot adopt');
  if(mode==='detach')client.setObservationEnabled(true);
  assert.equal(await client.completeChatRequest(origin,snapshot),true);
  assert.equal(client.chatRequestView.get().terminal?.sequence,1);assert.equal(store.getState().sending,false);assert.equal(posts,0);
 } finally {block=false;release();client.setObservationEnabled(false);}
});
