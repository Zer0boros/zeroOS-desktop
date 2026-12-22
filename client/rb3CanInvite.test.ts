// Owner ruling 6 (RB3): per-person "Can invite people" switch on the Mac (CONTRACT-canInvite-v2, Helper1 rb3-r4) and
// Invite shown on the phone / desktop browser ONLY when GET /context capabilities.invite === true. Fake names only. No network.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {HostUsersAccessView} from '../shared/contracts/hostUsersAccess';
import type {ManagedPerson,ManagementContext,ManagedDirectory} from '../shared/contracts/personalManagement';
import {HostUsersAccessError,createHostUsersAccessApi} from '../src/lib/zeroos/hostUsersAccessApi';
import {createUsersAccessClient,toBoardPerson} from '../src/lib/zeroos/usersAccessClient';
import {UsersAccessBoardController} from '../src/lib/zeroos/usersAccessBoard';
import {detail} from '../src/components/zeroos/users-access/UsersAccessBoard';
import {mountPersonalUsersAccess} from '../src/lib/zeroos/personalUsersAccessView';
import {parseContext,deriveCapabilities} from '../personal/ui/capabilityView';
import {PersonalRequestError,FORBIDDEN_COPY} from './personalClient';
import {LEGACY_PRIVATE_ORIGIN} from '../shared/contracts/privateConnection';

const id=(n:number)=>'person_'+String(n).padStart(32,'c');
const NOW=1_800_000_000_000;
const row=(n:number,name:string,extra:Record<string,unknown>={}):ManagedPerson=>({id:id(n),name,accountRevision:3,remoteRevision:4,status:'approved',signedIn:false,invitations:[],pending:[],
 super:false,superChangedAt:null,canPower:false,features:{chat:true,projects:true,library:false,memory:false,imagine:false,biovault:false},rolesRevision:7,approvedCredentials:1,...extra}) as unknown as ManagedPerson;
const view=(people:ManagedPerson[]):HostUsersAccessView=>({version:1,serverNow:NOW,reviewMs:900_000,revision:1,origin:'https://mac.example.ts.net',owner:{blocked:false,revision:1,credentials:[],invitations:[]},people});
type Toggle={toggleInvite():unknown};
const inv=(c:UsersAccessBoardController)=>(c as unknown as Toggle).toggleInvite();
const MSG409='Not done. Nothing changed. Refresh and try again; zeroOS on this computer may ask you to unlock once.';
/** A fake host that applies set-super / set-invite like the server does (set-super OFF clears canInvite). */
function host(people:ManagedPerson[]){
 let v=view(people);const calls:Record<string,unknown>[]=[];let views=0;let fail:string|null=null;let hold:Promise<void>|null=null;
 const h={calls,get views(){return views;},failNext(m:string){fail=m;},holdNext(p:Promise<void>){hold=p;},
  view:async()=>{views++;return structuredClone(v);},
  act:async(body:Record<string,unknown>)=>{calls.push(body);if(hold){const p=hold;hold=null;await p;}if(fail){const m=fail;fail=null;throw new HostUsersAccessError(m);}
   const p=v.people.find(x=>x.id===body.targetId) as unknown as Record<string,unknown>;
   if(body.action==='set-super'){p.super=body.super;if(!body.super){p.canInvite=false;p.canPower=false;}}
   if(body.action==='set-invite')p.canInvite=body.canInvite;
   v={...v,people:[...v.people]};return {status:'confirmed' as const,targetId:body.targetId};}};
 return h;
}
async function board(people:ManagedPerson[]){const h=host(people);const c=new UsersAccessBoardController(createUsersAccessClient(h as never,{loadActivity:async()=>({status:'ready',events:[]})} as never,()=>NOW),{},()=>NOW);await c.load();return {c,h};}
const page=(c:UsersAccessBoardController)=>renderToStaticMarkup(React.createElement(()=>detail(c.state,c,c.selected())));
const inviteSwitch=(html:string)=>html.match(/<button[^>]*aria-label="Can invite people, for [^"]*"[^>]*>/)?.[0]??null;
const BO=()=>row(2,'Bo Sample',{super:true});
const SUPER_DESC='A Super looks after people from their own phone: approve, block and unblock, and change what people can use. Inviting is a separate switch below.';

