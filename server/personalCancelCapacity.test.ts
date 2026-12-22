import test from 'node:test';
import assert from 'node:assert/strict';
import {partitionFixture} from './contentPartition.fixture.js';
import {resolveContentPartition} from './contentPartition.js';
test('pending Personal cancel fences consume capacity without replay or local starvation',async t=>{
 const r=await import('./chatRequests.js'),f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);let capped=false,accepted=0;
 for(let i=0;i<=128;i++)try{r.cancelPersonalChatRequest(scope,'cancel_capacity_'+i);accepted++;}catch(e){assert.match(String(e),/Personal request identity limit/);capped=true;break;}
 assert.ok(capped,'pending cancellation identities count toward finite allowance');assert.ok(accepted<=128);r.cancelPersonalChatRequest(scope,'cancel_capacity_0');
 // B1 (R20): pending Stop fences used to refuse every Personal reply admission. They now bound only further fences.
 assert.equal((await r.runPersonalChatRequest(scope,{id:'unreserved_after_cancels',conversationId:'missing',userMessageId:'missing',access:'user',mode:'chat',capability:'chat'},()=>true,async()=>({ok:true,text:'no'}))).status,'interrupted','pending Stop fences never block reply admission');
 let calls=0;const result=await r.runPersonalChatRequest(scope,{id:'cancel_capacity_0',conversationId:'missing',userMessageId:'missing',access:'user',mode:'chat',capability:'chat'},()=>true,async()=>{calls++;return {ok:true,text:'no'};});assert.equal(result.status,'cancelled');assert.equal(calls,0);
 await assert.doesNotReject(async()=>{await r.runChatRequest({id:'local_after_cancel_capacity',conversationId:'missing',userMessageId:'missing',access:'user',mode:'chat',capability:'chat'},{},()=>true,async()=>({ok:true,text:'no'}));},'cancel fence capacity must not block local Chat');
});
