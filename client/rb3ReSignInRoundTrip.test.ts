import {clientDeviceLabel} from '../shared/contracts/clientDevice.js';
// delta-rev L-1 (X delta-inv review): the re-sign-in after a role change, end to end through the REAL PersonalClient, the
// REAL personal/main.ts (esbuild, vm, fake DOM) and the REAL parseContext. A Mac role change bumps the person's revisions,
// so the server ends the session: the next signed read gets HTTP 401 ZEROOS-IDENTITY-001, the phone signs out (management
// and Invite cleared), the person signs in again, and the phone re-reads /context and follows the NEW capabilities.
// The fake server below is a fixture (fetch only); there is no network. Same harness shape as rb3PersonalForbidden.test.ts.
import test,{type TestContext} from 'node:test';
import {sharedKnowledgeOf,turnUsedSharedKnowledge,SHARED_KNOWLEDGE_LABEL} from '../personal/ui/sharedKnowledge.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {ceremonyMatchesPage,pageAuthorityOrigin} from '../shared/contracts/privateConnection.ts';
import {PersonalClient,PersonalReplyError,PersonalRequestError,base64url,decode} from './personalClient.ts';
import {consumeInvitationFragment,comparisonCode,enrollmentAccountName} from '../shared/contracts/personalEnrollment.ts';
import {parseContext,featuresOf,personalToolAvailable} from '../personal/ui/capabilityView.ts';
const {transform}=createRequire(import.meta.url)('esbuild') as {transform:(code:string,options:{loader:'ts';format:'iife'})=>Promise<{code:string}>};
const ORIGIN='https://zeroos.home.arpa:8443',PERSON='person_'+'a'.repeat(32),SIGN_IN_AGAIN='Access was not accepted. Sign in again.';
const IDENTITY_001={ok:false,code:'ZEROOS-IDENTITY-001',error:{message:'Sign in again.'}};
const MGMT={version:1,grantRevision:1,actions:['users.list','users.invite']};
type Caps={super:boolean;invite:boolean};
type Server={live:Set<string>;calls:string[];next:number;caps:Caps;contextBy:Map<string,Caps>};
function installFetch(s:Server){
 const json=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 globalThis.fetch=(async(input:string,init:RequestInit)=>{
  const u=new URL(input);if(u.origin!==ORIGIN)throw Error('no live network');const target=u.pathname+u.search;s.calls.push(`${init.method} ${target}`);
  if(target==='/login/begin')return json(200,{ok:true,data:{id:'c'+s.calls.length,challenge:'AAAA',origin:ORIGIN,rpId:'zeroos.home.arpa',expiresAt:Date.now()+120000}});
  if(target==='/login/finish'){const id='s_'+String(s.next++).padStart(12,'0');s.live.add(id);return json(200,{ok:true,data:{sessionId:id,expiresAt:Date.now()+3600000}});}
  const proof=JSON.parse(Buffer.from(String((init.headers as Record<string,string>)['X-Zeroos-Proof']),'base64url').toString()) as {sessionId:string};
  if(!s.live.has(proof.sessionId))return json(401,IDENTITY_001); // Helper1's final name for an ended session
  if(target.startsWith('/context')){const caps={...s.caps};s.contextBy.set(proof.sessionId,caps);
   return json(200,{ok:true,data:{principal:PERSON,label:'Personal',sessionId:proof.sessionId,repliesAvailable:false,features:{chat:true},canPower:false,capabilities:caps,...(caps.super?{management:MGMT}:{})}});}
  if(target==='/conversations?access=user')return json(200,{ok:true,data:{workspace:{conversations:[],revision:1}}});
  if(target==='/projects')return json(200,{ok:true,data:{projects:[],revision:1}});
  return json(403,{ok:false,error:{message:'Personal request unavailable.'}});
 }) as typeof fetch;
}
async function page(s:Server,t:TestContext){
 const originalFetch=globalThis.fetch;
 const intervals=new Set<ReturnType<typeof setInterval>>();
 t.after(()=>{globalThis.fetch=originalFetch;for(const id of intervals)clearInterval(id);});
 const pageInterval=(fn:()=>void,ms:number)=>{const id=setInterval(fn,ms);intervals.add(id);return id;};
 installFetch(s);const idb:{resume:null|{sessionId:string};credentialId?:string}={resume:null,credentialId:'cred'};
 const management:{set:[unknown,unknown][]}={set:[]};
 type N={value:string;textContent:string;dataset:Record<string,string>;hidden:boolean;disabled:boolean;onclick?:()=>void;[k:string]:unknown};
 const nodes=new Map<string,N>();const mk=():N=>({value:'',textContent:'',dataset:{},hidden:false,disabled:false,scrollIntoView(){},replaceChildren(){},append(){},add(){},setAttribute(){},addEventListener(){},querySelectorAll:()=>[],focus(){}});
 const node=(id:string)=>{let n=nodes.get(id);if(!n){n=mk();n.id=id;if(id==='content')n.hidden=true;nodes.set(id,n);}return n;};
 const buttons=()=>['login','logout','reload','enroll','create-project'].map(node);
 const credentials={get:async()=>({id:'cred',rawId:new ArrayBuffer(1),getClientExtensionResults:()=>({}),response:{clientDataJSON:new ArrayBuffer(1),authenticatorData:new ArrayBuffer(1),signature:new ArrayBuffer(1),userHandle:null}})};
 const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair;
 const browserIdentity=async()=>({key,credentialId:idb.credentialId,readResume:async()=>idb.resume,rememberSession:async(id:string)=>{idb.resume={sessionId:id};},forgetSession:async(id:string)=>{if(idb.resume?.sessionId===id)idb.resume=null;},saveCredential:async(id:string)=>{idb.credentialId=id;}});
 const ctx=vm.createContext({document:{getElementById:(id:string)=>node(id),createElement:()=>mk(),querySelectorAll:(sel:string)=>sel==='button'?buttons():sel==='meta[name="zeroos-personal-origin"]'?[{getAttribute:(name:string)=>name==='content'?ORIGIN:null}]:[],addEventListener(){},visibilityState:'visible'},window:{addEventListener(){}},location:{origin:ORIGIN,hostname:'zeroos.home.arpa',hash:'',pathname:'/',search:''},history:{replaceState(){}},
  createPersonalUsersAccessApi:()=>({}),mountPersonalUsersAccess:()=>({setContext(m:unknown,invite:unknown){management.set.push([m===null?null:structuredClone(m),invite]);},sync(){}}),SESSION_POLICY_COPY:'policy',consumeInvitationFragment,comparisonCode,enrollmentAccountName,clientDeviceLabel,mountPhone:()=>({setContext(){},setUnreachable(){},sync(){}}),
  parseContext,featuresOf,personalToolAvailable,sharedKnowledgeOf,turnUsedSharedKnowledge,SHARED_KNOWLEDGE_LABEL,completionFromSnapshot:()=>null,savedCompletion:()=>null,PRODUCT05_COPY:{},PRODUCT05_SETTLED_MEMORY:{},
  navigator:{credentials},Option:class{},Date,Error,console,PersonalClient,ceremonyMatchesPage,pageAuthorityOrigin,PersonalReplyError,PersonalRequestError,browserIdentity,base64url,decode,crypto,setTimeout,clearTimeout,setInterval:pageInterval,clearInterval,Promise,Map,Set,Array,JSON,Object,String,Number,Boolean,Math});
 const source=(await fs.readFile(new URL('../personal/main.ts',import.meta.url),'utf8')).replace(/^import .*?;\n/gm,'');
 vm.runInContext((await transform(source,{loader:'ts',format:'iife'})).code,ctx);
 const settle=async()=>{for(let i=0;i<60;i++){await new Promise(r=>setTimeout(r,5));if(!node('login').disabled||!node('content').hidden)break;}for(let i=0;i<40;i++)await new Promise(r=>setImmediate(r));};
 await settle();
 const click=async(id:string)=>{node(id).onclick!();await new Promise(r=>setTimeout(r,30));await settle();};
 const state=()=>({status:node('status').textContent,content:!node('content').hidden,resume:idb.resume?.sessionId??null});
 return {click,state,management};
}

