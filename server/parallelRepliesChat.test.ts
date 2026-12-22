// parallel-gen-1 (Owner, 16 Nov 2026): chat-request admission with several reply slots, through the real phone routes
// and two or three real registered accounts. The model is a fake provider; no inference runs.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const requests=await import('./chatRequests.js');
const {configurePersonalReplyConcurrency}=await import('./parallelReplies.js');
const {PERSONAL_REPLY_LIMITS,PersonalReplyFailure,PERSONAL_FAILURE_COPY}=await import('../shared/contracts/personalReply.js');
type Reply={ok:boolean;text:string;completionReason?:'eos'|'length'};
type Provider=import('./privateListener.js').PersonalReplyProvider;
const GIB=1024**3;
/** Enables the gate the way the Mac would ('auto'), with free memory for exactly `slots` replies. */
const slots=(t:test.TestContext,n:number)=>{assert.equal(configurePersonalReplyConcurrency('auto',Math.ceil(n*0.65*GIB)),n);t.after(()=>configurePersonalReplyConcurrency(undefined));};
const row=(name:string)=>({id:'same',title:name,createdAt:1,updatedAt:1,experience:'zeroos',projectId:'same_project',messages:[{id:'question',role:'user',content:name,createdAt:1}]});
async function accounts(t:test.TestContext,provider:Provider,names:readonly string[]=['Synthetic A','Synthetic B','Synthetic C']){
 const f=await registeredAdmissionFixture(t,provider,{},names),clients=f.accounts.map(a=>f.client(a.id));
 for(const [n,c]of clients.entries()){await c.enroll();await c.login();const p=await c.request('POST','/projects/create',{id:'same_project',name:'Account '+n,expectedRevision:0});assert.equal(p.status,200,p.text);const s=await c.request('POST','/conversations/save',{access:'user',conversations:[row('Account '+n)],currentId:'same',expectedRevision:0});assert.equal(s.status,200,s.text);}
 return {f,clients};
}
/** A provider whose replies stay open until the test settles them, keyed by the question text. */
function held(){
 const open=new Map<string,{finish:(r:Reply)=>void;signal:AbortSignal}>(),waiters:(()=>void)[]=[];
 const provider:Provider=async(signal,context)=>{
  const messages=requests.checkPersonalChatContext(context),key=String(messages.at(-1)!.content);
  return new Promise<Reply>(finish=>{open.set(key,{finish,signal});signal.addEventListener('abort',()=>finish({ok:false,text:''}),{once:true});waiters.splice(0).forEach(w=>w());});
 };
 const until=async(n:number)=>{while(open.size<n)await new Promise<void>(r=>waiters.push(r));};
 return {provider,open,until,finishAll:()=>{for(const o of open.values())o.finish({ok:false,text:''});}};
}
const post=(c:any,id:string,message='question')=>c.request('POST','/chat',{requestId:id,conversationId:'same',userMessageId:message});

test('explicit off: concurrency is 1; a second account is refused 409 PERSONAL_BUSY capacity-full with the ceiling and no request id',async t=>{
 configurePersonalReplyConcurrency(undefined);
 const h=held(),{clients:[a,b]}=await accounts(t,h.provider);t.after(h.finishAll);
 assert.equal(requests.chatRequestSlots().limit,1);
 const pa=post(a,'pg_default_a');await h.until(1);
 const r=await post(b,'pg_default_b');
 assert.equal(r.status,409);assert.equal(r.value.error.code,'PERSONAL_BUSY');assert.equal(r.value.error.reason,'capacity-full');
 assert.equal(r.value.error.ceilingMs,PERSONAL_REPLY_LIMITS.ceilingMs);assert.equal(r.value.error.activeRequestId,undefined,'another account never learns a request id');
 h.open.get('Account 0')!.finish({ok:true,text:'A only',completionReason:'eos'});
 assert.equal((await pa).value.data.status,'completed');
});

