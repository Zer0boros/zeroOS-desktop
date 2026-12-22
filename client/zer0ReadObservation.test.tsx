import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import {revalidateStudioAccess} from '../src/lib/zeroos/studioAccess';
import {ZER0Shell} from '../src/zer0/ZER0Shell';
import {TaskController} from '../src/zer0/state/taskController';
import {ProductClient} from '../src/zer0/api/productClient';
import {ConversationClient} from '../src/zer0/api/conversationClient';
import {ConversationController} from '../src/zer0/state/conversationController';
import {conversationFixture} from './fixtures/zer0ConversationFixture';
import {harness,elements,settle} from './phase2dUiHarness';

/** Controlled DOM observations; the real shell effect and read controller decide writes. */
async function fixture(){
 const f=await conversationFixture();await f.chat.setExperience('zeroos');f.navigation.setDraft('Hello');await f.chat.send();
 const id=f.chat.getSnapshot().selectedId!;f.chat.dispose();const row=f.workspace().conversations[0];
 row.readState={throughMessageId:row.messages.at(-1)!.id,forcedUnread:false};
 row.messages.push({id:'observed-reply',role:'assistant',content:'Unseen final reply',createdAt:3});f.workspace().revision++;
 let failure:'lost'|'conflict'|null=null;
 const posts:Record<string,unknown>[]=[];
 const fetcher=(async(input,init={})=>{
  const path=new URL(String(input)).pathname;
  if(path==='/health')return Response.json({ok:true,service:'zeroos-supervisor-api'});
  if(path==='/identity/context')return Response.json({data:{status:'ready',context:{account:'studio',sessionId:'read-observation',writer:'ok',subcontexts:{content:true,admin:false}}}});
  if(path==='/conversations/organize'){
   const body=JSON.parse(String(init.body));posts.push(body);
   if(failure==='lost')throw new TypeError('Lost organization response');
   if(failure==='conflict')return new Response(JSON.stringify({ok:false,error:{message:'Workspace changed'}}),{status:409});
   if(body.op==='mark-read'){assert.deepEqual(body.expectedReadState,row.readState);assert.equal(body.throughMessageId,row.messages.at(-1)!.id);}
  }
  return f.fetcher(input,init);
 }) as typeof fetch;
 const chat=new ConversationController(f.navigation,f.build,new ConversationClient(fetcher));await chat.setExperience('zeroos');await chat.refresh();await chat.select(id);
 const saved=new Map<string,PropertyDescriptor|undefined>();
 const install=(key:string,value:unknown)=>{saved.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});};
 class TrackedTarget extends EventTarget {
  listeners=new Map<string,Set<EventListenerOrEventListenerObject>>();
  override addEventListener(type:string,callback:EventListenerOrEventListenerObject|null,options?:AddEventListenerOptions|boolean){if(callback){const rows=this.listeners.get(type)??new Set();rows.add(callback);this.listeners.set(type,rows);}super.addEventListener(type,callback,options);}
  override removeEventListener(type:string,callback:EventListenerOrEventListenerObject|null,options?:EventListenerOptions|boolean){if(callback)this.listeners.get(type)?.delete(callback);super.removeEventListener(type,callback,options);}
 }
 const win=Object.assign(new TrackedTarget(),{fetch:fetcher,innerWidth:1440,location:{hash:''},getSelection:()=>null});
 let focused=false,covered=false;
 const doc=Object.assign(new EventTarget(),{hidden:false,body:{},hasFocus:()=>focused,querySelector:()=>covered?{}:null});
 const marker={dataset:{readMessage:'observed-reply'}};
 const scroll={scrollTop:0,scrollHeight:100,clientHeight:100,querySelectorAll:()=>[marker],scrollTo(){}};
 type Observation={callback:IntersectionObserverCallback;disconnected:boolean};const observations:Observation[]=[];
 class Intersection {
  observation:Observation;
  constructor(callback:IntersectionObserverCallback){this.observation={callback,disconnected:false};observations.push(this.observation);}
  observe(target:unknown){assert.equal(target,marker);}disconnect(){this.observation.disconnected=true;}
 }
 const mutations:Array<{callback:MutationCallback;disconnected:boolean}>=[];
 class Mutation {
  record:{callback:MutationCallback;disconnected:boolean};
  constructor(callback:MutationCallback){this.record={callback,disconnected:false};mutations.push(this.record);}
  observe(){}disconnect(){this.record.disconnected=true;}
 }
 install('window',win);install('document',doc);install('IntersectionObserver',Intersection);install('MutationObserver',Mutation);install('fetch',fetcher);
 let props={focused:true,visible:true};
 const task=new TaskController(f.navigation,new ProductClient(fetcher));
 await revalidateStudioAccess();
 const view=harness(()=>{
  const shell=ZER0Shell({...props,controller:f.navigation,conversationController:chat,buildController:f.build,taskController:task});
  assert.equal(typeof shell.type,'function','mount the session-keyed shell before observing its transcript');
  const renderShell=shell.type as React.FunctionComponent<typeof shell.props>;
  return renderShell(shell.props) as React.ReactElement;
 });
 // Reuse the hook harness's state slots for this shell's existing reducer.
 const internals=React as unknown as {__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE:{H:{useState:(initial:unknown)=>[unknown,(value:unknown)=>void];useReducer?:unknown}}};
 const dispatcher=internals.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE.H;
 dispatcher.useReducer=(reducer:(state:unknown,action:unknown)=>unknown,arg:unknown,init?:(arg:unknown)=>unknown)=>{
  const [state,set]=dispatcher.useState(()=>init?init(arg):arg);return [state,(action:unknown)=>set((old:unknown)=>reducer(old,action))];
 };
 const render=()=>{
  const tree=view.render();for(const el of elements(tree)){
   const p=el.props as Record<string,unknown>,ref=p.ref as {current:unknown}|undefined;
   if(ref&&p.className==='zer0-stage-scroll')ref.current=scroll;
   if(ref&&String(p.className).startsWith('zer0-shell'))ref.current={clientWidth:1440};
  }view.flush();return tree;
 };
 render();await settle();render();
 const expose=(visible=true,observation=observations.at(-1)!)=>{observation.callback([{target:marker,isIntersecting:visible} as IntersectionObserverEntry],{} as IntersectionObserver);};
 return {...f,chat,id,row,posts,doc,win,observations,mutations,render,expose,
  unmount:()=>view.unmount(),
  append:(id:string)=>{row.messages.push({id,role:'assistant',content:'Newer canonical reply',createdAt:4});marker.dataset.readMessage=id;f.workspace().revision++;},
  focus:(value:boolean)=>{focused=value;win.dispatchEvent(new Event(value?'focus':'blur'));},
  cover:(value:boolean)=>{covered=value;for(const m of mutations.filter(m=>!m.disconnected))m.callback([],{} as MutationObserver);},
  pane:(focused:boolean,visible=true)=>{props={focused,visible};render();},
  fail:(value:typeof failure)=>{failure=value;},
  poll:async()=>{await chat.refresh();render();},
  dispose:()=>{view.restore();chat.dispose();task.dispose();f.dispose();for(const [key,d] of saved){if(d)Object.defineProperty(globalThis,key,d);else Reflect.deleteProperty(globalThis,key);}},
 };
}

