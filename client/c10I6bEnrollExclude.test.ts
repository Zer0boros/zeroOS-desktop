import {clientDeviceLabel} from '../shared/contracts/clientDevice.js';
// C10-I6b (native-auth/c10-plan/PLAN.md, "enroll create() carries excludeCredentialOptions"). Tests only, Builder C10T.
// The real personal/main.ts enroll button, the real PersonalClient (stub fetcher only: no network) and the real
// excludeCredentialOptions/decode: the server's /enroll/begin excludeCredentials reaches navigator.credentials.create as
//  omitted -> key absent; empty -> key absent; 16 ids (the c09 bound) -> 16 {type:'public-key',id:bytes} in order;
//  malformed (shapes refused at 1852a4d7 AND after the c09 L2 correction) -> create() is never called and nothing is finished.
// One press per ceremony: one /enroll/begin and at most one create() per press, no auto-retry; an enrollment 403 creates nothing.
// L2 independence: no assertion on the 'malformed' wording or error kind; ids are canonical unpadded base64url (valid at both
// heads); non-canonical but decodable ids (e.g. 'AB'), whose outcome L2 changes, are deliberately not used. The one
// length%4==1 id is marked [L2-shape]: only "create() not called" is asserted, which holds before and after L2.
// ENROLLMENT_REFUSED (Builder copy) is not in 1852a4d7, so the 403 case asserts no particular copy (plan ambiguity, REPORT.md).
// L1 (republish/associatedApps) is server-only and not touched here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {randomBytes} from 'node:crypto';
import {transform} from 'esbuild';
import {PersonalClient,PersonalRequestError,base64url,decode,excludeCredentialOptions} from './personalClient.js';
import {consumeInvitationFragment,comparisonCode,enrollmentAccountName} from '../shared/contracts/personalEnrollment.js';
import {canonicalHttpsOrigin,ceremonyMatchesPage,pageAuthorityOrigin} from '../shared/contracts/privateConnection.js';

