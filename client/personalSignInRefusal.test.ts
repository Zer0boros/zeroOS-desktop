import {clientDeviceLabel} from '../shared/contracts/clientDevice.js';
// F2 (C10-Q2): presses and passkey ceremonies through the real personal/main.ts (read-only; imports stripped and
// transformed with esbuild, as personalEnrollmentPresentation.test.ts does) with the real PersonalClient, a fake DOM
// and a fake browser identity store. No network: fetch is an in-process stub that refuses any other origin.
import test,{type TestContext} from 'node:test';
import {featuresOf} from '../personal/ui/capabilityView';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {ceremonyMatchesPage,pageAuthorityOrigin} from '../shared/contracts/privateConnection.ts';
import {createRequire} from 'node:module';
import {PersonalClient,PersonalReplyError,PersonalRequestError,base64url,decode} from './personalClient.ts';
import {consumeInvitationFragment,comparisonCode,enrollmentAccountName} from '../shared/contracts/personalEnrollment.ts';
const {transform}=createRequire(import.meta.url)('esbuild') as {transform:(code:string,options:{loader:'ts';format:'iife'})=>Promise<{code:string}>};
const MAIN_SOURCE=new URL('../personal/main.ts',import.meta.url);
const ORIGIN='https://zeroos.home.arpa:8443';
const SIGN_IN_REFUSED="Your browser sent a passkey response, but zeroOS did not accept sign-in. Ask your admin to check access for this device.";
type Server={live:Set<string>;refuseFinish:number;refuseBegin?:boolean;refuseAllBegins?:boolean;beginHints?:(string|null)[];pickerFailure?:'NotAllowedError'|'AbortError'|'null'|'SecurityError';wrongRp?:boolean;calls:string[];next:number};
function installFetch(s:Server){
 const json=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 globalThis.fetch=(async(input:string,init:RequestInit)=>{
  const u=new URL(input);if(u.origin!==ORIGIN)throw Error('no live network');const target=u.pathname+u.search;s.calls.push(target);
  const hint=target==='/login/begin'?JSON.parse(String(init.body)).credentialId:undefined;
  if(target==='/login/begin')s.beginHints?.push(hint??null);
  if(target==='/login/begin'&&(s.refuseAllBegins||s.refuseBegin&&hint))return json(403,{ok:false,error:{message:'PRIVATE_DIAGNOSTIC'}});
  if(target==='/login/begin')return json(200,{ok:true,data:{id:'c'+s.calls.length,challenge:'AAAA',origin:ORIGIN,rpId:s.wrongRp?'other.invalid':'zeroos.home.arpa',expiresAt:Date.now()+120000}});
  if(target==='/login/finish'){if(s.refuseFinish>0){s.refuseFinish--;return json(403,{ok:false,error:{message:'Personal request unavailable.'}});}
   const id='s_'+String(s.next++).padStart(12,'0');s.live.add(id);return json(200,{ok:true,data:{sessionId:id,expiresAt:Date.now()+3600000}});}
  const proof=JSON.parse(Buffer.from(String((init.headers as Record<string,string>)['X-Zeroos-Proof']),'base64url').toString()) as {sessionId:string};
  if(!s.live.has(proof.sessionId))return json(401,{ok:false,code:'ZEROOS-IDENTITY-001',error:{message:'Sign in again.'}}); // fixture: Helper1's dead session (401 ZEROOS-IDENTITY-001)
  if(target.startsWith('/context'))return json(200,{ok:true,data:{principal:'personal-a',label:'Personal',sessionId:proof.sessionId,repliesAvailable:false}});
  if(target==='/conversations?access=user')return json(200,{ok:true,data:{workspace:{conversations:[]}}});
  if(target==='/projects')return json(200,{ok:true,data:{projects:[],revision:1}});
  return json(403,{ok:false,error:{message:'Personal request unavailable.'}});
 }) as typeof fetch;
}
async function page(t:TestContext,s:Server,idb:{resume:null|{sessionId:string};credentialId?:string}){
 installFetch(s);
 type N={value:string;textContent:string;dataset:Record<string,string>;hidden:boolean;disabled:boolean;onclick?:()=>void;[k:string]:unknown};
 const nodes=new Map<string,N>();const mk=():N=>({value:'',textContent:'',dataset:{},hidden:false,disabled:false,scrollIntoView(){},replaceChildren(){},append(){},add(){},setAttribute(){},addEventListener(){},querySelectorAll:()=>[],focus(){}});
 const node=(id:string)=>{let n=nodes.get(id);if(!n){n=mk();n.id=id;if(id==='content')n.hidden=true;nodes.set(id,n);}return n;};
 const buttons=()=>['login','choose-passkey','logout','reload','enroll'].map(node);
 const pickerOptions:PublicKeyCredentialRequestOptions[]=[];let gets=0;
 const credentials={get:async(o:{publicKey:PublicKeyCredentialRequestOptions})=>{gets++;pickerOptions.push(o.publicKey);if(s.pickerFailure==='null')return null;if(s.pickerFailure)throw Object.assign(Error('fixture-only diagnostic'),{name:s.pickerFailure});return {id:'cred',rawId:new ArrayBuffer(1),getClientExtensionResults:()=>({}),response:{clientDataJSON:new ArrayBuffer(1),authenticatorData:new ArrayBuffer(1),signature:new ArrayBuffer(1),userHandle:null}};}};
 const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair;
 const browserIdentity=async()=>({key,credentialId:idb.credentialId,readResume:async()=>idb.resume,rememberSession:async(id:string)=>{idb.resume={sessionId:id};},forgetSession:async(id:string)=>{if(idb.resume?.sessionId===id)idb.resume=null;},saveCredential:async(id:string)=>{idb.credentialId=id;}});
 const intervals=new Set<ReturnType<typeof setInterval>>();t.after(()=>{for(const timer of intervals)clearInterval(timer);});
 const events=new Map<string,()=>void>();
 const ownedInterval=(fn:()=>void,ms:number)=>{const timer=setInterval(fn,ms);intervals.add(timer);return timer;};
 const ctx=vm.createContext({document:{getElementById:(id:string)=>node(id),createElement:()=>mk(),querySelectorAll:(sel:string)=>sel==='button'?buttons():sel==='meta[name="zeroos-personal-origin"]'?[{getAttribute:(name:string)=>name==='content'?ORIGIN:null}]:[],addEventListener(){},visibilityState:'visible'},window:{addEventListener:(name:string,fn:()=>void)=>events.set(name,fn)},location:{origin:ORIGIN,hostname:'zeroos.home.arpa',hash:'',pathname:'/',search:''},history:{replaceState(){}},
  createPersonalUsersAccessApi:()=>({}),mountPersonalUsersAccess:()=>({setContext(){},sync(){}}),SESSION_POLICY_COPY:'policy',consumeInvitationFragment,comparisonCode,enrollmentAccountName,clientDeviceLabel,mountPhone:()=>({setContext(){},setUnreachable(){},sync(){}}),
  featuresOf,parseContext:(c:{sessionId:string})=>c&&typeof c.sessionId==='string'?{ok:true,context:c}:{ok:false},
  completionFromSnapshot:()=>null,savedCompletion:()=>null,PRODUCT05_COPY:{},PRODUCT05_SETTLED_MEMORY:{},
  crypto,navigator:{credentials},Option:class{},Date,Error,console,PersonalClient,ceremonyMatchesPage,pageAuthorityOrigin,PersonalReplyError,PersonalRequestError,browserIdentity,base64url,decode,setTimeout,clearTimeout,setInterval:ownedInterval,clearInterval,Promise,Map,Set,Array,JSON,Object,String,Number,Boolean,Math});
 const source=(await fs.readFile(MAIN_SOURCE,'utf8')).replace(/^import .*?;\n/gm,'');
 vm.runInContext((await transform(source,{loader:'ts',format:'iife'})).code,ctx);
 const login=node('login');
 /** Until the page is idle (button enabled) or content shows; bounded at 3 s. */
 const settle=async()=>{const end=Date.now()+3000;do{await new Promise(r=>setTimeout(r,5));}while(Date.now()<end&&login.disabled&&node('content').hidden);for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r));};
 await settle();
 /** Browser semantics: click() on a disabled button dispatches nothing. */
 const press=async()=>{assert.equal(login.disabled,false,'button available for an explicit press');login.onclick!();await settle();};
 const state=()=>({status:node('status').textContent,content:!node('content').hidden,ceremonies:gets,resume:idb.resume?.sessionId??null,begins:s.calls.filter(c=>c==='/login/begin').length});
 return {press,state,settle,pickerOptions,events,chooser:node('choose-passkey'),choose:async()=>{node('choose-passkey').onclick?.();await settle();}};
}
test('F2: refused /login/finish shows sign-in copy; one press = one ceremony, no automatic retry; the next press signs in',async t=>{
 const s:Server={live:new Set(),refuseFinish:1,calls:[],next:1},idb={resume:null,credentialId:'cred'};
 const p=await page(t,s,idb);assert.equal(p.state().ceremonies,0,'no ceremony without a press');
 await p.press();await new Promise(r=>setTimeout(r,300));await p.settle();
 const refused=p.state();
 assert.equal(refused.status,SIGN_IN_REFUSED);assert.equal(refused.content,false);assert.equal(p.chooser.hidden,true,'post-picker refusal never offers a stale-hint workaround');
 assert.equal(refused.ceremonies,1,'press 1 -> exactly one passkey ceremony');assert.equal(refused.begins,1,'no automatic retry');
 await p.press();const after=p.state();
 assert.equal(after.content,true);assert.equal(after.ceremonies,2,'press 2 -> exactly one more ceremony');assert.equal(after.begins,2);
});
test('F2: a stale remembered session is forgotten with the signed copy unchanged; one press = one ceremony',async t=>{
 const s:Server={live:new Set(),refuseFinish:0,calls:[],next:1},idb={resume:{sessionId:'s_STALEsession'},credentialId:'cred'};
 const p=await page(t,s,idb);const loaded=p.state();
 assert.equal(loaded.status,'Access was not accepted. Sign in again.');assert.equal(loaded.resume,null,'stale descriptor forgotten');
 assert.equal(loaded.ceremonies,0);assert.equal(loaded.content,false);
 await p.press();const after=p.state();assert.equal(after.content,true);assert.equal(after.ceremonies,1);assert.equal(after.begins,1);
});

