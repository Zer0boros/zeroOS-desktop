// better-chats-1 (2), Owner's GO t696u and decision t702u: a dropped phone connection does not cancel the reply.
// The run continues, the reply is saved, GET /chat/requests reports it. Stop, ended or revoked sessions and the
// (the fixture's request promise resolves only when the handler returns, i.e. when the run ends)
// host shutdown still cancel a detached run; a reply finishing after the session ends is not saved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mock} from 'node:test';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const requests=await import('./chatRequests.js');
type Reply={ok:boolean;text:string;completionReason?:'eos'|'length'};
const seed=async(f:Awaited<ReturnType<typeof privateListenerFixture>>)=>{
 await f.enroll();const r=await f.request('POST','/conversations/create',{version:1,operationId:'detach',access:'user',expectedRevision:0,experience:'zeroos',projectId:null},{},true);assert.equal(r.status,200,r.text);
 const id=r.value.data.conversationId,loaded=await f.request('GET','/conversations?access=user',{}, {},true),w=loaded.value.data.workspace;
 w.conversations[0].messages=[{id:'question',role:'user',content:'DETACH QUESTION',createdAt:1}];
 assert.equal((await f.request('POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:id,expectedRevision:1},{},true)).status,200);return id;
};
async function running(t:test.TestContext,requestId:string){
 let finish!:(v:Reply)=>void,entered!:()=>void,signal!:AbortSignal,calls=0;const ready=new Promise<void>(r=>entered=r);
 const f=await privateListenerFixture(t,{},async s=>{calls++;signal=s;entered();return new Promise<Reply>(r=>{finish=r;s.addEventListener('abort',()=>r({ok:false,text:''}),{once:true});});});
 t.after(()=>finish?.({ok:false,text:''}));
 const id=await seed(f),client=new AbortController();
 const post=f.request('POST','/chat',{requestId,conversationId:id,userMessageId:'question'},{},true,client.signal);await ready;
 const poll=async()=>(await f.request('GET','/chat/requests?requestId='+requestId,{}, {},true));
 const settled=async()=>{for(let i=0;i<400;i++){const r=await poll();if(r.status!==200||r.value.data.status!=='running')return r;await new Promise(x=>setTimeout(x,10));}throw new Error('still running');};
 const saved=async()=>{const r=await f.request('GET','/conversations?access=user',{}, {},true);return r.status===200?r.value.data.workspace.conversations[0].messages.length:undefined;};
 const disk=async()=>{const fs=await import('node:fs/promises'),path=await import('node:path');return JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8')).conversations[0].messages.length;};
 return {f,id,post,client,poll,settled,saved,disk,signal:()=>signal,finish:(v:Reply)=>finish(v),calls:()=>calls};
}

test('D1 disconnect mid-generation: the run continues, the reply is saved and the poll reports completed',async t=>{
 const r=await running(t,'bc1_d1');r.client.abort();
 await new Promise(x=>setTimeout(x,20));assert.equal(r.signal().aborted,false,'not aborted by the lost connection');
 assert.equal((await r.poll()).value.data.status,'running','poll shows running');
 r.finish({ok:true,text:'FULL DETACHED ANSWER',completionReason:'eos'});
 const done=await r.settled();assert.equal(done.value.data.status,'completed');assert.equal(done.value.data.assistant.content,'FULL DETACHED ANSWER');
 assert.equal(await r.saved(),2,'the reply is saved to the conversation');
 assert.equal((await r.post).status,0,'the dropped connection is sent nothing');
});
test('D2 a same-account POST for a different message while detached is refused 409 PERSONAL_BUSY with activeRequestId',async t=>{
 const r=await running(t,'bc1_d2');r.client.abort();await new Promise(x=>setTimeout(x,20));
 const busy=await r.f.request('POST','/chat',{requestId:'bc1_d2_new',conversationId:r.id,userMessageId:'question'},{},true);
 assert.equal(busy.status,409,busy.text);assert.equal(busy.value.error.code,'PERSONAL_BUSY');assert.equal(busy.value.error.activeRequestId,'bc1_d2');
 const resend=r.f.request('POST','/chat',{requestId:'bc1_d2',conversationId:r.id,userMessageId:'question'},{},true);
 await new Promise(x=>setTimeout(x,20));r.finish({ok:true,text:'ANSWER',completionReason:'eos'});
 const again=await resend;assert.equal(again.status,200,again.text);assert.equal(again.value.data.status,'completed','the resend with the same requestId rejoins and returns the result');
 assert.equal(r.calls(),1,'one generation');await r.post;
});
test('D3 explicit Stop cancels a detached run; nothing is saved',async t=>{
 const r=await running(t,'bc1_d3');r.client.abort();await new Promise(x=>setTimeout(x,20));
 assert.equal((await r.f.request('POST','/chat/cancel',{requestId:'bc1_d3'},{},true)).status,200);
 assert.equal(r.signal().aborted,true);assert.equal((await r.settled()).value.data.status,'cancelled');assert.equal(await r.saved(),1);await r.post;
});
test('D4 signing out (ended session) cancels a detached run within the watchdog tick; nothing is saved',async t=>{
 const r=await running(t,'bc1_d4');r.client.abort();await new Promise(x=>setTimeout(x,20));
 assert.equal((await r.f.request('POST','/logout',{}, {},true)).status<400,true);
 for(let i=0;i<300&&!r.signal().aborted;i++)await new Promise(x=>setTimeout(x,10));
 assert.equal(r.signal().aborted,true,'ended session cancels');await r.post;assert.equal(await r.disk(),1,'nothing saved');
});
test('D5 t702u: revoked credential, then the reply finishes at once: the reply is not saved',async t=>{
 const r=await running(t,'bc1_d5');r.client.abort();await new Promise(x=>setTimeout(x,20));
 const credential=r.f.remote().credentials.find(c=>c.state==='active')!;
 await r.f.identity.revokeRemoteCredential(r.f.admin,credential.id,undefined,r.f.principal);
 r.finish({ok:true,text:'REVOKED SECRET',completionReason:'eos'});await r.post;
 assert.equal(await r.disk(),1,'a reply finishing after the session ended is not saved');
});
test('D6 host shutdown cancels a detached run',async t=>{
 const r=await running(t,'bc1_d6');r.client.abort();await new Promise(x=>setTimeout(x,20));
 const observed=requests.observeChatShutdown();assert.ok(observed);const stop=requests.beginConfirmedChatShutdown(observed);
 try{assert.equal(r.signal().aborted,true);await stop.settled;}finally{stop.release();}
 await r.post;assert.equal(await r.disk(),1);
});
