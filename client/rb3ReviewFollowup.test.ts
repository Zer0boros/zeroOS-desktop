import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {HostUsersAccessView} from '../shared/contracts/hostUsersAccess';
import type {ManagedPerson} from '../shared/contracts/personalManagement';
import type {AccessPerson} from '../src/lib/zeroos/usersAccess';
import {createUsersAccessClient} from '../src/lib/zeroos/usersAccessClient';
import {UsersAccessBoardController} from '../src/lib/zeroos/usersAccessBoard';
import {DEVICE_ROWS,activityTab,boardView,detail,dialogBody,inviteStateLabel,invitesTab} from '../src/components/zeroos/users-access/UsersAccessBoard';
import {HostUsersAccessError} from '../src/lib/zeroos/hostUsersAccessApi';
import {HOLD_REVIEW_LABEL,HoldReview,holdReviewOperation} from '../src/components/zeroos/users-access/HoldReview';

// Builder RB3, X review (REVIEW-builder-rb3.md) follow-ups M-1.. : one block per item. Fake names only.
type Node=React.ReactElement<Record<string,unknown>>;
function nodes(tree:React.ReactNode):Node[]{if(Array.isArray(tree))return tree.flatMap(nodes);if(!React.isValidElement<Record<string,unknown>>(tree))return [];return [tree,...nodes(tree.props.children as React.ReactNode)];}
function text(tree:React.ReactNode):string{if(Array.isArray(tree))return tree.map(text).join(' ');if(React.isValidElement<{children?:React.ReactNode}>(tree))return text(tree.props.children);return typeof tree==='string'||typeof tree==='number'?String(tree):'';}
const tx=(t:React.ReactNode)=>text(t).replace(/\s+/g,' ').trim();
const src=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const id=(n:number)=>'person_'+String(n).padStart(32,'a');
const NOW=1_800_000_000_000;
const person=(n:number,name:string,extra:Partial<ManagedPerson>&Record<string,unknown>={}):ManagedPerson=>({id:id(n),name,accountRevision:3,remoteRevision:4,status:'approved',signedIn:false,invitations:[],pending:[],...extra});
function hostView(people:ManagedPerson[]):HostUsersAccessView{return {version:1,serverNow:NOW,reviewMs:900_000,revision:1,origin:'https://mac.example.ts.net',owner:{blocked:false,revision:1,credentials:[],invitations:[]},people};}
const PEOPLE=()=>[person(1,'Ada Example'),person(2,'Bo Sample',{super:true}),person(6,'Hal Held',{status:'held'})];
type Call={body:Record<string,unknown>};
function fakeHost(view:HostUsersAccessView){
 const calls:Call[]=[];
 return {calls,host:{view:async()=>structuredClone(view),act:async(body:Record<string,unknown>)=>{calls.push({body});return {status:'confirmed' as const,targetId:body.targetId};}} as unknown as Parameters<typeof createUsersAccessClient>[0]};
}
type Ev={id:string;at:string;actor:string;summary:string;result:string};
async function board(view=hostView(PEOPLE()),events:Ev[]=[{id:'e1',at:'10:02',actor:'You',summary:'Approved Ada',result:'confirmed'}]){
 const h=fakeHost(view);const activity={loadActivity:async()=>({status:'ready' as const,events})};
 const client=createUsersAccessClient(h.host,activity as never,()=>NOW);const c=new UsersAccessBoardController(client,{},()=>NOW);await c.load();return {c,h,client};
}
const access=(patch:Partial<AccessPerson>):AccessPerson=>({id:id(6),displayName:'Hal Held',template:'User',lifecycle:'active',hold:{kind:'restore',reason:'Restored snapshot'},passkeys:1,
 grants:{chat:'granted',library:'off',memory:'off',research:'off',health:'off',images:'off'},revision:7,...patch});

// ---- M-1: the held-account "Review hold" entry point on the person page (this Mac only) ----
test('rb3 X review M-1: a held person page offers Review hold; others do not',async()=>{
 const {c}=await board();
 c.open(id(6));const held=detail(c.state,c,c.selected());
 const hr=nodes(held).filter(n=>n.type===HoldReview);
 assert.equal(hr.length,1,'exactly one HoldReview on a held person');
 assert.equal(hr[0].props.personId,id(6));assert.equal(hr[0].props.name,'Hal Held');
 assert.match(tx(held),/On hold/);
 for(const n of [1,2]){c.open(id(n));assert.equal(nodes(detail(c.state,c,c.selected())).filter(x=>x.type===HoldReview).length,0,'no hold review for '+n);}
});
test('rb3 X review M-1: holdReviewOperation needs a ready directory, the same person and a reviewable hold',()=>{
 const ready=(people:AccessPerson[])=>({status:'ready' as const,people,holdNotice:null});
 assert.deepEqual(holdReviewOperation(ready([access({})]),id(6))?.op,{kind:'review-hold',targetId:id(6),expectedRevision:7});
 assert.equal(holdReviewOperation(ready([access({hold:null})]),id(6)),null,'no hold');
 assert.equal(holdReviewOperation(ready([access({})]),id(1)),null,'another person');
 assert.equal(holdReviewOperation({status:'unavailable',reason:'x'},id(6)),null,'unavailable');
 assert.equal(holdReviewOperation(null,id(6)),null,'not loaded');
 assert.equal(holdReviewOperation(ready([access({lifecycle:'retired'})]),id(6)),null,'a retired account has no hold review');
});
test('rb3 X review M-1: Review hold is disabled until the hold is loaded, and the phone never offers it',()=>{
 const html=renderToStaticMarkup(React.createElement(HoldReview,{personId:id(6),name:'Hal Held',onDone:()=>{}}));
 assert.match(html,new RegExp('<button[^>]*data-ua-review-hold="true"[^>]*disabled=""[^>]*>'+HOLD_REVIEW_LABEL+'</button>'));
 assert.match(html,/A hold is reviewed on this Mac only\. Releasing it never unblocks anyone\./);
 for(const f of ['src/lib/zeroos/personalUsersAccessView.ts','src/zer0/design/shellNav.ts'])assert.doesNotMatch(src(f),/review-hold|Review hold/,f);
});