test('a refused login begin never opens the picker, never submits proof, and reveals no refusal detail',async t=>{
 const s:Server={live:new Set(),refuseFinish:0,refuseBegin:true,calls:[],next:1};
 const p=await page(t,s,{resume:null,credentialId:'cred'});await p.press();
 assert.equal(p.state().status,'zeroOS could not start passkey sign-in. Ask your admin to check access for this device.');
 assert.equal(p.state().ceremonies,0);assert.equal(p.state().begins,1);assert.equal(p.state().content,false);assert.equal(p.state().resume,null);
 assert.equal(s.calls.includes('/login/finish'),false);assert.ok(!s.calls.some(x=>x.startsWith('/enroll/')));
});

test('only an explicit alternate choice after a refused hinted begin omits both credential hints',async t=>{
 const s:Server={live:new Set(),refuseFinish:0,refuseBegin:true,beginHints:[],calls:[],next:1},idb={resume:null,credentialId:'stale'};
 const p=await page(t,s,idb);await p.choose();assert.equal(p.state().begins,0);
 await p.press();assert.equal(p.chooser.hidden,false);assert.equal(p.chooser.disabled,false);assert.equal(p.state().ceremonies,0);
 s.pickerFailure='NotAllowedError';await p.choose();assert.match(p.state().status,/ask your admin to add this device to your existing account/i);assert.equal(p.chooser.hidden,true);assert.deepEqual(s.beginHints,['stale',null]);
 assert.equal(p.pickerOptions.length,1);assert.equal(Object.hasOwn(p.pickerOptions[0],'allowCredentials'),false);
 assert.equal(p.pickerOptions[0].rpId,'zeroos.home.arpa');assert.equal(p.pickerOptions[0].userVerification,'required');
 assert.equal(idb.credentialId,'stale');assert.equal(idb.resume,null);await p.choose();assert.equal(p.state().begins,2);
 s.pickerFailure=undefined;await p.press();await p.choose();assert.equal(p.state().content,true);assert.equal(idb.credentialId,'cred');
 assert.deepEqual(s.beginHints,['stale',null,'stale',null]);assert.equal(p.chooser.hidden,true);
});
test('pagehide retires an offered chooser without sending a new challenge or erasing the saved hint',async t=>{
 const s:Server={live:new Set(),refuseFinish:0,refuseBegin:true,calls:[],next:1},idb={resume:null,credentialId:'stale'};
 const p=await page(t,s,idb);await p.press();assert.equal(p.chooser.hidden,false);
 p.events.get('pagehide')!();await p.choose();assert.equal(p.chooser.hidden,true);assert.equal(p.state().begins,1);assert.equal(idb.credentialId,'stale');
});

