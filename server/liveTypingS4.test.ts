// live-typing-1 (6) S-4 follow-up tests (SetupScriptEngineer's gaps in 6fefae9): what a waiting duplicate POST /chat gets,
// Stop, the waiter count after the request ends, and the same requestId from another session or another account.
// Real phone routes and real registered accounts; the model is a fake provider; no inference runs.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const requests=await import('./chatRequests.js');
const {configurePersonalReplyConcurrency}=await import('./parallelReplies.js');
const {PRIVATE_REPLY_HANDLER_CAP}=await import('./privateListener.js');
type Reply={ok:boolean;text:string;cancelled?:boolean;completionReason?:'eos'|'length'};
type Provider=import('./privateListener.js').PersonalReplyProvider;
const GIB=1024**3;
const slots=(t:test.TestContext,n:number)=>{assert.equal(configurePersonalReplyConcurrency('auto',Math.ceil(n*0.65*GIB)),n);t.after(()=>configurePersonalReplyConcurrency(undefined));};
const row=(name:string)=>({id:'same',title:name,createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'question',role:'user',content:name,createdAt:1}]});
async function accounts(t:test.TestContext,provider:Provider){
 const f=await registeredAdmissionFixture(t,provider,{},['Synthetic A','Synthetic B']),clients=f.accounts.map(a=>f.client(a.id));
 for(const [n,c]of clients.entries()){await c.enroll();await c.login();const s=await c.request('POST','/conversations/save',{access:'user',conversations:[row('Account '+n)],currentId:'same',expectedRevision:0});assert.equal(s.status,200,s.text);}
 return {f,clients};
}
function held(){
 const open=new Map<string,{finish:(r:Reply)=>void;fail:(e:unknown)=>void;signal:AbortSignal}>(),waiters:(()=>void)[]=[];let calls=0;
 const provider:Provider=async(signal,context)=>{
  calls++;const key=String(requests.checkPersonalChatContext(context).at(-1)!.content);
  return new Promise<Reply>((finish,fail)=>{open.set(key,{finish,fail,signal});signal.addEventListener('abort',()=>finish({ok:false,text:'',cancelled:true}),{once:true});waiters.splice(0).forEach(w=>w());});
 };
 const until=async(n:number)=>{while(open.size<n)await new Promise<void>(r=>waiters.push(r));};
 return {provider,open,until,calls:()=>calls,finishAll:()=>{for(const o of open.values())o.finish({ok:false,text:''});}};
}
const post=(c:any,id:string)=>c.request('POST','/chat',{requestId:id,conversationId:'same',userMessageId:'question'});
const PENDING=Symbol('pending');
/** Resolves to the response, or PENDING if it is still waiting after `ms`. */
const within=(p:Promise<any>,ms=500)=>Promise.race([p,new Promise(r=>setTimeout(()=>r(PENDING),ms))]);
const busySame=(r:any,id:string)=>{assert.equal(r.status,409,r.text);assert.equal(r.value.error.code,'PERSONAL_BUSY');assert.equal(r.value.error.reason,'same-account');assert.equal(r.value.error.activeRequestId,id);};

