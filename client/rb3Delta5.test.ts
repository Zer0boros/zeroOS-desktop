import {clientDeviceLabel} from '../shared/contracts/clientDevice.js';
// RB3 delta5 (X delta3 review M-2, L-1/X-M5, L-2, L-3; Helper2 steering 01:22; Helper1 final name 01:22).
// Adapter + wait units against the real approvalWait.ts, and page tests through the real personal/main.ts
// (imports stripped, esbuild, vm, fake DOM) with the real PersonalClient and the real parseContext. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {ceremonyMatchesPage,pageAuthorityOrigin} from '../shared/contracts/privateConnection.ts';
import {PersonalClient,PersonalReplyError,PersonalRequestError,FORBIDDEN_COPY,GENERIC_FAILURE_COPY,base64url,decode,excludeCredentialOptions,pendingApprovalOf} from './personalClient.ts';
import {consumeInvitationFragment,comparisonCode,enrollmentAccountName} from '../shared/contracts/personalEnrollment.ts';
import * as wait from '../personal/ui/approvalWait.ts';
import {parseContext,featuresOf} from '../personal/ui/capabilityView.ts';
import {ENROLLMENT_STATUS_PATH,enrollmentStatusMessage} from '../shared/contracts/enrollmentStatus.ts';

const {STILL_WAITING_LINE,CHECK_AGAIN_LABEL,browserKeyProver,enrollmentStatus,retryAfterMs,startApprovalWait}=wait;
const UNKNOWN_IS_NOT_A_VERDICT=/expired|not approved|declined|denied|rejected|no longer|try again later/i;

// ---- (2) the status adapter: Helper2 FINAL contract (01:43), GET /enrollment/status signed by the enrolled browser key ----
const SO='https://zeroos.home.arpa:8443';
async function prover(){
 const kp=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair;
 const raw=base64url(new Uint8Array(await crypto.subtle.exportKey('raw',kp.publicKey)));
 return {kp,raw,p:browserKeyProver(async()=>raw,kp.privateKey)};
}
type Seen={url:string;init:Record<string,unknown>;proof:Record<string,unknown>};
function statusServer(replies:([number,unknown,string?,string?]|'network')[]){
 const seen:Seen[]=[];
 const fetch=async(url:string,init:Record<string,unknown>)=>{
  const header=String((init.headers as Record<string,string>)['x-zeroos-enrollment']);
  seen.push({url,init,proof:JSON.parse(Buffer.from(header,'base64url').toString('utf8')) as Record<string,unknown>});
  const r=replies.length>1?replies.shift()!:replies[0];if(r==='network')throw new TypeError('Load failed');
  const [status,body,retry,date]=r;return {status,headers:{get:(n:string)=>n==='Retry-After'?retry??null:n==='Date'?date??null:null},json:async()=>{if(body===undefined)throw Error('bad json');return body;}};
 };
 return {seen,fetch};
}
const OK=(status:string)=>[200,{ok:true,data:{status,checkedAt:'2026-10-31T00:59:00.000Z'}}] as [number,unknown];
const ENROLL_401=[401,{ok:false,code:'ZEROOS-ENROLL-401',error:{message:'Check unavailable.'}}] as [number,unknown];
test('delta5 adapter (Helper2 FINAL): GET the exact path, no query/body/cookie; X-ZeroOS-Enrollment = base64url(JSON) with exactly the 5 keys; the signature verifies over enrollmentStatusMessage',async()=>{
 const {kp,raw,p}=await prover(),S=statusServer([OK('pending')]);
 assert.deepEqual(await enrollmentStatus('cred_1',{fetch:S.fetch,origin:SO,prover:p,now:()=>1_793_000_000_000}),{status:'pending',checkedAt:Date.parse('2026-10-31T00:59:00.000Z')});
 assert.equal(S.seen.length,1);const [{url,init,proof}]=S.seen;
 assert.equal(url,SO+'/enrollment/status');assert.equal(url,SO+ENROLLMENT_STATUS_PATH);
 assert.deepEqual(Object.keys(init.headers as object),['x-zeroos-enrollment'],'one header, nothing else');
 assert.deepEqual({...init,headers:undefined},{method:'GET',headers:undefined,credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'},'no body, no cookie');
 assert.deepEqual(Object.keys(proof).sort(),['at','browserKey','credentialId','nonce','signature']);
 assert.equal(proof.credentialId,'cred_1');assert.equal(proof.browserKey,raw);assert.equal(raw.length,87);assert.equal(proof.at,1_793_000_000_000);
 assert.match(String(proof.nonce),/^[A-Za-z0-9_-]{22}$/);assert.match(String(proof.signature),/^[A-Za-z0-9_-]{86}$/);
 const message=enrollmentStatusMessage(SO,{credentialId:'cred_1',browserKey:raw,at:1_793_000_000_000,nonce:String(proof.nonce)});
 assert.equal(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},kp.publicKey,decode(String(proof.signature)),new TextEncoder().encode(message)),true,'P1363 signature by the enrolled key');
 const T=statusServer([OK('pending')]);await enrollmentStatus('cred_1',{fetch:T.fetch,origin:SO,prover:p});await enrollmentStatus('cred_1',{fetch:T.fetch,origin:SO,prover:p});
 assert.notEqual(T.seen[0].proof.nonce,T.seen[1].proof.nonce,'a fresh nonce every call');
});
test('delta5 adapter (Helper2 FINAL): 200 statuses; removed/unknown is unreadable; 404 stop; 429 Retry-After; 403/5xx neutral; network',async()=>{
 const {p}=await prover();const ask=async(r:[number,unknown,string?]|'network')=>{const S=statusServer([r]);const a=await enrollmentStatus('c',{fetch:S.fetch,origin:SO,prover:p,now:()=>1_000_000});return {a,n:S.seen.length};};
 for(const st of ['pending','approved','declined','expired'])assert.deepEqual(await ask(OK(st)),{a:{status:st,checkedAt:Date.parse('2026-10-31T00:59:00.000Z')},n:1},st);
 assert.deepEqual(await ask([200,{ok:true,data:{status:'pending',checkedAt:'not a date'}}]),{a:{status:'pending'},n:1});
 for(const data of [{status:'removed'},{status:'waiting'},null,{state:'approved'}])assert.deepEqual(await ask([200,{ok:true,data}]),{a:{status:'unknown',reason:'unreadable'},n:1},JSON.stringify(data));
 assert.deepEqual(await ask([404,{ok:false,code:'ZEROOS-ENROLL-404',error:{message:'Request not found.'}}]),{a:{status:'unknown',reason:'not-found'},n:1});
 assert.deepEqual(await ask([429,{ok:false,code:'ZEROOS-ENROLL-429',error:{message:'x'}},'7']),{a:{status:'unknown',reason:'rate-limited',retryAfterMs:7000},n:1});
 assert.deepEqual(await ask([429,undefined,new Date(1_000_000+20_000).toUTCString()]),{a:{status:'unknown',reason:'rate-limited',retryAfterMs:20000},n:1},'HTTP-date Retry-After');
 for(const r of [[403,{ok:false,error:{message:'Personal request unavailable.'}}],[500,{ok:false}],[502,undefined],[404,{ok:false,code:'ZEROOS-OTHER-404'}],[404,undefined],[200,{ok:false,data:{status:'approved'}}],[200,undefined]] as [number,unknown][])
  assert.deepEqual(await ask(r),{a:{status:'unknown',reason:'unavailable'},n:1},`${r[0]} ${JSON.stringify(r[1])}: neutral, no retry`);
 assert.deepEqual(await ask('network'),{a:{status:'unknown',reason:'network'},n:1});
 assert.equal(retryAfterMs(null,0),wait.RETRY_AFTER_DEFAULT_MS);assert.equal(retryAfterMs('1',0),1000);assert.equal(retryAfterMs('60',0),60000);assert.equal(retryAfterMs('9999',0),wait.RETRY_AFTER_MAX_MS);assert.equal(retryAfterMs('soon',0),wait.RETRY_AFTER_DEFAULT_MS);
});
test('delta5 adapter (Helper2 FINAL carve-out): 401 ZEROOS-ENROLL-401 is retried ONCE with a fresh proof; a second 401 is proof-refused (neutral), never a verdict',async()=>{
 const {p}=await prover();let t=5000;
 const A=statusServer([ENROLL_401,OK('approved')]);
 assert.deepEqual((await enrollmentStatus('c',{fetch:A.fetch,origin:SO,prover:p,now:()=>t++})).status,'approved','the fresh retry answers');
 assert.equal(A.seen.length,2);assert.notEqual(A.seen[0].proof.nonce,A.seen[1].proof.nonce,'fresh nonce');assert.notEqual(A.seen[0].proof.signature,A.seen[1].proof.signature,'fresh signature');assert.notEqual(A.seen[0].proof.at,A.seen[1].proof.at,'fresh at');
 const B=statusServer([ENROLL_401]);
 assert.deepEqual(await enrollmentStatus('c',{fetch:B.fetch,origin:SO,prover:p}),{status:'unknown',reason:'proof-refused'});assert.equal(B.seen.length,2,'retried once, not more');
});