test('L-1: a role change ends the session (401 ZEROOS-IDENTITY-001), the phone signs out, signs in again and re-reads /context; Invite follows the new session',async(t)=>{
 const s:Server={live:new Set(),calls:[],next:1,caps:{super:true,invite:true},contextBy:new Map()};const p=await page(s,t);
 await p.click('login');assert.equal(p.state().content,true,'signed in');assert.equal(p.state().resume,'s_000000000001');
 assert.deepEqual(p.management.set.at(-1),[MGMT,true],'first session: management and Invite on, from /context');
 // The Mac turns "Can invite people" off: the server bumps the revisions and ends this session.
 s.live.clear();s.caps={super:true,invite:false};const before=s.calls.length;
 await p.click('reload');
 assert.ok(s.calls.length>before&&s.calls.slice(before).every(c=>c.startsWith('GET ')),'the refresh made a signed read with the ended session: '+s.calls.slice(before).join(', '));
 assert.equal(p.state().status,SIGN_IN_AGAIN,'the 401 ZEROOS-IDENTITY-001 signed the phone out');assert.equal(p.state().content,false);assert.equal(p.state().resume,null,'remembered sign-in forgotten');
 assert.deepEqual(p.management.set.at(-1),[null,undefined],'sign-out clears management and Invite (conceal)');
 // Sign in again: a new session, and /context is read again for it.
 const mark=s.calls.length;await p.click('login');
 const after=s.calls.slice(mark);const fin=after.indexOf('POST /login/finish'),ctx=after.findIndex(c=>c.startsWith('GET /context'));
 assert.ok(fin>=0&&ctx>fin,`/context is re-read after the new sign-in (${after.join(', ')})`);
 assert.equal(p.state().content,true);assert.equal(p.state().resume,'s_000000000002','a new session');
 assert.deepEqual(s.contextBy.get('s_000000000002'),{super:true,invite:false},'the server answered the new session with invite:false');
 assert.deepEqual(p.management.set.at(-1),[MGMT,false],'Invite now off: no stale flag from the old session');
 // And back on after the next change + re-sign-in.
 s.live.clear();s.caps={super:true,invite:true};await p.click('reload');assert.equal(p.state().status,SIGN_IN_AGAIN);
 await p.click('login');assert.equal(p.state().resume,'s_000000000003');assert.deepEqual(p.management.set.at(-1),[MGMT,true]);
});