test('R3-F1: an exposed unfocused reply stays unread through polling; focus writes its exact state once',async()=>{
 const f=await fixture();try{
  f.expose();await settle();assert.equal(f.posts.length,0,'exposure without document focus must issue no mark-read');
  await f.poll();f.expose();await settle();assert.equal(f.posts.length,0);
  const expected=structuredClone(f.row.readState);f.focus(true);await settle();assert.equal(f.posts.length,1);
  assert.equal(f.posts[0].conversationId,f.id);assert.equal(f.posts[0].throughMessageId,'observed-reply');assert.deepEqual(f.posts[0].expectedReadState,expected);
  f.focus(true);f.focus(false);f.focus(true);f.expose();await settle();assert.equal(f.posts.length,1);
 }finally{f.dispose();}
});

for(const condition of ['background pane','hidden document','history position','covering modal'] as const)test(`read exposure remains guarded by ${condition}`,async()=>{
 const f=await fixture();try{
  if(condition==='background pane')f.pane(false);
  if(condition==='hidden document')f.doc.hidden=true;
  if(condition==='covering modal')f.cover(true);
  f.focus(true);f.expose(condition!=='history position');await settle();
  await f.poll();f.expose(condition!=='history position');await settle();assert.equal(f.posts.length,0);
  if(condition==='background pane')f.pane(true);
  if(condition==='hidden document'){f.doc.hidden=false;f.doc.dispatchEvent(new Event('visibilitychange'));}
  if(condition==='covering modal')f.cover(false);
  f.expose();await settle();assert.equal(f.posts.length,1);
 }finally{f.dispose();}
});

