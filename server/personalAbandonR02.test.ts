// W49 r02 registry tests: the publishing guard (L-2) and the creator-only, scope-free abandon handle (L-1/L-3).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {partitionFixture} from './contentPartition.fixture.js';
import {resolveContentPartition} from './contentPartition.js';
import {createConversationOwner} from './conversations.js';
import {serializePersonalContent} from './personalContentQueue.js';
type Reply={ok:boolean;text:string;cancelled?:boolean;completionReason?:'eos'|'length'};
type Scope=Awaited<ReturnType<typeof resolveContentPartition>>;
const row={id:'same',title:'Personal',createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'question',role:'user',content:'PRIVATE QUESTION',createdAt:1}]};
const origin=(id:string)=>({id,conversationId:'same',userMessageId:'question',access:'user',capability:'chat',mode:'chat'} as const);
const r=await import('./chatRequests.js');
type Run=(scope:Scope,o:ReturnType<typeof origin>,canAccept:()=>boolean,generate:(s:AbortSignal)=>Promise<Reply>,admitted?:(abandon:()=>void)=>void)=>Promise<Awaited<ReturnType<typeof r.readPersonalChatRequest>>>;
const run=r.runPersonalChatRequest as unknown as Run;
// connection: a scope bound to a connection signal, as privateListener resolves it (resolveContentPartitionHttp(..., abort.signal)).
async function held(t:test.TestContext,id:string,mode:'reject'|'hold',connection?:AbortSignal){
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding,connection),owner=createConversationOwner(scope);await owner.saveWorkspace('user',[row],'same',0);
 let finish!:(v:Reply)=>void,fail!:(e:unknown)=>void,entered!:()=>void,signal!:AbortSignal,handle:(()=>void)|undefined,handles=0;const ready=new Promise<void>(x=>entered=x);
 const pending=run(scope,origin(id),()=>true,async s=>{signal=s;entered();return new Promise<Reply>((ok,no)=>{finish=ok;fail=no;if(mode==='reject')s.addEventListener('abort',()=>no(Object.assign(new Error('Personal generation cancelled'),{cancelled:true})),{once:true});});},abandon=>{handles++;handle=abandon;});
 t.after(async()=>{finish?.({ok:false,text:''});await pending.catch(()=>{});});
 const messages=async()=>JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8')).conversations[0].messages as Array<{role:string;content:string}>;
 return {f,scope,pending,ready,finish:(v:Reply)=>finish(v),fail:(e:unknown)=>fail(e),signal:()=>signal,handle:()=>handle,handles:()=>handles,messages};
}
const gate=(scope:Scope)=>{let open!:()=>void;const opened=new Promise<void>(x=>open=x);const done=serializePersonalContent(scope,()=>opened);return {open,done};};
const ticks=async(n=20)=>{for(let i=0;i<n;i++)await new Promise(r=>setImmediate(r));};

