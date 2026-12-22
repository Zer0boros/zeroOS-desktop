import {clientDeviceLabel} from '../shared/contracts/clientDevice.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {transform} from 'esbuild';
import {PersonalRequestError,excludeCredentialOptions} from './personalClient.js';
import {consumeInvitationFragment,comparisonCode,enrollmentAccountName} from '../shared/contracts/personalEnrollment.js';
import {canonicalHttpsOrigin,ceremonyMatchesPage,pageAuthorityOrigin} from '../shared/contracts/privateConnection.js';

const AUTHORITY='https://zeroos.home.arpa:8443',SECRET='A'.repeat(43);
type PageOptions={startupFailure?:Error;metas?:(string|null)[];origin?:string;hash?:string;begin?:Record<string,unknown>};

async function fixture(saveFails=false,page:PageOptions={}){
 const metas=page.metas??[AUTHORITY],pageOrigin=page.origin??AUTHORITY,replaced:string[]=[],selectors:string[]=[];
 const nodes=new Map<string,{value:string;textContent:string;dataset:Record<string,string>;hidden:boolean;disabled:boolean;onclick?:()=>void;scrolls:number;scrollIntoView:()=>void;replaceChildren:()=>void}>();
 const node=(id:string)=>{let n=nodes.get(id);if(!n){n={value:'',textContent:'',dataset:{},hidden:false,disabled:false,scrolls:0,scrollIntoView(){this.scrolls++},replaceChildren(){}};nodes.set(id,n)}return n};
 const events=new Map<string,()=>void>(),calls:string[]=[];
 class Client {signedIn=false;clear(){}async useBrowserKey(){}async publicKey(){return 'synthetic'}async call(target:string){calls.push(target);if(target==='/enroll/begin')return {challenge:'x',userHandle:'x',id:'attempt',origin:'https://zeroos.home.arpa:8443',rpId:'zeroos.home.arpa',expiresAt:Date.now()+120000,...page.begin};if(target==='/enroll/finish')return {id:'credential',readBack:'a'.repeat(64),expiresAt:Date.now()+900000};throw Error('Request refused. Sign in again or check approval in the zeroOS app on your Mac.')}}
 const creates:unknown[]=[];const credentials={create:async(o:unknown)=>(creates.push(o),{id:'credential',rawId:new ArrayBuffer(0),getClientExtensionResults:()=>({}),response:{clientDataJSON:new ArrayBuffer(0),attestationObject:new ArrayBuffer(0),getTransports:()=>[]}})};
 const ctx=vm.createContext({document:{getElementById:(id:string)=>Object.assign(node(id),{append(){}}),createElement:()=>node('management'),querySelectorAll:(selector:string)=>{selectors.push(selector);return selector==='meta[name="zeroos-personal-origin"]'?metas.map(content=>({getAttribute:(name:string)=>name==='content'?content:null})):[];},},window:{addEventListener:(name:string,fn:()=>void)=>events.set(name,fn)},location:{origin:pageOrigin,hostname:new URL(pageOrigin).hostname,hash:page.hash??'',pathname:'/',search:''},history:{replaceState(_d:unknown,_u:string,url:string){replaced.push(url)}},createPersonalUsersAccessApi:()=>({}),mountPersonalUsersAccess:()=>({setContext(){},sync(){}}),SESSION_POLICY_COPY:'Personal session policy',consumeInvitationFragment,comparisonCode,enrollmentAccountName,clientDeviceLabel,canonicalHttpsOrigin,ceremonyMatchesPage,pageAuthorityOrigin,mountPhone:()=>{},navigator:{credentials,userAgent:"Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36 Edg/130"},Option:class{},Date,Error,console,PersonalClient:Client,PersonalRequestError,browserIdentity:async()=>{if(page.startupFailure)throw page.startupFailure;return {key:{},readResume:async()=>null,rememberSession:async()=>{},forgetSession:async()=>{},saveCredential:async()=>{if(saveFails)throw Error('storage unavailable')}}},base64url:()=>'',decode:()=>new Uint8Array(),excludeCredentialOptions,setTimeout,clearTimeout});
 const source=(await fs.readFile(new URL('../personal/main.ts',import.meta.url),'utf8')).replace(/^import .*?;\n/gm,'');
 vm.runInContext((await transform(source,{loader:'ts',format:'iife'})).code,ctx);
 const settle=()=>new Promise<void>(resolve=>setImmediate(resolve));await settle();
 const click=async(id:string)=>{node(id).onclick!();await settle()};return {node,click,events,calls,replaced,selectors,creates};
}
test('pending enrollment read-back survives premature sign-in and page hiding',async()=>{
 const f=await fixture();await f.click('enroll');assert.match(f.node('readback').textContent,/AAAA–AAAA–AAAA/g);
 await f.click('login');assert.match(f.node('readback').textContent,/AAAA–AAAA–AAAA/g,'early sign-in must not erase the comparison evidence');
 f.events.get('pagehide')!();assert.match(f.node('readback').textContent,/AAAA–AAAA–AAAA/g,'switching apps must retain pending comparison');
});
test('server-confirmed pending enrollment is prominent even if browser persistence fails',async()=>{
 const f=await fixture(true);await f.click('enroll');
 assert.match(f.node('readback').textContent,/AAAA–AAAA–AAAA/g,'storage failure must not hide server-confirmed read-back');
 assert.equal(f.node('approval').hidden,false,'approval panel is visible outside enrollment disclosure');
 assert.ok(f.node('approval').scrolls>0,'bring required approval into view');
});

