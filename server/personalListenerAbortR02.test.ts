// W49 r02: listener abandon with the production-shaped provider that REJECTS {cancelled:true} on abort
// (mlxWorkerChannel.ts:121 -> modelProvider guarded() -> chatRequests catch), plus the creator-only (L-1)
// and invalid-scope (L-3) drop cases.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {PERSONAL_REPLY_LIMITS}=await import('../shared/contracts/personalReply.js');
type Reply={ok:boolean;text:string;cancelled?:boolean;completionReason?:'eos'};
const rejected=()=>Object.assign(new Error('Personal generation cancelled'),{cancelled:true});
async function listener(t:test.TestContext,mode:'reject'|'hold'){
 let finish!:(v:Reply)=>void,entered!:()=>void,calls=0;let ready=new Promise<void>(x=>entered=x);const signals:AbortSignal[]=[];
 // 'reject': like the real MLX provider, an abort rejects with {cancelled:true}. 'hold': the provider ignores aborts.
 const f=await privateListenerFixture(t,{},async signal=>{calls++;signals.push(signal);entered();return new Promise<Reply>((ok,no)=>{finish=ok;if(mode==='reject')signal.addEventListener('abort',()=>no(rejected()),{once:true});});});
 await f.enroll();const created=await f.request('POST','/conversations/create',{version:1,operationId:'w49r02',access:'user',expectedRevision:0,experience:'zeroos',projectId:null},{},true);assert.equal(created.status,200,created.text);
 const id=created.value.data.conversationId,w=(await f.request('GET','/conversations?access=user',{},{},true)).value.data.workspace;w.conversations[0].messages=[{id:'question',role:'user',content:'ONLY PERSONAL',createdAt:1}];
 assert.equal((await f.request('POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:id,expectedRevision:1},{},true)).status,200);
 t.after(()=>finish?.({ok:false,text:''}));
 const chat=(requestId:string,signal?:AbortSignal)=>{ready=new Promise<void>(x=>entered=x);const work=f.request('POST','/chat',{requestId,conversationId:id,userMessageId:'question'},{},true,signal);return {work,entered:()=>ready};};
 // better-chats-1 (4): the poll also carries the chat's word counts (pinned in chatWordLimit.test.ts); these pins compare the snapshot.
 const poll=async(requestId:string)=>{const d=(await f.request('GET','/chat/requests?requestId='+requestId,{},{},true)).value.data;if(d)for(const k of ['wordCount','wordLimit','wordWarnAt','limitState'])delete d[k];return d;};
 const settled=async(requestId:string)=>{for(let i=0;i<200;i++){const s=await poll(requestId);if(s&&!['admitting','running'].includes(s.status))return s;await new Promise(r=>setTimeout(r,5));}throw Error('request did not settle');};
 const messages=async()=>JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8')).conversations[0].messages as Array<{role:string;content:string}>;
 const top=path.dirname(path.dirname(path.dirname(f.personal)));
 return {f,chat,poll,settled,messages,top,calls:()=>calls,finish:(v:Reply)=>finish(v),signal:()=>signals[0]};
}
const interrupted=(id:string,conversationId:string)=>({origin:{id,conversationId,userMessageId:'question',access:'user',capability:'chat',mode:'chat'},status:'interrupted',message:'Personal request unavailable.'});

// parallel-gen-1 S-3 (audit a724eb6): the HTTP deadline detaches (W49 M-1 pinned 'interrupted'; replaced).
test('R1 S-3 HTTP deadline with a rejecting provider detaches; the reply completes and is saved',async t=>{
 const l=await listener(t,'reject');t.mock.timers.enable({apis:['setTimeout']});
 const c=l.chat('r02_deadline');await c.entered();
 t.mock.timers.tick(PERSONAL_REPLY_LIMITS.httpMs);t.mock.timers.reset();assert.equal(l.signal().aborted,false,'the deadline does not abort the provider');
 l.finish({ok:true,text:'DETACHED BY THE DEADLINE',completionReason:'eos'});
 assert.equal((await c.work).status,0);
 const snapshot=await l.settled('r02_deadline');assert.equal(snapshot.status,'completed');
 assert.equal((await l.messages()).at(-1)!.content,'DETACHED BY THE DEADLINE');assert.equal(l.calls(),1,'one generation');
});
test('R1b S-3 HTTP deadline detaches by itself when the socket close event arrives later (as on a real ServerResponse)',async t=>{
 const l=await listener(t,'reject');t.mock.timers.enable({apis:['setTimeout']});
 const c=l.chat('r02_deadline_late_close');await c.entered();
 // The fixture emits 'close' synchronously from destroy(); node:http emits it asynchronously after the socket closes.
 const res=l.f.getResponse()!;Object.assign(res,{destroy:()=>{Object.assign(res,{destroyed:true});setImmediate(()=>res.emit('close'));return res;}});
 t.mock.timers.tick(PERSONAL_REPLY_LIMITS.httpMs);t.mock.timers.reset();assert.equal(l.signal().aborted,false,'the deadline itself detaches; it does not rely on the close event');
 await new Promise(r=>setImmediate(r));assert.equal(l.signal().aborted,false,'the later close event keeps it detached');
 assert.equal((await l.poll('r02_deadline_late_close')).status,'running');
 l.finish({ok:true,text:'LATE CLOSE ANSWER',completionReason:'eos'});await c.work;
 assert.equal((await l.settled('r02_deadline_late_close')).status,'completed');
});
// better-chats-1 (2): with a production-shaped (rejecting) provider a lost connection now detaches; the run completes.
test('R2 client disconnect with a rejecting provider detaches and the reply completes and is saved',async t=>{
 const l=await listener(t,'reject'),client=new AbortController();
 const c=l.chat('r02_disconnect',client.signal);await c.entered();
 client.abort();await new Promise(r=>setTimeout(r,20));assert.equal(l.signal().aborted,false);
 l.finish({ok:true,text:'ANSWER',completionReason:'eos'});
 const snapshot=await l.settled('r02_disconnect');assert.equal(snapshot.status,'completed');
 assert.deepEqual((await l.messages()).map(m=>m.role),['user','assistant'],'reply published');
});
test('R3 response close with a rejecting provider detaches and the reply completes',async t=>{
 const l=await listener(t,'reject');const c=l.chat('r02_close');await c.entered();
 l.f.getResponse()!.destroy();await new Promise(r=>setTimeout(r,20));assert.equal(l.signal().aborted,false);
 l.finish({ok:true,text:'ANSWER',completionReason:'eos'});
 assert.equal((await l.settled('r02_close')).status,'completed');assert.equal((await l.messages()).length,2);
});
// parallel-gen-1 S-3: the HTTP deadline no longer cancels a run that a dropped connection already detached (was R3c's
// 'interrupted' control); the run completes and is saved.
test('R3c S-3 the HTTP deadline leaves an already detached run running; it completes and is saved',async t=>{
 const l=await listener(t,'reject'),client=new AbortController();t.mock.timers.enable({apis:['setTimeout']});
 const c=l.chat('r02_detached_deadline',client.signal);await c.entered();
 client.abort();for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));assert.equal(l.signal().aborted,false);
 t.mock.timers.tick(PERSONAL_REPLY_LIMITS.httpMs);t.mock.timers.reset();assert.equal(l.signal().aborted,false,'the deadline does not cancel');
 l.finish({ok:true,text:'DETACHED PAST THE DEADLINE',completionReason:'eos'});
 assert.equal((await l.settled('r02_detached_deadline')).status,'completed');assert.equal((await l.messages()).length,2);await c.work;
});
test('R3b M-1 control: user Stop with a rejecting provider stays cancelled',async t=>{
 const l=await listener(t,'reject');const c=l.chat('r02_stop');await c.entered();
 assert.equal((await l.f.request('POST','/chat/cancel',{requestId:'r02_stop'},{},true)).status,200);
 const result=await c.work;assert.equal(result.status,200,result.text);assert.equal(result.value.data.status,'cancelled');
 assert.deepEqual((await l.poll('r02_stop')).result,{ok:false,cancelled:true,completionReason:'cancelled'});
});

// L-1 (X probe XP4): only the connection that created the entry may abandon it.
test('R4 L-1 dropping a duplicate POST leaves the original running; it then completes normally',async t=>{
 const l=await listener(t,'hold'),second=new AbortController();
 const a=l.chat('r02_dup');await a.entered();
 const conversationId=(await l.poll('r02_dup')).origin.conversationId;
 const b=l.f.request('POST','/chat',{requestId:'r02_dup',conversationId,userMessageId:'question'},{},true,second.signal);
 await new Promise(r=>setImmediate(r));second.abort();await new Promise(r=>setTimeout(r,20));
 assert.equal(l.signal().aborted,false,'the duplicate connection must not abort the original generation');
 assert.equal((await l.poll('r02_dup')).status,'running','original still running after the duplicate dropped');
 l.finish({ok:true,text:'ANSWER',completionReason:'eos'});
 const result=await a.work;assert.equal(result.status,200,result.text);assert.equal(result.value.data.status,'completed');
 assert.equal((await l.poll('r02_dup')).status,'completed');
 assert.deepEqual((await l.messages()).map(m=>[m.role,m.content]),[['user','ONLY PERSONAL'],['assistant','ANSWER']],'reply published once');
 assert.equal(l.calls(),1,'one generation');
 const duplicate=await b.catch(()=>({status:0}));assert.equal(duplicate.status,0,'the dropped duplicate got no response');
});
test('R4b the creator connection dropping detaches; the waiting duplicate (same requestId) receives the stored result',async t=>{
 const l=await listener(t,'reject'),first=new AbortController();
 const a=l.chat('r02_dup_creator',first.signal);await a.entered();
 const conversationId=(await l.poll('r02_dup_creator')).origin.conversationId;
 const b=l.f.request('POST','/chat',{requestId:'r02_dup_creator',conversationId,userMessageId:'question'},{},true);
 await new Promise(r=>setImmediate(r));first.abort();await new Promise(r=>setTimeout(r,20));assert.equal(l.signal().aborted,false);
 l.finish({ok:true,text:'ANSWER',completionReason:'eos'});
 const dup=await b;assert.equal(dup.status,200,dup.text);assert.equal(dup.value.data.status,'completed');
 const again=await l.f.request('POST','/chat',{requestId:'r02_dup_creator',conversationId,userMessageId:'question'},{},true);
 assert.equal(again.value.data.status,'completed','a later resend returns the stored result');assert.equal(l.calls(),1,'one generation');
});

// L-3: a scope that is already invalid when the connection drops still settles interrupted.
test('R5 L-3 drop after the scope became invalid settles interrupted, not cancelled',async t=>{
 const l=await listener(t,'reject'),client=new AbortController();
 const c=l.chat('r02_invalid_scope',client.signal);await c.entered();
 const config=path.join(l.top,'config/config.json'),away=config+'.r02-away';
 await fs.rename(config,away);let restored=false;t.after(async()=>{if(!restored)await fs.rename(away,config);});
 try{client.abort();await c.work.catch(()=>{});await new Promise(r=>setTimeout(r,20));}
 finally{await fs.rename(away,config);restored=true;}
 const snapshot=await l.settled('r02_invalid_scope');
 assert.equal(snapshot.status,'interrupted','a lost connection is never a user Stop, even with an invalid scope');
 assert.equal(snapshot.result,undefined);assert.equal(snapshot.cancellationRequested,undefined);
 assert.equal((await l.messages()).length,1,'nothing published');
});