test('(a) bound: one request holds at most 2 reply-pool handlers (the original + 1 waiter); a second requestId of the same account is refused at once',async t=>{
 slots(t,4);
 const h=held(),{clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
 // Stated bound: per request 1 + MAX_WAITING_DUPLICATES = 2 handlers; one running request per account, so one account
 // holds at most 2 of the PRIVATE_REPLY_HANDLER_CAP reply handlers (S-5: 2 x 32 + 16 = 80, so every account's 2 always fit).
 assert.equal(requests.MAX_WAITING_DUPLICATES,1);assert.equal(1+requests.MAX_WAITING_DUPLICATES,2);assert.equal(PRIVATE_REPLY_HANDLER_CAP,80);
 const original=post(a,'s4_bound');await h.until(1);
 const tries=[post(a,'s4_bound'),post(a,'s4_bound'),post(a,'s4_bound'),post(a,'s4_bound_other')];
 const seen=await Promise.all(tries.map(p=>within(p)));
 assert.equal(seen.filter(r=>r===PENDING).length,1,'exactly one duplicate is still held (waiting)');
 for(const r of seen.slice(1,3))busySame(r,'s4_bound');
 busySame(seen[3],'s4_bound');assert.equal(h.calls(),1,'no second generation');
 h.open.get('Account 0')!.finish({ok:true,text:'Done.',completionReason:'eos'});
 await original;await tries[0];
});

test('(b) the waiting duplicate in the same session gets the same final result as the original',async t=>{
 slots(t,4);
 const h=held(),{clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
 const original=post(a,'s4_same');await h.until(1);
 const waiter=post(a,'s4_same');assert.equal(await within(waiter),PENDING);
 h.open.get('Account 0')!.finish({ok:true,text:'The same answer.',completionReason:'eos'});
 const [o,w]=await Promise.all([original,waiter]);
 assert.equal(o.status,200,o.text);assert.equal(w.status,200,w.text);
 assert.equal(o.value.data.status,'completed');assert.deepEqual(w.value.data,o.value.data);
 assert.equal(h.calls(),1);
});

test('(c) Stop of the original: the waiter gets the same cancelled result as the original',async t=>{
 slots(t,4);
 const h=held(),{clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
 const original=post(a,'s4_stop');await h.until(1);
 const waiter=post(a,'s4_stop');assert.equal(await within(waiter),PENDING);
 const stop=await a.request('POST','/chat/cancel',{requestId:'s4_stop'});assert.equal(stop.status,200,stop.text);
 const [o,w]=await Promise.all([original,waiter]);
 assert.equal(o.value.data.status,'cancelled');assert.deepEqual(w.value.data,o.value.data);
 assert.equal(o.value.data.assistant,undefined,'nothing typed, nothing kept');
});

for(const ending of ['error','stop'] as const)test(`(d) after ${ending==='error'?'an error':'a Stop'} the waiter count is back to 0: duplicates answer at once and a new running request can have a waiter again`,async t=>{
 slots(t,4);
 const h=held(),{clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
 const original=post(a,'s4_end');await h.until(1);
 const waiter=post(a,'s4_end');assert.equal(await within(waiter),PENDING);
 busySame(await post(a,'s4_end'),'s4_end');
 if(ending==='error')h.open.get('Account 0')!.fail(new Error('synthetic provider error'));
 else assert.equal((await a.request('POST','/chat/cancel',{requestId:'s4_end'})).status,200);
 const [o,w]=await Promise.all([original,waiter]);
 assert.equal(o.value.data.status,ending==='error'?'failed':'cancelled');assert.deepEqual(w.value.data,o.value.data);
 // Settled: duplicates are answered immediately with the settled entry, never 409 (no stale waiter).
 const again=await Promise.all([post(a,'s4_end'),post(a,'s4_end'),post(a,'s4_end')]);
 for(const r of again){assert.equal(r.status,200,r.text);assert.deepEqual(r.value.data,o.value.data);}
 // A new running request (new requestId) of the same account can again hold one waiter.
 h.open.delete('Account 0');
 const next=post(a,'s4_next');await h.until(1);
 const nextWaiter=post(a,'s4_next');assert.equal(await within(nextWaiter),PENDING);
 busySame(await post(a,'s4_next'),'s4_next');
 h.open.get('Account 0')!.finish({ok:true,text:'Next.',completionReason:'eos'});
 assert.equal((await next).value.data.status,'completed');assert.equal((await nextWaiter).value.data.status,'completed');
});

test('(e1) same requestId from another session of the SAME account: refused 409 same-account, and that session cannot GET it (flagged)',async t=>{
 slots(t,4);
 const h=held(),{f,clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
 const second=f.client(f.accounts[0].id);await second.enroll();await second.login();
 assert.notEqual(second.sessionId(),a.sessionId());
 const original=post(a,'s4_session');await h.until(1);
 // Actual behaviour (pre-existing better-chats-1 rule, not S-4): requests are keyed per session, so this is not a duplicate;
 // the one-reply-per-account check refuses it at once with 409 same-account naming the other session's request...
 const fromSecond=await within(post(second,'s4_session'));
 assert.notEqual(fromSecond,PENDING,'never held as a waiter');busySame(fromSecond,'s4_session');
 // ...but this session cannot read that request: GET /chat/requests answers 403. FLAGGED in the NOTE (not changed here):
 // an app on a second phone that follows the contract ("rejoin activeRequestId via GET") gets 403 until the reply ends.
 const poll=await second.request('GET','/chat/requests?requestId=s4_session');
 assert.equal(poll.status,403,poll.text);assert.equal(poll.value.error.message,'Personal request unavailable.');
 assert.equal(h.calls(),1,'never a second generation for the same account');
 h.open.get('Account 0')!.finish({ok:true,text:'Done.',completionReason:'eos'});await original;
});

test('(e2) same requestId from ANOTHER account: its own separate request (no sharing, no refusal from the first account)',async t=>{
 slots(t,4);
 const h=held(),{clients:[a,b]}=await accounts(t,h.provider);t.after(h.finishAll);
 const pa=post(a,'s4_shared_id');await h.until(1);
 const pb=post(b,'s4_shared_id');await h.until(2);
 assert.equal(h.calls(),2,'B gets its own generation');
 h.open.get('Account 0')!.finish({ok:true,text:'A answer',completionReason:'eos'});h.open.get('Account 1')!.finish({ok:true,text:'B answer',completionReason:'eos'});
 const [ra,rb]=await Promise.all([pa,pb]);
 assert.equal(ra.value.data.assistant.content,'A answer');assert.equal(rb.value.data.assistant.content,'B answer');
 assert.notEqual(ra.value.data.assistant.id,rb.value.data.assistant.id);
 const cross=await b.request('GET','/chat/requests?requestId=s4_shared_id');assert.equal(cross.value.data.assistant.content,'B answer','B reads only its own');
});