test('approval read-back is outside the collapsed enrollment controls',async()=>{
 const html=await fs.readFile(new URL('../personal/index.html',import.meta.url),'utf8');
 const readback=html.indexOf('id="readback"'),details=html.indexOf('<details id="enrollment">');
 assert.ok(html.includes('id="approval" hidden aria-live="polite"'));
 assert.ok(readback>0&&readback<details,'read-back must be above the enrollment disclosure');
 assert.equal(html.split('id="readback"').length,2,'one comparison surface');
});

// Connection07 W66: the invite fragment is accepted only when the served authority meta names exactly this page's origin.
test('W66: served authority meta equal to the page origin accepts the invite fragment (positive control)',async()=>{
 const f=await fixture(false,{hash:'#invite='+SECRET});
 assert.equal(f.node('invitation').value,SECRET);assert.deepEqual(f.replaced,['/'],'fragment stripped');
 assert.ok(f.selectors.includes('meta[name="zeroos-personal-origin"]'),'reads the zeroos-personal-origin meta');
});
for(const [name,page] of [
 ['foreign page origin under the real authority meta',{origin:'https://evil.example:8443',metas:[AUTHORITY]}],
 ['meta missing',{metas:[]}],
 ['meta duplicated',{metas:[AUTHORITY,AUTHORITY]}],
 ['meta without content',{metas:[null]}],
 ['meta malformed (path)',{metas:[AUTHORITY+'/']}],
 ['meta host-only (portless RP origin)',{metas:['https://zeroos.home.arpa']}],
 ['meta is a prefix of the page origin',{metas:['https://zeroos.home.arpa:844']}],
 ['page origin extends the meta host (startsWith)',{origin:'https://zeroos.home.arpa.evil.example',metas:['https://zeroos.home.arpa']}],
 ['meta names another authority',{metas:['https://other.example.test:8443']}],
] as [string,PageOptions][]){
 test(`W66: ${name} refuses the invite and still strips the fragment`,async()=>{
  const f=await fixture(false,{...page,hash:'#invite='+SECRET});
  assert.equal(f.node('invitation').value,'','invite secret not accepted');
  assert.deepEqual(f.replaced,['/'],'fragment stripped even on refusal');
 });
}
test('W66: pageAuthorityOrigin is an exact single-meta equality',()=>{
 const doc=(metas:(string|null)[])=>({querySelectorAll:(s:string)=>s==='meta[name="zeroos-personal-origin"]'?metas.map(c=>({getAttribute:(n:string)=>n==='content'?c:null})):[]});
 assert.equal(pageAuthorityOrigin(doc([AUTHORITY]),AUTHORITY),AUTHORITY);
 assert.equal(pageAuthorityOrigin(doc([AUTHORITY]),'https://evil.example:8443'),'');
 assert.equal(pageAuthorityOrigin(doc([]),AUTHORITY),'');
 assert.equal(pageAuthorityOrigin(doc([AUTHORITY,AUTHORITY]),AUTHORITY),'');
 assert.equal(pageAuthorityOrigin(doc(['HTTPS://zeroos.home.arpa:8443']),'HTTPS://zeroos.home.arpa:8443'),'','non-canonical');
 assert.equal(pageAuthorityOrigin(doc(['http://zeroos.home.arpa:8443']),'http://zeroos.home.arpa:8443'),'','https only');
});

