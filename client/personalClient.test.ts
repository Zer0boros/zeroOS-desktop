import {LEGACY_PRIVATE_ORIGIN} from '../shared/contracts/privateConnection.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {PersonalClient,PersonalRequestError} from './personalClient.js';
test('Personal client refuses late response after sign-out and never stores a bearer',async()=>{
 let finish!:(r:Response)=>void,entered!:()=>void;const ready=new Promise<void>(r=>{entered=r;});const client=new PersonalClient(async()=>new Promise(r=>{finish=r;entered();}),LEGACY_PRIVATE_ORIGIN);
 await client.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']));client.acceptSession('s_abcdefghijkl');
 const pending=client.read('/projects');await ready;client.clear();finish(new Response(JSON.stringify({ok:true,data:{projects:['old private text']}}),{status:200}));
 await assert.rejects(pending,/Session changed/);assert.equal(client.signedIn,false);
});
test('client signs exact origin/body, refuses redirects/errors and permits only Personal paths',async()=>{
 let seen:RequestInit|undefined,url='';const client=new PersonalClient(async(u,i)=>{url=String(u);seen=i;return new Response(JSON.stringify({ok:true,data:{projects:[]}}));},LEGACY_PRIVATE_ORIGIN);
 await client.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']));client.acceptSession('s_abcdefghijkl');
 await client.read('/projects');assert.equal(url,'https://zeroos.home.arpa:8443/projects');assert.equal(seen?.credentials,'same-origin');assert.equal(seen?.cache,'no-store');assert.equal(seen?.redirect,'error');assert.ok(new Headers(seen?.headers).get('x-zeroos-proof'));
 await assert.rejects(client.read('/models'));client.clear();await assert.rejects(client.read('/projects'));
});

test('default Personal transport calls browser fetch with its global receiver',async t=>{
 // WebKit rejects a fetch invoked as a method of PersonalClient before any network request.
 // Reverting the default adapter to the bare fetch reference must fail this assertion.
 let calls=0;
 t.mock.method(globalThis,'fetch',async function(this:unknown,input:RequestInfo|URL,init?:RequestInit){
  assert.equal(this,globalThis,'browser fetch must retain its Window/global receiver');
  assert.equal(String(input),'https://zeroos.home.arpa:8443/enroll/begin');
  assert.equal(init?.method,'POST');
  calls++;
  return new Response(JSON.stringify({ok:true,data:{challenge:'synthetic-challenge'}}));
 });
 const client=new PersonalClient(undefined,LEGACY_PRIVATE_ORIGIN);
 assert.deepEqual(await client.call('/enroll/begin',{invitation:'synthetic'}),{challenge:'synthetic-challenge'});
 assert.equal(calls,1);
});
test('refusals stay generic without reflecting secrets or inventing account cause',async()=>{
 const client=new PersonalClient(async()=>new Response(JSON.stringify({ok:false,error:{message:'secret-internal-detail'}}),{status:403}),LEGACY_PRIVATE_ORIGIN);
 await assert.rejects(client.call('/login/begin',{}),e=>e instanceof Error&&e.message.includes('could not start passkey sign-in')&&!e.message.includes('secret-internal-detail'));
 await assert.rejects(client.call('/enroll/finish',{}),/Enrollment was not accepted/);
 await assert.rejects(client.call('/login/finish',{}),/sent a passkey response/);
});
const BEGIN_REFUSED="zeroOS could not start passkey sign-in. Ask your admin to check access for this device.";
const FINISH_REFUSED="Your browser sent a passkey response, but zeroOS did not accept sign-in. Ask your admin to check access for this device.";
const ENROLL_REFUSED='Enrollment was not accepted. Ask the admin for a fresh device link before trying again.';
test('F2: unsigned sign-in/enrollment 401/403 show stage copy; a signed 401 ZEROOS-IDENTITY-001 (A9) clears and asks to sign in again, a signed 403 (RB3 I-3) keeps the session',async()=>{
 const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair;
 for(const status of [401,403]){
  let calls=0;const client=new PersonalClient(async()=>{calls++;return new Response(JSON.stringify({ok:false,code:'ZEROOS-IDENTITY-001',error:{message:'secret-internal-detail'}}),{status});},LEGACY_PRIVATE_ORIGIN);
  await client.useBrowserKey(key);
  for(const [target,expected] of [['/login/begin',BEGIN_REFUSED],['/login/finish',FINISH_REFUSED],['/enroll/begin',ENROLL_REFUSED],['/enroll/finish',ENROLL_REFUSED]] as const){
   const before=calls;
   await assert.rejects(client.call(target,{}),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='access'&&e.message===expected,`${status} ${target}`);
   assert.equal(calls-before,1,'one request per call: no automatic retry');
  }
  client.acceptSession('s_abcdefghijkl');assert.equal(client.signedIn,true);
  if(status===403){await assert.rejects(client.read('/projects'),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='forbidden'&&e.message==="You don't have access to this.",'403 signed');assert.equal(client.signedIn,true,'RB3 I-3: a signed 403 keeps the session');continue;}
  await assert.rejects(client.read('/projects'),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='access'&&e.message==='Access was not accepted. Sign in again.',`${status} signed`);
  assert.equal(client.signedIn,false,'signed refusal still clears the session');
 }
 assert.equal(new Set([BEGIN_REFUSED,FINISH_REFUSED,ENROLL_REFUSED]).size,3);
 for(const m of [BEGIN_REFUSED,FINISH_REFUSED,ENROLL_REFUSED])assert.doesNotMatch(m,/owner|stud[i]o|success|signed in|enrolled|complete/i);
});