// ---- M-2: Activity keeps the outcome and shows a badge when it is not confirmed ----
test('rb3 X review M-2: a refused event renders "Refused"; each non-confirmed outcome has its badge; confirmed has none',async()=>{
 const ev=(id:string,result:string)=>({id,at:'10:0'+id.length,actor:'You',summary:'Changed '+id,result});
 const {c,client}=await board(undefined,[ev('r','refused'),ev('f','failed'),ev('u','unknown'),ev('c','confirmed'),ev('x','ok')]);
 const list=await client.listActivity();
 assert.deepEqual(list.map(a=>a.result),['refused','failed','unknown','confirmed','unknown'],'result mapped; anything else is unknown, never done');
 c.state={...c.state,activity:list};
 const html=renderToStaticMarkup(React.createElement(()=>activityTab(c.state)));
 assert.match(html,/<strong>Changed r<\/strong> <span class="ua-badge" data-ua-result="refused">Refused<\/span>/);
 assert.match(html,/<strong>Changed f<\/strong> <span class="ua-badge fail" data-ua-result="failed">Not completed<\/span>/);
 assert.match(html,/<strong>Changed u<\/strong> <span class="ua-badge warn" data-ua-result="unknown">Outcome unknown<\/span>/);
 assert.match(html,/<strong>Changed c<\/strong><p>/,'confirmed: no badge');
 assert.equal((html.match(/data-ua-result=/g)??[]).length,4);
});

// ---- M-3: the remote-power row is hidden while the flag is off (Owner 21:14: RB3 ships with remote power OFF) ----
test('rb3 X review M-3: flag off (default) hides the whole power row and togglePower sends nothing, even for a Super with canPower',async()=>{
 const v=hostView([person(2,'Bo Sample',{super:true,canPower:true}),person(7,'Gil Super',{super:true})]);
 const {c,h}=await board(v);assert.equal(c.state.data?.remotePower,'disabled');
 for(const n of [2,7]){
  c.open(id(n));const page=renderToStaticMarkup(React.createElement(()=>detail(c.state,c,c.selected())));
  assert.doesNotMatch(page,/restart|shut down|ua-setting power|data-ua-power/i,'no power row for '+n);
  await c.togglePower();assert.equal(c.state.dialog,null);
 }
 assert.equal(h.calls.length,0,'no set-power is sent while the flag is off');
 const on=await board({...v,remotePowerRoutes:true} as HostUsersAccessView);on.c.open(id(2));
 assert.match(renderToStaticMarkup(React.createElement(()=>detail(on.c.state,on.c,on.c.selected()))),/aria-label="Can restart or shut down zeroOS, for Bo Sample"/,'flag on: the row is back');
 await on.c.togglePower();assert.deepEqual(on.h.calls.map(x=>x.body.action),['set-power']);
});