// Connection09 r1 (X review L2): an impossible excludeCredentials id is refused with the fixed malformed copy before create().
for(const id of ['A','AAAAA','AB'])
 test(`W61 r1: excludeCredentials id ${id} refuses as malformed before any passkey create()`,async()=>{
  const f=await fixture(false,{begin:{excludeCredentials:[{type:'public-key',id}]}});await f.click('enroll');
  assert.equal(f.creates.length,0,'navigator.credentials.create was never called');
  assert.equal(f.node('status').textContent,'Enrollment options were malformed. No passkey was used.');
 });
test('W61 r1: a canonical excludeCredentials id reaches create() decoded (positive control)',async()=>{
 const f=await fixture(false,{begin:{excludeCredentials:[{type:'public-key',id:'AAECAw'}]}});await f.click('enroll');
 assert.equal(f.creates.length,1);
 assert.deepEqual((f.creates[0] as {publicKey:{excludeCredentials:{id:Uint8Array}[]}}).publicKey.excludeCredentials.map(c=>c.id.length),[4]);
});

test('failed secure startup clears a new invitation and disables both ceremonies and the secret input',async()=>{
 const f=await fixture(false,{hash:'#invite='+SECRET,startupFailure:Error('This browser cannot use website storage.')});
 assert.equal(f.node('signin').hidden,false);assert.match(f.node('status').textContent,/website storage/);
 assert.equal(f.node('login').disabled,true);assert.equal(f.node('enroll').disabled,true);
 assert.equal(f.node('invitation').disabled,true);assert.equal(f.node('invitation').value,'');
 await f.click('login');await f.click('enroll');assert.deepEqual(f.calls,[]);assert.equal(f.creates.length,0);
});

test('wrong startup origin keeps the address-specific explanation and never accepts the invitation',async()=>{
 const f=await fixture(false,{origin:'https://unapproved.example',hash:'#invite='+SECRET});
 assert.match(f.node('status').textContent,/approved Personal address/);assert.equal(f.node('invitation').value,'');
 assert.equal(f.node('invitation').disabled,true);assert.deepEqual(f.calls,[]);
});

test('invitation account and observed device appear in passkey creation and approval status',async()=>{
 const f=await fixture(false,{begin:{displayName:'Household account'}});
 await f.click('enroll');
 const options=f.creates[0] as {publicKey:{user:{name:string;displayName:string}}};
 assert.equal(options.publicKey.user.name,'Household account');
 assert.equal(options.publicKey.user.displayName,'Household account');
 assert.match(f.node('status').textContent,/Household account/);
 assert.match(f.node('status').textContent,/Windows PC · Edge/);
});
test('account and device labels do not guess missing identity or echo an unrecognized user agent',()=>{
 assert.equal(enrollmentAccountName(undefined),'Account name unavailable');
 assert.equal(enrollmentAccountName('x'.repeat(81)),'Account name unavailable');
 assert.equal(clientDeviceLabel('unrecognized private text'),'Unknown sign-in');
 assert.equal(clientDeviceLabel('Mozilla/5.0 (iPhone) zeroOS/1'),'iPhone · zeroOS app');
});
