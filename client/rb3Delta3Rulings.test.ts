import {clientDeviceLabel} from '../shared/contracts/clientDevice.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {randomBytes} from 'node:crypto';
import {transform} from 'esbuild';
import {PersonalClient,PersonalRequestError,base64url,decode,excludeCredentialOptions} from './personalClient.js';
import {consumeInvitationFragment,comparisonCode,enrollmentAccountName} from '../shared/contracts/personalEnrollment.js';
import {canonicalHttpsOrigin,ceremonyMatchesPage,pageAuthorityOrigin} from '../shared/contracts/privateConnection.js';
import * as wait from '../personal/ui/approvalWait';
import React from 'react';
import type {HostUsersAccessView} from '../shared/contracts/hostUsersAccess';
import type {ManagedDirectory,ManagedPerson,ManagementContext} from '../shared/contracts/personalManagement';
import {createPersonalUsersAccessApi,type PhoneUsersAccessApi} from '../src/lib/zeroos/personalUsersAccessApi';
import {mountPersonalUsersAccess} from '../src/lib/zeroos/personalUsersAccessView';
import {createUsersAccessClient} from '../src/lib/zeroos/usersAccessClient';
import {UsersAccessBoardController} from '../src/lib/zeroos/usersAccessBoard';
import {detail,dialogBody} from '../src/components/zeroos/users-access/UsersAccessBoard';
import * as cap from '../personal/ui/capabilityView';
import {placeAllowed,roleOf} from '../personal/ui/phoneShell';

// Builder RB3 delta3: A's rulings (a)-(d) (Oct 31 00:01, to be confirmed by the user). Fake names only.
type Node=React.ReactElement<Record<string,unknown>>;
function nodes(tree:React.ReactNode):Node[]{if(Array.isArray(tree))return tree.flatMap(nodes);if(!React.isValidElement<Record<string,unknown>>(tree))return [];return [tree,...nodes(tree.props.children as React.ReactNode)];}
function text(tree:React.ReactNode):string{if(Array.isArray(tree))return tree.map(text).join(' ');if(React.isValidElement<{children?:React.ReactNode}>(tree))return text(tree.props.children);return typeof tree==='string'||typeof tree==='number'?String(tree):'';}
const tx=(t:React.ReactNode)=>text(t).replace(/\s+/g,' ').trim();
const src=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const id=(n:number)=>'person_'+String(n).padStart(32,'a');
const NOW=1_800_000_000_000,SEEN=NOW-60_000,SIGNED=NOW-7_200_000;
const when=(ms:number)=>new Date(ms).toLocaleString([], {weekday:'short',hour:'2-digit',minute:'2-digit'});
const person=(n:number,name:string,extra:Partial<ManagedPerson>&Record<string,unknown>={}):ManagedPerson=>({id:id(n),name,accountRevision:3,remoteRevision:4,status:'approved',signedIn:false,invitations:[],pending:[],...extra});
function hostView(people:ManagedPerson[]):HostUsersAccessView{return {version:1,serverNow:NOW,reviewMs:900_000,revision:1,origin:'https://mac.example.ts.net',owner:{blocked:false,revision:1,credentials:[],invitations:[]},people};}
async function board(view:HostUsersAccessView){
 const host={view:async()=>structuredClone(view),act:async(body:Record<string,unknown>)=>({status:'confirmed' as const,targetId:body.targetId})} as unknown as Parameters<typeof createUsersAccessClient>[0];
 const activity={loadActivity:async()=>({status:'ready' as const,events:[]})};
 const c=new UsersAccessBoardController(createUsersAccessClient(host,activity as never,()=>NOW),{},()=>NOW);await c.load();return c;}