test('U1 L-2 abandon while publication is pending is ignored: the request completes with the saved reply',async t=>{
 const h=await held(t,'r02_publishing','hold');await h.ready;
 const g=gate(h.scope);h.finish({ok:true,text:'SAVED ANSWER',completionReason:'eos'});await ticks();
 r.abandonPersonalChatRequest(h.scope,'r02_publishing');
 assert.equal(h.signal().aborted,false,'abandon must not abort a request that is publishing (same guard as cancel)');
 g.open();await g.done;
 const settled=await h.pending;
 assert.equal(settled.status,'completed');assert.equal(settled.assistant?.content,'SAVED ANSWER');
 assert.deepEqual((await h.messages()).map(m=>[m.role,m.content]),[['user','PRIVATE QUESTION'],['assistant','SAVED ANSWER']]);
});
test('U2 L-2 the creator handle is also ignored while publication is pending',async t=>{
 const h=await held(t,'r02_publishing_handle','hold');await h.ready;
 assert.equal(typeof h.handle(),'function','runPersonalChatRequest must hand the creator an abandon handle');
 const g=gate(h.scope);h.finish({ok:true,text:'SAVED ANSWER',completionReason:'eos'});await ticks();
 h.handle()!();assert.equal(h.signal().aborted,false);
 g.open();await g.done;
 assert.equal((await h.pending).status,'completed');assert.equal((await h.messages()).length,2);
});
test('U3 L-2 characterization: a listener-bound scope ending during publication fences it (interrupted, nothing saved, never cancelled)',async t=>{
 const connection=new AbortController();
 const h=await held(t,'r02_publishing_connection','hold',connection.signal);await h.ready;
 const g=gate(h.scope);h.finish({ok:true,text:'SAVED ANSWER',completionReason:'eos'});await ticks();
 h.handle()?.();connection.abort();g.open();await g.done.catch(()=>{});
 const settled=await h.pending.catch(()=>undefined);
 assert.equal(h.signal().aborted,false,'publishing guard held');
 assert.equal(settled,undefined,'the creator connection can no longer read with its ended scope');
 assert.equal((await h.messages()).length,1,'the ended scope fences publication');
 const fresh=await resolveContentPartition(h.f.ticket,h.f.binding),record=await r.readPersonalChatRequest(fresh,'r02_publishing_connection');
 assert.equal(record.status,'interrupted');assert.equal(record.result,undefined,'no saved reply at listener level (finding, see REPORT-r02 L-2)');assert.equal(record.cancellationRequested,undefined);
});
test('U4 L-1 a duplicate attach gets no abandon handle; only the creator does',async t=>{
 const h=await held(t,'r02_dup','hold');await h.ready;
 let duplicateHandles=0;
 const duplicate=run(h.scope,origin('r02_dup'),()=>true,async()=>({ok:true,text:'never',completionReason:'eos'}),()=>{duplicateHandles++;});
 assert.equal(h.handles(),1,'creator receives one handle');assert.equal(duplicateHandles,0,'duplicate receives none');
 h.finish({ok:true,text:'ANSWER',completionReason:'eos'});
 assert.equal((await h.pending).status,'completed');assert.equal((await duplicate).status,'completed');
});
test('U5 L-3 the creator handle abandons as interrupted even after the scope became invalid',async t=>{
 const connection=new AbortController();
 const h=await held(t,'r02_invalid','reject',connection.signal);await h.ready;
 // Scope invalidation before the drop: the scope-keyed lookup can no longer find the entry.
 connection.abort();assert.throws(()=>r.abandonPersonalChatRequest(h.scope,'r02_invalid'));
 assert.equal(typeof h.handle(),'function');h.handle()!();
 assert.equal(h.signal().aborted,true,'handle aborts the generation');
 const settled=await h.pending.catch(()=>undefined);assert.equal(settled,undefined,'ended scope cannot read');
 assert.equal((await h.messages()).length,1);
 // Read the settled record through a fresh, valid scope of the same session.
 const fresh=await resolveContentPartition(h.f.ticket,h.f.binding);
 assert.equal((await r.readPersonalChatRequest(fresh,'r02_invalid')).status,'interrupted');
});
test('U6 L-1/L-3 a stale handle is inert after settlement and never reaches a later request',async t=>{
 const h=await held(t,'r02_stale','hold');await h.ready;
 h.finish({ok:true,text:'ANSWER',completionReason:'eos'});assert.equal((await h.pending).status,'completed');
 assert.equal(typeof h.handle(),'function');
 const next=await held(t,'r02_next','hold');await next.ready;
 h.handle()!();assert.equal(next.signal().aborted,false,'a stale handle never reaches another entry');
 assert.equal((await r.readPersonalChatRequest(h.scope,'r02_stale')).status,'completed');
 next.finish({ok:true,text:'NEXT',completionReason:'eos'});assert.equal((await next.pending).status,'completed');
});
