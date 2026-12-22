// B1: every chat request entry is released when its reply settles (completed, failed, cancelled, disconnected).
// No message count gates admission, for any account or the Mac. Control: on 0b73d1d these tests fail with
// 'Personal request identity limit' (429 PERSONAL_CAPACITY) after 128 Personal or 4096 local requests in total.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const {partitionFixture}=await import('./contentPartition.fixture.js');
const {resolveContentPartition}=await import('./contentPartition.js');
const {createConversationOwner}=await import('./conversations.js');
const r=await import('./chatRequests.js');
const later=()=>Date.now()+r.CHAT_REQUEST_RETENTION_MS.proposal+1;
const question=(id:string)=>({id,title:id,createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'question',role:'user',content:'Q '+id,createdAt:1}]});
const origin=(id:string,conversationId='missing')=>({id,conversationId,userMessageId:conversationId==='missing'?'missing':'question',access:'user',mode:'chat',capability:'chat'} as const);
const rest=()=>{const v=r.chatRequestRetention(later());assert.deepEqual({...v},{inFlight:0,settled:0,cancelFences:0},'pool is empty once settled entries age out');};

test('B1 control: two accounts keep chatting through heavy combined use (old code: B gets 429 after 128 total)',async t=>{
 const {clients}=await signedAccounts(t);const [a,b]=clients;
 for(const c of clients){const saved=await c.request('POST','/conversations/save',{access:'user',conversations:Array.from({length:20},(_,i)=>question('c'+i)),currentId:'c0',expectedRevision:0});assert.equal(saved.status,200,saved.text);}
 let completed=0;
 for(let i=0;i<170;i++)for(const [n,c]of [[0,a],[1,b]] as const){
  const turn=i%17===0?'c'+(i/17):'missing',body={requestId:`k${n}_${i}`,conversationId:turn,userMessageId:turn==='missing'?'missing':'question'};
  const res=await c.request('POST','/chat',body);assert.equal(res.status,200,`account ${n} request ${i}: ${res.text}`);
  if(turn!=='missing'){assert.equal(res.value.data.status,'completed');completed++;}
 }
 assert.equal(completed,20,'both accounts publish replies throughout');
 assert.equal((await a.request('GET','/chat/requests?requestId=k0_169')).status,200,'a just-settled request stays readable for rejoin');
 assert.equal(r.chatRequestRetention().inFlight,0,'nothing is left in flight');rest();
 assert.equal((await b.request('GET','/chat/requests?requestId=k1_169')).status,403,'after the replay window the entry is freed (rejoin falls back to saved history)');
 const again=await b.request('POST','/chat',{requestId:'k1_0',conversationId:'c0',userMessageId:'question'});assert.equal(again.status,200);
 assert.notEqual(again.value.data.status,'completed','a freed duplicate of a published reply cannot regenerate: the canonical turn refuses it');
});

test('B1: 1200 sequential completions, failures, cancels and disconnects leave the pool empty and admission open',async t=>{
 // Identity captures its clock when the fixture constructs the runtime.
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),o=createConversationOwner(scope);
 await o.saveWorkspace('user',[...Array.from({length:60},(_,i)=>question('d'+i)),question('spare')],'d0',0);
 const counts:Record<string,number>={};let generated=0;
 for(let i=0;i<1200;i++){
  const kind=['complete','fail','cancel','disconnect','pre-cancel'][i%5],id='n'+i;let turn='missing',abandon:(()=>void)|undefined;
  if(kind==='complete'){if(i/5>=60)continue;turn='d'+i/5;}
  if(kind==='fail'||kind==='cancel'||kind==='disconnect')turn='spare';
  if(kind==='pre-cancel')r.cancelPersonalChatRequest(scope,id);
  const work=r.runPersonalChatRequest(scope,origin(id,turn),()=>true,async(signal)=>{generated++;
   if(kind==='complete')return {ok:true,text:'answer '+i};
   if(kind==='fail')throw Error('provider failed');
   return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(Error('stopped'),{cancelled:true})),{once:true}));
  },h=>{abandon=h;});
  if(kind==='cancel'){await new Promise(x=>setImmediate(x));r.cancelPersonalChatRequest(scope,id);}
  if(kind==='disconnect'){await new Promise(x=>setImmediate(x));abandon?.();}
  const s=await work;counts[kind+':'+s.status]=(counts[kind+':'+s.status]??0)+1;
  assert.equal(r.chatRequestRetention().inFlight,0,`request ${i} (${kind}) released its in-flight slot`);
 }
 assert.equal(counts['complete:completed'],60);assert.equal(counts['fail:failed'],240);assert.equal((counts['cancel:cancelled']??0)+(counts['cancel:interrupted']??0),240);
 assert.equal(counts['disconnect:interrupted'],240);assert.equal(counts['pre-cancel:cancelled'],240);
 assert.equal(r.chatRequestRetention().cancelFences,0,'admitted Stop fences are consumed, not kept');
 rest();
 const next=await r.runPersonalChatRequest(scope,origin('after_cycles','spare'),()=>true,async()=>({ok:true,text:'still open'}));assert.equal(next.status,'completed','new requests are accepted after 1200 cycles');
 r.cancelPersonalChatRequest(scope,'never_posted');assert.equal(r.chatRequestRetention().cancelFences,1);rest();
 assert.ok(generated>=300,'completions and failures reached the provider');
});