const stages=['/enroll/begin','/enroll/finish','/login/begin','/login/finish'] as const;
for(const target of stages)for(const kind of ['network','html','null'] as const)test(`${target} ${kind} failure uses typed safe copy`,async()=>{
 let calls=0;const client=new PersonalClient(async()=>{calls++;if(kind==='network')throw Error('Load failed: synthetic-private-detail');return new Response(kind==='html'?'<html>Bad synthetic-private-detail</html>':'null',{status:kind==='null'?200:502});},LEGACY_PRIVATE_ORIGIN);
 await assert.rejects(client.call(target,{}),e=>{assert.ok(e instanceof Error);assert.equal((e as {kind?:string}).kind,kind==='network'?'transport':'malformed');assert.doesNotMatch(e.message,/synthetic-private-detail|not accepted|Approved/);assert.equal(e.cause,undefined,'raw failure is not retained as a surfaced cause');return true;});
 assert.equal(calls,1,'a failed stage must never retry automatically');
});
for(const kind of ['network','json'] as const)test(`late ${kind} failure preserves Session changed and newer session`,async()=>{
 let reject!:(e:Error)=>void,entered!:()=>void;const ready=new Promise<void>(r=>entered=r),failure=new Promise<never>((_r,j)=>reject=j);
 let calls=0;const client=new PersonalClient(async()=>{calls++;if(kind==='network'){entered();return failure;}return Object.assign(new Response('{}'),{json:()=>{entered();return failure;}});},LEGACY_PRIVATE_ORIGIN);
 await client.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']));client.acceptSession('s_abcdefghijkl');
 const pending=client.read('/projects');await ready;client.acceptSession('s_mnopqrstuvwx');reject(Error('private response detail'));
 await assert.rejects(pending,{message:'Session changed'});assert.equal(client.signedIn,true,'old failure cannot clear newer session');assert.equal(calls,1,'a stale failed request must never retry automatically');
});
test('signed transport failure retains unverified bearer projection and uses the generic failure copy',async()=>{
 const client=new PersonalClient(async()=>{throw Error('Load failed');},LEGACY_PRIVATE_ORIGIN);await client.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']));client.acceptSession('s_abcdefghijkl');
 await assert.rejects(client.read('/projects'),e=>{assert.equal((e as {kind?:string}).kind,'transport');assert.equal((e as Error).message,'Something went wrong. Try again.','RB3 delta5 L-2: a signed network failure shows the generic copy');return true;});assert.equal(client.signedIn,true);
});