// (a) Mac: one time per device, "Last seen <time>"; never the signed-in time; no address. Phone: no seen or signed-in time at all.
test('rb3 delta3 (a): the Mac device row and dialog show only "Last seen <time>", never the signed-in time',async()=>{
 const dev={id:'dev_1',name:'iPhone',kind:'phone',client:'Safari',online:false,lastSeenAt:SEEN,signedInAt:SIGNED,tailnetAddress:'100.64.0.9'};
 const c=await board(hostView([person(1,'Ada Example',{devices:[dev]})]));c.open(id(1));
 const page=detail(c.state,c,c.selected());
 const row=nodes(page).find(n=>n.type==='button'&&n.props['aria-label']==='Details for iPhone')!;
 assert.equal(tx(row),'iPhone Safari · Last seen '+when(SEEN));
 c.showDevice('dev_1');const dlg=dialogBody(c.state,c);
 const dd=nodes(dlg).filter(n=>n.type==='div'&&nodes(n.props.children as React.ReactNode).some(x=>x.type==='dt'));
 assert.deepEqual(dd.map(n=>tx(n)).filter(t=>/^Last seen/.test(t)),['Last seen '+when(SEEN)]);
 for(const t of [tx(page),tx(dlg)]){
  assert.equal(t.includes(when(SIGNED)),false,'the signed-in time never renders');
  assert.doesNotMatch(t,/signed in \S*\d/i,'no "signed in <time>"');assert.doesNotMatch(t,/100\.64|address|tailnet/i);}
 const none=await board(hostView([person(1,'Ada Example',{devices:[{...dev,lastSeenAt:null}]})]));none.open(id(1));
 const r2=nodes(detail(none.state,none,none.selected())).find(n=>n.props['aria-label']==='Details for iPhone')!;
 assert.equal(tx(r2),'iPhone Safari','no time known: no time shown');
 assert.doesNotMatch(src('src/components/zeroos/users-access/UsersAccessBoard.tsx'),/'signed in '/);
});