// ---- (2) the wait: every 5 s while visible, backoff 5/10/20/30 s, exact Retry-After ----
function timers(){let fn:(()=>void)|null=null;return {t:{setInterval(f:()=>void){fn=f;return 1;},clearInterval(){fn=null;}},fire(){fn?.();},get on(){return fn!==null;}};}
const flush=()=>new Promise(r=>setTimeout(r,0));
test('delta5 wait (Helper2 FINAL): asks at once, then every 5 s, only while the page is visible; Check again works while hidden',async()=>{
 const T=timers();let now=0,n=0,shown=true;
 const w=startApprovalWait({credentialId:'c',timers:T.t,now:()=>now,visible:()=>shown,onEnd:()=>{},check:async()=>{n++;return {status:'pending'};}});
 await flush();assert.equal(n,1,'at once');
 now=4999;T.fire();await flush();assert.equal(n,1,'not before 5 s');now=5000;T.fire();await flush();assert.equal(n,2,'at 5 s');assert.equal(wait.WAIT_POLL_MS,5000);
 shown=false;now=20000;T.fire();await flush();assert.equal(n,2,'hidden: no automatic check');
 assert.equal(await w.checkNow(),true);assert.equal(n,3,'Check again while hidden');
 shown=true;now=24999;T.fire();await flush();assert.equal(n,3);now=25000;T.fire();await flush();assert.equal(n,4,'visible again: due checks resume');w();
});
test('delta5 wait (Helper2 FINAL): failures back off 5, 10, 20, 30, 30 s; a pending answer resets to 5 s; never a verdict',async()=>{
 const T=timers(),ends:string[]=[],still:string[]=[];let now=0;const at:number[]=[];let answers:wait.StatusAnswer[]=[];
 startApprovalWait({credentialId:'c',timers:T.t,now:()=>now,onEnd:s=>ends.push(s),onStill:s=>still.push(s.reason),check:async()=>{at.push(now);return answers.shift()??{status:'unknown',reason:'network'};}});
 await flush();for(now=0;now<=100000;now+=250){T.fire();await flush();}
 assert.deepEqual(at,[0,5000,15000,35000,65000,95000]);assert.deepEqual(ends,[]);assert.ok(still.every(r=>r==='network'));
 answers=[{status:'pending'}];for(;now<=126000;now+=250){T.fire();await flush();}
 assert.deepEqual(at.slice(6),[125000],'next check 30 s later answers pending');answers=[{status:'unknown',reason:'unavailable'}];
 for(;now<=131000;now+=250){T.fire();await flush();}assert.equal(at.at(-1),130000,'pending reset the poll to 5 s');
 for(;now<=136000;now+=250){T.fire();await flush();}assert.equal(at.at(-1),135000,'after a reset the backoff starts at 5 s again');
 for(const reason of ['proof-refused','unavailable','unreadable'] as const){const U=timers(),e:string[]=[];startApprovalWait({credentialId:'c',timers:U.t,onEnd:s=>e.push(s),check:async()=>({status:'unknown',reason})});await flush();assert.deepEqual(e,[],reason);}
});
test('delta5 wait: 429 pauses automatic checks and Check again until exactly Retry-After; then both work again',async()=>{
 const T=timers(),still:{reason:string;manual:boolean;retryUntil:number}[]=[],ends:string[]=[];let now=0,n=0;
 const answers:wait.StatusAnswer[]=[{status:'unknown',reason:'rate-limited',retryAfterMs:7000},{status:'pending'},{status:'pending'}];
 const w=startApprovalWait({credentialId:'c',timers:T.t,now:()=>now,onEnd:s=>ends.push(s),onStill:s=>still.push(s),check:async()=>answers[n++]??{status:'pending'}});
 await flush();assert.equal(n,1);assert.deepEqual(still[0],{reason:'rate-limited',manual:false,retryUntil:7000,line:wait.STILL_WAITING_LINE});assert.equal(w.retryUntil(),7000);assert.equal(w.nextAt(),7000);
 now=6999;T.fire();await flush();assert.equal(n,1,'no automatic check before Retry-After');assert.equal(await w.checkNow(),false,'Check again refused before Retry-After');assert.equal(n,1);
 now=7000;T.fire();await flush();assert.equal(n,2,'automatic check exactly at Retry-After');
 assert.equal(await w.checkNow(),true);assert.equal(n,3);assert.deepEqual(still.at(-1),{reason:'pending',manual:true,retryUntil:7000,line:wait.STILL_WAITING_LINE});assert.deepEqual(ends,[]);w();
});
test('delta5 wait: 404 stops automatic checks, keeps waiting, Check again still asks; an error is unknown, never a verdict',async()=>{
 const T=timers(),still:string[]=[],ends:string[]=[];let n=0,now=0;
 const w=startApprovalWait({credentialId:'c',timers:T.t,now:()=>now,onEnd:s=>ends.push(s),onStill:s=>still.push(s.reason),check:async()=>{n++;return n===1?{status:'unknown',reason:'not-found'}:n===2?{status:'pending'}:{status:'approved'};}});
 await flush();assert.deepEqual(still,['not-found']);for(now=0;now<=60000;now+=5000){T.fire();await flush();}assert.equal(n,1,'404: no automatic checks');
 assert.equal(await w.checkNow(),true);assert.deepEqual(still,['not-found','pending']);assert.equal(await w.checkNow(),true);assert.deepEqual(ends,['approved'],'Check again can still find the approval');
 const U=timers(),u:string[]=[],ue:string[]=[];startApprovalWait({credentialId:'c',timers:U.t,onEnd:s=>ue.push(s),onStill:s=>u.push(s.reason),check:async()=>{throw Error('net');}});await flush();
 assert.deepEqual(u,['unknown']);assert.deepEqual(ue,[]);
});
test('delta5 copy: the waiting line and the button are neutral',()=>{
 assert.equal(STILL_WAITING_LINE,'Still waiting for approval on the Mac.');assert.equal(CHECK_AGAIN_LABEL,'Check again');
 for(const t of [STILL_WAITING_LINE,CHECK_AGAIN_LABEL,GENERIC_FAILURE_COPY])assert.doesNotMatch(t,/Owner|Studio|zeroos\.app|zeroosphone\.app|expired|not approved/i,t);
 assert.equal(GENERIC_FAILURE_COPY,'Something went wrong. Try again.');
});

