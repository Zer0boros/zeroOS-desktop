// W49 F1: a lost Personal HTTP connection abandons its request as 'interrupted'; a user Stop stays 'cancelled'; the first abort wins.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {partitionFixture} from './contentPartition.fixture.js';
import {resolveContentPartition} from './contentPartition.js';
import {createConversationOwner} from './conversations.js';
type Reply={ok:boolean;text:string;cancelled?:boolean;completionReason?:'eos'|'length'};
const row={id:'same',title:'Personal',createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'question',role:'user',content:'PRIVATE QUESTION',createdAt:1}]};
const origin=(id:string)=>({id,conversationId:'same',userMessageId:'question',access:'user',capability:'chat',mode:'chat'} as const);
const r=await import('./chatRequests.js');
// Optional-call keeps the RED log at dc29146 a per-test assertion failure instead of a load error.
const abandon=(scope:Parameters<typeof r.cancelPersonalChatRequest>[0],id:string)=>{const fn=(r as Record<string,unknown>).abandonPersonalChatRequest as undefined|((s:typeof scope,i:string)=>void);assert.equal(typeof fn,'function','abandonPersonalChatRequest must exist');fn!(scope,id);};
async function held(t:test.TestContext,id:string,cancelledOnAbort=true){
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),owner=createConversationOwner(scope);await owner.saveWorkspace('user',[row],'same',0);
 let finish!:(v:Reply)=>void,entered!:()=>void,signal!:AbortSignal;const ready=new Promise<void>(x=>entered=x);let calls=0;
 // Like the real provider: an abort ends generation with a cancelled result.
 const pending=r.runPersonalChatRequest(scope,origin(id),()=>true,async s=>{calls++;signal=s;entered();return new Promise<Reply>(x=>{finish=x;if(cancelledOnAbort)s.addEventListener('abort',()=>x({ok:false,text:'',cancelled:true}),{once:true});});});
 t.after(async()=>{finish?.({ok:false,text:''});await pending.catch(()=>{});});
 const saved=async()=>JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8')).conversations[0].messages.length as number;
 return {f,scope,owner,pending,ready,finish:(v:Reply)=>finish(v),signal:()=>signal,calls:()=>calls,saved};
}
const interrupted=(id:string)=>({origin:origin(id),status:'interrupted',message:'Personal request unavailable.'});