// ---- Lows L-1..L-5 ----
test('rb3 X review L-1: set-super/set-power/set-feature need status confirmed AND targetId === this person',async()=>{
 const answers:unknown[]=[{},{status:'refused'},{status:'confirmed'},{status:'confirmed',targetId:id(7)},{targetId:id(1)},null];
 const base=fakeHost(hostView(PEOPLE()));const d=await createUsersAccessClient(base.host,{} as never,()=>NOW).load();const ada=d.people.find(p=>p.id===id(1))!;
 for(const a of answers){
  const h={...base.host,act:async()=>a} as unknown as Parameters<typeof createUsersAccessClient>[0];const c=createUsersAccessClient(h,{} as never,()=>NOW);
  for(const run of [()=>c.setSuper(ada,true),()=>c.setPower(ada,false),()=>c.setFeature(ada,'memory',true)])
   await assert.rejects(run(),(e:unknown)=>e instanceof HostUsersAccessError&&/^Not done/.test(e.message),JSON.stringify(a));
 }
 const ok=createUsersAccessClient({...base.host,act:async()=>({status:'confirmed',targetId:id(1)})} as unknown as Parameters<typeof createUsersAccessClient>[0],{} as never,()=>NOW);
 await ok.setSuper(ada,true);assert.equal(await ok.setPower(ada,true),'confirmed');await ok.setFeature(ada,'memory',false);
});
test('rb3 X review L-2: the device dialog shows exactly Person, Device, Kind, App, Status, Last seen (no address, A 22:17)',async()=>{
 const v=hostView([person(1,'Ada Example',{signedIn:true,devices:[{id:'dev_1',name:'iPhone',kind:'phone',client:'Safari',online:true,lastSeenAt:NOW,signedInAt:NOW-3600_000}]})]);
 const {c}=await board(v);c.open(id(1));c.showDevice('dev_1');
 const body=dialogBody(c.state,c);
 assert.deepEqual(nodes(body).filter(n=>n.type==='dt').map(n=>tx(n)),[...DEVICE_ROWS]);
 assert.deepEqual([...DEVICE_ROWS],['Person','Device','Kind','App','Status','Last seen']);
});
test('rb3 X review L-3: the waiting notice says "Check the code on their screen…", never "words"',async()=>{
 const v=hostView([person(1,'Ada Example'),person(4,'Di Waiting',{status:'pending',pending:[{id:'cred_1',readBack:'ab'.repeat(32),expiresAt:NOW+600_000,status:'pending'}]})]);
 const {c}=await board(v);const t=tx(boardView(c.state,c));
 assert.match(t,/Check the code on their screen, then approve or decline\./);assert.doesNotMatch(t,/words/);
});
test('active invites explain registration and phase deadlines without claiming a link was viewed',async()=>{
 const {c}=await board(),d=c.state.data!;
 c.state={...c.state,tab:'invites',data:{...d,invites:[{id:'inv_a',name:'Casey',targetId:id(9),createdAt:NOW,openBy:NOW+300_000,state:'prepared'},{id:'inv_b',name:'Dana',targetId:id(8),createdAt:NOW,openBy:NOW+600_000,state:'spent'}]}};
 const html=renderToStaticMarkup(React.createElement(()=>invitesTab(c.state,c)));
 assert.match(html,/Casey[\s\S]*Device setup available[\s\S]*left to start registration/);
 assert.match(html,/Dana[\s\S]*Device setup complete · awaiting approval in Requests[\s\S]*left to approve/);
 assert.match(html,/Approval lets this device sign in to this Personal account/);
 assert.match(html,/Start registration by/);assert.match(html,/Approve by/);
 assert.match(html,/Account details unavailable/);
 assert.equal(inviteStateLabel({state:'spent'}),'Device setup complete · awaiting approval in Requests');
 assert.doesNotMatch(html,/Not opened yet|inv_a|inv_b|person_aaa/);
});
test('invite details show only the matched account’s grants, device count and conditional tool access',async()=>{
 const features={chat:true,projects:true,library:false,memory:true,imagine:false,biovault:false};
 const current=person(9,'Casey',{super:true,canPower:false,canInvite:true,rolesRevision:3,approvedCredentials:2,features});
 const other=person(8,'Casey',{super:false,canPower:false,canInvite:false,rolesRevision:1,approvedCredentials:0,features:{...features,projects:false,memory:false}});
 const render=async(row:ManagedPerson,targetId:string)=>{
  const {c}=await board(hostView([row,other]));const d=c.state.data!;
  c.state={...c.state,tab:'invites',data:{...d,invites:[{id:'opaque-invite',name:'Casey',targetId,createdAt:NOW,openBy:NOW+300_000,state:'prepared'}]}};
  return renderToStaticMarkup(React.createElement(()=>invitesTab(c.state,c)));
 };
 const first=await render(current,id(9));
 assert.match(first,/<details[^>]*><summary>Invite details<\/summary>/);
 for(const text of ['Super','Projects','Memory','Can invite people','2 approved devices'])assert.ok(first.includes(text),text);
 assert.match(first,/Library and Memory require Personal tools in Network/);
 assert.doesNotMatch(first,/Access when active:|Imagine|BioVault|opaque-invite|person_aaa|Copy link|qr code|Created by/i);
 const second=await render(current,id(8));
 assert.match(second,/Account role: User</);assert.doesNotMatch(second,/Personal user/);assert.match(second,/No approved devices/);assert.doesNotMatch(second,/Super|Can invite people|Imagine|BioVault|Remote power permission|2 approved devices/);
 assert.match(second,/Library and Memory require Personal tools in Network/);
 const image=await render({...current,features:{...features,imagine:true}},id(9));
 assert.match(image,/Assigned permissions: Imagine/);
 assert.match(image,/Imagine requires Personal tools and an available image model/);
 const missing=await render(person(9,'Casey'),id(9));
 assert.match(missing,/Account details unavailable/);assert.doesNotMatch(missing,/Projects|Personal user|approved devices/);
});
test('rb3 X review L-5: a blocked person\'s feature switch sends nothing',async()=>{
 const {c,h}=await board(hostView([person(3,'Cy Test',{status:'blocked'})]));c.open(id(3));
 for(const k of ['chat','memory','library'] as const)await c.toggleFeature(k,k);
 assert.equal(h.calls.length,0);assert.equal(c.state.dialog,null);
});