// ---- through the real personal/main.ts ----
const {transform}=createRequire(import.meta.url)('esbuild') as {transform:(code:string,options:{loader:'ts';format:'iife'})=>Promise<{code:string}>};
const compiled=(async()=>{const source=(await fs.readFile(new URL('../personal/main.ts',import.meta.url),'utf8')).replace(/^import .*?;\n/gm,'');return (await transform(source,{loader:'ts',format:'iife'})).code;})();
const ORIGIN='https://zeroos.home.arpa:8443',RP_ID='zeroos.home.arpa';
const SIGN_IN_AGAIN='Access was not accepted. Sign in again.';
const IDENTITY_401={ok:false,error:{code:'ZEROOS-IDENTITY-001',message:'Sign in again.'}};
const MGMT={version:1,grantRevision:1,actions:['users.list','users.invite','users.approve','users.decline','users.block','users.revoke-sessions','users.cancel']};
type Idb={resume:null|{sessionId:string};credentialId?:string;pending:unknown;cleared:number};
type Srv={live:Set<string>;calls:string[];next:number;override:Map<string,[number,unknown]|'network'>;context:Record<string,unknown>;finishExpiresAt:()=>unknown;status:[number,unknown,Record<string,string>?][];statusSeen:{url:string;init:RequestInit}[]};
const newIdb=():Idb=>({resume:null,pending:null,cleared:0});
const newSrv=():Srv=>({live:new Set(),calls:[],next:1,override:new Map(),context:{},finishExpiresAt:()=>new Date(Date.now()+900000).toISOString(),status:[[403,{ok:false,error:{message:'Personal request unavailable.'}}]],statusSeen:[]});
function installFetch(s:Srv){
 const json=(status:number,body:unknown,headers:Record<string,string>={})=>new Response(typeof body==='string'?body:JSON.stringify(body),{status,headers:{'Content-Type':'application/json',...headers}});
 globalThis.fetch=(async(input:string,init:RequestInit)=>{
  const u=new URL(input);if(u.origin!==ORIGIN)throw Error('no live network');const target=u.pathname+u.search;s.calls.push(`${init.method} ${target}`);
  if(target==='/enroll/begin')return json(200,{ok:true,data:{challenge:base64url(new Uint8Array(32).fill(7)),userHandle:base64url(new Uint8Array(32).fill(9)),id:'attempt',origin:ORIGIN,rpId:RP_ID,expiresAt:Date.now()+120000}});
  if(target==='/enroll/finish')return json(200,{ok:true,data:{id:'credential',readBack:'a'.repeat(64),expiresAt:s.finishExpiresAt()}});
  if(target==='/login/begin')return json(200,{ok:true,data:{id:'c'+s.calls.length,challenge:'AAAA',origin:ORIGIN,rpId:RP_ID,expiresAt:Date.now()+120000}});
  // Helper2 FINAL status route (served here only for the real-adapter page tests); it never carries X-Zeroos-Proof.
  if(u.pathname==='/enrollment/status'){s.statusSeen.push({url:input,init});const r=s.status.length>1?s.status.shift()!:s.status[0];return json(r[0],r[1],r[2]);}
  if(target==='/login/finish'){const id='s_'+String(s.next++).padStart(12,'0');s.live.add(id);return json(200,{ok:true,data:{sessionId:id,expiresAt:Date.now()+3600000}});}
  const proof=JSON.parse(Buffer.from(String((init.headers as Record<string,string>)['X-Zeroos-Proof']),'base64url').toString()) as {sessionId:string};
  const o=s.override.get(`${init.method} ${target}`);if(o==='network')throw new TypeError('Load failed');if(o)return json(o[0],o[1]);
  if(!s.live.has(proof.sessionId))return json(401,IDENTITY_401); // Helper1 final (01:22): dead session or bad proof -> 401 ZEROOS-IDENTITY-001
  if(target==='/context'||target==='/context?activity=user')return json(200,{ok:true,data:{principal:'person_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',label:'Personal',sessionId:proof.sessionId,repliesAvailable:false,...s.context}});
  if(target==='/conversations?access=user')return json(200,{ok:true,data:{workspace:{conversations:[],revision:1}}});
  if(target==='/projects')return json(200,{ok:true,data:{projects:[],revision:1}});
  if(target==='/logout'){s.live.delete(proof.sessionId);return json(200,{ok:true});}
  return json(403,{ok:false,error:{message:'Personal request unavailable.'}});
 }) as typeof fetch;
}
type N={id:string;tag:string;value:string;textContent:string;dataset:Record<string,string>;hidden:boolean;disabled:boolean;open:boolean;type?:string;children:N[];onclick?:()=>void;[k:string]:unknown};
type Opts={status?:()=>Promise<wait.StatusAnswer>;real?:boolean;offset?:{ms:number};hash?:string};
async function boot(s:Srv,idb:Idb,o:Opts={}){
 installFetch(s);
 const nodes=new Map<string,N>(),created:N[]=[];
 const mk=(id='',tag='div'):N=>{const n:N={id,tag,value:'',textContent:'',dataset:{},hidden:id==='approval'||id==='continue'||id==='content',disabled:false,open:false,children:[],scrollIntoView(){},replaceChildren(){},append(c:N){n.children.push(c);},add(){},setAttribute(){},addEventListener(){},querySelectorAll:()=>[],focus(){}};return n;};
 const node=(id:string)=>{let n=nodes.get(id);if(!n){n=mk(id,['login','logout','reload','enroll','continue','create-project','create-text'].includes(id)?'button':'div');nodes.set(id,n);}return n;};
 const buttons=()=>[...['login','logout','reload','enroll','continue','create-project'].map(node),...created.filter(n=>n.tag==='button')];
 const credentials={
  create:async()=>({id:'credential',rawId:new Uint8Array([1,2,3]).buffer,getClientExtensionResults:()=>({}),response:{clientDataJSON:new ArrayBuffer(1),attestationObject:new ArrayBuffer(1),getTransports:()=>['internal']}}),
  get:async()=>({id:'cred',rawId:new ArrayBuffer(1),getClientExtensionResults:()=>({}),response:{clientDataJSON:new ArrayBuffer(1),authenticatorData:new ArrayBuffer(1),signature:new ArrayBuffer(1),userHandle:null}})};
 const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair;
 const browserIdentity=async()=>({key,credentialId:idb.credentialId,readResume:async()=>idb.resume,rememberSession:async(id:string)=>{idb.resume={sessionId:id};},forgetSession:async(id:string)=>{if(idb.resume?.sessionId===id)idb.resume=null;},saveCredential:async(id:string)=>{idb.credentialId=id;},
  savePendingApproval:async(p:unknown)=>{const v=pendingApprovalOf(p);if(!v)throw Error('Invalid pending approval');idb.pending=v;},readPendingApproval:async()=>pendingApprovalOf(idb.pending),clearPendingApproval:async()=>{idb.pending=null;idb.cleared++;}});
 const statusCalls:string[]=[],ticks:(()=>void)[]=[],mgmt:unknown[]=[];let continued=0;
 const offset=o.offset??{ms:0};
 const ctx=vm.createContext({document:{getElementById:(id:string)=>node(id),createElement:(tag:string)=>{const n=mk('',tag);created.push(n);return n;},querySelectorAll:(sel:string)=>sel==='button'?buttons():sel==='meta[name="zeroos-personal-origin"]'?[{getAttribute:(name:string)=>name==='content'?ORIGIN:null}]:[],addEventListener(){},visibilityState:'visible'},
  window:{addEventListener(){}},location:{origin:ORIGIN,hostname:RP_ID,hash:o.hash??'',pathname:'/',search:''},history:{replaceState(){}},
  createPersonalUsersAccessApi:()=>({}),mountPersonalUsersAccess:()=>({setContext(m:unknown){mgmt.push(m);},sync(){}}),SESSION_POLICY_COPY:'policy',
  consumeInvitationFragment:o.hash?()=> 'A'.repeat(43):consumeInvitationFragment,comparisonCode,enrollmentAccountName,clientDeviceLabel,featuresOf,mountPhone:()=>({setContext(){},setUnreachable(){},sync(){}}),parseContext,
  completionFromSnapshot:()=>null,savedCompletion:()=>null,PRODUCT05_COPY:{},PRODUCT05_SETTLED_MEMORY:{},
  navigator:{credentials},Option:class{},Date,Error,console,PersonalClient,ceremonyMatchesPage,pageAuthorityOrigin,PersonalReplyError,PersonalRequestError,browserIdentity,base64url,decode,excludeCredentialOptions,crypto,
  setTimeout,clearTimeout,setInterval:(fn:()=>void)=>{ticks.push(fn);return ticks.length;},clearInterval:()=>{},Promise,Map,Set,Array,JSON,Object,String,Number,Boolean,Math,
  APPROVED_LINE:wait.APPROVED_LINE,CONTINUE_LINE:wait.CONTINUE_LINE,DECLINED_LINE:wait.DECLINED_LINE,EXPIRED_LINE:wait.EXPIRED_LINE,STILL_WAITING_LINE,CHECK_AGAIN_LABEL,
  fetch:(u:string,i:RequestInit)=>globalThis.fetch(u,i),browserKeyProver,enrollmentStatus:async(h:string,io:wait.StatusIo)=>{statusCalls.push(h);return o.real?enrollmentStatus(h,io):o.status?o.status():{status:'pending'};},
  startApprovalWait:(w:wait.ApprovalWait)=>startApprovalWait({...w,now:()=>Date.now()+offset.ms}),continueAfterApproval:async()=>{continued++;}});
 vm.runInContext(await compiled,ctx);
 const settle=async()=>{for(let i=0;i<60;i++){await new Promise(r=>setTimeout(r,5));if(!node('login').disabled||!node('content').hidden)break;}for(let i=0;i<40;i++)await new Promise(r=>setImmediate(r));};
 await settle();
 const click=async(n:N)=>{n.onclick!();await new Promise(r=>setTimeout(r,20));await settle();};
 const checkAgain=()=>created.find(n=>n.id==='check-again');
 const enroll=async()=>{node('invitation').value='A'.repeat(43);await click(node('enroll'));};
 const tick=async()=>{ticks.at(-1)?.();await settle();};
 const doc=ctx.document as {visibilityState:string};
 return {hide:(hidden:boolean)=>{doc.visibilityState=hidden?'hidden':'visible';},node,click,enroll,checkAgain,tick,statusCalls,mgmt,key,continued:()=>continued,status:()=>node('status').textContent};
}
const waiting=(p:Awaited<ReturnType<typeof boot>>,label:string)=>{assert.equal(p.node('approval').hidden,false,label+': wait screen shown');assert.equal(p.node('signin').hidden,true,label+': no Use passkey');if(/404/.test(label)&&p.status()===wait.NOT_FOUND_LINE)return; /* A 02:13: the 404 ZEROOS-ENROLL-404 line is the server's answer, ruled by A */ assert.doesNotMatch(p.status(),UNKNOWN_IS_NOT_A_VERDICT,label);};