test('gate on: two accounts generate at the same time and each gets its own reply',async t=>{
 slots(t,4);
 const h=held(),{clients:[a,b]}=await accounts(t,h.provider);t.after(h.finishAll);
 const pa=post(a,'pg_two_a'),pb=post(b,'pg_two_b');await h.until(2);
 assert.deepEqual(requests.chatRequestSlots(),{running:2,personal:2,limit:4});
 h.open.get('Account 1')!.finish({ok:true,text:'Reply for B',completionReason:'eos'});
 const rb=await pb;assert.equal(rb.value.data.status,'completed');assert.equal(rb.value.data.assistant.content,'Reply for B');
 assert.equal((await a.request('GET','/chat/requests?requestId=pg_two_a')).value.data.status,'running','A is still running after B finished');
 h.open.get('Account 0')!.finish({ok:true,text:'Reply for A',completionReason:'eos'});
 const ra=await pa;assert.equal(ra.value.data.assistant.content,'Reply for A');
 for(const [c,text]of [[a,'Reply for A'],[b,'Reply for B']] as const){const w=(await c.request('GET','/conversations?access=user')).value.data.workspace.conversations[0];assert.equal(w.messages.at(-1).content,text,'each reply is saved to its own account');}
});

test('auto: a competing request for the same conversation is refused 409 same-account with activeRequestId',async t=>{
 slots(t,4);
 const h=held(),{clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
 const pa=post(a,'pg_same_a');await h.until(1);
 const r=await post(a,'pg_same_a2');
 assert.equal(r.status,409);assert.equal(r.value.error.code,'PERSONAL_BUSY');assert.equal(r.value.error.reason,'same-account');
 assert.equal(r.value.error.activeRequestId,'pg_same_a');assert.equal(r.value.error.ceilingMs,PERSONAL_REPLY_LIMITS.ceilingMs);
 h.open.get('Account 0')!.finish({ok:true,text:'done',completionReason:'eos'});await pa;
});

test('auto: the third account can observe a memory queue and settles with its own original request ID',async t=>{
 slots(t,2);
 const h=held();let release!:()=>void;
 const wait=new Promise<void>(resolve=>{release=resolve;});
 const provider:Provider=async(signal,context)=>{
  if(requests.checkPersonalChatContext(context).at(-1)?.content==='Account 2'){
   requests.setPersonalPreparation(context,'waiting','memory');
   await wait;
   signal.throwIfAborted();
   requests.setPersonalPreparation(context,false);
  }
  return h.provider(signal,context);
 };
 const {clients:[a,b,c]}=await accounts(t,provider);
 t.after(()=>{release();h.finishAll();});
 const pa=post(a,'pg_full_a'),pb=post(b,'pg_full_b');await h.until(2);
 const pc=post(c,'pg_full_c');let waiting;
 for(let i=0;i<200;i++){
  waiting=(await c.request('GET','/chat/requests?requestId=pg_full_c')).value?.data;
  if(waiting?.phase==='waiting')break;await new Promise(r=>setTimeout(r,5));
 }
 assert.equal(waiting?.waitingReason,'memory');
 assert.equal(waiting?.preview,undefined);
 assert.equal(h.open.has('Account 2'),false);
 h.open.get('Account 0')!.finish({ok:true,text:'A',completionReason:'eos'});await pa;
 release();await h.until(3);
 h.open.get('Account 1')!.finish({ok:true,text:'B',completionReason:'eos'});h.open.get('Account 2')!.finish({ok:true,text:'C',completionReason:'eos'});
 assert.equal((await pb).value.data.status,'completed');
 const result=(await pc).value.data;
 assert.equal(result.origin.id,'pg_full_c');assert.equal(result.assistant.content,'C');
 assert.equal(result.phase,undefined);assert.equal(result.waitingReason,undefined);
});

test('gate on: Stop on one reply stops only that reply',async t=>{
 slots(t,4);
 const h=held(),{clients:[a,b]}=await accounts(t,h.provider);t.after(h.finishAll);
 const pa=post(a,'pg_stop_a'),pb=post(b,'pg_stop_b');await h.until(2);
 assert.equal((await a.request('POST','/chat/cancel',{requestId:'pg_stop_a'})).status,200);
 const ra=await pa;assert.equal(ra.value.data.status,'cancelled');
 assert.equal(h.open.get('Account 1')!.signal.aborted,false,'B is untouched');
 h.open.get('Account 1')!.finish({ok:true,text:'B finished',completionReason:'eos'});
 assert.equal((await pb).value.data.assistant.content,'B finished');
});

for(const code of ['PERSONAL_STALLED','PERSONAL_TIMED_OUT','PERSONAL_RUNTIME_RESTARTED'] as const)
test(`a ${code} failure is reported as that code with its Send-again copy`,async t=>{
 slots(t,4);
 const provider:Provider=async()=>{throw new Error('wrapped',{cause:new PersonalReplyFailure(code)});};
 const {clients:[a]}=await accounts(t,provider);
 const r=await post(a,'pg_fail_'+code);
 const s=(await a.request('GET','/chat/requests?requestId=pg_fail_'+code)).value.data;
 assert.equal(s.status,'failed',r.text);assert.equal(s.result.code,code);assert.equal(s.message,PERSONAL_FAILURE_COPY[code]);
});

test("phase 'waiting' is reported while a reply waits behind exclusive work, and cleared when it starts",async t=>{
 slots(t,4);
 let go!:()=>void;const gate=new Promise<void>(r=>go=r);
 const provider:Provider=async(_signal,context)=>{requests.setPersonalPreparation(context,'waiting');await gate;requests.setPersonalPreparation(context,false);return {ok:true,text:'after the wait',completionReason:'eos'};};
 const {clients:[a]}=await accounts(t,provider);
 const pa=post(a,'pg_wait');let s;
 for(let i=0;i<200;i++){s=(await a.request('GET','/chat/requests?requestId=pg_wait')).value?.data;if(s?.phase)break;await new Promise(r=>setTimeout(r,5));}
 assert.equal(s.phase,'waiting');go();
 const done=(await pa).value.data;assert.equal(done.status,'completed');assert.equal(done.phase,undefined);
});

test('gate on: confirmed shutdown stops every running reply and waits for all of them',async t=>{
 slots(t,4);
 const h=held(),{clients:[a,b]}=await accounts(t,h.provider);t.after(h.finishAll);
 const pa=post(a,'pg_shut_a'),pb=post(b,'pg_shut_b');await h.until(2);
 const seen=requests.observeChatShutdown();assert.ok(seen);
 const fence=requests.beginConfirmedChatShutdown(seen);
 try{
  await fence.settled;
  for(const o of h.open.values())assert.equal(o.signal.aborted,true);
  assert.equal((await pa).value.data.status,'cancelled');assert.equal((await pb).value.data.status,'cancelled');
  assert.equal(requests.chatRequestSlots().running,0);
 }finally{fence.release();}
});

// S-1 (audit a724eb6, probe PG-A4): with every reply slot in use, the running replies must not use up the listener's
// request pool: each account can still poll and Stop, and one more account can queue.
test('S-1: at the maximum of 32 running replies, polls and Stop still get through for every account',async t=>{
 slots(t,32);
 const h=held(),names=Array.from({length:33},(_,i)=>'Synthetic '+i),{clients}=await accounts(t,h.provider,names);t.after(h.finishAll);
 const posts=clients.slice(0,32).map((c,i)=>post(c,'pg_max_'+i));await h.until(32);
 assert.deepEqual(requests.chatRequestSlots(),{running:32,personal:32,limit:32});
 const extra=post(clients[32],'pg_max_extra');await h.until(33);
 assert.equal((await clients[32].request('POST','/chat/cancel',{requestId:'pg_max_extra'})).status,200);
 assert.equal((await extra).value.data.status,'cancelled');
 const polls=await Promise.all(clients.slice(0,32).map((c,i)=>c.request('GET','/chat/requests?requestId=pg_max_'+i)));
 for(const r of polls){assert.equal(r.status,200,r.text);assert.equal(r.value.data.status,'running');}
 const stop=await clients[7].request('POST','/chat/cancel',{requestId:'pg_max_7'});assert.equal(stop.status,200,stop.text);
 assert.equal((await posts[7]).value.data.status,'cancelled');
 assert.equal(h.open.get('Account 8')!.signal.aborted,false,'only the stopped reply ends');
 for(const [i,c]of clients.slice(0,32).entries())if(i!==7){const r=await c.request('POST','/chat/cancel',{requestId:'pg_max_'+i});assert.equal(r.status,200,r.text);}
 await Promise.all(posts);assert.equal(requests.chatRequestSlots().running,0);
});

// S-4 (BA delta audit 815f9f2, probe PG-D6): duplicate POSTs of one running request must not fill the reply-handler
// pool. At most MAX_WAITING_DUPLICATES (1) waits; every other duplicate is answered at once with the same-account busy
// refusal naming that request, and another account's reply is still admitted.
test('S-4: 47 duplicate POSTs of one running reply leave room for another account (PG-D6)',async t=>{
 slots(t,4);
 const h=held(),{clients:[a,b]}=await accounts(t,h.provider);t.after(h.finishAll);
 assert.equal(requests.MAX_WAITING_DUPLICATES,1);
 const first=post(a,'pg_dup');await h.until(1);
 const dups=await Promise.all(Array.from({length:47},()=>Promise.race([post(a,'pg_dup'),new Promise(r=>setTimeout(()=>r('waiting'),2000))])));
 const waiting=dups.filter(d=>d==='waiting'),refused=dups.filter((d:any)=>d!=='waiting');
 assert.equal(waiting.length,1,'exactly one duplicate waits');assert.equal(refused.length,46);
 for(const r of refused as any[]){assert.equal(r.status,409,r.text);assert.equal(r.value.error.code,'PERSONAL_BUSY');assert.equal(r.value.error.reason,'same-account');assert.equal(r.value.error.activeRequestId,'pg_dup');}
 const other=post(b,'pg_dup_b');await h.until(2);
 assert.equal(h.open.get('Account 1')!.signal.aborted,false,'another account is admitted');
 const poll=await a.request('GET','/chat/requests?requestId=pg_dup');assert.equal(poll.status,200,poll.text);assert.equal(poll.value.data.status,'running');
 h.open.get('Account 0')!.finish({ok:true,text:'A reply',completionReason:'eos'});h.open.get('Account 1')!.finish({ok:true,text:'B reply',completionReason:'eos'});
 assert.equal((await first).value.data.status,'completed');assert.equal((await other).value.data.status,'completed');
 const again=await post(a,'pg_dup');assert.equal(again.status,200,again.text);assert.equal(again.value.data.status,'completed','after settle a duplicate rejoins at once');
});

test('auto allows separate chats for the same registered account with independent saved replies',async t=>{
 slots(t,3);
 const h=held(),{clients:[client]}=await accounts(t,h.provider);t.after(h.finishAll);
 const current=(await client.request('GET','/conversations?access=user')).value.data.workspace;
 await client.request('POST','/conversations/save',{access:'user',conversations:[...current.conversations,{
  ...row('Other chat'),id:'different',messages:[{id:'question',role:'user',content:'Other chat',createdAt:1}],
 }],currentId:'different',expectedRevision:current.revision});
 const a=post(client,'pg_same_owner_a');await h.until(1);
 const b=client.request('POST','/chat',{requestId:'pg_same_owner_b',conversationId:'different',userMessageId:'question'});
 await h.until(2);
 h.open.get('Other chat')!.finish({ok:true,text:'B saved',completionReason:'eos'});
 h.open.get('Account 0')!.finish({ok:true,text:'A saved',completionReason:'eos'});
 assert.equal((await a).value.data.assistant.content,'A saved');
 assert.equal((await b).value.data.assistant.content,'B saved');
 const saved=(await client.request('GET','/conversations?access=user')).value.data.workspace.conversations;
 assert.equal(saved.find((chat:{id:string})=>chat.id==='same').messages.at(-1).content,'A saved');
 assert.equal(saved.find((chat:{id:string})=>chat.id==='different').messages.at(-1).content,'B saved');
});