// (a) + X N-1 (00:18): the Mac Users & Access board carries no "signed in" wording anywhere: times read "Last seen <time>".
test('rb3 delta3 (a) N-1: the Mac person list, header, device list and dialog never say "signed in"',async()=>{
 const dev={id:'dev_1',name:'iPhone',kind:'phone',client:'Safari',online:false,lastSeenAt:SEEN,signedInAt:SIGNED};
 const PSEEN=NOW-10_800_000;
 const view=hostView([person(1,'Ada Example',{devices:[dev],lastSeenAt:PSEEN}),person(2,'Bo Example',{devices:[],lastSeenAt:null}),person(3,'Cy Example',{devices:[{...dev,id:'dev_3',online:true}],signedIn:true,lastSeenAt:SEEN})]);
 const c=await board(view);
 const texts:string[]=[];
 for(const n of [1,2,3]){c.open(id(n));texts.push(tx(detail(c.state,c,c.selected())));}
 c.open(id(1));c.showDevice('dev_1');texts.push(tx(dialogBody(c.state,c)));
 for(const t of texts)assert.doesNotMatch(t,/signed in/i,t);
 assert.match(texts[0],new RegExp('Example User Active Last seen '+when(PSEEN).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
 assert.doesNotMatch(texts[0],/Last seen (Not|Online)/,'the header never reads "Last seen Not signed in" or "Last seen Online now"');
 assert.match(texts[1],/Not seen yet/);assert.match(texts[1],/No devices yet/);
 assert.match(texts[2],/Online now/);assert.doesNotMatch(texts[2],/Last seen Online/);
 assert.doesNotMatch(src('src/components/zeroos/users-access/UsersAccessBoard.tsx'),/signed in/i,'no "signed in" copy in the Mac board source');
});

class El{textContent='';hidden=false;disabled=false;checked=false;type='';dataset:Record<string,string>={};attrs:Record<string,string>={};value='';maxLength=0;children:El[]=[];onclick?:()=>void;onchange?:()=>void;constructor(readonly tagName:string){}
 setAttribute(k:string,v:string){this.attrs[k]=v;}append(...n:El[]){this.children.push(...n);}replaceChildren(...n:El[]){this.children=n;}all():El[]{return [this,...this.children.flatMap(c=>c.all())];}querySelectorAll(tag:string){return this.all().filter(n=>n.tagName===tag);}}
const doc={createElement:(tag:string)=>new El(tag)};
const CTX:ManagementContext={version:1,grantRevision:1,actions:['users.list','users.invite','users.approve','users.decline','users.block','users.revoke-sessions','users.cancel']};
const settle=async()=>{for(let i=0;i<6;i++)await new Promise<void>(r=>setImmediate(r));};
function phone(api:PhoneUsersAccessApi){const root=new El('section');const v=mountPersonalUsersAccess(root as unknown as HTMLElement,api,()=>{},doc as unknown as Document,'https://phone.example.test');v.setContext(CTX);return root;}

test('rb3 delta3 (a): the phone shows no signed-in or seen time for any device or person',async()=>{
 const T=new Date(2026,9,30,14,37).getTime(),hm='14:37';
 const view={version:1,serverNow:T,onlineWindowSeconds:120,pending:[],people:[{id:id(1),lastSeenAt:T,devices:[
  {handle:'dh_'+'A1b2C3d4'.repeat(4),name:'iPhone',kind:'phone',client:'Safari',online:true,lastSeenAt:T,signedInAt:T},
  {handle:'dh_'+'Z9y8X7w6'.repeat(4),name:'iPad',kind:'tablet',client:'zeroOS app',online:false,lastSeenAt:T},
  {handle:'dh_'+'Q'.repeat(32),name:'Old phone',kind:'phone',client:'',online:false,lastSeenAt:null}]}]};
 const dir:ManagedDirectory={version:1,grantRevision:1,revision:1,nextCursor:null,people:[person(1,'Ada Example',{signedIn:true})]};
 const root=phone(createPersonalUsersAccessApi({read:async p=>p==='/users/devices'?view:dir,write:async()=>assert.fail('nothing is sent')}));await settle();
 const lines=root.all().map(n=>n.textContent).filter(Boolean);
 assert.deepEqual(lines.filter(t=>t.startsWith('Device: ')),['Device: iPhone · Safari','Device: iPad · zeroOS app','Device: Old phone']);
 for(const t of lines){assert.equal(t.includes(hm),false,t);assert.doesNotMatch(t,/seen|online now|signed in at|signed in \d/i,t);}
 assert.doesNotMatch(src('src/lib/zeroos/personalUsersAccessView.ts'),/lastSeenAt|signedInAt|Last seen|Online now|Not seen/);
});

// (b) Before approval the phone shows only the plain waiting state: no Use passkey, no Continue, no passkey explanation.
// Hidden, not blocked: the server still refuses an unapproved passkey (no client-side check is added).
const AUTHORITY='https://zeroos.home.arpa:8443',RP_ID='zeroos.home.arpa';
const compiled=(async()=>{const source=(await fs.readFile(new URL('../personal/main.ts',import.meta.url),'utf8')).replace(/^import .*?;\n/gm,'');return (await transform(source,{loader:'ts',format:'iife'})).code;})();
async function enrollPage(){
 type PageNode={id:string;value:string;textContent:string;dataset:Record<string,string>;hidden:boolean;disabled:boolean;open:boolean;onclick?:()=>void;scrollIntoView():void;replaceChildren():void;append():void;focus():void};
 const nodes=new Map<string,PageNode>();
 const node=(id:string):PageNode=>{let n=nodes.get(id);if(!n){n={id,value:'',textContent:'',dataset:{},hidden:id==='approval'||id==='continue',disabled:false,open:false,scrollIntoView(){},replaceChildren(){},append(){},focus(){}};nodes.set(id,n);}return n;};
 const challenge=base64url(randomBytes(32)),userHandle=base64url(randomBytes(32)),fetches:string[]=[];
 const fetcher=async(input:RequestInfo|URL)=>{const url=String(input);fetches.push(url);
  if(url===AUTHORITY+'/enroll/begin')return new Response(JSON.stringify({ok:true,data:{challenge,userHandle,id:'attempt',origin:AUTHORITY,rpId:RP_ID,expiresAt:Date.now()+120000}}),{status:200,headers:{'content-type':'application/json'}});
  if(url===AUTHORITY+'/enroll/finish')return new Response(JSON.stringify({ok:true,data:{id:'credential',readBack:'a'.repeat(64),expiresAt:new Date(Date.now()+900000).toISOString()}}),{status:200,headers:{'content-type':'application/json'}});
  return new Response(JSON.stringify({ok:false,error:{message:'Personal request unavailable.'}}),{status:403,headers:{'content-type':'application/json'}});};
 class Client extends PersonalClient{constructor(_ignored:unknown,origin:string){super(fetcher as typeof fetch,origin);}}
 const credentials={create:async()=>({id:'credential',rawId:new Uint8Array([1,2,3]).buffer,getClientExtensionResults:()=>({}),response:{clientDataJSON:new ArrayBuffer(1),attestationObject:new ArrayBuffer(1),getTransports:()=>['internal']}})};
 const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']) as CryptoKeyPair;
 const waits:{onEnd(state:string):void}[]=[];let continued=0;const events=new Map<string,(e?:unknown)=>void>();
 const ctx=vm.createContext({document:{getElementById:(id:string)=>node(id),createElement:()=>node('management'),querySelectorAll:(selector:string)=>selector==='meta[name="zeroos-personal-origin"]'?[{getAttribute:(n:string)=>n==='content'?AUTHORITY:null}]:[]},
  window:{addEventListener(type:string,fn:(e?:unknown)=>void){events.set(type,fn);}},location:{origin:AUTHORITY,hostname:RP_ID,hash:'',pathname:'/',search:''},history:{replaceState(){}},
  createPersonalUsersAccessApi:()=>({}),mountPersonalUsersAccess:()=>({setContext(){},sync(){}}),SESSION_POLICY_COPY:'Personal session policy',
  consumeInvitationFragment,comparisonCode,enrollmentAccountName,clientDeviceLabel,canonicalHttpsOrigin,ceremonyMatchesPage,pageAuthorityOrigin,mountPhone:()=>{},navigator:{credentials},Option:class{},Date,Error,console,
  PersonalClient:Client,PersonalRequestError,PersonalReplyError:class extends Error{},
  browserIdentity:async()=>({key,readResume:async()=>null,rememberSession:async()=>{},forgetSession:async()=>{},saveCredential:async()=>{}}),
  base64url,decode,excludeCredentialOptions,setTimeout,clearTimeout,crypto,
  setInterval:()=>1,clearInterval:()=>{},startApprovalWait:(w:{onEnd(state:string):void})=>{waits.push(w);return ()=>{};},
  continueAfterApproval:async()=>{continued++;},APPROVED_LINE:wait.APPROVED_LINE,CONTINUE_LINE:wait.CONTINUE_LINE,DECLINED_LINE:wait.DECLINED_LINE,EXPIRED_LINE:wait.EXPIRED_LINE,STILL_WAITING_LINE:wait.STILL_WAITING_LINE,CHECK_AGAIN_LABEL:wait.CHECK_AGAIN_LABEL,enrollmentStatus:wait.enrollmentStatus});
 vm.runInContext(await compiled,ctx);
 const until=async(ok:()=>boolean,label:string)=>{for(let i=0;i<400&&!ok();i++)await new Promise(r=>setTimeout(r,5));assert.ok(ok(),'settled: '+label);};
 await until(()=>node('status').textContent!=='','page ready');
 const enroll=async()=>{node('invitation').value='A'.repeat(43);node('status').textContent='';node('enroll').onclick!();await until(()=>waits.length>0,'waiting started');};
 return {node,enroll,waits,fetches,events,continued:()=>continued};
}
test('rb3 delta3 (b): after Create passkey the phone shows only "Waiting for approval on the Mac"; Use passkey is not offered until approved',async()=>{
 const p=await enrollPage();
 assert.equal(p.node('signin').hidden,false,'before enrolling: sign-in and enrollment are shown');
 p.node('signin').hidden=true;p.node('login').onclick!();await new Promise(r=>setTimeout(r,30));assert.equal(p.node('signin').hidden,false,'a failed sign-in while not waiting shows sign-in again');
 await p.enroll();
 assert.equal(p.node('approval').hidden,false,'the waiting state is shown');
 assert.equal(p.node('signin').hidden,true,'no Use passkey, Continue or enrollment while waiting');
 assert.equal(p.node('continue').hidden,true);
 assert.equal(p.node('status').textContent,'Passkey created. Waiting for approval on the Mac.');
 p.events.get('pagehide')!();assert.equal(p.node('signin').hidden,true,'switching apps keeps the plain waiting state');assert.equal(p.node('approval').hidden,false);
 p.events.get('pageshow')!({persisted:true});await new Promise(r=>setTimeout(r,30));assert.equal(p.node('signin').hidden,true,'coming back keeps it too');assert.equal(p.node('approval').hidden,false);
 p.waits[0].onEnd('approved');
 assert.equal(p.node('signin').hidden,false,'approved: passkey sign-in is offered again');assert.equal(p.node('approval').hidden,true);
 assert.equal(p.continued(),1,'approved: sign-in continues by itself');
 const q=await enrollPage();await q.enroll();q.waits[0].onEnd('declined');
 assert.equal(q.node('signin').hidden,false,'declined: sign-in and enrollment come back');assert.equal(q.node('status').textContent,wait.DECLINED_LINE);
 const r=await enrollPage();await r.enroll();r.waits[0].onEnd('expired');assert.equal(r.node('signin').hidden,false);assert.equal(r.node('status').textContent,wait.EXPIRED_LINE);
});
test('rb3 delta3 (b): plain waiting copy; no pre-approval Use passkey explanation; no client-side approval check',()=>{
 const html=src('personal/index.html'),main=src('personal/main.ts'),w=src('personal/ui/approvalWait.ts');
 assert.equal(wait.WAITING_TITLE,'Waiting for approval on the Mac');
 assert.ok(html.includes('<section id="approval" hidden aria-live="polite"><h2>Waiting for approval on the Mac</h2>'));
 assert.equal('PASSKEY_HELP' in wait,false,'the Use passkey explanation is gone');
 assert.doesNotMatch(html,/passkey-help|approved you|not approved yet/);assert.doesNotMatch(w,/PASSKEY_HELP/);
 const signin=html.slice(html.indexOf('<section id="signin"'),html.indexOf('<details id="enrollment">'));
 assert.ok(signin.includes('id="login"'));assert.doesNotMatch(signin,/approv/i,'no Use passkey explanation about approval (the enrollment steps keep theirs)');
 assert.ok(main.includes("element('login').onclick=()=>{void login();};"),'Use passkey is not gated');
 const login=main.match(/\nfunction login\([^)]*\)[^\n]*\n([\s\S]*?)\n}/)?.[1];
 assert.ok(login);assert.doesNotMatch(login,/pendingApproval/,'sign-in does not require a prior local enrollment.');
});