test('delta5 page M-2: after Create passkey, Check again sits on the wait screen and re-runs the status check with neutral copy',async()=>{
 const p=await boot(newSrv(),newIdb());await p.enroll();
 const b=p.checkAgain();assert.ok(b,'Check again exists');assert.equal(b.textContent,'Check again');assert.equal(b.tag,'button');
 assert.ok(p.node('approval').children.includes(b),'inside #approval (hidden with it)');
 assert.equal(p.status(),'Passkey created. Account: Account name unavailable on Unknown sign-in. Waiting for approval on the Mac.');assert.deepEqual(p.statusCalls,['credential'],'first check at once');
 waiting(p,'enrolled');assert.equal(b.disabled,false);
 await p.click(b);assert.deepEqual(p.statusCalls,['credential','credential'],'Check again asks again');assert.equal(p.status(),STILL_WAITING_LINE);waiting(p,'after Check again');
 await p.tick();assert.equal(p.status(),STILL_WAITING_LINE,'a plain pending tick keeps the line');
});
test('delta5 page M-2 / X C-6: an hour past the review time the page has no local expiry: pending keeps its line, asks every 5 s (the server decides), Check again still asks',async()=>{
 const offset={ms:0};const p=await boot(newSrv(),newIdb(),{offset});await p.enroll();
 offset.ms=3_600_000;await p.tick();
 assert.equal(p.status(),'Passkey created. Account: Account name unavailable on Unknown sign-in. Waiting for approval on the Mac.','pending: nothing changes on this phone\'s clock');waiting(p,'past review time');const n=p.statusCalls.length;
 await p.tick();assert.equal(p.statusCalls.length,n,'not again before 5 s');
 offset.ms+=5000;await p.tick();assert.equal(p.statusCalls.length,n+1,'Helper2 FINAL: automatic checks continue');waiting(p,'still past review time');
 await p.click(p.checkAgain()!);assert.equal(p.statusCalls.length,n+2);waiting(p,'Check again after review time');
});
test('delta5 page (Helper2 429): honors Retry-After, keeps the neutral copy, disables Check again briefly',async()=>{
 let next:wait.StatusAnswer={status:'pending'};const p=await boot(newSrv(),newIdb(),{status:async()=>next});await p.enroll();
 next={status:'unknown',reason:'rate-limited',retryAfterMs:150};const b=p.checkAgain()!;await p.click(b);
 assert.equal(p.status(),STILL_WAITING_LINE);waiting(p,'429');assert.equal(b.disabled,true,'Check again disabled during Retry-After');
 const n=p.statusCalls.length;next={status:'pending'};b.onclick!();await p.tick();assert.equal(p.statusCalls.length,n,'no request during Retry-After (click or tick)');
 await new Promise(r=>setTimeout(r,260));assert.equal(b.disabled,false,'enabled again after Retry-After');
 await p.click(b);assert.equal(p.statusCalls.length,n+1);waiting(p,'after Retry-After');
});
test('delta5 page (Helper2 404, A 01:59): the not-known line with Check again; automatic checks stop',async()=>{
 let next:wait.StatusAnswer={status:'unknown',reason:'not-found'};const p=await boot(newSrv(),newIdb(),{status:async()=>next});await p.enroll();
 assert.equal(p.status(),'This request is no longer available. Ask the Mac admin to invite you again.');waiting(p,'404');const b=p.checkAgain()!;assert.equal(b.disabled,false,'Check again offered');
 const n=p.statusCalls.length;await p.tick();assert.equal(p.statusCalls.length,n,'no automatic check after a 404');
 next={status:'approved'};await p.click(b);assert.equal(p.continued(),1,'Check again finds the approval and continues');assert.equal(p.node('approval').hidden,true);
});
test('delta5 page L-3: a reload while pending keeps Use passkey hidden and the neutral wait (with Check again)',async()=>{
 const s=newSrv(),idb=newIdb();const a=await boot(s,idb);await a.enroll();
 assert.deepEqual(Object.keys(idb.pending as object).sort(),['code','credentialId','reviewBy']);assert.equal((idb.pending as {credentialId:string}).credentialId,'credential');
 const code=(idb.pending as {code:string}).code;assert.doesNotMatch(JSON.stringify(idb.pending),/a{64}/,'the raw read-back is not stored');
 const b=await boot(s,idb);
 waiting(b,'after reload');assert.equal(b.status(),STILL_WAITING_LINE);assert.ok(b.node('readback').textContent.startsWith(code+' · Review by '));
 assert.ok(b.checkAgain(),'Check again after reload');assert.deepEqual(b.statusCalls,['credential'],'the wait resumes');
});
test('delta5 page L-3: the saved wait is dropped on approval, for another credential, and when a device link is opened',async()=>{
 const s=newSrv();
 {const idb=newIdb();let next:wait.StatusAnswer={status:'pending'};const a=await boot(s,idb,{status:async()=>next});await a.enroll();next={status:'approved'};await a.click(a.checkAgain()!);
  assert.equal(idb.pending,null,'approved: forgotten');const b=await boot(s,idb);assert.equal(b.node('signin').hidden,false,'approved then reloaded: sign-in shown');}
 {const idb=newIdb();const a=await boot(s,idb);await a.enroll();idb.credentialId='another';const b=await boot(s,idb);
  assert.equal(b.node('signin').hidden,false,'another credential: sign-in shown');assert.equal(b.node('approval').hidden,true);assert.equal(idb.pending,null);}
 {const idb=newIdb();const a=await boot(s,idb);await a.enroll();const b=await boot(s,idb,{hash:'#invite'});
  assert.equal(b.node('signin').hidden,false,'device link opened: sign-in and enrollment shown');assert.equal(idb.pending,null);}
});