test('mac: canInvite is read from the person row; missing or non-boolean is false; never true without Super',()=>{
 const r=(x:Record<string,unknown>)=>(toBoardPerson(row(1,'Ada',x)) as unknown as {canInvite:unknown;rolesRevision:unknown});
 assert.equal(r({super:true,canInvite:true}).canInvite,true);
 for(const v of [undefined,false,'true',1,null])assert.equal(r({super:true,canInvite:v}).canInvite,false,String(v));
 assert.equal(r({super:false,canInvite:true}).canInvite,false,'never true without Super');
 assert.equal(r({rolesRevision:7}).rolesRevision,7);
});

test('mac: "Can invite people" sits under Super with the mockup copy; disabled unless Super is on',async()=>{
 const {c}=await board([row(1,'Ada Example'),BO(),row(3,'Cy Test',{super:true,canInvite:true,status:'blocked'})]);
 c.open(id(1));let html=page(c);const off=inviteSwitch(html);
 assert.ok(off,'switch rendered');assert.match(off!,/disabled=""/);assert.match(off!,/aria-checked="false"/);
 assert.match(html,/Can invite people/);assert.match(html,/Only for a Super\. Turn on Super first\./);
 assert.ok(html.includes(SUPER_DESC),'Super description is the mockup sentence');
 assert.ok(html.indexOf('aria-label="Super for Ada Example"')<html.indexOf('aria-label="Can invite people, for Ada Example"'),'under the Super switch');
 c.open(id(2));html=page(c);const on=inviteSwitch(html);
 assert.doesNotMatch(on!,/disabled=""/);assert.match(on!,/aria-checked="false"/);
 assert.match(html,/Shows the Invite screen on all of their devices, phone or desktop\. They can invite new people, who still need approval\. Turn it off and the Invite screen disappears everywhere\./);
 c.open(id(3));assert.match(inviteSwitch(page(c))!,/disabled=""/,'blocked: disabled');
});

test('mac: ON sends exactly the six keys from the row and shows its own pending wording (not "Super")',async()=>{
 const {c,h}=await board([row(1,'Ada Example'),BO()]);c.open(id(2));
 let release!:()=>void;h.holdNext(new Promise<void>(r=>release=r));
 const done=inv(c) as Promise<void>;await new Promise(r=>setImmediate(r));
 assert.deepEqual(h.calls.at(-1),{action:'set-invite',targetId:id(2),accountRevision:3,remoteRevision:4,rolesRevision:7,canInvite:true});
 assert.deepEqual(Object.keys(h.calls.at(-1)!).sort(),['accountRevision','action','canInvite','remoteRevision','rolesRevision','targetId']);
 assert.equal(c.state.dialog?.kind,'touch','pending: same Touch ID dialog as Super ON');assert.equal(c.state.busy,true);
 assert.equal(c.state.note?.tone,'wait');
 const d=c.state.dialog as {title:string;text:string};
 for(const t of [d.title,d.text,c.state.note!.text]){assert.doesNotMatch(t,/Super/,t);}
 assert.match(d.title,/invite/i);
 const before=h.views;release();await done;
 assert.equal(c.state.note?.tone,'ok');assert.ok(h.views>before,'row refreshed');
 assert.match(inviteSwitch(page(c))!,/aria-checked="true"/);
});

