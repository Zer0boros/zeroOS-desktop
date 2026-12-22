import {clientDeviceLabel} from '../shared/contracts/clientDevice.js';
// RB3 delta3 I-3 (X Helper2 delta5 review): a signed 403 means "not allowed", never "signed out".
// RB3 delta-clean A9 (Ruling 13): sign-out happens ONLY on a received 401 ZEROOS-IDENTITY-001 (Helper1's final name for a
// session that is over AND for a bad proof, on every phone route). The earlier r3 name `session_revoked`, a generic body or an
// unreadable body on a 401 no longer signs out. The fake server below is a fixture. A 403 NEVER signs out, on any route
// including GET /context (the delta3 /context-403 special case is gone).
// The real PersonalClient and the real personal/main.ts (esbuild, vm, fake DOM). No network.
import {featuresOf} from '../personal/ui/capabilityView';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {LEGACY_PRIVATE_ORIGIN,ceremonyMatchesPage,pageAuthorityOrigin} from '../shared/contracts/privateConnection.ts';
import {PersonalClient,PersonalReplyError,PersonalRequestError,FORBIDDEN_COPY,base64url,decode} from './personalClient.ts';
import {consumeInvitationFragment,comparisonCode,enrollmentAccountName} from '../shared/contracts/personalEnrollment.ts';
const SIGN_IN_AGAIN='Access was not accepted. Sign in again.';
const RB3_403={ok:false,error:{code:'ZEROOS-RB3-403',message:'Only a Super can see this.'}};
const GENERIC_403={ok:false,error:{message:'Personal request unavailable.'}};
const REVOKED_401={ok:false,code:'ZEROOS-IDENTITY-001',error:{message:'Sign in again.'}}; // the server's shape: code top-level
const REVOKED_401_NESTED={ok:false,error:{code:'ZEROOS-IDENTITY-001',message:'Sign in again.'}};
// The earlier r3 name `session_revoked` (A9: no longer a sign-out): in the error envelope and at the top level.
const SESSION_REVOKED_401={ok:false,error:{code:'session_revoked',message:'Sign in again.'}};
const SESSION_REVOKED_401_TOP={ok:false,code:'session_revoked',error:{message:'Sign in again.'}};
const CONTEXT_TARGETS=[['GET','/context',undefined],['GET','/context?activity=user',undefined]] as const;
const signedCases=[['GET','/users',undefined],['GET','/users/devices',undefined],['GET','/projects',undefined],['GET','/conversations?access=user',undefined],['POST','/users/actions',{version:1}],['POST','/projects/create',{name:'synthetic'}],['POST','/conversations/save',{id:'c_synthetic'}],['PATCH','/projects/p1',{name:'synthetic'}],['POST','/logout',{}]] as const;
async function signedClient(respond:()=>Response){
 const seen:string[]=[];const c=new PersonalClient(async(u,init)=>{seen.push(`${init?.method} ${String(u)}`);return respond();},LEGACY_PRIVATE_ORIGIN);
 await c.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair);c.acceptSession('s_abcdefghijkl');return {c,seen};
}
const send=(c:PersonalClient,method:string,target:string,body:unknown)=>method==='GET'?c.read(target):c.write(target,body,method);

test('I-3: FORBIDDEN_COPY is the plain not-allowed text',()=>{
 assert.equal(FORBIDDEN_COPY,"You don't have access to this.");
 assert.doesNotMatch(FORBIDDEN_COPY,/Owner|Studio|zeroos\.app|zeroosphone\.app|Sign in|Super/);
});
for(const [name,body] of [['ZEROOS-RB3-403',JSON.stringify(RB3_403)],['generic',JSON.stringify(GENERIC_403)],['malformed','{']] as const)
 test(`I-3: a signed 403 (${name} body) keeps the session and shows the not-allowed text, one request each`,async()=>{
  for(const [method,target,payload] of signedCases){
   const {c,seen}=await signedClient(()=>new Response(body,{status:403}));const label=`${method} ${target}`;
   await assert.rejects(send(c,method,target,payload),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='forbidden'&&e.message===FORBIDDEN_COPY,label);
   assert.equal(c.signedIn,true,`${label}: still signed in`);assert.equal(c.sessionHandle,'s_abcdefghijkl',`${label}: session kept`);
   assert.equal(seen.length,1,`${label}: one request, no retry`);
   // The same session still signs the next request.
   await assert.rejects(c.read('/projects'),(e:unknown)=>(e as PersonalRequestError).kind==='forbidden');assert.equal(seen.length,2);
  }
 });