// ---- Helper2 FINAL through the real adapter and the real page: the ENROLL-401 carve-out ----
const proofOf=(x:{init:RequestInit})=>JSON.parse(Buffer.from(String((x.init.headers as Record<string,string>)['x-zeroos-enrollment']),'base64url').toString('utf8')) as Record<string,string|number>;
test('delta5 page (Helper2 FINAL carve-out): 401 ZEROOS-ENROLL-401 on /enrollment/status does NOT sign out: one fresh retry, then the neutral wait with Check again',async()=>{
 const s=newSrv(),idb=newIdb();s.status=[ENROLL_401];const p=await boot(s,idb,{real:true});await p.enroll();
 assert.equal(s.statusSeen.length,2,'the first check is retried once');
 const [a,b]=s.statusSeen.map(proofOf);assert.notEqual(a.nonce,b.nonce);assert.notEqual(a.signature,b.signature);
 for(const x of s.statusSeen){assert.equal(x.url,ORIGIN+'/enrollment/status');assert.equal(x.init.method,'GET');assert.equal(x.init.credentials,'omit');assert.equal(x.init.body,undefined);
  assert.equal((x.init.headers as Record<string,string>)['X-Zeroos-Proof'],undefined,'no session proof');}
 const raw=base64url(new Uint8Array(await crypto.subtle.exportKey('raw',p.key.publicKey)));assert.equal(a.browserKey,raw,'the enrolled browser key');assert.equal(a.credentialId,'credential','the /enroll/finish id');
 assert.equal(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},p.key.publicKey,decode(String(b.signature)),new TextEncoder().encode(enrollmentStatusMessage(ORIGIN,{credentialId:'credential',browserKey:raw,at:Number(b.at),nonce:String(b.nonce)}))),true);
 waiting(p,'ENROLL-401');assert.notEqual(p.status(),SIGN_IN_AGAIN,'not signed out');assert.equal(p.status(),STILL_WAITING_LINE);
 assert.equal((idb.pending as {credentialId?:string}|null)?.credentialId,'credential','the kept waiting record stays');assert.ok(!s.calls.includes('POST /logout'));
 const b2=p.checkAgain()!;assert.equal(b2.disabled,false,'Check again offered');
 s.status=[OK('approved')];await p.click(b2);assert.equal(s.statusSeen.length,3);assert.equal(p.continued(),1,'approved: continue to passkey sign-in');assert.equal(p.node('approval').hidden,true);
});
test('delta5 page (Helper2 FINAL): the route refused (403 until Helper1 hunks) and 404 keep the neutral wait; declined/expired only from the server',async()=>{
 {const s=newSrv(),idb=newIdb();const p=await boot(s,idb,{real:true});await p.enroll();assert.equal(s.statusSeen.length,1,'403: no retry');waiting(p,'403');assert.equal(p.status(),STILL_WAITING_LINE);assert.notEqual(p.status(),FORBIDDEN_COPY);assert.ok(idb.pending);}
 {const s=newSrv(),idb=newIdb();s.status=[[404,{ok:false,code:'ZEROOS-ENROLL-404',error:{message:'Request not found.'}}]];const p=await boot(s,idb,{real:true});await p.enroll();waiting(p,'404');assert.equal(p.status(),wait.NOT_FOUND_LINE);assert.ok(p.checkAgain());}
 for(const [st,line] of [['declined',wait.DECLINED_LINE],['expired',wait.EXPIRED_LINE]] as const){const s=newSrv(),idb=newIdb();s.status=[OK(st)];const p=await boot(s,idb,{real:true});await p.enroll();
  assert.equal(p.status(),line,st);assert.equal(p.node('approval').hidden,true);assert.equal(p.node('signin').hidden,false);assert.equal(idb.pending,null);}
});

