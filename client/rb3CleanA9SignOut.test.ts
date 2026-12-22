// RB3 delta-clean A9 (Ruling 13: sign out only on 401 ZEROOS-IDENTITY-001, never on 403). The real PersonalClient, the
// Mac web context interpreter and the ZER0 caller client; fetch is a fixture, no network. The ENROLL-401 carve-out
// (personal/ui/approvalWait.ts) is untouched: GET /enrollment/status never goes through PersonalClient.read.
import test from 'node:test';
import assert from 'node:assert/strict';
import {LEGACY_PRIVATE_ORIGIN} from '../shared/contracts/privateConnection.ts';
import {PersonalClient,PersonalRequestError,FORBIDDEN_COPY} from './personalClient.ts';
import {interpretStudioContext} from '../src/lib/zeroos/studioAccess.ts';
import {CallerClient,CallerRefusal} from '../src/zer0/api/connection.ts';
const SIGN_IN_AGAIN='Access was not accepted. Sign in again.';
const ENDED_TOP={ok:false,code:'ZEROOS-IDENTITY-001',error:{message:'Sign in again.'}};
const ENDED_NESTED={ok:false,error:{code:'ZEROOS-IDENTITY-001',message:'Sign in again.'}};
const KEEPS:ReadonlyArray<readonly [string,string]>=[
 ['session_revoked (nested)',JSON.stringify({ok:false,error:{code:'session_revoked',message:'Sign in again.'}})],
 ['session_revoked (top-level)',JSON.stringify({ok:false,code:'session_revoked',error:{message:'Sign in again.'}})],
 ['ZEROOS-IDENTITY-002',JSON.stringify({ok:false,code:'ZEROOS-IDENTITY-002',error:{message:'Ended.'}})],
 ['ZEROOS-ENROLL-401',JSON.stringify({ok:false,code:'ZEROOS-ENROLL-401',error:{message:'Proof refused.'}})],
 ['no code',JSON.stringify({ok:false,error:{message:'Personal request unavailable.'}})],
 ['code is not a string',JSON.stringify({ok:false,code:['ZEROOS-IDENTITY-001']})],
 ['array body',JSON.stringify(['ZEROOS-IDENTITY-001'])],
 ['null body','null'],
 ['malformed','{'],
 ['empty',''],
];
const TARGETS=[['GET','/context',undefined],['GET','/projects',undefined],['GET','/users',undefined],['POST','/users/actions',{version:1}],['POST','/projects/create',{name:'synthetic'}],['POST','/logout',{}],['POST','/conversations/save',{id:'c_synthetic'}],['POST','/chat',{requestId:'r'}]] as const;
async function signedClient(respond:()=>Response){
 const seen:string[]=[];const c=new PersonalClient(async(u,init)=>{seen.push(`${init?.method} ${String(u)}`);return respond();},LEGACY_PRIVATE_ORIGIN);
 await c.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair);c.acceptSession('s_abcdefghijkl');return {c,seen};
}
const send=(c:PersonalClient,method:string,target:string,body:unknown)=>method==='GET'?c.read(target):c.write(target,body,method);
for(const [name,body] of [['top-level code',ENDED_TOP],['error.code',ENDED_NESTED]] as const)
 test(`A9 phone: a signed 401 ZEROOS-IDENTITY-001 (${name}) signs out on every signed target`,async()=>{
  for(const [method,target,payload] of TARGETS){
   const {c,seen}=await signedClient(()=>new Response(JSON.stringify(body),{status:401}));const label=`${method} ${target}`;
   await assert.rejects(send(c,method,target,payload),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='access'&&e.message===SIGN_IN_AGAIN,label);
   assert.equal(c.signedIn,false,`${label}: signed out`);assert.equal(c.sessionHandle,'',label);assert.equal(seen.length,1,label);
  }
 });