for(const [name,body] of [['ZEROOS-IDENTITY-001',JSON.stringify(REVOKED_401)],['ZEROOS-IDENTITY-001 in error.code',JSON.stringify(REVOKED_401_NESTED)]] as const)
 test(`I-3 / A9: a signed 401 (${name} body) signs out on every signed target, GET /context included`,async()=>{
  for(const [method,target,payload] of [...CONTEXT_TARGETS,...signedCases] as const){
   const {c,seen}=await signedClient(()=>new Response(body,{status:401}));const label=`${method} ${target}`;
   await assert.rejects(send(c,method,target,payload),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='access'&&e.message===SIGN_IN_AGAIN,label);
   assert.equal(c.signedIn,false,`${label}: signed out`);assert.equal(c.sessionHandle,'',label);assert.equal(seen.length,1,label);
  }
 });
for(const [name,body] of [['session_revoked',JSON.stringify(SESSION_REVOKED_401)],['top-level session_revoked',JSON.stringify(SESSION_REVOKED_401_TOP)],['generic',JSON.stringify(GENERIC_403)],['malformed','{']] as const)
 test(`A9: a signed 401 (${name} body) is not ZEROOS-IDENTITY-001 and keeps the session on every signed target`,async()=>{
  for(const [method,target,payload] of [...CONTEXT_TARGETS,...signedCases] as const){
   const {c,seen}=await signedClient(()=>new Response(body,{status:401}));const label=`${method} ${target}`;
   await assert.rejects(send(c,method,target,payload),(e:unknown)=>e instanceof Error&&(e as {kind?:string}).kind!=='access'&&e.message!==SIGN_IN_AGAIN,label);
   assert.equal(c.signedIn,true,`${label}: kept`);assert.equal(c.sessionHandle,'s_abcdefghijkl',label);assert.equal(seen.length,1,label);
  }
 });
for(const [name,body] of [['generic',JSON.stringify(GENERIC_403)],['ZEROOS-RB3-403',JSON.stringify(RB3_403)],['session_revoked code on a 403',JSON.stringify({ok:false,error:{code:'session_revoked',message:'Sign in again.'}})],['malformed','{']] as const)
 test(`delta4 (2): a signed 403 on GET /context (${name} body) keeps the session and shows the not-allowed text`,async()=>{
  for(const [,target] of CONTEXT_TARGETS){
   const {c,seen}=await signedClient(()=>new Response(body,{status:403}));
   await assert.rejects(c.read(target),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='forbidden'&&e.message===FORBIDDEN_COPY,target);
   assert.equal(c.signedIn,true,`${target}: a 403 never signs out`);assert.equal(c.sessionHandle,'s_abcdefghijkl',target);assert.equal(seen.length,1,target);
  }
  const {c}=await signedClient(()=>new Response(body,{status:403}));
  await assert.rejects(c.read('/context?x=1'),/Personal request unavailable/,'not an allowed target: refused locally, no request');assert.equal(c.signedIn,true);
 });
