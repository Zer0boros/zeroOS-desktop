import test from 'node:test';
import assert from 'node:assert/strict';
import {mock} from 'node:test';
let live=true,begins=0,ends=0;
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>live,beginAIRequest:()=>{begins++;return live;},endAIRequest:()=>{ends++;}}});
const guard=await import('./privateRequestGuard.js');let bypassInventory=false;
mock.module('./privateRequestGuard.js',{namedExports:{...guard,privateRequestGuard:(req:Parameters<typeof guard.privateRequestGuard>[0],enabled=false)=>bypassInventory&&req.url==='/chat/x'?{...guard.privateRequestGuard({...req,url:'/chat'},enabled),target:'/chat/x'}:guard.privateRequestGuard(req,enabled)}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {PERSONAL_REPLY_LIMITS}=await import('../shared/contracts/personalReply.js');
const seed=async(f:Awaited<ReturnType<typeof privateListenerFixture>>)=>{
 await f.enroll();const r=await f.request('POST','/conversations/create',{version:1,operationId:'reply',access:'user',expectedRevision:0,experience:'zeroos',projectId:null},{},true);assert.equal(r.status,200,r.text);
 const id=r.value.data.conversationId,loaded=await f.request('GET','/conversations?access=user',{}, {},true),w=loaded.value.data.workspace;
 w.conversations[0].messages=[{id:'question',role:'user',content:'ONLY PERSONAL',createdAt:1}];
 assert.equal((await f.request('POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:id,expectedRevision:1},{},true)).status,200);return id;
};

test('signed Personal preparation exposes additive phase and a typed 503 ledger failure',async t=>{
 const {setPersonalPreparation}=await import('./chatRequests.js');
 const {PersonalRuntimeUnavailableError}=await import('../shared/contracts/personalReply.js');
 let entered!:()=>void,finish!:()=>void;
 const ready=new Promise<void>(r=>entered=r),release=new Promise<void>(r=>finish=r);
 let calls=0;const f=await privateListenerFixture(t,{},async(_signal,context)=>{
  if(++calls===2)return {ok:false,code:'PERSONAL_NOT_READY',error:'private provider string'};
  setPersonalPreparation(context,true);entered();await release;
  setPersonalPreparation(context,false);throw new PersonalRuntimeUnavailableError();
 });
 const id=await seed(f),body={requestId:'preparing',conversationId:id,userMessageId:'question'};
 const post=f.request('POST','/chat',body,{},true);await ready;
 const read=(requestId:string)=>f.request('GET','/chat/requests?requestId='+requestId,{}, {},true);
 const during=await read(body.requestId);assert.equal(during.status,200);assert.equal(during.value.data.status,'running');assert.equal(during.value.data.phase,'starting');
 finish();
 const unavailable=await post;assert.equal(unavailable.status,503);assert.equal(unavailable.value.error.code,'PERSONAL_NOT_READY');
 const terminal=await read(body.requestId);assert.equal(terminal.status,200);assert.equal(terminal.value.data.status,'failed');
 assert.equal(terminal.value.data.phase,undefined);assert.deepEqual(terminal.value.data.result,{ok:false,completionReason:'failed',code:'PERSONAL_NOT_READY'});
 assert.equal((await f.request('POST','/chat',body,{},true)).status,503);assert.equal(calls,1,'original identity attaches without replay');
 const failed=await f.request('POST','/chat',{...body,requestId:'plain_failure'},{},true);
 assert.equal(failed.status,200);assert.equal(failed.value.data.result.code,'PERSONAL_GENERATION_FAILED');assert.doesNotMatch(failed.text,/private provider string/);
});

test('signed actual private handler uses existing request owner and scripted text only',async t=>{
 let inputs:unknown;const f=await privateListenerFixture(t,{},async(_signal,context)=>{
  const {checkPromptFilter,publicPreview,...personal}=context;
  assert.equal(typeof checkPromptFilter,'function');
  // live-typing-1: the only addition is the request's own write-only preview sink (no input data).
  assert.equal(typeof publicPreview,'function');
  inputs=personal;
  return {ok:true,text:'SCRIPTED REPLY'};
 });const id=await seed(f),before=begins;
 const body={requestId:'route_reply',conversationId:id,userMessageId:'question'};
 const r=await f.request('POST','/chat',body,{},true);assert.equal(r.status,200,r.text);assert.equal(r.value.data.assistant.content,'SCRIPTED REPLY');assert.deepEqual(inputs,{personalMessages:[{role:'user',content:'ONLY PERSONAL'}]});
 assert.equal(begins,before+1);assert.equal(ends,begins);
 assert.equal((await f.request('GET','/chat/requests?requestId=route_reply',{}, {},true)).value.data.assistant.content,'SCRIPTED REPLY');
 assert.equal((await f.request('POST','/chat',{...body,memory:true},{},true)).status,403,'unsupported context fields refuse');
 assert.equal((await f.request('POST','/chat',{...body,requestId:'denied'},{origin:'https://other.invalid'},true)).status,403);
 const w=(await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace;assert.deepEqual(Object.keys(w.conversations[0].messages[1]).sort(),['content','createdAt','id','role']);
 await f.request('POST','/logout',{}, {},true);assert.equal((await f.request('GET','/chat/requests?requestId=route_reply',{}, {},true)).status,401);
});
test('default composition refuses generation and real lifecycle refusal dispatches no provider',async t=>{
 const closed=await privateListenerFixture(t);await seed(closed);assert.equal((await closed.request('POST','/chat',{requestId:'closed',conversationId:'same',userMessageId:'question'},{},true)).status,403);
 let calls=0;const f=await privateListenerFixture(t,{},async()=>{calls++;return {ok:true,text:'no'};});const id=await seed(f);live=false;
 try{assert.equal((await f.request('POST','/chat',{requestId:'off',conversationId:id,userMessageId:'question'},{},true)).status,503);assert.equal(calls,0);}finally{live=true;}
});
test('credential revocation during provider await refuses publication and delivery',async t=>{
 let finish!:(v:{ok:boolean;text:string})=>void,entered!:()=>void;const ready=new Promise<void>(x=>entered=x);
 const f=await privateListenerFixture(t,{},async()=>{entered();return new Promise(x=>finish=x);}),id=await seed(f);
 const pending=f.request('POST','/chat',{requestId:'revoked_reply',conversationId:id,userMessageId:'question'},{},true);await ready;
 const credential=f.remote().credentials.find(c=>c.state==='active')!; // rb3-r5: the person's envelope (remoteMetadata is the Owner's)
 await f.identity.revokeRemoteCredential(f.admin,credential.id,undefined,f.principal);finish({ok:true,text:'REVOKED SECRET'});const result=await pending;
 assert.equal(result.status,401);assert.equal(result.text.includes('REVOKED SECRET'),false);
 const fs=await import('node:fs/promises'),path=await import('node:path');const w=JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8'));assert.equal(w.conversations[0].messages.length,1);
});

test('blocking remote access during inference fences the pending reply',async t=>{
 let finish!:(v:{ok:boolean;text:string})=>void,entered!:()=>void;const ready=new Promise<void>(x=>entered=x);
 const f=await privateListenerFixture(t,{},async()=>{entered();return new Promise(x=>finish=x);}),id=await seed(f);
 const work=f.request('POST','/chat',{requestId:'blocked_reply',conversationId:id,userMessageId:'question'},{},true);await ready;
 await f.identity.setRemoteBlocked(f.admin,true,undefined,f.principal);finish({ok:true,text:'BLOCKED SECRET'});const result=await work;
 assert.equal(result.status,401);assert.equal(result.text.includes('BLOCKED SECRET'),false);
 const fs=await import('node:fs/promises'),path=await import('node:path');const w=JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8'));assert.equal(w.conversations[0].messages.length,1);
});

// parallel-gen-1 S-3 (audit a724eb6): the deadline closes HTTP and DETACHES the run (it used to abort it); the
// reply settles afterwards and is saved, readable by GET /chat/requests. Admission is still held until it settles.
test('reply deadline closes HTTP and detaches; the provider settles later and the reply is saved',async t=>{
 let finish!:(v:{ok:boolean;text:string})=>void,entered!:()=>void,providerSignal:AbortSignal|undefined;const ready=new Promise<void>(x=>entered=x);
 const f=await privateListenerFixture(t,{},async(signal)=>{providerSignal=signal;entered();return new Promise(x=>finish=x);}),id=await seed(f);
 t.mock.timers.enable({apis:['setTimeout']});
 const before=ends,work=f.request('POST','/chat',{requestId:'deadline_reply',conversationId:id,userMessageId:'question'},{},true);await ready;
 t.mock.timers.tick(12000);assert.equal(f.getResponse()!.destroyed,false,'reply survives former12-second deadline');t.mock.timers.tick(PERSONAL_REPLY_LIMITS.httpMs-12000);assert.equal(f.getResponse()!.destroyed,true,'deadline must close HTTP before provider settles');assert.equal(providerSignal!.aborted,false,'the deadline detaches, it does not abort');assert.equal(ends,before,'admission retained until provider settles');
 finish({ok:true,text:'DEADLINE ANSWER'});const result=await work;assert.equal(result.text,'','nothing is written to the closed response');assert.equal(ends,before+1);t.mock.timers.reset();
 const fs=await import('node:fs/promises'),path=await import('node:path');const w=JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8'));assert.equal(w.conversations[0].messages.length,2,'the detached reply is saved');
});

test('publish failure at final rename leaks neither answer nor internal error in response or poll',async t=>{
 const fs=await import('node:fs/promises');const f=await privateListenerFixture(t,{},async()=>({ok:true,text:'UNSAVED ANSWER'})),id=await seed(f),rename=fs.default.rename.bind(fs.default);
 const fault=t.mock.method(fs.default,'rename',async(...args:Parameters<typeof fs.default.rename>)=>{if(String(args[1]).endsWith('/conversations/user.json'))throw Error('PRIVATE SAVE PATH');return rename(...args);});
 const result=await f.request('POST','/chat',{requestId:'save_failure',conversationId:id,userMessageId:'question'},{},true);fault.mock.restore();
 const poll=await f.request('GET','/chat/requests?requestId=save_failure',{}, {},true);
 for(const response of [result,poll]){assert.equal(response.status,200);assert.equal(response.value.data.status,'interrupted','failed publication must replace result');assert.equal(response.value.data.assistant,undefined,'unsaved answer absent');assert.doesNotMatch(response.text,/UNSAVED ANSWER|PRIVATE SAVE PATH|save_failed/,'publication failure must not leak');}
 const w=(await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace;assert.equal(w.conversations[0].messages.length,1);
});
test('poll cannot resurrect a reply removed from canonical storage',async t=>{
 const f=await privateListenerFixture(t,{},async()=>({ok:true,text:'REMOVED ANSWER'})),id=await seed(f);
 assert.equal((await f.request('POST','/chat',{requestId:'removed',conversationId:id,userMessageId:'question'},{},true)).status,200);
 const w=(await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace;w.conversations[0].messages.pop();
 assert.equal((await f.request('POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:id,expectedRevision:w.revision},{},true)).status,200);
 const poll=await f.request('GET','/chat/requests?requestId=removed',{}, {},true);assert.equal(poll.status,403,'poll must re-read saved copy');assert.doesNotMatch(poll.text,/REMOVED ANSWER/);
});
test('reply create cancel and poll reject missing or bad proof with valid cookie',async t=>{
 let calls=0;const f=await privateListenerFixture(t,{},async()=>{calls++;return {ok:true,text:'PROOF ANSWER'};}),id=await seed(f);
 assert.equal((await f.request('POST','/chat',{requestId:'proof',conversationId:id,userMessageId:'question'},{},true)).status,200);
 for(const [method,target,body] of [['POST','/chat',{requestId:'proof',conversationId:id,userMessageId:'question'}],['POST','/chat/cancel',{requestId:'proof'}],['GET','/chat/requests?requestId=proof',{}]] as const){
  assert.equal((await f.request(method,target,body,{},false)).status,401,`${target} missing proof refuses (live cookie: 401, ruling R-1)`);
  const raw=method==='GET'?'':JSON.stringify(body),p=JSON.parse(Buffer.from(f.proof(method,target,raw),'base64url').toString());p.signature=Buffer.alloc(64).toString('base64url');
  assert.equal((await f.request(method,target,body,{'x-zeroos-proof':Buffer.from(JSON.stringify(p)).toString('base64url')},false)).status,401,`${target} bad signature refuses`);
 }
 assert.equal(calls,1,'bad proof never dispatches again');
});

test('reply dispatcher independently refuses unexpected chat suffix',async t=>{
 let calls=0;const f=await privateListenerFixture(t,{},async()=>{calls++;return {ok:true,text:'never'};}),id=await seed(f);bypassInventory=true;
 try{assert.equal((await f.request('POST','/chat/x',{requestId:'suffix',conversationId:id,userMessageId:'question'},{},true)).status,403,'dispatcher requires exact chat target');assert.equal(calls,0);}finally{bypassInventory=false;}
});

test('auth keeps short deadline when replies are enabled',async t=>{
 let entered!:()=>void,finish!:(v:never)=>void;const ready=new Promise<void>(r=>entered=r),f=await privateListenerFixture(t,{},async()=>({ok:true,text:'unused'}));
 t.mock.method(f.identity,'beginRemoteEnrollment',async()=>{entered();return new Promise<never>(r=>finish=r);});
 t.mock.timers.enable({apis:['setTimeout']});const work=f.request('POST','/enroll/begin',{invitation:'test',browserKey:f.browserKey});await ready;t.mock.timers.tick(12000);
 assert.equal(f.getResponse()!.destroyed,true,'auth retains short request deadline');finish(undefined as never);await work;t.mock.timers.reset();
});

test('valid-session busy reply refuses neutrally without authentication loss',async t=>{
 let finish!:(v:{ok:boolean;text:string})=>void,entered!:()=>void;const ready=new Promise<void>(r=>entered=r);
 const f=await privateListenerFixture(t,{},async()=>{entered();return new Promise(r=>finish=r);}),id=await seed(f);
 const first=f.request('POST','/chat',{requestId:'held_busy',conversationId:id,userMessageId:'question'},{},true);await ready;
 try{const busy=await f.request('POST','/chat',{requestId:'second_busy',conversationId:id,userMessageId:'question'},{},true);assert.equal(busy.status,409,'busy is not an authentication refusal');assert.equal(busy.value.error.code,'PERSONAL_BUSY');assert.doesNotMatch(busy.text,/Rejoin/);assert.equal(busy.value.error.activeRequestId,'held_busy','better-chats-1 (2): the same account learns its own running request id');assert.equal((await f.request('GET','/context',{}, {},true)).status,200);}finally{finish({ok:true,text:'settled'});await first;}
});

test('signed Stop overtaking reply admission fences the later POST without signing out',async t=>{
 let calls=0;const f=await privateListenerFixture(t,{},async()=>{calls++;return {ok:true,text:'must not execute'};}),id=await seed(f);
 const cancel=await f.request('POST','/chat/cancel',{requestId:'overtaken'},{},true);assert.equal(cancel.status,200,'Stop may arrive before reply admission');
 const later=await f.request('POST','/chat',{requestId:'overtaken',conversationId:id,userMessageId:'question'},{},true);assert.equal(later.status,200);assert.equal(later.value.data.status,'cancelled','late POST must respect scoped pre-cancel fence');assert.equal(calls,0,'overtaken reply cannot reach provider');assert.equal((await f.request('GET','/context',{}, {},true)).status,200);
});

test('Personal store compatibility and integrity failures keep the existing generic reply', async t => {
  const {ModelLibraryError} = await import('./modelLibrary.js');
  const errors = ['STORE_NEWER', 'STORE_CORRUPT'] as const;
  let call = 0;
  const f = await privateListenerFixture(t, {}, async () => {
    throw new ModelLibraryError('Synthetic internal model-store detail.', errors[call++]);
  });
  const conversationId = await seed(f);
  for (const code of errors) {
    const body = {requestId: 'store_' + code, conversationId, userMessageId: 'question'};
    const reply = await f.request('POST', '/chat', body, {}, true);
    assert.equal(reply.status, 200);
    const snapshot = reply.value.data;
    assert.equal(snapshot.status, 'failed');
    assert.equal(snapshot.result.code, 'PERSONAL_GENERATION_FAILED');
    assert.equal(snapshot.message, 'Personal reply failed.');
    assert.equal(snapshot.assistant, undefined);
    assert.doesNotMatch(reply.text, /Synthetic internal/);
  }
  assert.equal(call, 2);
});
