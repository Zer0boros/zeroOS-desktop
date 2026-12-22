// live-typing-1 (Owner, 16 Nov 2026 18:10, 18:12 and 18:15 CET): live typing on the phone route and the typed text kept
// when a reply ends early, through the real phone routes and real registered accounts. The model is a fake provider
// that types through the request's preview sink exactly as the runtime does (the full visible text so far each time).
// No inference runs.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const requests=await import('./chatRequests.js');
const {configurePersonalReplyConcurrency}=await import('./parallelReplies.js');
const {PersonalReplyFailure,PERSONAL_FAILURE_COPY}=await import('../shared/contracts/personalReply.js');
type Reply={ok:boolean;text:string;cancelled?:boolean;completionReason?:'eos'|'length'};
type Provider=import('./privateListener.js').PersonalReplyProvider;
const GIB=1024**3;
const slots=(t:test.TestContext,n:number)=>{assert.equal(configurePersonalReplyConcurrency('auto',Math.ceil(n*0.65*GIB)),n);t.after(()=>configurePersonalReplyConcurrency(undefined));};
const row=(name:string)=>({id:'same',title:name,createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'question',role:'user',content:name,createdAt:1}]});
async function accounts(t:test.TestContext,provider:Provider,names:readonly string[]=['Synthetic A','Synthetic B']){
 const f=await registeredAdmissionFixture(t,provider,{},names),clients=f.accounts.map(a=>f.client(a.id));
 for(const [n,c]of clients.entries()){await c.enroll();await c.login();const s=await c.request('POST','/conversations/save',{access:'user',conversations:[row('Account '+n)],currentId:'same',expectedRevision:0});assert.equal(s.status,200,s.text);}
 return {f,clients};
}
/** A provider that types and settles only when the test says so. By default Stop ends it like the runtime (cancelled). */
function typist(autoCancel=true){
 type Open={type:(text:string)=>void;withdraw:()=>void;finish:(r:Reply)=>void;fail:(e:unknown)=>void;signal:AbortSignal};
 const open=new Map<string,Open>(),waiters:(()=>void)[]=[];
 const provider:Provider=async(signal,context)=>{
  const key=String(requests.checkPersonalChatContext(context).at(-1)!.content),sink=context.publicPreview!;let sequence=0,typed='';
  assert.equal(typeof sink,'function','phone replies get the entry preview sink');
  return new Promise<Reply>((finish,fail)=>{
   open.set(key,{type:text=>{typed=text;sink({sequence:++sequence,text});},withdraw:()=>sink({sequence:++sequence,text:typed,disabled:true}),finish,fail,signal});
   if(autoCancel)signal.addEventListener('abort',()=>finish({ok:false,text:'',cancelled:true}),{once:true});
   waiters.splice(0).forEach(w=>w());
  });
 };
 const until=async(n:number)=>{while(open.size<n)await new Promise<void>(r=>waiters.push(r));};
 return {provider,open,until,finishAll:()=>{for(const o of open.values())o.finish({ok:false,text:''});}};
}
const post=(c:any,id:string)=>c.request('POST','/chat',{requestId:id,conversationId:'same',userMessageId:'question'});
const poll=async(c:any,id:string)=>(await c.request('GET','/chat/requests?requestId='+id)).value.data;
async function pollUntil(c:any,id:string,ok:(d:any)=>boolean){let d;for(let i=0;i<400;i++){d=await poll(c,id);if(ok(d))return d;await new Promise(r=>setTimeout(r,10));}assert.fail('poll never matched: '+JSON.stringify(d));}
const messages=async(c:any)=>(await c.request('GET','/conversations?access=user')).value.data.workspace.conversations[0].messages;

test('preview: absent before the first text, the full text so far while running, only for its own session, gone at settle',async t=>{
 slots(t,4);
 const h=typist(),{clients:[a,b]}=await accounts(t,h.provider);t.after(h.finishAll);
 const pa=post(a,'lt_grow');await h.until(1);
 const first=await poll(a,'lt_grow');assert.equal(first.status,'running');assert.equal('preview' in first,false,'no preview before the first text');
 h.open.get('Account 0')!.type('Hel');
 assert.equal((await pollUntil(a,'lt_grow',d=>d.preview==='Hel')).preview,'Hel');
 h.open.get('Account 0')!.type('Hello wor');
 const grown=await pollUntil(a,'lt_grow',d=>d.preview==='Hello wor');
 assert.equal(typeof grown.preview,'string','the wire form is a plain string, the FULL text so far');
 const other=await b.request('GET','/chat/requests?requestId=lt_grow');
 assert.notEqual(other.status,200,'another account cannot read the entry');assert.equal(other.text.includes('Hello'),false);
 h.open.get('Account 0')!.finish({ok:true,text:'Hello world.',completionReason:'eos'});
 const done=(await pa).value.data;assert.equal(done.status,'completed');assert.equal('preview' in done,false);assert.equal(done.assistant.content,'Hello world.');
 const settled=await poll(a,'lt_grow');assert.equal('preview' in settled,false,'the preview disappears at settle');assert.equal(settled.assistant.endedEarly,undefined);
 assert.equal((await messages(a)).at(-1).completionReason,'eos');
});

