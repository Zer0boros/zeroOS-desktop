/** Compiled page + real signed handler/Identity on disposable data; storage and passkey UI stand-ins. */
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {build} from 'esbuild';
import type {TestContext} from 'node:test';
import {privateListenerFixture} from './privateListener.fixture.js';
import type {PersonalReplyProvider} from './privateListener.js';
import type {PersonalImageEngine} from './personalImagine.js';
import {PersonalClient} from '../client/personalClient.js';
import type {PrivateAuthority} from '../shared/contracts/privateConnection.js';
import {authenticatorFixture} from './webauthn.fixture.js';

export class PageElement {
 value='';textContent='';hidden=false;disabled=false;open=false;className='';id='';dataset:Record<string,string>={};children:PageElement[]=[];
 onclick:(()=>void)|undefined;oninput:(()=>void)|undefined;
 constructor(readonly tagName='div'){}
 scrollIntoView(){}focus(){}setAttribute(){}
 replaceChildren(...nodes:PageElement[]){this.children=nodes;}
 append(...nodes:PageElement[]){this.children.push(...nodes);}
 add(node:PageElement){this.children.push(node);}
 all():PageElement[]{return [this,...this.children.flatMap(c=>c.all())];}
 querySelector(selector:string){return this.all().find(n=>selector.startsWith('.')?n.className.split(' ').includes(selector.slice(1)):n.tagName===selector);}
 querySelectorAll(selector:string){return this.all().filter(n=>selector.startsWith('.')?n.className.split(' ').includes(selector.slice(1)):n.tagName===selector);}
}
export async function personalPageFixture(t:TestContext,provider?:PersonalReplyProvider,options:{listener?:Awaited<ReturnType<typeof privateListenerFixture>>;authority?:PrivateAuthority;approvalWait?:boolean;manualTimers?:boolean;imageEngine?:PersonalImageEngine;captureSharedHistorySync?:(sync:()=>Promise<void>)=>void;captureSharedNavigation?:(actions:{select:(id:string|null,kind?:'chat'|'imagine')=>void;newChat:()=>void})=>void;onResumeCheck?:(node:(id:string)=>PageElement)=>void;beforeRemember?:(node:(id:string)=>PageElement)=>Promise<void>}={}){
 const f=options.listener??await privateListenerFixture(t,{previewSessionControls:()=>{},assertRemoteScope:()=>{},...(options.authority?{privateAuthority:options.authority}:{})},provider,options.imageEngine);let key=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
 const authenticator=authenticatorFixture(undefined,f.authority);let cookie='';let credentialId:string|undefined,counter=0,loseSave=false,loseReply=false,offline=false;let resume:{version:1;origin:string;sessionId:string;expiresAt:number;browserKey:string}|null=null;let saveGate:{entered:()=>void;hold:Promise<void>}|undefined;
 let responseGate:{target:string;entered:()=>void;hold:Promise<void>}|undefined;
 let nextSessionPublication:{entered:()=>void;hold:Promise<void>}|undefined;
 let logoutResponseGate:{entered:()=>void;hold:Promise<void>}|undefined;
 const tab=new Map<string,string>();
 const network:string[]=[];
 const requests:{url:string;method:string;body:unknown;headers:Record<string,string>}[]=[];
 const compiled=await build({entryPoints:['personal/main.ts'],bundle:true,write:false,format:'iife',platform:'browser',plugins:[{name:'synthetic-storage-only',setup(b){if(options.captureSharedHistorySync||options.captureSharedNavigation)b.onLoad({filter:/personal\/ui\/sharedPresentation\.tsx$/},()=>({contents:'export function mountSharedPresentation(...args){globalThis.__captureSharedHistorySync?.(args[5]);globalThis.__captureSharedNavigation?.({select:args[4],newChat:args[6]});return {sync(){},setContext(){},setUnreachable(){}};}',loader:'ts'}));b.onLoad({filter:/client\/personalClient\.ts$/},async args=>({contents:(await fs.readFile(args.path,'utf8')).replace(/export async function browserIdentity\(origin:string\):[\s\S]*$/,`export async function browserIdentity(){return globalThis.__browserFixture;}`),loader:'ts'}));}}]});
 const fetcher=async(url:string,init:RequestInit)=>{
  if(offline)throw Error('Synthetic offline');
  const u=new URL(url);if(u.origin!==f.authority.origin||u.hash)throw Error('Unexpected browser destination');network.push(u.pathname+u.search);
  if(u.pathname==='/conversations/save'&&saveGate){const gate=saveGate;saveGate=undefined;gate.entered();await gate.hold;}
  if(init.signal?.aborted)throw Error('Synthetic request cancelled before transport');
  requests.push({url:u.pathname+u.search,method:init.method??'GET',body:init.body?JSON.parse(String(init.body)):{},headers:{...(cookie?{cookie}:{}),...Object.fromEntries(new Headers(init.headers).entries())}});
  const result=await f.request(init.method??'GET',u.pathname+u.search,init.body?JSON.parse(String(init.body)):{},{...(cookie?{cookie}:{}),...Object.fromEntries(new Headers(init.headers).entries())},false,init.signal??undefined);
  const setCookie=result.headers['Set-Cookie'];if(setCookie)cookie=setCookie.includes('Max-Age=0')?'':setCookie.split(';')[0];
  // Delay JavaScript delivery after the browser has applied the logout cookie.
  if(u.pathname==='/logout'&&logoutResponseGate){const gate=logoutResponseGate;logoutResponseGate=undefined;gate.entered();await gate.hold;}
  if(u.pathname==='/conversations/save'&&loseSave){loseSave=false;throw Error('Synthetic lost save response');}
  if(u.pathname==='/chat'&&loseReply){loseReply=false;throw Error('Synthetic lost reply response');}
  if(responseGate?.target===u.pathname+u.search){const gate=responseGate;responseGate=undefined;gate.entered();await gate.hold;}
  if(result.status===0)throw Error('Synthetic connection ended');return new Response(result.text,{status:result.status,headers:result.headers});
 };
 const buffer=(s:string)=>Uint8Array.from(Buffer.from(s,'base64url')).buffer;
 async function page(fragment='',navigation:'reload'|'navigate'='reload'){
  let firstResumeRead=true;
  const nodes=new Map<string,PageElement>(),buttons=new Set(['login','choose-passkey','enroll','logout','reload','create-project','create-text']);
  const node=(id:string)=>{if(!nodes.has(id)){const n=new PageElement(buttons.has(id)?'button':'div');n.id=id;n.hidden=['content','approval'].includes(id);nodes.set(id,n);}return nodes.get(id)!;};
  const events=new Map<string,(event?:{persisted:boolean})=>void>();const location={origin:f.authority.origin,hostname:new URL(f.authority.origin).hostname,hash:fragment,pathname:'/',search:''};
  const intervals=new Set<ReturnType<typeof setInterval>>();t.after(()=>{for(const timer of intervals)clearInterval(timer);});
  const manual=new Map<number,{fn:()=>unknown;ms:number}>();let timerId=0;
  const approvalTimers=options.manualTimers?{setInterval:(fn:()=>unknown,ms:number)=>{manual.set(++timerId,{fn,ms});return timerId;},clearInterval:(id:number)=>manual.delete(id)}:options.approvalWait?{setInterval:(fn:()=>void,ms:number)=>{const timer=setInterval(fn,ms);intervals.add(timer);return timer;},clearInterval:(timer:ReturnType<typeof setInterval>)=>{clearInterval(timer);intervals.delete(timer);}}:{};
  const sandbox={...approvalTimers,__captureSharedHistorySync:options.captureSharedHistorySync,__captureSharedNavigation:options.captureSharedNavigation,document:{getElementById:node,createElement:(tag:string)=>new PageElement(tag),querySelectorAll:(selector:string)=>selector==='meta[name="zeroos-personal-origin"]'?[{getAttribute:(name:string)=>name==='content'?f.identity.privateAuthority.origin:null}]:[...new Set([...nodes.values()].flatMap(n=>n.all()))].filter(n=>n.tagName===selector)},location,history:{replaceState:()=>{location.hash='';}},window:{...((options.captureSharedHistorySync||options.captureSharedNavigation)?{matchMedia:()=>({matches:false})}:{}),performance:{getEntriesByType:()=>[{type:navigation}]},sessionStorage:{getItem:(k:string)=>tab.get(k)??null,setItem:(k:string,v:string)=>tab.set(k,v),removeItem:(k:string)=>tab.delete(k)},addEventListener:(name:string,fn:(event?:{persisted:boolean})=>void)=>events.set(name,fn)},navigator:{credentials:{create:async(options:any)=>{assert.equal(options.publicKey.rp.id,f.authority.rpId);assert.equal(options.publicKey.authenticatorSelection.userVerification,'required');authenticator.userHandle=Buffer.from(options.publicKey.user.id).toString('base64url');const r=authenticator.registration(Buffer.from(options.publicKey.challenge).toString('base64url'));return {id:r.id,rawId:buffer(r.rawId),getClientExtensionResults:()=>({}),response:{clientDataJSON:buffer(r.response.clientDataJSON),attestationObject:buffer(r.response.attestationObject),getTransports:()=>[]}};},get:async(options:any)=>{assert.equal(options.publicKey.rpId,f.authority.rpId);assert.equal(options.publicKey.userVerification,'required');const r=authenticator.authentication(Buffer.from(options.publicKey.challenge).toString('base64url'),{},5,++counter);return {id:r.id,rawId:buffer(r.rawId),getClientExtensionResults:()=>({}),response:{clientDataJSON:buffer(r.response.clientDataJSON),authenticatorData:buffer(r.response.authenticatorData),signature:buffer(r.response.signature),userHandle:buffer(r.response.userHandle!)}};}}},__browserFixture:{key,credentialId,saveCredential:async(id:string)=>{credentialId=id;},readResume:async()=>{if(firstResumeRead)options.onResumeCheck?.(node);firstResumeRead=false;return structuredClone(resume);},rememberSession:async(sessionId:string,expiresAt:number,expectedId:string|null)=>{const browserKey=Buffer.from(await webcrypto.subtle.exportKey('raw',key.publicKey)).toString('base64url');await options.beforeRemember?.(node);if((resume?.sessionId??null)!==expectedId)return false;resume={version:1,origin:f.authority.origin,sessionId,expiresAt,browserKey};
    if(nextSessionPublication){const gate=nextSessionPublication;nextSessionPublication=undefined;gate.entered();await gate.hold;}
    return true;},forgetSession:async(sessionId:string)=>{if(resume?.sessionId===sessionId)resume=null;}},crypto:webcrypto,TextEncoder,TextDecoder,URL,Date,Error,Option:class extends PageElement{constructor(label='',value=''){super('option');this.textContent=label;this.value=value;}},Uint8Array,ArrayBuffer,structuredClone,AbortController,AbortSignal,atob,btoa,setTimeout,clearTimeout,console,fetch:(url:string,init:RequestInit)=>fetcher(url,init)};
  vm.runInContext(compiled.outputFiles[0].text,vm.createContext(sandbox));
  const wait=async(predicate:()=>boolean)=>{const until=performance.now()+10000;while(!predicate()){if(performance.now()>until)throw Error('Page wait timed out: '+node('status').textContent);await new Promise(r=>setTimeout(r,2));}};
  await wait(()=>!node('login').disabled&&!!node('status').textContent&&!/Preparing|Checking remembered/.test(node('status').textContent));
  const click=(el:PageElement)=>{if(el.disabled)throw Error('Button disabled: '+el.textContent);if(!el.onclick)throw Error('No click handler');el.onclick();};
  const signIn=async()=>{click(node('login'));await wait(()=>!node('content').hidden&&!node('create-text').disabled);};
  return {node,events,wait,click,signIn,location,timers:manual, tick:async(ms:number)=>{for(const timer of manual.values())if(timer.ms===ms)await timer.fn();},setVisible:(visible:boolean)=>{(sandbox.document as any).visibilityState=visible?"visible":"hidden";},savedRow:()=>node('texts').children.find(n=>n.dataset.localDraft==='false')!,row:()=>node('texts').children[0]};
 }
 async function enrolled(){
  // rb3-r5 ruling 16/21: the phone is a provisioned registered person; the store-level envelope holds no invitations.
  const person=await f.ensurePerson(),invite=await f.identity.prepareRemoteInvitation(f.admin,undefined,person.id as import('../shared/contracts/registeredPrincipals.js').ContentPrincipal),p=await page('#invite='+invite.secret);p.click(p.node('enroll'));await p.wait(()=>!!credentialId&&p.node('readback').textContent.includes('Review by'));
  const c=(f.identity.snapshot()!.accounts.find(a=>a.id===person.id) as import('./identity.js').RegisteredAccount).remote.credentials.find(c=>c.state==='pending')!;await f.identity.approvePreviewCredential(f.admin,c.id,c.readBack,undefined,person.id as import('../shared/contracts/registeredPrincipals.js').ContentPrincipal);await p.signIn();return p;
 }
 // Hold a successful test-store write after publication and before this tab can start its sibling reads.
 function pauseNextSessionPublication(){
  let entered!:()=>void,release!:()=>void;
  const started=new Promise<void>(resolve=>{entered=resolve;}),hold=new Promise<void>(resolve=>{release=resolve;});
  nextSessionPublication={entered,hold};
  return {started,release};
 }
 return {f,page,enrolled,network,requests,tab,loseNextChatReply:()=>{loseReply=true;},pauseNextSessionPublication,seedCredentialHint:(id:string)=>{credentialId=id;},pauseNextResponse:(target:string)=>{let entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>entered=r),hold=new Promise<void>(r=>release=r);responseGate={target,entered,hold};return {started,release};},request:async(method:string,target:string,body?:unknown,headers:Record<string,string>={})=>{const client=new PersonalClient(((url:string,init:RequestInit)=>fetcher(url,{...init,headers:{...Object.fromEntries(new Headers(init.headers).entries()),...headers}})) as typeof fetch,f.authority.origin);await client.useBrowserKey(key);if(resume)client.acceptSession(resume.sessionId);return method==='GET'?client.read(target):client.write(target,body,method);},pauseNextLogoutResponse:()=>{let entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>entered=r),hold=new Promise<void>(r=>release=r);logoutResponseGate={entered,hold};return {started,release};},getResume:()=>structuredClone(resume),setOffline:(value:boolean)=>{offline=value;},loseBrowserData:async()=>{resume=null;credentialId=undefined;key=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);},replaceKey:async()=>{key=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);},loseNextSave:()=>{loseSave=true;},pauseNextSave:()=>{let entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>entered=r),hold=new Promise<void>(r=>release=r);saveGate={entered,hold};return {started,release};}};
}