// ---- (3a) X-M5: management only from the parsed projection (Super flag exactly true) ----
async function signedIn(context:Record<string,unknown>){
 const s=newSrv(),idb=newIdb();idb.credentialId='cred';s.context=context;const p=await boot(s,idb);await p.click(p.node('login'));
 assert.equal(p.node('content').hidden,false,'signed in');return {s,p,idb};
}
for(const [name,cap] of [['missing',{}],['super false',{capabilities:{super:false}}],['super "true"',{capabilities:{super:'true'}}],['capabilities empty',{capabilities:{}}],['top-level super',{super:true}]] as const)
 test(`delta5 page X-M5: management stays hidden while the Super flag is ${name}, even when /context sends a management block`,async()=>{
  const {p}=await signedIn({management:MGMT,...cap});
  assert.ok(p.mgmt.length>0);assert.equal(p.mgmt.at(-1),null,'the shared management view gets nothing');
  assert.ok(p.mgmt.every(m=>m===null));
 });
test('delta5 page X-M5: with capabilities.super exactly true the parsed management projection reaches the view',async()=>{
 const {p}=await signedIn({management:MGMT,capabilities:{super:true}});
 assert.deepEqual(p.mgmt.at(-1),MGMT);
});

// ---- (3b) L-2: generic failures are not "no access" ----
for(const [name,o] of [['500',[500,{ok:false,error:{message:'internal'}}]],['503',[503,'{']],['409',[409,{ok:false}]],['network','network']] as const)
 test(`delta5 page L-2: a ${name} on a signed read shows the generic copy, not the no-access text, and keeps the session`,async()=>{
  const {s,p,idb}=await signedIn({});s.override.set('GET /projects',o as [number,unknown]|'network');await p.click(p.node('reload'));
  assert.equal(p.status(),GENERIC_FAILURE_COPY);assert.notEqual(p.status(),FORBIDDEN_COPY);assert.equal(idb.resume?.sessionId,'s_000000000001','session kept');
 });
test('delta5 page L-2: a 403 still says no access',async()=>{
 const {s,p}=await signedIn({});s.override.set('GET /projects',[403,{ok:false,error:{code:'ZEROOS-RB3-403',message:'x'}}]);await p.click(p.node('reload'));assert.equal(p.status(),FORBIDDEN_COPY);
});

// ---- Helper1 final name: 401 ZEROOS-IDENTITY-001 (dead session or bad proof) signs out on /context and on other routes ----
test('delta5 page: 401 ZEROOS-IDENTITY-001 on GET /context (Refresh) signs out and forgets the remembered sign-in',async()=>{
 const {s,p,idb}=await signedIn({});s.override.set('GET /context',[401,IDENTITY_401]);s.override.set('GET /context?activity=user',[401,IDENTITY_401]);await p.click(p.node('reload'));
 assert.ok(s.calls.includes('GET /context?activity=user'),'Refresh asked /context');
 assert.equal(p.status(),SIGN_IN_AGAIN);assert.equal(p.node('content').hidden,true);assert.equal(idb.resume,null);
});
test('delta5 page: 401 ZEROOS-IDENTITY-001 on GET /context at load (remembered sign-in) is forgotten',async()=>{
 const s=newSrv(),idb=newIdb();idb.credentialId='cred';idb.resume={sessionId:'s_STALEsession'};const p=await boot(s,idb);
 assert.ok(s.calls.some(c=>c.startsWith('GET /context')),'context was asked');assert.equal(idb.resume,null);assert.equal(p.node('content').hidden,true);assert.ok(!s.calls.includes('POST /logout'));
});
test('delta5 page: 401 ZEROOS-IDENTITY-001 on GET /projects (another route, bad proof) signs out',async()=>{
 const {s,p,idb}=await signedIn({});s.override.set('GET /projects',[401,IDENTITY_401]);await p.click(p.node('reload'));
 assert.equal(p.status(),SIGN_IN_AGAIN);assert.equal(p.node('content').hidden,true);assert.equal(idb.resume,null);
});

test('delta5 L-3 (X C-6): the kept record is exactly {credentialId, code} plus an optional display-only reviewBy; no expiresAt; anything else reads as no record', () => {
 const ok={credentialId:'cred_A-1',code:'1234-5678',reviewBy:1_800_000_000_000},bare={credentialId:ok.credentialId,code:ok.code};
 assert.deepEqual(pendingApprovalOf(ok),ok);assert.deepEqual(pendingApprovalOf(bare),bare);
 for(const bad of [null,undefined,'x',[ok],{},{...ok,readBack:'raw'},{...bare,expiresAt:1_800_000_000_000},{...ok,expiresAt:1},{...ok,status:'pending'},
  {...ok,credentialId:'bad id'},{...ok,credentialId:''},{...ok,code:''},{...ok,code:'x'.repeat(65)},{...ok,reviewBy:'1'},{...ok,reviewBy:Number.NaN},{...ok,reviewBy:Infinity},{...ok,reviewBy:-1}])
  assert.equal(pendingApprovalOf(bad),null,JSON.stringify(bad));
});

