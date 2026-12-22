// W49 F2: the private listener abandons (not cancels) a /chat request whose HTTP deadline fires or whose client goes away.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {PERSONAL_REPLY_LIMITS}=await import('../shared/contracts/personalReply.js');
type Reply={ok:boolean;text:string;cancelled?:boolean;completionReason?:'eos'};
async function listener(t:test.TestContext,settleOnAbort=true){
 let finish!:(v:Reply)=>void,entered!:()=>void,providerSignal!:AbortSignal;let ready=new Promise<void>(x=>entered=x);
 // Like the real provider: an abort ends generation with a cancelled result unless the test settles it first.
 const f=await privateListenerFixture(t,{},async signal=>{providerSignal=signal;entered();return new Promise<Reply>(x=>{finish=x;if(settleOnAbort)signal.addEventListener('abort',()=>x({ok:false,text:'',cancelled:true}),{once:true});});});
 await f.enroll();const created=await f.request('POST','/conversations/create',{version:1,operationId:'w49',access:'user',expectedRevision:0,experience:'zeroos',projectId:null},{},true);assert.equal(created.status,200,created.text);
 const id=created.value.data.conversationId,w=(await f.request('GET','/conversations?access=user',{},{},true)).value.data.workspace;w.conversations[0].messages=[{id:'question',role:'user',content:'ONLY PERSONAL',createdAt:1}];
 assert.equal((await f.request('POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:id,expectedRevision:1},{},true)).status,200);
 t.after(()=>finish?.({ok:false,text:''}));
 const chat=(requestId:string,signal?:AbortSignal)=>{ready=new Promise<void>(x=>entered=x);const work=f.request('POST','/chat',{requestId,conversationId:id,userMessageId:'question'},{},true,signal);return {work,entered:()=>ready};};
 // better-chats-1 (4): the poll also carries the chat's word counts (pinned in chatWordLimit.test.ts); these pins compare the snapshot.
 const poll=async(requestId:string)=>{const d=(await f.request('GET','/chat/requests?requestId='+requestId,{},{},true)).value.data;if(d)for(const k of ['wordCount','wordLimit','wordWarnAt','limitState'])delete d[k];return d;};
 const saved=async()=>JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8')).conversations[0].messages.length as number;
 return {f,chat,poll,saved,finish:(v:Reply)=>finish(v),signal:()=>providerSignal};
}
const interrupted=(id:string,conversationId:string)=>({origin:{id,conversationId,userMessageId:'question',access:'user',capability:'chat',mode:'chat'},status:'interrupted',message:'Personal request unavailable.'});

// parallel-gen-1 S-3 (audit a724eb6): the HTTP deadline DETACHES the run like a dropped connection (W49 pinned
// 'interrupted' here; these replace those pins). Waiting before admission never shortens the reply's 600 s ceiling.
test('T1 S-3 HTTP deadline detaches: generation continues, the reply is saved and the poll completes',async t=>{
 const l=await listener(t);t.mock.timers.enable({apis:['setTimeout']});
 const c=l.chat('w49_deadline');await c.entered();
 t.mock.timers.tick(PERSONAL_REPLY_LIMITS.httpMs);t.mock.timers.reset();
 assert.equal(l.f.getResponse()!.destroyed,true,'the deadline closes HTTP');assert.equal(l.signal().aborted,false,'the deadline does not abort the provider');
 assert.equal((await l.poll('w49_deadline')).status,'running','rejoinable: the poll shows running');
 l.finish({ok:true,text:'AFTER THE DEADLINE',completionReason:'eos'});
 assert.equal((await c.work).status,0,'the closed response is sent nothing');
 const snapshot=await l.poll('w49_deadline');assert.equal(snapshot.status,'completed');assert.equal(snapshot.assistant.content,'AFTER THE DEADLINE');
 assert.equal(await l.saved(),2,'the reply is saved');
});
test('T1 S-3 Stop after the deadline cancels the detached run (nothing saved)',async t=>{
 const l=await listener(t,false);t.mock.timers.enable({apis:['setTimeout']});
 const c=l.chat('w49_deadline_first');await c.entered();
 t.mock.timers.tick(PERSONAL_REPLY_LIMITS.httpMs);assert.equal(l.signal().aborted,false);t.mock.timers.reset();
 assert.equal((await l.f.request('POST','/chat/cancel',{requestId:'w49_deadline_first'},{},true)).status,200);
 assert.equal(l.signal().aborted,true,'Stop reaches the detached run');
 l.finish({ok:false,text:'',cancelled:true});await c.work;
 assert.equal((await l.poll('w49_deadline_first')).status,'cancelled');assert.equal(await l.saved(),1);
});
// better-chats-1 (2), Owner's GO t696u: a lost connection no longer cancels. The run continues, is saved, and
// GET /chat/requests reports running then completed. (W49 pinned 'interrupted' here; these replace those pins.)
test('T2 client disconnect (abort) detaches: generation continues, the reply is saved and the poll completes',async t=>{
 const l=await listener(t),client=new AbortController();
 const c=l.chat('w49_disconnect',client.signal);await c.entered();
 client.abort();await new Promise(r=>setTimeout(r,20));
 assert.equal(l.signal().aborted,false,'disconnect must not abort the provider');
 assert.equal((await l.poll('w49_disconnect')).status,'running');
 l.finish({ok:true,text:'DETACHED ANSWER',completionReason:'eos'});
 let snapshot;for(let i=0;i<200;i++){snapshot=await l.poll('w49_disconnect');if(snapshot.status!=='running')break;await new Promise(r=>setTimeout(r,5));}
 assert.equal(snapshot.status,'completed');assert.equal(snapshot.assistant.content,'DETACHED ANSWER');assert.equal(snapshot.result.completionReason,'eos');
 assert.equal(await l.saved(),2,'the reply is saved to the conversation');
 assert.equal((await c.work).status,0,'the dropped client gets no response');
});
test('T2 response close (proxy or socket end) detaches and the run completes',async t=>{
 const l=await listener(t);const c=l.chat('w49_close');await c.entered();
 l.f.getResponse()!.destroy();await new Promise(r=>setTimeout(r,20));assert.equal(l.signal().aborted,false);
 l.finish({ok:true,text:'CLOSED ANSWER',completionReason:'eos'});
 let snapshot;for(let i=0;i<200;i++){snapshot=await l.poll('w49_close');if(snapshot.status!=='running')break;await new Promise(r=>setTimeout(r,5));}
 assert.equal(snapshot.status,'completed');assert.equal(await l.saved(),2);
});
test('T3 user Stop through /chat/cancel stays cancelled with completionReason cancelled',async t=>{
 const l=await listener(t);const c=l.chat('w49_stop');await c.entered();
 assert.equal((await l.f.request('POST','/chat/cancel',{requestId:'w49_stop'},{},true)).status,200);
 const result=await c.work;assert.equal(result.status,200,result.text);assert.equal(result.value.data.status,'cancelled');assert.deepEqual(result.value.data.result,{ok:false,cancelled:true,completionReason:'cancelled'});
 const snapshot=await l.poll('w49_stop');assert.equal(snapshot.status,'cancelled');assert.equal('cancellationRequested' in snapshot,false,'F4 unchanged');
});
test('T4a first abort wins: Stop then disconnect stays cancelled',async t=>{
 const l=await listener(t),client=new AbortController();const c=l.chat('w49_stop_first',client.signal);await c.entered();
 assert.equal((await l.f.request('POST','/chat/cancel',{requestId:'w49_stop_first'},{},true)).status,200);client.abort();await c.work;
 const snapshot=await l.poll('w49_stop_first');assert.equal(snapshot.status,'cancelled');assert.deepEqual(snapshot.result,{ok:false,cancelled:true,completionReason:'cancelled'});
});
test('T4b disconnect then Stop: a detached run still obeys Stop and settles cancelled, nothing saved',async t=>{
 const l=await listener(t,false),client=new AbortController();
 const c=l.chat('w49_disconnect_first',client.signal);await c.entered();
 client.abort();await new Promise(r=>setTimeout(r,20));assert.equal(l.signal().aborted,false,'disconnect alone does not abort');
 assert.equal((await l.f.request('POST','/chat/cancel',{requestId:'w49_disconnect_first'},{},true)).status,200);
 assert.equal(l.signal().aborted,true,'Stop aborts the detached run');
 l.finish({ok:false,text:'',cancelled:true});
 let snapshot;for(let i=0;i<200;i++){snapshot=await l.poll('w49_disconnect_first');if(snapshot.status!=='running')break;await new Promise(r=>setTimeout(r,5));}
 assert.equal(snapshot.status,'cancelled');assert.equal(await l.saved(),1);
});