test('T1/T2 abandon of a running Personal request aborts the provider and settles interrupted without publication',async t=>{
 const h=await held(t,'abandon_running');await h.ready;
 abandon(h.scope,'abandon_running');
 assert.equal(h.signal().aborted,true,'abandon aborts the provider signal');
 const running=await r.readPersonalChatRequest(h.scope,'abandon_running');
 assert.equal(running.cancellationRequested,undefined,'abandon is not a user cancellation');
 const settled=await h.pending;
 assert.deepEqual(settled,interrupted('abandon_running'),'abandoned connection is interrupted, never cancelled');
 assert.equal('completionReason' in settled,false);assert.equal(settled.result,undefined);assert.equal(settled.assistant,undefined);
 assert.deepEqual(await r.readPersonalChatRequest(h.scope,'abandon_running'),interrupted('abandon_running'));
 assert.equal(await h.saved(),1,'no publication after abandon');
 const next=await r.runPersonalChatRequest(h.scope,origin('after_abandon'),()=>true,async()=>({ok:true,text:'next answer',completionReason:'eos'}));
 assert.equal(next.status,'completed','abandon releases the active slot');
});
test('T1/T2 abandon stays interrupted even when the provider ignores the abort and returns text',async t=>{
 const h=await held(t,'abandon_late',false);await h.ready;
 abandon(h.scope,'abandon_late');h.finish({ok:true,text:'LATE TEXT',completionReason:'eos'});
 assert.deepEqual(await h.pending,interrupted('abandon_late'));assert.equal(await h.saved(),1,'late text is never published');
});
test('T3 user Stop of a running Personal request stays cancelled with completionReason cancelled',async t=>{
 const h=await held(t,'user_stop');await h.ready;
 r.cancelPersonalChatRequest(h.scope,'user_stop');
 assert.equal((await r.readPersonalChatRequest(h.scope,'user_stop')).cancellationRequested,true);
 const settled=await h.pending;assert.equal(settled.status,'cancelled');assert.deepEqual(settled.result,{ok:false,cancelled:true,completionReason:'cancelled'});
 assert.equal('cancellationRequested' in settled,false,'F4 NO-GO: settled snapshot keeps no cancellationRequested');
});
test('T4a first abort wins: Stop then disconnect stays cancelled',async t=>{
 const h=await held(t,'stop_then_abandon');await h.ready;
 r.cancelPersonalChatRequest(h.scope,'stop_then_abandon');abandon(h.scope,'stop_then_abandon');
 const settled=await h.pending;assert.equal(settled.status,'cancelled');assert.deepEqual(settled.result,{ok:false,cancelled:true,completionReason:'cancelled'});
});
test('T4b first abort wins: disconnect then Stop stays interrupted',async t=>{
 const h=await held(t,'abandon_then_stop');await h.ready;
 abandon(h.scope,'abandon_then_stop');r.cancelPersonalChatRequest(h.scope,'abandon_then_stop');
 assert.deepEqual(await h.pending,interrupted('abandon_then_stop'));
});
test('T4c first abort wins: disconnect then host-confirmed shutdown stays interrupted',async t=>{
 const h=await held(t,'abandon_then_shutdown');await h.ready;
 abandon(h.scope,'abandon_then_shutdown');const observed=r.observeChatShutdown();assert.ok(observed);const stop=r.beginConfirmedChatShutdown(observed);
 try{assert.deepEqual(await h.pending,interrupted('abandon_then_shutdown'));await stop.settled;}finally{stop.release();}
});
test('abandon while queued (before provider dispatch) is interrupted and never calls the provider',async t=>{
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);await createConversationOwner(scope).saveWorkspace('user',[row],'same',0);
 let calls=0;const pending=r.runPersonalChatRequest(scope,origin('abandon_queued'),()=>true,async()=>{calls++;return {ok:true,text:'never'};});
 abandon(scope,'abandon_queued');
 assert.deepEqual(await pending,interrupted('abandon_queued'));assert.equal(calls,0,'provider never dispatched');
});
test('duplicate abandon is idempotent and abandon of a settled or unknown request is a no-op',async t=>{
 const h=await held(t,'abandon_twice');await h.ready;
 abandon(h.scope,'abandon_twice');abandon(h.scope,'abandon_twice');
 assert.deepEqual(await h.pending,interrupted('abandon_twice'));abandon(h.scope,'abandon_twice');
 assert.deepEqual(await r.readPersonalChatRequest(h.scope,'abandon_twice'),interrupted('abandon_twice'),'settled snapshot unchanged');
 abandon(h.scope,'never_posted');
 const fresh=await r.runPersonalChatRequest(h.scope,origin('never_posted'),()=>true,async()=>({ok:true,text:'fresh answer',completionReason:'eos'}));
 assert.equal(fresh.status,'completed','abandon never pre-cancels an unknown identity (only Stop does)');
 assert.equal(h.calls(),1);
});
test('regressions: Stop before admission stays cancelled, provider failure stays failed, lost readiness stays interrupted',async t=>{
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);await createConversationOwner(scope).saveWorkspace('user',[row],'same',0);
 r.cancelPersonalChatRequest(scope,'pre_stop');const pre=await r.runPersonalChatRequest(scope,origin('pre_stop'),()=>true,async()=>({ok:true,text:'never'}));
 assert.equal(pre.status,'cancelled','pre-admission Stop is still cancelled');
 const failed=await r.runPersonalChatRequest(scope,origin('provider_failed'),()=>true,async()=>({ok:false,text:''}));assert.equal(failed.status,'failed');
 let ready=true;const lost=await r.runPersonalChatRequest(scope,origin('readiness_lost'),()=>ready,async()=>{ready=false;return {ok:true,text:'never'};});assert.equal(lost.status,'interrupted');
});