// ---- X delta6 review C-1..C-8 (A 01:59): status names, no local expiry, the Date.parse NaN bug, clock/404/503 copy, visibility ----
test('C-1/C-2: the answer carries `status` (never `state`) and only status + checkedAt are read; extra members (expiresAt) change nothing',async()=>{
 const {p}=await prover();const S=statusServer([[200,{ok:true,data:{status:'pending',checkedAt:'2026-10-31T00:59:00.000Z',expiresAt:'2000-01-01T00:00:00.000Z',state:'expired'}}]]);
 const a=await enrollmentStatus('c',{fetch:S.fetch,origin:SO,prover:p});assert.deepEqual(a,{status:'pending',checkedAt:Date.parse('2026-10-31T00:59:00.000Z')});
 assert.equal('state' in a,false);assert.equal(Object.keys(wait).some(k=>/state|expiresAt/i.test(k)),false,'no state/expiresAt export names');
});
test('C-6: an invalid checkedAt (non-ISO, number, null, object, missing) never crashes and never makes expired',async()=>{
 for(const checkedAt of ['not a date','2026-13-45T99:99:99Z',1_793_000_000_000,Number.NaN,null,{},[],undefined]){
  let a;assert.doesNotThrow(()=>{a=wait.readEnrollmentStatus(200,{ok:true,data:{status:'pending',checkedAt}},null,0);},String(checkedAt));
  assert.deepEqual(a,{status:'pending'},JSON.stringify(checkedAt)??'undefined');
 }
 const T=timers(),ends:string[]=[];let now=0;startApprovalWait({credentialId:'c',timers:T.t,now:()=>now,onEnd:s=>ends.push(s),check:async()=>wait.readEnrollmentStatus(200,{ok:true,data:{status:'pending',checkedAt:'garbage'}},null,now)});
 for(;now<=86_400_000;now+=60_000){T.fire();await flush();}assert.deepEqual(ends,[],'a day of pending with a bad checkedAt: never ends, never expired');
});
test('C-6: no local expiry: a wait with no server verdict runs for days; only the server status expired ends it as expired',async()=>{
 const T=timers(),ends:string[]=[],stills:string[]=[];let now=0,n=0;
 const w=startApprovalWait({credentialId:'c',timers:T.t,now:()=>now,onEnd:s=>ends.push(s),onStill:s=>stills.push(s.reason),check:async()=>{n++;return n<300?'pending':'expired';}});
 for(;now<=4*86_400_000&&ends.length===0;now+=900_000){T.fire();await flush();}
 assert.ok(n>=300&&now>3*86_400_000,'kept asking for 3 days');assert.deepEqual(ends,['expired'],'expired only from the server');assert.ok(stills.every(r=>r==='pending'));w();
});
test('C-6 page: /enroll/finish expiresAt as a count (ms) or ISO shows "Review by" and keeps the record; an unreadable one shows the code alone, keeps the record, never "Invalid Date" or expired',async()=>{
 for(const [label,value,shown] of [['count',Date.now()+900000,true],['ISO',new Date(Date.now()+900000).toISOString(),true],['garbage','soon',false],['null',null,false],['past count',Date.now()-3_600_000,true]] as const){
  const s=newSrv(),idb=newIdb();s.finishExpiresAt=()=>value;const p=await boot(s,idb);await p.enroll();
  waiting(p,label);assert.equal(p.status(),'Passkey created. Account: Account name unavailable on Unknown sign-in. Waiting for approval on the Mac.',label);
  const rb=p.node('readback').textContent;assert.doesNotMatch(rb,/Invalid Date|NaN/,label);assert.equal(rb.includes(' · Review by '),shown,label+': '+rb);
  assert.ok(idb.pending,label+': kept for a reload');assert.equal('expiresAt' in (idb.pending as object),false,label);
  await p.tick();waiting(p,label+' after a tick');assert.notEqual(p.status(),wait.EXPIRED_LINE);
 }
});
test('C-4 adapter (X B-3 final): a 401 is re-signed and retried ONCE; a Date more than 300 s off on the retry is clock, else proof-refused',async()=>{
 const {p}=await prover();const at=1_793_000_000_000,date=(ms:number)=>new Date(at+ms).toUTCString();
 for(const off of [301_000,-301_000,3_600_000]){const S=statusServer([[401,ENROLL_401[1],undefined,date(off)],OK('approved')]);
  assert.equal((await enrollmentStatus('c',{fetch:S.fetch,origin:SO,prover:p,now:()=>at})).status,'approved',String(off));assert.equal(S.seen.length,2,'a stale proof (e.g. a suspended tab) is fixed by a fresh one');
  assert.notEqual(S.seen[0].proof.nonce,S.seen[1].proof.nonce,'fresh proof');
  const B=statusServer([[401,ENROLL_401[1],undefined,date(off)],[401,ENROLL_401[1],undefined,date(off)],OK('approved')]);
  assert.deepEqual(await enrollmentStatus('c',{fetch:B.fetch,origin:SO,prover:p,now:()=>at}),{status:'unknown',reason:'clock'},String(off));assert.equal(B.seen.length,2,'retried once only');}
 for(const d of [date(299_000),date(-299_000),'not a date',undefined]){const S=statusServer([[401,ENROLL_401[1],undefined,d],OK('approved')]);
  assert.equal((await enrollmentStatus('c',{fetch:S.fetch,origin:SO,prover:p,now:()=>at})).status,'approved',String(d));assert.equal(S.seen.length,2,'retried once');
  const B=statusServer([[401,ENROLL_401[1],undefined,d],[401,ENROLL_401[1],undefined,d],OK('approved')]);
  assert.deepEqual(await enrollmentStatus('c',{fetch:B.fetch,origin:SO,prover:p,now:()=>at}),{status:'unknown',reason:'proof-refused'},String(d));assert.equal(B.seen.length,2);}
 const B=statusServer([[401,ENROLL_401[1],undefined,date(1000)],[401,ENROLL_401[1],undefined,date(400_000)]]);
 assert.deepEqual(await enrollmentStatus('c',{fetch:B.fetch,origin:SO,prover:p,now:()=>at}),{status:'unknown',reason:'clock'},'the retry can still detect the clock');
 assert.equal(wait.clockSkewed(null,at),false);assert.equal(wait.clockSkewed(date(300_000),at),false,'exactly 300 s is fresh');assert.equal(wait.clockSkewed(date(301_000),at),true);
});
test('C-4 adapter (Helper1 r3 33ea715, X B-3 final): 401 ZEROOS-ENROLL-401-CLOCK is re-signed and retried once; CLOCK again is clock even when the whole-second Date reads under 300 s off; it never signs out (no cookie)',async()=>{
 const {p}=await prover();const at=1_793_000_000_400;const CLOCK={ok:false,code:'ZEROOS-ENROLL-401-CLOCK',error:{message:"Check this phone's clock."}};
 // the server judged the proof stale (> 300 s); its whole-second Date may read just under 300 s from `at`, or be missing
 for(const d of [new Date(at+300_500).toUTCString(),new Date(at+299_900).toUTCString(),undefined]){
  const S=statusServer([[401,CLOCK,undefined,d],OK('approved')]);
  assert.equal((await enrollmentStatus('c',{fetch:S.fetch,origin:SO,prover:p,now:()=>at})).status,'approved',String(d));assert.equal(S.seen.length,2,'retried once with a fresh proof');
  const B=statusServer([[401,CLOCK,undefined,d],[401,CLOCK,undefined,d],OK('approved')]);
  assert.deepEqual(await enrollmentStatus('c',{fetch:B.fetch,origin:SO,prover:p,now:()=>at}),{status:'unknown',reason:'clock'},String(d));assert.equal(B.seen.length,2,'once only');
  for(const x of B.seen)assert.equal(x.init.credentials,'omit');}
 assert.equal(wait.ENROLL_CLOCK_CODE,'ZEROOS-ENROLL-401-CLOCK');
 const R=statusServer([[401,ENROLL_401[1]],[401,CLOCK,undefined,new Date(at).toUTCString()]]);
 assert.deepEqual(await enrollmentStatus('c',{fetch:R.fetch,origin:SO,prover:p,now:()=>at}),{status:'unknown',reason:'clock'},'the retry can answer CLOCK');assert.equal(R.seen.length,2);
 const Q=statusServer([[401,CLOCK],[401,ENROLL_401[1]]]);
 assert.deepEqual(await enrollmentStatus('c',{fetch:Q.fetch,origin:SO,prover:p,now:()=>at}),{status:'unknown',reason:'proof-refused'},'CLOCK then a plain 401 on the retry is neutral');
});
test('C-5 / 503 adapter: 404 needs ZEROOS-ENROLL-404 to be not-found; 503 is not-ready (Retry-After kept)',async()=>{
 const {p}=await prover();const ask=async(r:[number,unknown,string?])=>enrollmentStatus('c',{fetch:statusServer([r]).fetch,origin:SO,prover:p,now:()=>0});
 assert.deepEqual(await ask([404,{ok:false,code:'ZEROOS-ENROLL-404',error:{message:'x'}}]),{status:'unknown',reason:'not-found'});
 assert.deepEqual(await ask([404,{ok:false,error:{message:'Not found'}}]),{status:'unknown',reason:'unavailable'});
 assert.deepEqual(await ask([503,{ok:false,code:'ZEROOS-ENROLL-503',error:{message:'x'}},'5']),{status:'unknown',reason:'not-ready',retryAfterMs:5000});
 assert.deepEqual(await ask([503,undefined]),{status:'unknown',reason:'not-ready'});
});
test('A 01:59 copy: exact lines; never Owner or Studio',()=>{
 assert.equal(wait.CLOCK_LINE,"Couldn't check — check this device's clock and try again");
 assert.equal(wait.NOT_FOUND_LINE,'This request is no longer available. Ask the Mac admin to invite you again.');
 assert.doesNotMatch(wait.WAITING_BODY,/by itself/,'X B-6: the body does not claim the page continues by itself');assert.match(wait.WAITING_BODY,/Check again/);
 assert.equal(wait.NOT_READY_LINE,"The Mac isn't ready yet, retrying.");
 assert.equal(wait.stillLine('clock'),wait.CLOCK_LINE);assert.equal(wait.stillLine('not-found'),wait.NOT_FOUND_LINE);assert.equal(wait.stillLine('not-ready'),wait.NOT_READY_LINE);
 for(const r of ['pending','unknown','proof-refused','unavailable','unreadable','network','rate-limited'])assert.equal(wait.stillLine(r),STILL_WAITING_LINE,r);
 for(const [k,v] of Object.entries(wait))if(typeof v==='string')assert.doesNotMatch(v,/Owner|Studio|zeroos\.app|zeroosphone\.app/,k);
});
test('X B-6 (final): no copy says "not approved in time"; EXPIRED_LINE states only what the server said',async()=>{
 assert.equal(wait.EXPIRED_LINE,'This request has expired. Ask the Mac admin for a new invitation.');
 assert.equal(wait.DECLINED_LINE,'The Mac admin declined this request. Ask the Mac admin for a new invitation.');
 for(const f of ['../personal/ui/approvalWait.ts','../personal/main.ts','../personal/index.html']){
  const text=await fsp.readFile(new URL(f,import.meta.url),'utf8');assert.doesNotMatch(text,/not approved in time/i,f);}
});
test('C-7 wait (503 like 429): a 503 with Retry-After waits exactly Retry-After; a 503 without it backs off; pending resets it',async()=>{
 const T=timers(),at:number[]=[],still:string[]=[];let now=0;const answers:wait.StatusAnswer[]=[{status:'unknown',reason:'not-ready',retryAfterMs:5000},{status:'unknown',reason:'not-ready',retryAfterMs:15000},{status:'unknown',reason:'not-ready'},{status:'pending'}];
 startApprovalWait({credentialId:'c',timers:T.t,now:()=>now,onEnd:()=>{},onStill:s=>still.push(s.reason),check:async()=>{at.push(now);return answers.shift()??{status:'pending'};}});
 for(;now<=70_000;now+=250){T.fire();await flush();}
 assert.deepEqual(at.slice(0,5),[0,5000,20000,25000,30000],'Retry-After 5 s, then Retry-After 15 s, then backoff 5 s, then pending, then 5 s');
 assert.deepEqual(still.slice(0,4),['not-ready','not-ready','not-ready','pending']);
});
test('C-4 page: a clock-skewed 401 twice shows the clock line, does not sign out, keeps the record and Check again; Check again later finds the approval',async()=>{
 const s=newSrv(),idb=newIdb();const skew={Date:new Date(Date.now()+3_600_000).toUTCString()};s.status=[[401,ENROLL_401[1],skew],[401,ENROLL_401[1],skew]];const p=await boot(s,idb,{real:true});await p.enroll();
 assert.equal(s.statusSeen.length,2,'X B-3: re-signed and retried once, then the clock line');assert.equal(p.status(),wait.CLOCK_LINE);waiting(p,'clock');
 assert.notEqual(p.status(),SIGN_IN_AGAIN);assert.ok(!s.calls.includes('POST /logout'));assert.equal((idb.pending as {credentialId:string}).credentialId,'credential');
 s.status=[OK('approved')];await p.click(p.checkAgain()!);assert.equal(p.continued(),1);
});
test('503 ZEROOS-ENROLL-503 is treated like 429: automatic checks and Check again wait exactly Retry-After each time; never declined or ended',async()=>{
 const T=timers(),still:{reason:string;retryUntil:number}[]=[],ends:string[]=[];let now=0,n=0;const at:number[]=[];
 const w=startApprovalWait({credentialId:'c',timers:T.t,now:()=>now,onEnd:s=>ends.push(s),onStill:s=>still.push({reason:s.reason,retryUntil:s.retryUntil}),check:async()=>{n++;at.push(now);return n<=3?{status:'unknown',reason:'not-ready',retryAfterMs:5000}:{status:'pending'};}});
 await flush();assert.equal(w.retryUntil(),5000);assert.equal(w.nextAt(),5000);
 now=4999;T.fire();await flush();assert.equal(n,1,'no automatic check before Retry-After');assert.equal(await w.checkNow(),false,'Check again refused before Retry-After');
 for(now=5000;now<=20_000;now+=250){T.fire();await flush();}
 assert.deepEqual(at.slice(0,4),[0,5000,10000,15000],'exactly Retry-After (5 s) every time, no growing backoff');
 assert.deepEqual(still.slice(0,3).map(s=>s.reason),['not-ready','not-ready','not-ready']);assert.deepEqual(ends,[],'never declined or ended');w();
});
test('503 page: "The Mac isn\'t ready yet, retrying." with Check again; the wait keeps retrying',async()=>{
 const s=newSrv(),idb=newIdb();s.status=[[503,{ok:false,code:'ZEROOS-ENROLL-503',error:{message:'x'}},{'Retry-After':'5'}]];const offset={ms:0};const p=await boot(s,idb,{real:true,offset});await p.enroll();
 assert.equal(p.status(),wait.NOT_READY_LINE);waiting(p,'503');assert.ok(p.checkAgain());const n=s.statusSeen.length;
 offset.ms+=5000;await p.tick();assert.equal(s.statusSeen.length,n+1,'retried after 5 s');assert.equal(p.status(),wait.NOT_READY_LINE);
});
test('C-7 page: no automatic check while the page is hidden; checks resume when visible (5 s)',async()=>{
 const offset={ms:0};const p=await boot(newSrv(),newIdb(),{offset});await p.enroll();const n=p.statusCalls.length;
 p.hide(true);for(let i=0;i<4;i++){offset.ms+=5000;await p.tick();}assert.equal(p.statusCalls.length,n,'hidden: no request');
 p.hide(false);offset.ms+=250;await p.tick();assert.equal(p.statusCalls.length,n+1,'visible again: asks');
});