test('Stop mid-reply saves the typed text flagged stopped; text after Stop is ignored; a rejoin sees the saved reply',async t=>{
 slots(t,4);
 const h=typist(false),{clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
 const pa=post(a,'lt_stop');await h.until(1);const o=h.open.get('Account 0')!;
 o.type('Partial answer');await pollUntil(a,'lt_stop',d=>d.preview==='Partial answer');
 assert.equal((await a.request('POST','/chat/cancel',{requestId:'lt_stop'})).status,200);
 o.type('Partial answer that kept going');o.finish({ok:false,text:'',cancelled:true});
 const r=(await pa).value.data;
 assert.equal(r.status,'cancelled');assert.deepEqual(r.result,{ok:false,cancelled:true,completionReason:'cancelled',endedEarly:'stopped'});
 assert.equal(r.assistant.content,'Partial answer');assert.equal(r.assistant.endedEarly,'stopped');assert.equal(r.assistant.completionReason,undefined);
 const rejoin=await poll(a,'lt_stop');assert.deepEqual(rejoin.assistant,r.assistant,'a rejoin after Stop sees the saved partial');assert.equal('preview' in rejoin,false);
 const saved=(await messages(a)).at(-1);assert.equal(saved.content,'Partial answer');assert.equal(saved.endedEarly,'stopped');assert.equal(saved.id,r.assistant.id);
});

test('Stop before any text saves nothing',async t=>{
 slots(t,4);
 const h=typist(),{clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
 const pa=post(a,'lt_stop_empty');await h.until(1);
 assert.equal((await a.request('POST','/chat/cancel',{requestId:'lt_stop_empty'})).status,200);
 const r=(await pa).value.data;assert.equal(r.status,'cancelled');assert.equal(r.assistant,undefined);assert.deepEqual(r.result,{ok:false,cancelled:true,completionReason:'cancelled'});
 assert.equal((await messages(a)).length,1);
});

test('Stop whose session has ended before the save saves nothing',async t=>{
 slots(t,4);
 const h=typist(false),{clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
 const pa=post(a,'lt_stop_signed_out');await h.until(1);const o=h.open.get('Account 0')!;
 o.type('Typed before sign-out');await pollUntil(a,'lt_stop_signed_out',d=>d.preview==='Typed before sign-out');
 assert.equal((await a.request('POST','/chat/cancel',{requestId:'lt_stop_signed_out'})).status,200);
 assert.equal((await a.request('POST','/logout',{})).status,200);
 o.finish({ok:false,text:'',cancelled:true});await pa;
 await a.login();assert.equal((await messages(a)).length,1,'nothing saved');
});

// 'restarted': the owner requires the partial text to be kept when the engine restarts mid-reply, as for Stop.
for(const [code,endedEarly] of [['PERSONAL_TIMED_OUT','timed-out'],['PERSONAL_STALLED','stalled'],['PERSONAL_RUNTIME_RESTARTED','restarted']] as const){
 test(`${code} with typed text keeps it flagged ${endedEarly}; status, message and code stay as before`,async t=>{
  slots(t,4);
  const h=typist(),{clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
  const pa=post(a,'lt_'+endedEarly);await h.until(1);const o=h.open.get('Account 0')!;
  o.type('Typed so far');await pollUntil(a,'lt_'+endedEarly,d=>d.preview==='Typed so far');
  o.fail(new Error('wrapped',{cause:new PersonalReplyFailure(code)}));
  const r=(await pa).value.data;
  assert.equal(r.status,'failed');assert.equal(r.message,PERSONAL_FAILURE_COPY[code]);
  assert.deepEqual(r.result,{ok:false,completionReason:'failed',code,endedEarly});
  assert.equal(r.assistant.content,'Typed so far');assert.equal(r.assistant.endedEarly,endedEarly);
  assert.deepEqual((await poll(a,'lt_'+endedEarly)).assistant,r.assistant);
  const saved=(await messages(a)).at(-1);assert.equal(saved.endedEarly,endedEarly);assert.equal(saved.content,'Typed so far');
 });
 test(`${code} with no typed text saves nothing`,async t=>{
  slots(t,4);
  const h=typist(),{clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
  const pa=post(a,'lt_empty_'+endedEarly);await h.until(1);
  h.open.get('Account 0')!.fail(new PersonalReplyFailure(code));
  const r=(await pa).value.data;assert.equal(r.status,'failed');assert.equal(r.result.code,code);assert.equal(r.assistant,undefined);assert.equal(r.result.endedEarly,undefined);
  assert.equal((await messages(a)).length,1);
 });
 test(`${code} after the session ended saves nothing`,async t=>{
  slots(t,4);
  const h=typist(),{clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
  const pa=post(a,'lt_out_'+endedEarly);await h.until(1);const o=h.open.get('Account 0')!;
  o.type('Typed before sign-out');await pollUntil(a,'lt_out_'+endedEarly,d=>d.preview==='Typed before sign-out');
  assert.equal((await a.request('POST','/logout',{})).status,200);
  o.fail(new PersonalReplyFailure(code));await pa;
  await a.login();assert.equal((await messages(a)).length,1,'nothing saved');
 });
}

test('a withdrawn preview (stray closing think tag) is not shown and nothing is kept on Stop',async t=>{
 slots(t,4);
 const h=typist(),{clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
 const pa=post(a,'lt_withdrawn');await h.until(1);const o=h.open.get('Account 0')!;
 o.type('looked public');await pollUntil(a,'lt_withdrawn',d=>d.preview==='looked public');
 o.withdraw();await pollUntil(a,'lt_withdrawn',d=>!('preview' in d));
 o.type('looked public and more');assert.equal('preview' in await poll(a,'lt_withdrawn'),false,'stays withdrawn');
 assert.equal((await a.request('POST','/chat/cancel',{requestId:'lt_withdrawn'})).status,200);
 const r=(await pa).value.data;assert.equal(r.status,'cancelled');assert.equal(r.assistant,undefined);assert.equal((await messages(a)).length,1);
});

test('two accounts: each sees only its own preview; one stops (its text kept), the other completes normally',async t=>{
 slots(t,4);
 const h=typist(),{clients:[a,b]}=await accounts(t,h.provider);t.after(h.finishAll);
 const pa=post(a,'lt_two_a'),pb=post(b,'lt_two_b');await h.until(2);
 h.open.get('Account 0')!.type('Alpha text');h.open.get('Account 1')!.type('Bravo text');
 await pollUntil(a,'lt_two_a',d=>d.preview==='Alpha text');await pollUntil(b,'lt_two_b',d=>d.preview==='Bravo text');
 for(const [c,id] of [[a,'lt_two_b'],[b,'lt_two_a']] as const){const r=await c.request('GET','/chat/requests?requestId='+id);assert.notEqual(r.status,200);assert.equal(/Alpha|Bravo/.test(r.text),false);}
 assert.equal((await a.request('POST','/chat/cancel',{requestId:'lt_two_a'})).status,200);
 const ra=(await pa).value.data;assert.equal(ra.assistant.content,'Alpha text');assert.equal(ra.assistant.endedEarly,'stopped');
 assert.equal(h.open.get('Account 1')!.signal.aborted,false,'B is untouched');
 h.open.get('Account 1')!.type('Bravo text, finished');
 h.open.get('Account 1')!.finish({ok:true,text:'Bravo text, finished.',completionReason:'eos'});
 const rb=(await pb).value.data;assert.equal(rb.status,'completed');assert.equal(rb.assistant.content,'Bravo text, finished.');assert.equal(rb.assistant.endedEarly,undefined);
 assert.equal((await messages(a)).at(-1).content,'Alpha text');assert.equal((await messages(b)).at(-1).content,'Bravo text, finished.');
});

test('confirmed shutdown is not a Stop: typed text is not kept',async t=>{
 slots(t,4);
 const h=typist(),{clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
 const pa=post(a,'lt_shutdown');await h.until(1);
 h.open.get('Account 0')!.type('Typed before shutdown');await pollUntil(a,'lt_shutdown',d=>d.preview==='Typed before shutdown');
 const fence=requests.beginConfirmedChatShutdown(requests.observeChatShutdown());
 try{await fence.settled;const r=(await pa).value.data;assert.equal(r.status,'cancelled');assert.equal(r.assistant,undefined);}finally{fence.release();}
 assert.equal((await messages(a)).length,1);
});