for(const [name,body] of KEEPS)
 test(`A9 phone: a signed 401 without ZEROOS-IDENTITY-001 (${name}) keeps the session and is not the sign-in-again text`,async()=>{
  for(const [method,target,payload] of TARGETS){
   const {c,seen}=await signedClient(()=>new Response(body,{status:401}));const label=`${method} ${target}`;
   await assert.rejects(send(c,method,target,payload),(e:unknown)=>{assert.ok(e instanceof Error,label);assert.notEqual((e as {kind?:string}).kind,'access',label);assert.notEqual((e as Error).message,SIGN_IN_AGAIN,label);assert.doesNotMatch((e as Error).message,/session_revoked|ZEROOS|Proof refused/,label);return true;});
   assert.equal(c.signedIn,true,`${label}: session kept`);assert.equal(c.sessionHandle,'s_abcdefghijkl',label);assert.equal(seen.length,1,`${label}: one request, no retry`);
  }
 });
test('A9 phone: a signed 403 carrying ZEROOS-IDENTITY-001 is "not allowed" and never signs out',async()=>{
 for(const body of [ENDED_TOP,ENDED_NESTED])for(const [method,target,payload] of TARGETS){
  const {c}=await signedClient(()=>new Response(JSON.stringify(body),{status:403}));
  await assert.rejects(send(c,method,target,payload),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='forbidden'&&e.message===FORBIDDEN_COPY,target);
  assert.equal(c.signedIn,true,target);
 }
});
test('A9 phone: a stale 401 ZEROOS-IDENTITY-001 cannot end a newer session',async()=>{
 let finish!:(r:Response)=>void,entered!:()=>void;const ready=new Promise<void>(r=>entered=r);
 const c2=new PersonalClient(async()=>{entered();return new Promise<Response>(r=>finish=r);},LEGACY_PRIVATE_ORIGIN);
 await c2.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair);c2.acceptSession('s_abcdefghijkl');
 const pending=c2.read('/context');await ready;c2.acceptSession('s_mnopqrstuvwx');finish(new Response(JSON.stringify(ENDED_TOP),{status:401}));
 await assert.rejects(pending,(e:unknown)=>(e as {kind?:string}).kind==='session-changed');assert.equal(c2.signedIn,true);assert.equal(c2.sessionHandle,'s_mnopqrstuvwx');
});
test('A9 Mac web: only a 401 ZEROOS-IDENTITY-001 is "no session"; a 403 with the same code is not',()=>{
 assert.equal(interpretStudioContext(401,{reason:'ZEROOS-IDENTITY-001'}).phase,'no-session');
 for(const status of [403,400,409,500])assert.notEqual(interpretStudioContext(status,{reason:'ZEROOS-IDENTITY-001'}).phase,'no-session',String(status));
 assert.notEqual(interpretStudioContext(401,{reason:'ZEROOS-SESSION-001'}).phase,'no-session');
});
test('A9 ZER0: a 401 asks for a reconnect; a 403 is an ordinary refusal, not a reconnect',async()=>{
 const run=async(status:number)=>{try{await new CallerClient((async()=>Response.json({ok:false},{status})) as typeof fetch).submit({} as never);}catch(e){return e;}return null;};
 const r401=await run(401),r403=await run(403);
 assert.ok(r401 instanceof CallerRefusal&&r401.definite===true&&/Reconnect first/.test(r401.message),'401');
 assert.ok(r403 instanceof CallerRefusal,'403 still refused');assert.equal((r403 as CallerRefusal).definite,false);assert.doesNotMatch((r403 as Error).message,/Reconnect/);
});
test('A9 phone: a 401 ZEROOS-IDENTITY-001 whose body arrives after a newer sign-in cannot end the newer session',async()=>{
 let complete!:(v:unknown)=>void,read!:()=>void;const reading=new Promise<void>(r=>read=r);
 const response=new Response(null,{status:401});response.json=()=>{read();return new Promise(r=>complete=r);};
 const c=new PersonalClient(async()=>response,LEGACY_PRIVATE_ORIGIN);
 await c.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair);c.acceptSession('s_abcdefghijkl');
 const pending=c.read('/projects');await reading;c.acceptSession('s_mnopqrstuvwx');complete(ENDED_TOP);
 await assert.rejects(pending,(e:unknown)=>(e as {kind?:string}).kind==='session-changed');assert.equal(c.signedIn,true);assert.equal(c.sessionHandle,'s_mnopqrstuvwx');
});