const AUTHORITY='https://zeroos.home.arpa:8443',RP_ID='zeroos.home.arpa',SUCCESS=/^Passkey created\./;
type Begin={status?:number;excludeCredentials?:unknown;omit?:boolean};
const compiled=(async()=>{const source=(await fs.readFile(new URL('../personal/main.ts',import.meta.url),'utf8')).replace(/^import .*?;\n/gm,'');return (await transform(source,{loader:'ts',format:'iife'})).code;})();
async function page(begin:Begin){
 type PageNode={id:string;value:string;textContent:string;dataset:Record<string,string>;hidden:boolean;disabled:boolean;open:boolean;onclick?:()=>void;scrollIntoView():void;replaceChildren():void;append():void};
 const nodes=new Map<string,PageNode>();
 const node=(id:string):PageNode=>{let n=nodes.get(id);if(!n){n={id,value:'',textContent:'',dataset:{},hidden:id==='approval',disabled:false,open:false,scrollIntoView(){},replaceChildren(){},append(){}};nodes.set(id,n);}return n;};
 const fetches:{url:string;body:unknown}[]=[],creates:CredentialCreationOptions[]=[];
 const challenge=base64url(randomBytes(32)),userHandle=base64url(randomBytes(32));
 const fetcher=async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=String(input);fetches.push({url,body:init?.body?JSON.parse(String(init.body)) as unknown:undefined});
  if(url===AUTHORITY+'/enroll/begin'){
   if(begin.status&&begin.status!==200)return new Response(JSON.stringify({ok:false,error:{message:'Personal request unavailable.'}}),{status:begin.status,headers:{'content-type':'application/json'}});
   const data={challenge,userHandle,id:'attempt',origin:AUTHORITY,rpId:RP_ID,expiresAt:Date.now()+120000,...(begin.omit?{}:{excludeCredentials:begin.excludeCredentials})};
   return new Response(JSON.stringify({ok:true,data}),{status:200,headers:{'content-type':'application/json'}});
  }
  if(url===AUTHORITY+'/enroll/finish')return new Response(JSON.stringify({ok:true,data:{id:'credential',readBack:'a'.repeat(64),expiresAt:Date.now()+900000}}),{status:200,headers:{'content-type':'application/json'}});
  return new Response(JSON.stringify({ok:false,error:{message:'Personal request unavailable.'}}),{status:403,headers:{'content-type':'application/json'}});
 };
 class Client extends PersonalClient{constructor(_ignored:unknown,origin:string){super(fetcher as typeof fetch,origin);}}
 const credentials={create:async(options:CredentialCreationOptions)=>{creates.push(options);return {id:'credential',rawId:new Uint8Array([1,2,3]).buffer,getClientExtensionResults:()=>({}),response:{clientDataJSON:new ArrayBuffer(1),attestationObject:new ArrayBuffer(1),getTransports:()=>['internal']}};}};
 const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair;
 const ctx=vm.createContext({document:{getElementById:(id:string)=>node(id),createElement:()=>node('management'),querySelectorAll:(selector:string)=>selector==='meta[name="zeroos-personal-origin"]'?[{getAttribute:(n:string)=>n==='content'?AUTHORITY:null}]:[]},
  window:{addEventListener(){}},location:{origin:AUTHORITY,hostname:RP_ID,hash:'',pathname:'/',search:''},history:{replaceState(){}},
  createPersonalUsersAccessApi:()=>({}),mountPersonalUsersAccess:()=>({setContext(){},sync(){}}),SESSION_POLICY_COPY:'Personal session policy',
  consumeInvitationFragment,comparisonCode,enrollmentAccountName,clientDeviceLabel,canonicalHttpsOrigin,ceremonyMatchesPage,pageAuthorityOrigin,mountPhone:()=>{},navigator:{credentials},Option:class{},Date,Error,console,
  PersonalClient:Client,PersonalRequestError,PersonalReplyError:class extends Error{},
  browserIdentity:async()=>({key,readResume:async()=>null,rememberSession:async()=>{},forgetSession:async()=>{},saveCredential:async()=>{}}),
  base64url,decode,excludeCredentialOptions,setTimeout,clearTimeout,crypto});
 vm.runInContext(await compiled,ctx);
 const until=async(ok:()=>boolean,label:string)=>{for(let i=0;i<400&&!ok();i++)await new Promise(r=>setTimeout(r,5));assert.ok(ok(),'settled: '+label);};
 await until(()=>node('status').textContent!=='','page ready (resume finished)');
 const press=async(times=1)=>{node('invitation').value='A'.repeat(43);node('status').textContent='';for(let i=0;i<times;i++)node('enroll').onclick!();await until(()=>node('status').textContent!=='','enroll outcome');await new Promise(r=>setTimeout(r,30));};
 const begins=()=>fetches.filter(f=>f.url===AUTHORITY+'/enroll/begin').length,finishes=()=>fetches.filter(f=>f.url===AUTHORITY+'/enroll/finish').length;
 return {node,press,creates,fetches,begins,finishes,challenge,userHandle};
}
const bytes=(v:unknown)=>Array.from(v as Uint8Array);
function created(p:Awaited<ReturnType<typeof page>>,label:string){
 assert.equal(p.begins(),1,label+': one /enroll/begin per press');assert.equal(p.creates.length,1,label+': exactly one create() per press');
 assert.equal(p.finishes(),1,label+': finished once');assert.match(p.node('status').textContent,SUCCESS,label+': ceremony completed');
 const pk=p.creates[0].publicKey!;assert.deepEqual(bytes(pk.challenge),bytes(decode(p.challenge)),label+': challenge');assert.equal(pk.rp.id,RP_ID,label+': rp id');
 assert.deepEqual(bytes(pk.user.id),bytes(decode(p.userHandle)),label+': user handle');return pk;
}