test('mac: OFF sends canInvite:false (six keys) with no Touch ID dialog',async()=>{
 const {c,h}=await board([row(2,'Bo Sample',{super:true,canInvite:true})]);c.open(id(2));
 assert.match(inviteSwitch(page(c))!,/aria-checked="true"/);
 await inv(c);
 assert.deepEqual(h.calls,[{action:'set-invite',targetId:id(2),accountRevision:3,remoteRevision:4,rolesRevision:7,canInvite:false}]);
 assert.notEqual(c.state.dialog?.kind,'touch');assert.equal(c.state.note?.tone,'ok');
 assert.match(inviteSwitch(page(c))!,/aria-checked="false"/);
});

test('mac: no request for a non-Super, blocked or busy person',async()=>{
 const {c,h}=await board([row(1,'Ada Example',{canInvite:true}),row(3,'Cy Test',{super:true,status:'blocked'})]);
 c.open(id(1));await inv(c);c.open(id(3));await inv(c);
 assert.deepEqual(h.calls,[]);
});

test('mac: a 409 shows the server message and refreshes the row',async()=>{
 const {c,h}=await board([BO()]);c.open(id(2));h.failNext(MSG409);const before=h.views;
 await inv(c);
 assert.equal(c.state.note?.tone,'fail');assert.equal(c.state.note?.text,MSG409);assert.ok(h.views>before,'refreshed');
});

test('mac: 403 ZEROOS-IDENTITY-003 is handled exactly like the Super switch (same api helper, same note)',async()=>{
 const fetch403=async()=>new Response(JSON.stringify({ok:false,code:'ZEROOS-IDENTITY-003',error:{message:'Not allowed here.'}}),{status:403});
 const notes:string[]=[];const sent:unknown[]=[];
 for(const kind of ['super','invite']){
  const real=createHostUsersAccessApi('http://h.invalid',(async(_u:unknown,init?:RequestInit)=>{if(init?.method==='POST'){sent.push(JSON.parse(String(init.body)));return fetch403();}return new Response(JSON.stringify({ok:true,data:view([BO()])}),{status:200});}) as typeof fetch);
  const c=new UsersAccessBoardController(createUsersAccessClient(real,{loadActivity:async()=>({status:'ready',events:[]})} as never,()=>NOW),{},()=>NOW);await c.load();c.open(id(2));
  if(kind==='super'){c.toggleSuper();c.confirm();await new Promise(r=>setTimeout(r,5));}else await inv(c);
  notes.push(`${c.state.note?.tone}:${c.state.note?.text}`);
 }
 assert.equal(notes[1],"fail:This action isn't allowed here. Open zeroOS as Admin on this computer.");assert.equal(notes[1],notes[0]);
 assert.equal((sent[1] as {action:string}).action,'set-invite');
});

test('mac: Super OFF → after the refresh the invite switch is off and disabled',async()=>{
 const {c,h}=await board([row(2,'Bo Sample',{super:true,canInvite:true})]);c.open(id(2));
 c.toggleSuper();await c.confirm();
 assert.equal(h.calls.at(-1)!.action,'set-super');
 const s=inviteSwitch(page(c))!;assert.match(s,/aria-checked="false"/);assert.match(s,/disabled=""/);
 // A server that still says canInvite:true for a non-Super is never shown on.
 const {c:c2}=await board([row(1,'Ada Example',{canInvite:true})]);c2.open(id(1));
 const t=inviteSwitch(page(c2))!;assert.match(t,/aria-checked="false"/);assert.match(t,/disabled=""/);
 // Belt and braces in the render too: a non-Super person object that somehow says canInvite:true still renders off.
 const odd={...c2.selected()!,canInvite:true};const html=renderToStaticMarkup(React.createElement(()=>detail(c2.state,c2,odd)));assert.match(inviteSwitch(html)!,/aria-checked="false"/);
});