// (c) The Mac person page has no "Answers from shared knowledge" row, and no "Not built yet" text ships anywhere.
const NOT_BUILT=new RegExp('not '+'built yet','i');
test('rb3 delta3 (c): the Mac person page has no shared-knowledge row and no "Not built yet" badge (Super or not)',async()=>{
 for(const superOn of [false,true]){
  const c=await board(hostView([person(1,'Ada Example',{super:superOn} as Partial<ManagedPerson>)]));c.open(id(1));
  const t=tx(detail(c.state,c,c.selected()));
  assert.ok(/What Ada can use/.test(t)&&t.includes('Library')&&t.includes('BioVault'),'the feature switches are still there');
  assert.doesNotMatch(t,/shared knowledge/i,'no "Answers from shared knowledge" row');
  assert.doesNotMatch(t,NOT_BUILT);assert.doesNotMatch(t,/mostly not built/i);
 }
});
test('rb3 delta3 (c): no "Not built yet" text anywhere in the shipped tree',async()=>{
 const root=new URL('../',import.meta.url).pathname,skip=new Set(['node_modules','.git','dist','build','coverage']),hits:string[]=[];let seen=0;
 const walk=async(dir:string):Promise<void>=>{for(const e of await fs.readdir(dir,{withFileTypes:true})){if(skip.has(e.name))continue;const p=dir+'/'+e.name;
  if(e.isDirectory()){await walk(p);continue;}if(!e.isFile()||!/\.(tsx?|mjs|cjs|js|html|css|json|md)$/.test(e.name))continue;
  if(p.endsWith('/client/rb3Delta3Rulings.test.ts'))continue;/* this file names the phrase it bans */const s=await fs.readFile(p,'utf8');seen++;if(NOT_BUILT.test(s))hits.push(p.slice(root.length));}};
 await walk(root.replace(/\/$/,''));
 assert.ok(seen>200,'the scan saw the tree');assert.deepEqual(hits,[]);
});