test('delta4 (2): personalClient has no /context-403 sign-out special case',async()=>{
 const src=await fs.readFile(new URL('./personalClient.ts',import.meta.url),'utf8');
 assert.doesNotMatch(src,/status\s*===\s*403\s*&&\s*!\s*\(/,'no 403 exception list');
 assert.doesNotMatch(src,/403[^\n]*'\/context/,'no route is special-cased on a 403');
 assert.match(src,/if\(signed&&response\.status===403\)throw new PersonalRequestError\('forbidden',FORBIDDEN_COPY\);/,'every signed 403 is forbidden before the sign-out branch');
});
test('I-3: unsigned ceremony 401/403 keep their stage copy and kind',async()=>{
 for(const status of [401,403]){const c=new PersonalClient(async()=>new Response('{}',{status}),LEGACY_PRIVATE_ORIGIN);
  await c.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair);
  await assert.rejects(c.call('/login/finish',{}),(e:unknown)=>(e as PersonalRequestError).kind==='access'&&/^Your browser sent a passkey response, but zeroOS did not accept sign-in\./.test((e as Error).message));
  await assert.rejects(c.call('/enroll/finish',{}),(e:unknown)=>(e as PersonalRequestError).kind==='access'&&/^Enrollment was not accepted/.test((e as Error).message));}
});

// ---- through the real personal/main.ts ----
const {transform}=createRequire(import.meta.url)('esbuild') as {transform:(code:string,options:{loader:'ts';format:'iife'})=>Promise<{code:string}>};
const ORIGIN='https://zeroos.home.arpa:8443';
type Server={live:Set<string>;calls:string[];next:number;override:Map<string,[number,unknown]>};
function installFetch(s:Server){
 const json=(status:number,body:unknown)=>new Response(typeof body==='string'?body:JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 globalThis.fetch=(async(input:string,init:RequestInit)=>{
  const u=new URL(input);if(u.origin!==ORIGIN)throw Error('no live network');const target=u.pathname+u.search;s.calls.push(`${init.method} ${target}`);
  if(target==='/login/begin')return json(200,{ok:true,data:{id:'c'+s.calls.length,challenge:'AAAA',origin:ORIGIN,rpId:'zeroos.home.arpa',expiresAt:Date.now()+120000}});
  if(target==='/login/finish'){const id='s_'+String(s.next++).padStart(12,'0');s.live.add(id);return json(200,{ok:true,data:{sessionId:id,expiresAt:Date.now()+3600000}});}
  const proof=JSON.parse(Buffer.from(String((init.headers as Record<string,string>)['X-Zeroos-Proof']),'base64url').toString()) as {sessionId:string};
  const o=s.override.get(`${init.method} ${target}`);if(o)return json(o[0],o[1]);
  if(!s.live.has(proof.sessionId))return json(401,REVOKED_401); // fixture: Helper1's dead session (401 ZEROOS-IDENTITY-001)
  if(target.startsWith('/context'))return json(200,{ok:true,data:{principal:'personal-a',label:'Personal',sessionId:proof.sessionId,repliesAvailable:false}});
  if(target==='/conversations?access=user')return json(200,{ok:true,data:{workspace:{conversations:[],revision:1}}});
  if(target==='/projects')return json(200,{ok:true,data:{projects:[],revision:1}});
  if(target==='/logout'){s.live.delete(proof.sessionId);return json(200,{ok:true});}
  return json(403,GENERIC_403);
 }) as typeof fetch;
}
async function page(s:Server,idb:{resume:null|{sessionId:string};credentialId?:string}){
 installFetch(s);
 type N={value:string;textContent:string;dataset:Record<string,string>;hidden:boolean;disabled:boolean;onclick?:()=>void;[k:string]:unknown};
 const nodes=new Map<string,N>();const mk=():N=>({value:'',textContent:'',dataset:{},hidden:false,disabled:false,scrollIntoView(){},replaceChildren(){},append(){},add(){},setAttribute(){},addEventListener(){},querySelectorAll:()=>[],focus(){}});
 const node=(id:string)=>{let n=nodes.get(id);if(!n){n=mk();n.id=id;if(id==='content')n.hidden=true;nodes.set(id,n);}return n;};
 const buttons=()=>['login','logout','reload','enroll','create-project'].map(node);
 const credentials={get:async()=>({id:'cred',rawId:new ArrayBuffer(1),getClientExtensionResults:()=>({}),response:{clientDataJSON:new ArrayBuffer(1),authenticatorData:new ArrayBuffer(1),signature:new ArrayBuffer(1),userHandle:null}})};
 const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair;
 const browserIdentity=async()=>({key,credentialId:idb.credentialId,readResume:async()=>idb.resume,rememberSession:async(id:string)=>{idb.resume={sessionId:id};},forgetSession:async(id:string)=>{if(idb.resume?.sessionId===id)idb.resume=null;},saveCredential:async(id:string)=>{idb.credentialId=id;}});
 let panelError:((e:unknown)=>void)|undefined;
 const ctx=vm.createContext({document:{getElementById:(id:string)=>node(id),createElement:()=>mk(),querySelectorAll:(sel:string)=>sel==='button'?buttons():sel==='meta[name="zeroos-personal-origin"]'?[{getAttribute:(name:string)=>name==='content'?ORIGIN:null}]:[],addEventListener(){},visibilityState:'visible'},window:{addEventListener(){},matchMedia(){return {};}},location:{origin:ORIGIN,hostname:'zeroos.home.arpa',hash:'',pathname:'/',search:''},history:{replaceState(){}},
  featuresOf,createPersonalUsersAccessApi:()=>({}),mountPersonalUsersAccess:()=>({setContext(){},sync(){}}),SESSION_POLICY_COPY:'policy',consumeInvitationFragment,comparisonCode,enrollmentAccountName,clientDeviceLabel,mountPhone:(_doc:unknown,_media:unknown,_client:unknown,report:(e:unknown)=>void)=>{panelError=report;return {setContext(){},setUnreachable(){},sync(){}};},
  parseContext:(c:{sessionId:string})=>c&&typeof c.sessionId==='string'?{ok:true,context:c}:{ok:false},
  completionFromSnapshot:()=>null,savedCompletion:()=>null,PRODUCT05_COPY:{},PRODUCT05_SETTLED_MEMORY:{},
  navigator:{credentials},Option:class{},Date,Error,console,PersonalClient,ceremonyMatchesPage,pageAuthorityOrigin,PersonalReplyError,PersonalRequestError,browserIdentity,base64url,decode,crypto,setTimeout,clearTimeout,setInterval:()=>0,clearInterval,Promise,Map,Set,Array,JSON,Object,String,Number,Boolean,Math});
 const source=(await fs.readFile(new URL('../personal/main.ts',import.meta.url),'utf8')).replace(/^import .*?;\n/gm,'');
 vm.runInContext((await transform(source,{loader:'ts',format:'iife'})).code,ctx);
 const settle=async()=>{for(let i=0;i<60;i++){await new Promise(r=>setTimeout(r,5));if(!node('login').disabled||!node('content').hidden)break;}for(let i=0;i<40;i++)await new Promise(r=>setImmediate(r));};
 await settle();
 const click=async(id:string)=>{node(id).onclick!();await new Promise(r=>setTimeout(r,30));await settle();};
 const state=()=>({status:node('status').textContent,content:!node('content').hidden,resume:idb.resume?.sessionId??null,access:node('content').dataset.access});
 return {click,state,settle,node,notifyFeatureDenied:()=>{assert.ok(panelError);panelError(new PersonalRequestError('forbidden',FORBIDDEN_COPY));}};
}
async function signedInPage(){
 const s:Server={live:new Set(),calls:[],next:1,override:new Map()},idb:{resume:null|{sessionId:string};credentialId?:string}={resume:null,credentialId:'cred'};
 const p=await page(s,idb);await p.click('login');assert.equal(p.state().content,true,'signed in');assert.equal(p.state().resume,'s_000000000001');return {s,p,idb};
}
test('I-3 page: a 403 on an action keeps the phone signed in, keeps the remembered sign-in and shows the plain text',async()=>{
 const {s,p}=await signedInPage();s.override.set('POST /projects/create',[403,RB3_403]);
 await p.click('create-project');const st=p.state();
 assert.equal(st.status,FORBIDDEN_COPY);assert.equal(st.content,true,'content still shown');assert.equal(st.resume,'s_000000000001','remembered sign-in kept');
 s.override.clear();await p.click('reload');assert.equal(p.state().content,true,'the same session keeps working');
 assert.ok(!s.calls.includes('POST /logout'),'no sign-out request');
});
test('I-3 page: a 401 (ZEROOS-IDENTITY-001) signs the phone out and forgets the remembered sign-in',async()=>{
 const {s,p}=await signedInPage();s.override.set('POST /projects/create',[401,REVOKED_401]);
 await p.click('create-project');const st=p.state();
 assert.equal(st.status,SIGN_IN_AGAIN);assert.equal(st.content,false);assert.equal(st.resume,null);
});
test('I-3 page revoked: a session ended on the server (401 ZEROOS-IDENTITY-001) signs out on the next Refresh, even when other reads answer 403',async()=>{
 const {s,p}=await signedInPage();s.live.clear();s.override.set('GET /projects',[403,RB3_403]);s.override.set('GET /conversations?access=user',[403,GENERIC_403]);
 await p.click('reload');const st=p.state();
 assert.equal(st.status,SIGN_IN_AGAIN,'session-ended outranks the not-allowed answers of the parallel reads');assert.equal(st.content,false);assert.equal(st.resume,null);
});
test('I-3 page revoked: a stale remembered session (401 ZEROOS-IDENTITY-001) is forgotten on load',async()=>{
 const s:Server={live:new Set(),calls:[],next:1,override:new Map()},idb={resume:{sessionId:'s_STALEsession'},credentialId:'cred'};
 const p=await page(s,idb);const st=p.state();assert.equal(st.status,SIGN_IN_AGAIN);assert.equal(st.resume,null);assert.equal(st.content,false);
});
test('delta4 (2) page: a 403 on GET /context at Refresh keeps the phone signed in and shows the not-allowed text',async()=>{
 const {s,p}=await signedInPage();
 for(const target of ['GET /context','GET /context?activity=user'])s.override.set(target,[403,GENERIC_403]);
 await p.click('reload');const st=p.state();
 assert.equal(st.status,FORBIDDEN_COPY);assert.equal(st.resume,'s_000000000001','remembered sign-in kept');assert.equal(st.content,true,'content still shown');
 assert.ok(!s.calls.includes('POST /logout'),'no sign-out request');
 s.override.clear();await p.click('reload');assert.equal(p.state().content,true,'the same session keeps working');assert.notEqual(p.state().status,SIGN_IN_AGAIN);
});
test('delta4 (2) page: a 403 on GET /context while checking a remembered sign-in keeps it',async()=>{
 const s:Server={live:new Set(['s_000000000009']),calls:[],next:1,override:new Map([['GET /context',[403,GENERIC_403]]])},idb={resume:{sessionId:'s_000000000009'},credentialId:'cred'};
 const p=await page(s,idb);const st=p.state();
 assert.equal(st.status,FORBIDDEN_COPY);assert.equal(st.resume,'s_000000000009','remembered sign-in kept');assert.equal(st.content,false,'nothing private shown before /context is confirmed');
 assert.equal(p.node('reload').disabled,false,'still signed in: Refresh is available');
 s.override.clear();await p.click('reload');assert.equal(p.state().content,true,'the kept session works on the next Refresh');
});
test('A9 page: a 401 session_revoked (not ZEROOS-IDENTITY-001) on another route keeps the phone signed in',async()=>{
 const {s,p}=await signedInPage();s.override.set('POST /projects/create',[401,SESSION_REVOKED_401]);
 await p.click('create-project');const st=p.state();
 assert.notEqual(st.status,SIGN_IN_AGAIN);assert.equal(st.resume,'s_000000000001','remembered sign-in kept');
 assert.ok(!s.calls.includes('POST /logout'),'no sign-out request');
 s.override.clear();await p.click('reload');assert.equal(p.state().content,true,'the same session keeps working');
});

test('tool denial triggers immediate, signed context re-evaluation without consuming idle activity or logging out',async()=>{
 const {s,p}=await signedInPage();
 const calls=s.calls.length;
 p.notifyFeatureDenied();await p.settle();
 assert.deepEqual(s.calls.slice(calls),['GET /context']);
 assert.equal(p.state().content,true);
 assert.equal(p.state().resume,'s_000000000001');
});