test('Mark unread cannot be consumed by focus or polling until a deliberate exact-state revisit',async()=>{
 const f=await fixture();try{
  f.focus(true);f.expose();await settle();assert.equal(f.posts.length,1);
  await f.chat.organize({op:'mark-unread',conversationId:f.id});f.render();const afterUnread=f.posts.length;
  f.expose();f.focus(false);f.focus(true);await f.poll();f.expose();await settle();assert.equal(f.posts.length,afterUnread);
  assert.equal(f.row.readState!.forcedUnread,true);
  await f.chat.select(f.id);f.render();f.expose();await settle();assert.equal(f.posts.length,afterUnread+1);assert.equal(f.row.readState!.forcedUnread,false);
 }finally{f.dispose();}
});

for(const failure of ['lost','conflict'] as const)test(`a ${failure} read-state response is not retried by focus, exposure or polling`,async()=>{
 const f=await fixture();try{
  f.fail(failure);f.focus(true);f.expose();await settle();assert.equal(f.posts.length,1);
  f.focus(false);f.focus(true);f.expose();await f.poll();f.expose();await settle();assert.equal(f.posts.length,1);
  if(failure==='lost')assert.equal(f.chat.getSnapshot().organizationUncertain,true);
  else assert.match(f.chat.getSnapshot().organizationError??'',/changed/);
 }finally{f.dispose();}
});

test('retired observer callbacks cannot mark a background pane; controller rechecks current detached state',async()=>{
 const f=await fixture();try{
  f.expose();await settle();assert.equal(f.posts.length,0);const old=f.observations.at(-1)!;
  f.pane(false);assert.equal(old.disconnected,true);f.focus(true);f.expose(true,old);await settle();assert.equal(f.posts.length,0);
  f.pane(true);f.chat.detach();f.expose();await settle();assert.equal(f.posts.length,0,'controller rechecks current detached state');
 }finally{f.dispose();}
});


test('focus after a newer polled reply observes current identity, never the retired callback',async()=>{
 const f=await fixture();try{
  f.expose();const old=f.observations.at(-1)!;f.append('newer-reply');await f.poll();assert.equal(old.disconnected,true);
  f.focus(true);f.expose(true,old);await settle();assert.equal(f.posts.length,0);
  f.expose();await settle();assert.equal(f.posts.length,1);assert.equal(f.posts[0].throughMessageId,'newer-reply');
 }finally{f.dispose();}
});

test('effect disposal removes focus/blur listeners and rejects queued intersection/modal events',async()=>{
 const f=await fixture();try{
  f.expose();await settle();assert.equal(f.posts.length,0);const old=f.observations.at(-1)!,modal=f.mutations[0];
  assert.equal(f.win.listeners.get('focus')?.size,1);assert.equal(f.win.listeners.get('blur')?.size,1);
  f.unmount();assert.equal(f.win.listeners.get('focus')?.size,0);assert.equal(f.win.listeners.get('blur')?.size,0);
  assert.equal(old.disconnected,true);assert.equal(modal.disconnected,true);
  f.focus(true);f.expose(true,old);modal.callback([],{} as MutationObserver);f.doc.dispatchEvent(new Event('visibilitychange'));await settle();assert.equal(f.posts.length,0);
 }finally{f.dispose();}
});