// ---- phone / desktop browser ----
const OWNER={principal:'person_'+'a'.repeat(32),label:'Personal',sessionId:'s_123456789abc',repliesAvailable:true};
const MGMT:ManagementContext={version:1,grantRevision:1,actions:['users.list','users.invite']} as ManagementContext;
test('context: invite only when capabilities.invite === true; never from super',()=>{
 const ctx=(cap:unknown)=>{const r=parseContext({...OWNER,management:MGMT,capabilities:cap});assert.ok(r.ok);return r.context as {invite?:unknown};};
 assert.equal(ctx({super:true,invite:true}).invite,true);
 for(const v of [false,undefined,'true',1,null,{},[true]])assert.notEqual(ctx({super:true,invite:v}).invite,true,String(v));
 assert.notEqual(ctx({super:true}).invite,true,'missing: hidden, not inferred from super');
 const r=parseContext({...OWNER,management:MGMT,invite:true});assert.ok(r.ok);assert.notEqual((r.context as {invite?:unknown}).invite,true,'top-level invite is not the contract');
 // The phone shell re-parses the verified projection (parseContext(next,'super')): invite survives, unknown values do not.
 const p=parseContext({...OWNER,management:MGMT,capabilities:{super:true,invite:true}});assert.ok(p.ok);
 const again=parseContext(p.context,'super');assert.ok(again.ok);assert.equal((again.context as {invite?:unknown}).invite,true);
 const capOn=deriveCapabilities(p.context).find(x=>x.id==='management')!;assert.match(capOn.detail,/Invite/);
 const q=parseContext({...OWNER,management:MGMT,capabilities:{super:true,invite:false}});assert.ok(q.ok);
 assert.doesNotMatch(deriveCapabilities(q.context).find(x=>x.id==='management')!.detail,/invite/i,'no invite promise without the capability');
});

class El{textContent='';hidden=false;disabled=false;dataset:Record<string,string>={};value='';maxLength=0;type='';className='';children:El[]=[];onclick?:()=>void;constructor(readonly tagName:string){}
 attrs:Record<string,string>={}; setAttribute(k:string,v:string){this.attrs[k]=v;}append(...n:El[]){this.children.push(...n);}replaceChildren(...n:El[]){this.children=n;}all():El[]{return [this,...this.children.flatMap(c=>c.all())];}querySelectorAll(tag:string){return this.all().filter(n=>n.tagName===tag);}}
const dir:ManagedDirectory={version:1,grantRevision:1,revision:1,people:[],nextCursor:null};
const settle=()=>new Promise<void>(r=>setImmediate(r));
type SetCtx={setContext(c:ManagementContext|null,invite?:unknown):void;destroy():void};
function mount(act:(b:unknown)=>Promise<unknown>,failures:unknown[]=[]){const root=new El('section');
 const v=mountPersonalUsersAccess(root as unknown as HTMLElement,{load:async()=>dir,act:act as never},e=>failures.push(e),{createElement:(t:string)=>new El(t)} as unknown as Document,LEGACY_PRIVATE_ORIGIN) as unknown as SetCtx;
 const inviteBtn=()=>root.all().find(n=>n.textContent==='Invite person')!;
 const visible=()=>{const b=root.all().find(n=>n.textContent==='Invite someone');if(!b)return false;const chain=root.all().filter(n=>n.all().includes(b));return chain.every(n=>!n.hidden)&&!b.disabled;};
 return {root,v,inviteBtn,visible};}