test('begin refusal without a stored hint does not offer a second discoverable route',async t=>{
 const s:Server={live:new Set(),refuseFinish:0,refuseAllBegins:true,beginHints:[],calls:[],next:1};
 const p=await page(t,s,{resume:null});await p.press();assert.equal(p.chooser.hidden,true);await p.choose();
 assert.deepEqual(s.beginHints,[null]);assert.equal(p.state().ceremonies,0);assert.equal(p.state().content,false);
});
test('refused alternate assertion keeps the saved credential, closes the choice and never exposes history',async t=>{
 const s:Server={live:new Set(),refuseBegin:true,refuseFinish:1,calls:[],next:1},idb={resume:null,credentialId:'stale'};
 const p=await page(t,s,idb);await p.press();await p.choose();
 assert.equal(p.state().status,SIGN_IN_REFUSED);assert.equal(idb.credentialId,'stale');assert.equal(idb.resume,null);assert.equal(p.state().content,false);
 assert.equal(p.chooser.hidden,true);assert.equal(s.calls.some(path=>path.startsWith('/context')||path.startsWith('/conversations')),false);
});

for(const pickerFailure of ['NotAllowedError','AbortError','null'] as const){
 test('permitted hinted sign-in with no response offers a user-initiated choice: '+pickerFailure,async t=>{
  const s:Server={live:new Set(),refuseFinish:0,beginHints:[],pickerFailure,calls:[],next:1};
  const idb={resume:null,credentialId:'lost'},p=await page(t,s,idb);await p.press();
  assert.equal(p.chooser.hidden,false);assert.equal(p.chooser.disabled,false);
  assert.match(p.state().status,/No passkey response was returned/);assert.doesNotMatch(p.state().status,/fixture-only/);
  assert.deepEqual(s.calls,['/login/begin']);assert.equal(p.state().ceremonies,1);assert.equal(p.state().content,false);
  assert.equal(idb.credentialId,'lost');assert.equal(idb.resume,null);assert.equal(p.pickerOptions[0].allowCredentials?.length,1);
  s.pickerFailure=undefined;await p.choose();assert.deepEqual(s.beginHints,['lost',null]);assert.equal(Object.hasOwn(p.pickerOptions[1],'allowCredentials'),false);
  assert.equal(p.pickerOptions[1].rpId,p.pickerOptions[0].rpId);assert.equal(p.pickerOptions[1].userVerification,'required');
  assert.equal(idb.credentialId,'cred');assert.equal(p.state().content,true);assert.equal(p.chooser.hidden,true);
 });
}
test('an RP mismatch or a provider security error does not offer an alternate credential',async t=>{
 for(const wrongRp of [true,false]){
  const s:Server={live:new Set(),refuseFinish:0,beginHints:[],wrongRp,pickerFailure:'SecurityError',calls:[],next:1};
  const p=await page(t,s,{resume:null,credentialId:'hint'});await p.press();await p.choose();
  assert.equal(p.chooser.hidden,true);assert.equal(p.state().ceremonies,wrongRp?0:1);assert.deepEqual(s.calls,['/login/begin']);assert.equal(p.state().content,false);
 }
});