test('C10-I6b omitted excludeCredentials: create() is called once without an excludeCredentials key',async()=>{
 const p=await page({omit:true});await p.press();const pk=created(p,'omitted');assert.equal(Object.hasOwn(pk,'excludeCredentials'),false,'key omitted');
});
test('C10-I6b empty excludeCredentials: create() is called once without an excludeCredentials key (empty means no exclusion)',async()=>{
 const p=await page({excludeCredentials:[]});await p.press();const pk=created(p,'empty');assert.equal(Object.hasOwn(pk,'excludeCredentials'),false,'empty list is not forwarded as []');
});
test('C10-I6b 16 ids (the c09 bound): create() carries all 16 as {type:public-key,id:bytes} in server order',async()=>{
 const raw=Array.from({length:16},(_v,i)=>randomBytes(16+i)),list=raw.map(b=>({type:'public-key',id:b.toString('base64url')}));
 for(const e of list){assert.equal(e.id.length%4===1,false);assert.equal(Buffer.from(e.id,'base64url').toString('base64url'),e.id,'canonical unpadded base64url (valid before and after L2)');}
 const p=await page({excludeCredentials:list});await p.press(2);const pk=created(p,'16 ids (two rapid presses)');
 assert.ok(Array.isArray(pk.excludeCredentials),'excludeCredentials is forwarded to create()');
 assert.equal(pk.excludeCredentials!.length,16,'all 16 forwarded');
 pk.excludeCredentials!.forEach((c,i)=>{assert.deepEqual(Object.keys(c).sort(),['id','type'],'entry '+i+' has only type and id');assert.equal(c.type,'public-key');assert.deepEqual(bytes(c.id),[...raw[i]],'entry '+i+' bytes in server order');});
});
const ok=(n=1)=>Array.from({length:n},()=>({type:'public-key',id:randomBytes(16).toString('base64url')}));
const MALFORMED:[string,unknown][]=[
 ['null',null],['a string','AAECAw'],['an object',{type:'public-key',id:'AAECAw'}],['17 entries (over the 16 bound)',ok(17)],
 ['a null entry',[null]],['an entry without id',[{type:'public-key'}]],['an entry of another type',[{type:'password',id:'AAECAw'}]],
 ['an entry with an extra key',[{type:'public-key',id:'AAECAw',transports:['usb']}]],['a padded id',[{type:'public-key',id:'AAECAw=='}]],
 ['a base64 (not url) id',[{type:'public-key',id:'AA+/'}]],['an empty id',[{type:'public-key',id:''}]],['an over-long id',[{type:'public-key',id:'A'.repeat(1367)}]],
 ['a numeric id',[{type:'public-key',id:123}]],['one bad entry after 15 good ones',[...ok(15),{type:'public-key',id:'AA=='}]],
 ['[L2-shape] an id of length%4==1',[{type:'public-key',id:'AAAAA'}]],
];
for(const [name,value] of MALFORMED)test(`C10-I6b malformed excludeCredentials (${name}): create() is never called and nothing is finished`,async()=>{
 const p=await page({excludeCredentials:value});await p.press();
 assert.equal(p.begins(),1,'one /enroll/begin');assert.equal(p.creates.length,0,'navigator.credentials.create was not called');assert.equal(p.finishes(),0,'no /enroll/finish');
 assert.doesNotMatch(p.node('status').textContent,SUCCESS,'no success shown');assert.equal(p.node('readback').textContent,'','no read-back');assert.equal(p.node('approval').hidden,true,'approval panel stays hidden');
});
test('C10-I6b enrollment 403 at /enroll/begin: no create(), no finish, no auto-retry; refusal copy left to Builder (ENROLLMENT_REFUSED not at this base)',async()=>{
 const p=await page({status:403,excludeCredentials:ok(3)});await p.press();await new Promise(r=>setTimeout(r,60));
 assert.equal(p.begins(),1,'one press, one request: no auto-retry');assert.equal(p.creates.length,0,'no create()');assert.equal(p.finishes(),0);
 assert.notEqual(p.node('status').textContent,'','a refusal is shown');assert.doesNotMatch(p.node('status').textContent,SUCCESS);assert.equal(p.node('approval').hidden,true);
});