// (d) Super is per person (all of that person's devices) and comes ONLY from the server's Super flag in /context;
// never from owner-personal, the device or the management projection. Delta4 (1): the flag is capabilities.super (rb3Delta4Super.test.ts).
const ctxOf=(principal:string,extra:Record<string,unknown>={})=>({principal,label:'Ada Example',sessionId:'s_'+'A'.repeat(12),repliesAvailable:true,features:{chat:true,projects:true},canPower:false,powerAvailable:false,...extra});
const superView=(c:cap.VerifiedContext)=>({role:roleOf(c),users:placeAllowed(c,'users'),telemetry:placeAllowed(c,'telemetry'),admin:cap.deriveCapabilities(c).some(e=>e.id==='management'),management:'management' in c});
const NOT_SUPER={role:'user',users:false,telemetry:false,admin:false,management:false},IS_SUPER={role:'super',users:true,telemetry:true,admin:true,management:true};
test('rb3 delta3 (d): owner-personal or a management projection without the Super flag is not Super',()=>{
 assert.deepEqual(cap.SUPER_FLAG,['capabilities','super'],'delta4 (1): only the name agreed with Helper1 for rb3-r3; nothing else is guessed');
 for(const principal of ['person_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee','person_'+'b'.repeat(32)]){
  const r=cap.parseContext(ctxOf(principal,{management:CTX}));assert.ok(r.ok,principal);
  assert.deepEqual(superView(r.context),NOT_SUPER,principal+' with management but no flag');
  assert.equal('super' in r.context,false,'no Super key at all');
 }
 assert.equal(cap.deriveCapabilities({...ctxOf('person_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'),management:CTX} as unknown as cap.VerifiedContext).some(e=>e.id==='management'),false,'a projection carrying management without super lists no Users & Access');
 for(const guess of ['super','isSuper','role','capabilities']){const r=cap.parseContext(ctxOf('person_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',{management:CTX,[guess]:guess==='role'?'super':true}));assert.ok(r.ok);assert.deepEqual(superView(r.context),NOT_SUPER,'unnamed field '+guess+' grants nothing');}
});
test('rb3 delta3 (d): a regular person with the Super flag is Super; the owner\'s phone without it is not',()=>{
 const FLAG='superFlagForTest';/* stands in for the name Helper1 adds; parseContext reads only the named field */
 const person=cap.parseContext(ctxOf('person_'+'c'.repeat(32),{management:CTX,[FLAG]:true}),FLAG);assert.ok(person.ok);
 assert.deepEqual(superView(person.context),IS_SUPER,'regular person with the flag');assert.equal(person.context.super,true);
 assert.deepEqual(person.ignoredFields,[],'the named flag is a known field');
 const owner=cap.parseContext(ctxOf('person_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',{management:CTX,[FLAG]:false}),FLAG);assert.ok(owner.ok);
 assert.deepEqual(superView(owner.context),NOT_SUPER,'owner phone without the flag');
 for(const v of ['true',1,'yes',null,{}]){const r=cap.parseContext(ctxOf('person_'+'c'.repeat(32),{management:CTX,[FLAG]:v}),FLAG);assert.ok(r.ok);assert.deepEqual(superView(r.context),NOT_SUPER,'only exactly true: '+JSON.stringify(v));}
 const noMgmt=cap.parseContext(ctxOf('person_'+'c'.repeat(32),{[FLAG]:true}),FLAG);assert.ok(noMgmt.ok);
 assert.equal(roleOf(noMgmt.context),'super','Super comes from the flag alone');
 assert.equal(cap.deriveCapabilities(noMgmt.context).some(e=>e.id==='management'),false,'Users & Access still needs the server\'s management actions');
 for(const f of ['personal/ui/capabilityView.ts','personal/ui/phoneShell.ts'])assert.doesNotMatch(src(f),/principal\s*===\s*'owner-personal'|context\?\.management\s*\?\s*'super'/,f+': no inference');
});