test('B1: the Mac is never stopped by a request count either (old code: refused after 4096)',async t=>{
 await partitionFixture(t);for(let i=0;i<4200;i++){const s=await r.runChatRequest(origin('local_'+i),{},()=>true,async()=>({ok:true,text:'no'}));assert.notEqual(s.status,'admitting');}
 assert.equal(r.chatRequestRetention().inFlight,0);rest();
});

// B1-N1, owner requirement: drop the oldest finished replies after 500. Control: on db2fa9f nothing bounds an
// account's settled entries inside the 10-minute window, so the retained count grows to every request made.
test('B1-N1: 2000 rapid requests on one account keep at most 500 settled entries; all accepted; newest readable; other account untouched',async t=>{
 // Use the same clock for both fixture admissions and the request loop.
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 const fa=await partitionFixture(t),a=await resolveContentPartition(fa.ticket,fa.binding),fb=await partitionFixture(t),b=await resolveContentPartition(fb.ticket,fb.binding);
 await createConversationOwner(a).saveWorkspace('user',[...Array.from({length:20},(_,i)=>question('e'+i)),question('spare')],'e0',0);
 for(let i=0;i<30;i++)await r.runPersonalChatRequest(b,origin('b_'+i),()=>true,async()=>({ok:true,text:'b'}));
 const bBefore=r.chatRequestRetention(Date.now(),b);assert.equal(bBefore.settled,30);
 let accepted=0;
 for(let i=0;i<2000;i++){const turn=i>=1980?'e'+(i-1980):'missing';const s=await r.runPersonalChatRequest(a,origin('a_'+i,turn),()=>true,async()=>({ok:true,text:'answer '+i}));
  assert.notEqual(s.status,'admitting');if(turn!=='missing')assert.equal(s.status,'completed',`request ${i}`);accepted++;
  if(i%250===0)assert.ok(r.chatRequestRetention(Date.now(),a).settled<=500,`bounded at ${i}`);}
 assert.equal(r.CHAT_REQUEST_RETENTION_PER_ACCOUNT,500);
 assert.equal(accepted,2000,'every request is accepted: nothing is refused or counted');
 const kept=r.chatRequestRetention(Date.now(),a);assert.deepEqual({...kept},{inFlight:0,settled:500,cancelFences:0},'old code: 2000 retained');
 for(const i of [1999,1985,1980,1500])assert.equal((await r.readPersonalChatRequest(a,'a_'+i)).origin.id,'a_'+i,'newest replies stay fetchable for rejoin');
 assert.equal((await r.readPersonalChatRequest(a,'a_1999')).status,'completed');
 for(const i of [0,1,1499])await assert.rejects(r.readPersonalChatRequest(a,'a_'+i),/unavailable/,'oldest are evicted first');
 assert.deepEqual({...r.chatRequestRetention(Date.now(),b)},{...bBefore},'the other account is untouched');
 for(const i of [0,29])assert.equal((await r.readPersonalChatRequest(b,'b_'+i)).origin.id,'b_'+i);
 // An in-flight request is never evicted: it is not settled while it runs, and once it settles it is the newest.
 let started!:()=>void;const running=new Promise<void>(x=>{started=x;});
 const work=r.runPersonalChatRequest(a,origin('a_inflight','spare'),()=>true,async signal=>{started();return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(Error('stopped'),{cancelled:true})),{once:true}));});
 await running;assert.deepEqual({...r.chatRequestRetention(Date.now(),a)},{inFlight:1,settled:500,cancelFences:0});
 assert.equal((await r.readPersonalChatRequest(a,'a_inflight')).status,'running','in flight and readable');
 r.cancelPersonalChatRequest(a,'a_inflight');const settled=await work;assert.equal(settled.status,'cancelled');
 assert.equal((await r.readPersonalChatRequest(a,'a_inflight')).status,'cancelled','the just-settled request is kept; the oldest one went');
 assert.equal(r.chatRequestRetention(Date.now(),a).settled,500);rest();
});