async function replyClient(fetcher:typeof fetch){const c=new PersonalClient(fetcher,LEGACY_PRIVATE_ORIGIN);await c.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']));c.acceptSession('s_abcdefghijkl');return c;}
test('exact reply routes are signed and known transient errors preserve sign-in',async()=>{
 const seen:string[]=[];let code='PERSONAL_BUSY',status=409;
 const c=await replyClient(async(url,init)=>{seen.push(String(url));assert.ok(new Headers(init?.headers).get('x-zeroos-proof'));return Response.json({ok:false,error:{code,message:'RAW INTERNAL ERROR'}},{status});});
 for(const [nextCode,nextStatus,message] of [['PERSONAL_BUSY',409,/Another response/],['PERSONAL_CAPACITY',429,/request limit/],['PERSONAL_NOT_READY',503,/model is not ready/]] as const){code=nextCode;status=nextStatus;let failure:unknown;try{await c.write('/chat',{requestId:'test'});}catch(e){failure=e;}assert.equal(c.signedIn,true,'ordinary reply refusal retains valid session');assert.ok(failure instanceof Error);assert.match(failure.message,message,'transient reply failure has safe actionable copy');}
 await assert.rejects(c.write('/chat/cancel',{requestId:'test'}),/model is not ready/);await assert.rejects(c.read('/chat/requests?requestId=test'),/model is not ready/);
 const before=seen.length;await assert.rejects(c.read('/chat/requests?requestId=test&other=1'));await assert.rejects(c.write('/chat/other',{}));assert.equal(seen.length,before,'only exact reply routes allowed');
});
test('uncertain reply transport is safe session-preserving and never replayed',async()=>{
 let calls=0;const c=await replyClient(async()=>{calls++;throw Error('RAW PRIVATE NETWORK DETAIL');});
 await assert.rejects(c.write('/chat',{requestId:'test'}),e=>{assert.ok(e instanceof Error);assert.match(e.message,/Refresh saved history/);assert.doesNotMatch(e.message,/RAW PRIVATE/);return true;});assert.equal(c.signedIn,true);assert.equal(calls,1,'uncertain reply never retries');
});
// A9: only a 401 ZEROOS-IDENTITY-001 signs out.
test('actual reply authority refusal clears projection and clear aborts an active fetch',async()=>{
 const denied=await replyClient(async()=>Response.json({ok:false,code:'ZEROOS-IDENTITY-001'},{status:401}));await assert.rejects(denied.write('/chat',{}));assert.equal(denied.signedIn,false);
 // RB3 I-3: a 403 on /chat (for example Chat switched off) is not allowed, not signed out.
 const notAllowed=await replyClient(async()=>Response.json({ok:false},{status:403}));await assert.rejects(notAllowed.write('/chat',{}),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='forbidden');assert.equal(notAllowed.signedIn,true);
 let entered!:()=>void,finish!:(v:Response)=>void,signal:AbortSignal|undefined;const ready=new Promise<void>(r=>entered=r);
 const c=await replyClient(async(_u,i)=>{signal=i?.signal??undefined;entered();return new Promise(r=>finish=r);});const work=c.write('/chat',{});await ready;try{c.clear();assert.equal(signal!.aborted,true,'page clear aborts the owned fetch');}finally{finish(Response.json({ok:true,data:{}}));await assert.rejects(work,/Session changed/);}
});
// better-chats-1 (1), t696u: the web Personal reply budget is PERSONAL_REPLY_LIMITS.clientMs = 300 s (was 150 s).
// parallel-gen-1: raised to 650 s (above the 600 s reply ceiling, the 640 s listener deadline).
test('reply POST waits650s while authentication retains15s',async t=>{
 let entered!:()=>void,signal:AbortSignal|undefined;const ready=new Promise<void>(r=>entered=r);
 const c=await replyClient(async(_u,i)=>{signal=i?.signal??undefined;entered();return new Promise((_r,reject)=>signal!.addEventListener('abort',()=>reject(Error('RAW TIMEOUT')),{once:true}));});
 t.mock.timers.enable({apis:['setTimeout']});const work=c.write('/chat',{requestId:'slow'});await ready;t.mock.timers.tick(15000);assert.equal(signal!.aborted,false,'reply must survive old15s browser deadline');const rejected=assert.rejects(work,/Refresh saved history/);t.mock.timers.tick(634999);assert.equal(signal!.aborted,false,'reply survives to 650 s');t.mock.timers.tick(1);await rejected;assert.equal(c.signedIn,true);t.mock.timers.reset();
 let authSignal:AbortSignal|undefined;const auth=new PersonalClient(async(_u,i)=>{authSignal=i?.signal??undefined;return new Promise((_r,reject)=>authSignal!.addEventListener('abort',()=>reject(Error('timeout')),{once:true}));},LEGACY_PRIVATE_ORIGIN);
 t.mock.timers.enable({apis:['setTimeout']});const pending=auth.call('/login/begin',{}),checked=assert.rejects(pending,/Connection is not confirmed/);t.mock.timers.tick(15000);await checked;assert.equal(authSignal!.aborted,true);t.mock.timers.reset();
});
test('uncertain canonical turn save retains draft recovery without automatic retry',async()=>{
 let calls=0;const c=await replyClient(async()=>{calls++;throw Error('lost save response');});await assert.rejects(c.write('/conversations/save',{}),/Refresh saved history/);assert.equal(c.signedIn,true,'uncertain turn save needs canonical recovery before replay');assert.equal(calls,1);
});

// RB3 delta4 (2) / A9: a 401 ZEROOS-IDENTITY-001 on GET /context signs out; an unreadable 401 is not a sign-out (A9); a 403
// there is "not allowed" and keeps the session.
for(const status of [401,403]) for(const malformed of [false,true]) test(`Next6 access HTTP${status} remains received refusal (malformed body ${malformed})`,async()=>{
 const c=await replyClient(async()=>new Response(malformed?'{':JSON.stringify({ok:false,code:'ZEROOS-IDENTITY-001',error:{message:'INTERNAL_ACCOUNT_REASON'}}),{status}));
 const signsOut=status===401&&!malformed;
 await assert.rejects(c.read('/context'),e=>{assert.equal((e as {kind?:string}).kind,status===403?'forbidden':signsOut?'access':'uncertain');if(status===403)assert.match((e as Error).message,/^You don't have access to this\.$/);else if(signsOut)assert.match((e as Error).message,/not accepted|Sign in/);else assert.doesNotMatch((e as Error).message,/not accepted|Sign in/);assert.doesNotMatch((e as Error).message,/INTERNAL|blocked|expired|reach|offline/);return true;});assert.equal(c.signedIn,!signsOut);
});
for(const body of ['{',JSON.stringify({ok:true})]) test(`Next6 malformed response retains only unverified session (${body})`,async()=>{
 const c=await replyClient(async()=>new Response(body,{status:200}));
 await assert.rejects(c.read('/context'),e=>{assert.equal((e as {kind?:string}).kind,'malformed');return true;});assert.equal(c.signedIn,true);
});
test('Next6 stale401 cannot revoke a newly accepted session or replay its request',async()=>{
 let finish!:(r:Response)=>void,entered!:()=>void,calls=0;const ready=new Promise<void>(r=>entered=r);
 const c=await replyClient(async()=>{calls++;entered();return new Promise(r=>finish=r);});const pending=c.read('/context');await ready;c.acceptSession('s_mnopqrstuvwx');finish(new Response(JSON.stringify({ok:false,code:'ZEROOS-IDENTITY-001'}),{status:401}));
 await assert.rejects(pending,e=>{assert.equal((e as {kind?:string}).kind,'session-changed');return true;});assert.equal(c.signedIn,true);assert.equal(calls,1);
});
// RB3 I-3: the signed 403 half moved to rb3PersonalForbidden.test.ts (403 keeps the session on every route; delta4 (2): GET /context too).
// Helper2 b06 review M1: pin the signed 401/403 branch (personalClient.ts:55) for every signed method shape.
// One request (no automatic retry), the general sign-in-again text for signed /logout and signed non-GET
// writes (never the unsigned stage copy), and the session is cleared. No network.
test('M1: signed 401 ZEROOS-IDENTITY-001 (A9) sends one request, keeps the general text for GET, /logout and non-GET writes, and clears the session',async()=>{
 const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair;
 const cases=[['GET','/projects',undefined],['POST','/logout',{}],['POST','/projects/create',{name:'synthetic'}],['POST','/conversations/save',{id:'c_synthetic'}],['PATCH','/projects/p1',{name:'synthetic'}]] as const;
 for(const status of [401])for(const [method,target,body] of cases){
  const seen:string[]=[];
  const client=new PersonalClient(async(_u,init)=>{seen.push(`${init?.method} ${String(_u)}`);return new Response(JSON.stringify({ok:false,code:'ZEROOS-IDENTITY-001',error:{message:'secret-internal-detail'}}),{status});},LEGACY_PRIVATE_ORIGIN);
  await client.useBrowserKey(key);client.acceptSession('s_abcdefghijkl');assert.equal(client.signedIn,true);
  const label=`${status} signed ${method} ${target}`;
  await assert.rejects(method==='GET'?client.read(target):client.write(target,body,method),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='access'&&e.message==='Access was not accepted. Sign in again.',label);
  assert.deepEqual(seen,[`${method} https://zeroos.home.arpa:8443${target}`],`${label}: exactly one request, no automatic retry`);
  assert.equal(client.signedIn,false,`${label}: session cleared`);
  assert.equal(client.sessionHandle,'',`${label}: session handle cleared`);
 }
});
// Helper2 b07 review L2: a SIGNED request refused with anything other than 401/403 (personalClient.ts:68) shows the
// general outcome text, kind 'uncertain', never the unsigned stage copy (personalClient.ts:40); one request; session kept.
// RB3 delta5 (X L-2, user ruling 01:20): that general text is now 'Something went wrong. Try again.' (403 alone says no access).
test('b08 L2: signed non-401/403 refusals keep the general outcome text, not the stage copy',async()=>{
 const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair;
 const cases=[['GET','/projects',undefined],['POST','/logout',{}],['POST','/projects/create',{name:'synthetic'}],['PATCH','/projects/p1',{name:'synthetic'}]] as const;
 for(const status of [400,409,429,500,503,200])for(const [method,target,body] of cases){
  let calls=0;
  const client=new PersonalClient(async()=>{calls++;return Response.json({ok:false,error:{message:'secret-internal-detail'}},{status});},LEGACY_PRIVATE_ORIGIN);
  await client.useBrowserKey(key);client.acceptSession('s_abcdefghijkl');
  const label=`${status} signed ${method} ${target}`;
  await assert.rejects(method==='GET'?client.read(target):client.write(target,body,method),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='uncertain'&&e.message==='Something went wrong. Try again.',label);
  assert.equal(calls,1,`${label}: one request`);
  assert.equal(client.signedIn,true,`${label}: a non-access refusal keeps the session`);
 }
});

// Connection09: forward the server's optional excludeCredentials (D04b-6) into the WEB enrollment create() call.
// Absent and empty both mean "no exclusion" and the key stays omitted; ids are base64url-decoded; any other shape refuses.
test('excludeCredentialOptions: omitted/empty stay omitted; entries decode base64url; malformed refuses',async()=>{
 const {excludeCredentialOptions}=await import('./personalClient.js');
 assert.deepEqual(excludeCredentialOptions({}),{});
 assert.deepEqual(excludeCredentialOptions({excludeCredentials:[]}),{},'empty means no exclusion: key omitted');
 const r=excludeCredentialOptions({excludeCredentials:[{type:'public-key',id:'AAECAw'},{type:'public-key',id:'-_8'}]});
 assert.deepEqual(Object.keys(r),['excludeCredentials']);
 assert.deepEqual(r.excludeCredentials!.map(c=>c.type),['public-key','public-key']);
 assert.deepEqual(r.excludeCredentials!.map(c=>[...c.id]),[[0,1,2,3],[251,255]],'base64url, not base64');
 for(const bad of [{excludeCredentials:null},{excludeCredentials:'AAECAw'},{excludeCredentials:[{type:'public-key'}]},{excludeCredentials:[{type:'password',id:'AA'}]},
  {excludeCredentials:[{type:'public-key',id:'AA',transports:['usb']}]},{excludeCredentials:[{type:'public-key',id:''}]},{excludeCredentials:[{type:'public-key',id:'AA+/'}]},
  {excludeCredentials:[{type:'public-key',id:'AA=='}]},{excludeCredentials:[{type:'public-key',id:'A'.repeat(1367)}]},{excludeCredentials:Array.from({length:17},()=>({type:'public-key',id:'AA'}))},{excludeCredentials:[null]}])
  assert.throws(()=>excludeCredentialOptions(bad),{name:'PersonalRequestError'},JSON.stringify(bad).slice(0,80));
});

// Connection09 r1 (X review L2/I3/I7): every excludeCredentials id that is not canonical unpadded base64url (length ≡ 1 mod 4,
// non-zero trailing bits) refuses through the same fixed 'malformed' copy, never a raw DOMException; the 16-entry cap is exact.
test('excludeCredentialOptions r1: impossible or non-canonical ids refuse as malformed; exactly 16 accepted, 17 refused',async()=>{
 const {excludeCredentialOptions,PersonalRequestError}=await import('./personalClient.js');
 const malformed={name:'PersonalRequestError',kind:'malformed',message:'Enrollment options were malformed. No passkey was used.'};
 for(const id of ['A','AAAAA','AAAAAAAAA','A'.repeat(1365),'AB','AAB','AAAAAB','-_9','A_'])
  assert.throws(()=>excludeCredentialOptions({excludeCredentials:[{type:'public-key',id:'AAECAw'},{type:'public-key',id}]}),
   (e:unknown)=>e instanceof PersonalRequestError&&e.kind===malformed.kind&&e.message===malformed.message,`${id.slice(0,12)} (${id.length})`);
 for(const id of ['AA','AAA','AAAA','AAECAw','-_8','_w','_w8','A'.repeat(1366)])
  assert.equal(excludeCredentialOptions({excludeCredentials:[{type:'public-key',id}]}).excludeCredentials!.length,1,`${id.slice(0,12)} is canonical`);
 const id=(n:number)=>Buffer.alloc(16,n).toString('base64url');
 const sixteen=excludeCredentialOptions({excludeCredentials:Array.from({length:16},(_,n)=>({type:'public-key',id:id(n)}))});
 assert.equal(sixteen.excludeCredentials!.length,16,'exactly 16 entries are accepted');
 assert.deepEqual([...sixteen.excludeCredentials![15].id],[...Buffer.alloc(16,15)]);
 assert.throws(()=>excludeCredentialOptions({excludeCredentials:Array.from({length:17},(_,n)=>({type:'public-key',id:id(n)}))}),
  (e:unknown)=>e instanceof PersonalRequestError&&e.kind==='malformed'&&e.message===malformed.message,'17 entries refuse');
});

test('existing Super telemetry/settings routes use signed Personal transport and no broader host paths',async()=>{
 const seen:{url:string;init:RequestInit}[]=[],client=new PersonalClient(async(url,init)=>{seen.push({url:String(url),init:init!});return Response.json({ok:true,data:{version:1}});},LEGACY_PRIVATE_ORIGIN);
 await client.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']));client.acceptSession('s_abcdefghijkl');
 await client.read('/status/telemetry');await client.read('/settings/ordinary');await client.write('/settings/ordinary',{expectedRevision:1,changes:{workspaceName:'Synthetic'}});
 assert.equal(seen.length,3);for(const request of seen){assert.ok(new Headers(request.init.headers).get('x-zeroos-proof'));assert.equal(request.init.credentials,'same-origin');assert.ok(request.url.startsWith(LEGACY_PRIVATE_ORIGIN+'/'));}
 for(const target of ['/settings/ordinary?all=1','/settings/data-root','/identity/context','/models'])await assert.rejects(client.read(target));
 await assert.rejects(client.write('/status/telemetry',{}));assert.equal(seen.length,3,'unreviewed endpoints never dispatch');
});
