// Owner requirement: no Research button in either chat box; normal Send is kept. Both shared Chat composers
// render no Research action; Send and Enter call the same handler with the same payload and no research flag.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {test} from 'node:test';
import * as React from 'react';
import {elements,harness,words} from './phase2dUiHarness';
import {NavigationController} from '../src/zer0/state/presentation';
const values=new Map<string,string>(),storage={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v);},removeItem:(k:string)=>{values.delete(k);}};
Object.defineProperty(globalThis,'window',{configurable:true,value:{localStorage:storage,sessionStorage:storage,innerHeight:900,addEventListener(){},removeEventListener(){}}});
const [{Composer},{Textarea},{useZeroOS:store},{ConversationComposer}]=await Promise.all([import('../src/components/zeroos/Composer'),import('../src/components/ui/textarea'),import('../src/lib/zeroos/store'),import('../src/zer0/chat/ConversationWorkspace')]);
type Props=Record<string,unknown>;
const nodes=(tree:React.ReactNode)=>elements(tree) as React.ReactElement<Props>[];
const research=(tree:React.ReactNode)=>nodes(tree).filter(e=>/research/i.test(words(e))&&(e.type==='button'||typeof e.props.onClick==='function'||typeof e.props.onSelect==='function')||/research/i.test(String(e.props.title??'')+String(e.props['aria-label']??'')));

test('main Chat composer: no Research action; Send and Enter send the same text and files through onSend only',async()=>{
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async input=>new Response(JSON.stringify(String(input).includes('/health')?{ok:true,service:'zeroos-supervisor-api'}:String(input).includes('/identity/context')?{data:{status:'unavailable',state:'disabled'}}:{ok:true}),{headers:{'Content-Type':'application/json'}});
 try{await (await import('../src/lib/zeroos/studioAccess')).revalidateStudioAccess();}finally{globalThis.fetch=originalFetch;}
 store.setState({nav:'chat',capability:'auto',sending:false,currentId:'draft',reasoningChats:{},conversations:[{id:'draft',title:'',createdAt:1,updatedAt:1,messages:[]}],activeTask:null} as never);
 const sent:unknown[][]=[],researched:unknown[][]=[];
 const props={onSend:(...a:unknown[])=>{sent.push(a);return true;},onResearch:(...a:unknown[])=>{researched.push(a);return true;}};
 const view=harness(()=>Composer(props as never));
 try{
  const type=(value:string)=>{const input=nodes(view.render()).find(e=>e.type===Textarea)!;(input.props.onChange as (e:unknown)=>void)({target:{value,style:{},scrollHeight:60}});};
  assert.deepEqual(research(view.render()).map(e=>words(e)),[],'no Research action renders, even if a caller still passes onResearch');
  type('hello');(nodes(view.render()).find(e=>e.props['aria-label']==='Send')!.props.onClick as ()=>void)();
  type('again');let prevented=false;(nodes(view.render()).find(e=>e.type===Textarea)!.props.onKeyDown as (e:unknown)=>void)({key:'Enter',shiftKey:false,preventDefault(){prevented=true;}});
  assert.equal(prevented,true);
  assert.deepEqual(sent,[['hello',[]],['again',[]]],'Send and Enter: same handler, same (text, files) payload');
  assert.deepEqual(researched,[],'nothing reaches a research handler');
 }finally{view.restore();}
});

test('ZER0 shared Chat composer (zeroOS mode): no Research action; Send and Enter call chat.send() with no research flag',()=>{
 const calls:unknown[][]=[];
 const chat=new Proxy({},{get:(_t,key)=>key==='send'?(...a:unknown[])=>{calls.push(a);return Promise.resolve();}:key==='canSend'?()=>true:()=>undefined});
 const build=new Proxy({},{get:()=>()=>undefined});
 const state={experienceForNew:'zeroos',selectedId:null,conversations:[],stopping:false,attachments:[],phase:'idle'};
 const navigation=new NavigationController();navigation.setDraft('Question');
 const view=harness(()=>ConversationComposer({chat,state,navigation,nav:navigation.getSnapshot(),build,input:{current:null},dictation:build,dictationState:{phase:'idle'},taskState:{readinessLoading:false}} as never));
 try{
  const tree=view.render();
  assert.deepEqual(research(tree).map(e=>words(e)),[],'no Research action renders in zeroOS mode');
  const send=nodes(tree).find(e=>e.type==='button'&&String(e.props.className??'').includes('zer0-chat-send'))!;(send.props.onClick as ()=>void)();
  (nodes(tree).find(e=>e.type==='textarea')!.props.onKeyDown as (e:unknown)=>void)({nativeEvent:{key:'Enter',shiftKey:false,altKey:false,isComposing:false},preventDefault(){}});
  assert.deepEqual(calls,[[],[]],'Send and Enter: chat.send() with no arguments (no research flag)');
 }finally{view.restore();}
});

test('source guard: neither composer wires a research send; stored Research records and their readers stay',async()=>{
 const composer=await fs.readFile(new URL('../src/components/zeroos/Composer.tsx',import.meta.url),'utf8');
 const zer0=await fs.readFile(new URL('../src/zer0/chat/ConversationWorkspace.tsx',import.meta.url),'utf8');
 const pane=await fs.readFile(new URL('../src/components/zeroos/ChatPane.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(composer,/onResearch|submit\(true\)|>Research</);assert.doesNotMatch(zer0,/send\(true\)|>Research</);assert.doesNotMatch(pane,/onResearch/);
 assert.match(zer0,/ResearchDisclosure/,'stored Research answers still render (reader kept)');
});