// B1-N2, owner requirement: the Stop cap is per person. Control: on db2fa9f the 128 early-Stop fences are one pool for
// every phone account, so account B's first early Stop is refused once account A holds 128.
test('B1-N2: the 128 early-Stop cap is per account and its fences expire after 10 minutes',async t=>{
 const fa=await partitionFixture(t),a=await resolveContentPartition(fa.ticket,fa.binding),fb=await partitionFixture(t),b=await resolveContentPartition(fb.ticket,fb.binding);
 assert.deepEqual(r.CHAT_REQUEST_LIMITS,{local:4096,personal:128},'same numbers');
 for(let i=0;i<128;i++)r.cancelPersonalChatRequest(a,'early_a_'+i);
 assert.throws(()=>r.cancelPersonalChatRequest(a,'early_a_128'),/identity limit/,'account A at 128 is refused');
 for(let i=0;i<128;i++)assert.doesNotThrow(()=>r.cancelPersonalChatRequest(b,'early_b_'+i),'account B keeps its own 128 (old code: refused at once)');
 assert.throws(()=>r.cancelPersonalChatRequest(b,'early_b_128'),/identity limit/);
 assert.equal(r.chatRequestRetention(Date.now(),a).cancelFences,128);assert.equal(r.chatRequestRetention(Date.now(),b).cancelFences,128);
 // Refused early Stops never block replies, and the local 4096 pool is separate.
 assert.notEqual((await r.runPersonalChatRequest(a,origin('reply_while_capped'),()=>true,async()=>({ok:true,text:'x'}))).status,'admitting');
 assert.doesNotThrow(()=>r.cancelOwnedChatRequest('local_early_stop'));
 t.mock.timers.enable({apis:['Date'],now:Date.now()+r.CHAT_REQUEST_RETENTION_MS.cancelFence+1});
 assert.doesNotThrow(()=>r.cancelPersonalChatRequest(a,'early_a_after'),'after 10 minutes A\'s fences have expired and its slots are free');
 assert.equal(r.chatRequestRetention(Date.now(),a).cancelFences,1);assert.equal(r.chatRequestRetention(Date.now(),b).cancelFences,0);
 t.mock.timers.reset();rest();
});

test('B1-N2 copy: the early-Stop 429 no longer tells anyone to restart zeroOS (R20 guard)',async()=>{
 const {readFile}=await import('node:fs/promises');
 for(const file of ['server/privateListener.ts','client/personalClient.ts']){const text=await readFile(new URL('../'+file,import.meta.url),'utf8');
  assert.ok(text.includes('This account has reached its short-term request limit. Try again shortly.'),file);
  assert.ok(!text.includes('Ask the Mac administrator to restart zeroOS'),file);assert.ok(!/Studio/.test(text.match(/short-term request limit[^']*/)![0]),file);}
});

async function signedAccounts(t:test.TestContext){
 const f=await registeredAdmissionFixture(t,async(_signal,context)=>{const m=r.checkPersonalChatContext(context);return {ok:true,text:'Reply '+m.at(-1)!.content,completionReason:'length'};}),clients=f.accounts.map(a=>f.client(a.id));
 for(const c of clients){await c.enroll();await c.login();}return {f,clients};
}