test('phone: Invite is shown only for invite === true (false, missing, non-boolean: hidden)',async()=>{
 for(const flag of [false,undefined,'true',1,null,{}]){let sent=0;const m=mount(async()=>{sent++;return {status:'confirmed'};});m.v.setContext(MGMT,flag);await settle();
  assert.equal(m.visible(),false,String(flag));
  const form=m.root.all().find(n=>n.children.includes(m.inviteBtn()))!;assert.equal(form.hidden,true,'form hidden: '+String(flag));assert.equal(m.inviteBtn().disabled,true,'button disabled: '+String(flag));
  m.root.all().find(n=>n.tagName==='input'&&n.maxLength===80)!.value='Synthetic';m.inviteBtn().onclick?.();await settle();await settle();assert.equal(sent,0,'a forced click sends nothing: '+String(flag));m.v.destroy();}
 const m=mount(async()=>({status:'confirmed'}));m.v.setContext(MGMT,true);await settle();assert.equal(m.visible(),true);
 m.v.setContext(MGMT);await settle();assert.equal(m.visible(),false,'a later context without invite hides it again');m.v.destroy();
});
test('phone: a 403 from the invite route hides Invite and does not sign out',async()=>{
 const failures:unknown[]=[];let calls=0;
 const m=mount(async()=>{calls++;throw new PersonalRequestError('forbidden',FORBIDDEN_COPY);},failures);m.v.setContext(MGMT,true);await settle();
 m.root.all().find(n=>n.tagName==='input'&&n.maxLength===80)!.value='Synthetic';m.inviteBtn().onclick!();await settle();await settle();
 assert.equal(calls,1);assert.equal(m.visible(),false,'Invite closed after the 403');
 assert.ok(failures.every(e=>e instanceof PersonalRequestError&&e.kind==='forbidden'),'only a forbidden failure is reported (main.ts keeps the session on forbidden)');
 m.v.destroy();
});
test('phone main.ts passes capabilities.invite (verified) to the Users & Access view',async()=>{
 const {readFileSync}=await import('node:fs');const s=readFileSync(new URL('../personal/main.ts',import.meta.url),'utf8');
 assert.ok(/management\.setContext\(parsed\.ok\?parsed\.context\.management\?\?null:null,parsed\.ok&&parsed\.context\.invite===true\)/.test(s),'main.ts passes the invite flag');
});
test('re-sign-in after the 401, view level (the full 401 → sign-out → sign-in → /context flow through PersonalClient + main.ts is client/rb3ReSignInRoundTrip.test.ts): Invite follows each setContext, no stale flag',async()=>{
 const m=mount(async()=>({status:'confirmed'}));m.v.setContext(MGMT,true);await settle();assert.equal(m.visible(),true);
 m.v.setContext(null);await settle();assert.equal(m.visible(),false,'signed out: hidden');
 m.v.setContext(MGMT,false);await settle();assert.equal(m.visible(),false,'new session says invite:false: stays hidden');
 m.v.setContext(null);m.v.setContext(MGMT,true);await settle();assert.equal(m.visible(),true,'new session says invite:true: shown');m.v.destroy();
});
test('L-2 (X12): forbidden invite gives a visible permission status once and closes Invite',async()=>{
 let calls=0;const failures:unknown[]=[];
 const m=mount(async()=>{calls++;throw new PersonalRequestError('forbidden',FORBIDDEN_COPY);},failures);
 try{
  m.v.setContext(MGMT,true);await settle();
  const visible=(n:El)=>m.root.all().filter(a=>a.all().includes(n)).every(a=>!a.hidden);
  assert.equal(m.visible(),true);
  m.root.all().find(n=>n.textContent==='Invite someone')!.onclick!();
  assert.ok(visible(m.inviteBtn()));assert.equal(m.inviteBtn().disabled,false);
  m.root.all().find(n=>n.tagName==='input'&&n.maxLength===80)!.value='Synthetic';
  m.inviteBtn().onclick!();await settle();await settle();
  assert.equal(calls,1);assert.equal(failures.length,1);
  assert.ok(failures[0] instanceof PersonalRequestError&&failures[0].kind==='forbidden');
  const notices=m.root.all().filter(n=>n.attrs.role==='status'&&visible(n));
  assert.equal(notices.length,1);
  assert.equal(notices[0].tagName,'p');assert.equal(notices[0].className,'ua-inline');
  assert.equal(notices[0].textContent,'This action is unavailable. Ask your Admin to check the permission.');
  assert.equal(m.root.all().some(n=>n.textContent.startsWith('Not done.')),false);
  assert.equal(m.visible(),false);assert.equal(m.inviteBtn().disabled,true);
  assert.ok(!visible(m.inviteBtn()));
 }finally{m.v.destroy()}
});
