import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {HostUsersAccessView} from '../shared/contracts/hostUsersAccess';
import type {ManagedPerson} from '../shared/contracts/personalManagement';
import {HostUsersAccessError} from '../src/lib/zeroos/hostUsersAccessApi';
import {INVITE_LIMIT,NOT_DONE,hasDevice,Helper2Error,applyHelper2,createHelper2Reads,createUsersAccessClient,mmss,normalizeView,timeLeft,toBoardPerson,usersAccessClient,type BoardData,type UsersAccessClient} from '../src/lib/zeroos/usersAccessClient';
import {POWER_DISABLED,UsersAccessBoardController} from '../src/lib/zeroos/usersAccessBoard';
import {CopyText} from '../src/components/zeroos/CopyText';
import {harness,elements,words,deferred,settle} from './phase2dUiHarness';
import {FEATURES,boardView,dialogBody,personRow,peopleTab,detail,invitesTab,requestsTab,StorageLimitEditor} from '../src/components/zeroos/users-access/UsersAccessBoard';

// Builder RB3 (Owner GO 2026-10-30 19:47): Users & Access on this Mac, mockup A-v2. Fake names and codes only.
test('storage Apply requires a dirty valid draft and waits for exact persisted readback',async()=>{
 let amount:number|null=200,hold=true;
 const pending=deferred<void>(),seen:Record<string,unknown>[]=[];
 const view=()=>hostView([person(1,'Synthetic',{storageLimitMb:amount})]);
 const fake={view:async()=>view(),act:async(body:Record<string,unknown>)=>{
  seen.push(body);if(hold)await pending.promise;
  amount=body.storageLimitMb as number|null;return {status:'confirmed' as const,targetId:body.targetId};
 }} as unknown as Parameters<typeof createUsersAccessClient>[0];
 const board=new UsersAccessBoardController(createUsersAccessClient(fake));await board.load();
 const h=harness(()=>StorageLimitEditor({person:board.selected()!,busy:board.state.busy,controller:board}));
 try{
  const render=()=>{const output=h.render();h.flush();return elements(output);};
  const button=()=>render().find(row=>row.type==='button'&&row.props.children==='Apply')!;
  const update=(value:string)=>{
   const input=render().find(node=>(node.props as {type?:string}).type==='number')!;
   (input.props as {onChange:(event:{currentTarget:{value:string}})=>void}).onChange({currentTarget:{value}});
  };
  render();assert.equal(button().props.disabled,true);
  update('4');assert.equal(button().props.disabled,true);
  update('750');assert.equal(button().props.disabled,false);
  button().props.onClick?.();assert.equal(button().props.disabled,true);
  assert.deepEqual(seen[0],{action:'set-storage-limit',targetId:id(1),accountRevision:3,remoteRevision:4,rolesRevision:5,storageLimitMb:750});
  pending.resolve();await settle();hold=false;render();assert.equal(board.selected()!.storageLimitMb,750);assert.equal(button().props.disabled,true);
  const toggle=render().find(node=>node.props.role==='switch'&&node.props['aria-label']==='Unlimited storage')!;
  toggle.props.onClick?.();
  assert.equal(button().props.disabled,false);button().props.onClick?.();await settle();render();
  assert.equal(board.selected()!.storageLimitMb,null);assert.equal(button().props.disabled,true);
 }finally{h.restore();}
});
type Node=React.ReactElement<Record<string,unknown>>;
function nodes(tree:React.ReactNode):Node[]{if(Array.isArray(tree))return tree.flatMap(nodes);if(!React.isValidElement<Record<string,unknown>>(tree))return [];return [tree,...nodes(tree.props.children as React.ReactNode)];}
function text(tree:React.ReactNode):string{if(Array.isArray(tree))return tree.map(text).join(' ');if(React.isValidElement<{children?:React.ReactNode}>(tree))return text(tree.props.children);return typeof tree==='string'||typeof tree==='number'?String(tree):'';}
const kind=(c:UsersAccessBoardController)=>c.state.dialog?.kind;
const tx=(t:React.ReactNode)=>text(t).replace(/\s+/g,' ').trim();
const src=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const id=(n:number)=>'person_'+String(n).padStart(32,'a');
const RB='ab'.repeat(32),NOW=1_800_000_000_000;
// Integrator (RB3, after Helper1 L3 contract types): `features` may be partial here on purpose, to test the MOCK defaults.
const person=(n:number,name:string,extra:Omit<Partial<ManagedPerson>,'features'>&{features?:Partial<NonNullable<ManagedPerson['features']>>}&Record<string,unknown>={}):ManagedPerson=>({id:id(n),name,accountRevision:3,remoteRevision:4,status:'approved',signedIn:false,invitations:[],pending:[],rolesRevision:5,...extra}) as ManagedPerson;
function hostView(people:ManagedPerson[]=[]):HostUsersAccessView{return {version:1,serverNow:NOW,reviewMs:900_000,revision:1,origin:'https://mac.example.ts.net',owner:{blocked:false,revision:1,credentials:[],invitations:[]},people};}
const PEOPLE=()=>[
 person(1,'Ada Example',{signedIn:true,devices:[{id:'dev_1',name:'iPhone',kind:'phone',client:'Safari',online:true,lastSeenAt:NOW,signedInAt:NOW-3600_000}]}),
 person(2,'Bo Sample',{super:true,approvedCredentials:2}),
 person(3,'Cy Test',{status:'blocked'}),
 person(4,'Di Waiting',{status:'pending',pending:[{id:'cred_1',readBack:RB,expiresAt:NOW+600_000,status:'pending'}]}),
 person(5,'Ed Invited',{status:'invited',invitations:[{id:'inv_1',status:'prepared',expiresAt:NOW+120_000}]}),
];
type Call={body:Record<string,unknown>};
function fakeHost(view=hostView(PEOPLE())){
 const calls:Call[]=[];let fail:string|null=null;
 return {calls,failNext(m:string){fail=m;},
  host:{view:async()=>structuredClone(view),act:async(body:Record<string,unknown>)=>{calls.push({body});if(fail){const m=fail;fail=null;throw new HostUsersAccessError(m);}
   if(body.action==='invite'){
    const key=body.targetId??id(9);let target=view.people.find(p=>p.id===key);
    if(!target&&!body.targetId){target=person(9,String(body.displayName),{status:'invited'});view.people.push(target);}
    target?.invitations.push({id:'inv_new',status:'prepared',expiresAt:NOW+300_000});
   }
   return body.action==='invite'?{status:'confirmed' as const,targetId:body.targetId??id(9),invitation:{id:'inv_new',secret:'A'.repeat(43),code:'1234-5678',expiresAt:NOW+300_000}}:{status:'confirmed' as const,targetId:body.targetId} /* Helper1 Q1: confirmed answers carry targetId */;}} as unknown as Parameters<typeof createUsersAccessClient>[0]};
}
const activity={loadActivity:async()=>({status:'ready' as const,events:[{id:'e1',at:'10:02',actor:'You',summary:'Approved Ada',result:'confirmed' as const}]})};
async function board(view?:HostUsersAccessView){const h=fakeHost(view);const client=createUsersAccessClient(h.host,activity as never,()=>NOW);const c=new UsersAccessBoardController(client,{},()=>NOW);await c.load();return {c,h,client};}

test('directory loading and failure do not claim an empty People list or expose phone invitation',()=>{
 const h=fakeHost(),client=createUsersAccessClient(h.host,activity as never,()=>NOW),c=new UsersAccessBoardController(client,{},()=>NOW);
 for(const error of ['', 'People could not be loaded.']) {
  c.state={...c.state,data:null,error};
  const tree=boardView(c.state,c,React.createElement('button',null,'Phone invitation sentinel')),body=tx(tree);
  assert.doesNotMatch(body,/No people yet|0 people|Phone invitation sentinel/);
  assert.match(body,error?/People could not be loaded/:/Loading people/);
  assert.equal(nodes(tree).filter(n=>typeof n.props.className==='string'&&n.props.className==='n').length,0);
 }
});
test('an unrecognized directory error gives one retry message without raw details', async()=>{
 const h=fakeHost(),client=createUsersAccessClient(h.host,activity as never,()=>NOW);
 client.load=async()=>{throw new HostUsersAccessError('unexpected private detail');};
 const c=new UsersAccessBoardController(client);
 await c.load();
 assert.equal(c.state.error,'People could not be loaded.');
 assert.doesNotMatch(tx(boardView(c.state,c)),/unexpected private detail/);
});

test('a failed directory read offers one retry without reporting a failed change',async()=>{
 const h=fakeHost(),client=createUsersAccessClient(h.host,activity as never,()=>NOW);
 const c=new UsersAccessBoardController(client);
 const load=client.load;
 client.load=async()=>{throw new HostUsersAccessError(NOT_DONE);};
 await c.load();
 const tree=boardView(c.state,c);
 assert.equal(tx(tree).split('People could not be loaded.').length,2);
 assert.doesNotMatch(tx(tree),/Not done|Nothing changed/);
 const retry=nodes(tree).find(n=>n.type==='button'&&n.props.children==='Retry');
 assert.ok(retry);
 client.load=load;
 await (retry.props.onClick as ()=>void)();await settle();
 assert.equal(c.state.error,'');
 assert.ok(c.state.data);
 assert.equal(h.calls.length,0);
});
test('a successful empty directory still shows the real empty state',async()=>{
 const {c}=await board(hostView([]));
 assert.match(tx(boardView(c.state,c)),/No people yet/);
 assert.match(tx(boardView(c.state,c)),/0 people/);
});

test('rb3 client: MOCK defaults are honest and listed; real fields win',()=>{
 const p=toBoardPerson(person(1,'Ada Example'));
 assert.equal(p.super,false);assert.equal(p.canPower,false);assert.equal(p.approvedCredentials,1);assert.deepEqual(p.devices,[]);
 assert.deepEqual(p.features,{chat:true,projects:true,library:true,memory:true,imagine:true,biovault:false},'69169 C2: absent features show the server baseline');
 const q=toBoardPerson(person(2,'Bo',{super:true,canPower:true,approvedCredentials:0,features:{memory:true}}));
 assert.equal(q.super,true);assert.equal(q.canPower,true);assert.equal(q.approvedCredentials,0);assert.equal(q.features.memory,true);
 assert.equal(toBoardPerson(person(3,'Cy',{canPower:true})).canPower,false,'canPower needs Super');
 assert.equal(toBoardPerson(person(4,'Di',{status:'invited'})).approvedCredentials,0);

});

test('rb3 client: requests and open invites come from the server view; expired ones are dropped',()=>{
 const v=hostView([...PEOPLE(),person(6,'Old',{status:'pending',pending:[{id:'cred_x',readBack:RB,expiresAt:NOW-1,status:'pending'}],invitations:[{id:'inv_x',status:'spent',expiresAt:NOW+9}]})]);
 const d=normalizeView(v,NOW+50);
 assert.deepEqual(d.requests.map(r=>[r.id,r.personId,r.name,r.device]),[['cred_1',id(4),'Di Waiting',null]]);
 assert.deepEqual(d.invites,[{id:'inv_1',name:'Ed Invited',targetId:id(5),createdAt:NOW+120_000-300_000,openBy:NOW+120_000,state:'prepared'}]);
 assert.equal(d.inviteLimit,INVITE_LIMIT);assert.equal(d.fetchedAt,NOW+50);
});

test('rb3 countdown uses server time, not the browser clock alone',()=>{
 const d={serverNow:NOW,fetchedAt:5_000} as BoardData;
 assert.equal(timeLeft(NOW+60_000,d,5_000),60_000);assert.equal(timeLeft(NOW+60_000,d,15_000),50_000);
 assert.equal(mmss(50_000),'0:50');assert.equal(mmss(61_000),'1:01');assert.equal(mmss(-5),'0:00');
});

test('rb3 client: payloads; MOCKs send nothing; invite needs a name',async()=>{
 const h=fakeHost(),c=createUsersAccessClient(h.host,activity as never,()=>NOW),d=await c.load(),[ada,bo,cy]=d.people;
 await c.setSuper(ada,true);await c.setSuper(bo,false);await c.block(ada);await c.unblock(cy);await c.disconnectAll();
 await c.approve(d.requests[0],d.people[3]);
 assert.deepEqual(h.calls.map(x=>x.body),[
  {action:'set-super',targetId:id(1),accountRevision:3,remoteRevision:4,rolesRevision:5,super:true},
  {action:'set-super',targetId:id(2),accountRevision:3,remoteRevision:4,rolesRevision:5,super:false},
  {action:'block',targetId:id(1),accountRevision:3,remoteRevision:4},
  {action:'unblock',targetId:id(3)},{action:'disconnect-all'},
  {action:'approve',targetId:id(4),accountRevision:3,remoteRevision:4,credentialId:'cred_1',readBack:RB}]);
 h.calls.length=0;
 await assert.rejects(c.invite('   ',d.origin),/Add their name first/);
 assert.equal(h.calls.length,0,'an empty name sends no request');
 assert.equal(await c.setPower(bo,false),'confirmed');await c.setFeature(ada,'memory',true);
 assert.deepEqual(h.calls.map(x=>x.body),[{action:'set-power',targetId:id(2),accountRevision:3,remoteRevision:4,rolesRevision:5,canPower:false},
  {action:'set-feature',targetId:id(1),accountRevision:3,remoteRevision:4,rolesRevision:5,feature:'memory',on:true}],'Helper1 bodies: 6 and 7 keys (rolesRevision, identity.ts:1531/:1568)');
 h.calls.length=0;
 const inv=await c.invite(' Casey ',d.origin);assert.deepEqual(h.calls[0].body,{action:'invite',displayName:'Casey'});
 assert.equal(inv.name,'Casey');assert.equal(inv.code,'1234-5678');assert.match(inv.link,/^https:\/\/mac\.example\.ts\.net\//);
 assert.deepEqual(await c.listActivity(),[{id:'e1',at:'10:02',title:'Approved Ada',detail:'You',result:'confirmed'}]);
 const off=createUsersAccessClient(h.host,{loadActivity:async()=>({status:'unavailable',reason:'Activity is not available.'})} as never);
 await assert.rejects(off.listActivity(),/Activity is not available/);
});

test('rb3 Super ON: Touch dialog, then the result inline; hiding the dialog keeps the result',async()=>{
 const {c,h}=await board();c.open(id(1));
 const run=c.toggleSuper();
 assert.equal(kind(c),'touch');assert.equal(c.state.note?.tone,'wait');
 c.close();assert.equal(c.state.dialog,null);
 await run;
 assert.deepEqual(h.calls[0].body,{action:'set-super',targetId:id(1),accountRevision:3,remoteRevision:4,rolesRevision:5,super:true});
 assert.deepEqual(c.state.note,{area:'person',tone:'ok',text:'Ada is now a Super.'});
 h.failNext('Not confirmed on this computer. Nothing changed.');
 await c.toggleSuper();assert.deepEqual(c.state.note,{area:'person',tone:'fail',text:'Not confirmed on this computer. Nothing changed.'});
});

test('rb3 Super OFF, Block and Unblock: in-page confirm only, no Mac confirmation',async()=>{
 const {c,h}=await board();c.open(id(2));
 c.toggleSuper();assert.equal(kind(c),'confirm');assert.equal(h.calls.length,0);
 await c.confirm();assert.deepEqual(h.calls.at(-1)!.body,{action:'set-super',targetId:id(2),accountRevision:3,remoteRevision:4,rolesRevision:5,super:false});
 assert.equal(c.state.dialog,null);
 c.askBlock();assert.equal(kind(c),'confirm');await c.confirm();assert.equal(h.calls.at(-1)!.body.action,'block');
 c.open(id(3));c.askBlock();assert.match(JSON.stringify(c.state.dialog),/Unblock Cy/);await c.confirm();assert.deepEqual(h.calls.at(-1)!.body,{action:'unblock',targetId:id(3)});
 assert.equal(h.calls.some(x=>x.body.action==='touch'),false);
});

test('rb3 Super switch is off-limits when not eligible or blocked',async()=>{
 const {c,h}=await board(hostView([person(1,'Ada',{approvedCredentials:0}),person(3,'Cy',{status:'blocked'})]));
 c.open(id(1));await c.toggleSuper();c.open(id(3));await c.toggleSuper();
 assert.equal(c.state.dialog,null);assert.equal(h.calls.length,0);
 c.open(id(1));const t=tx(detail(c.state,c,c.selected()));assert.match(t,/Only for someone who has joined with an approved device/);
});

test('rb3 power (routes on): needs Super; ON asks on the Mac (set-power, Helper1); a "disabled" answer is said plainly',async()=>{
 const {c,h,client}=await board({...hostView(PEOPLE()),remotePowerRoutes:true} as HostUsersAccessView);
 c.open(id(1));await c.togglePower();assert.equal(c.state.dialog,null,'not a Super: nothing happens');assert.equal(h.calls.length,0);
 c.open(id(2));const run=c.togglePower();assert.equal(kind(c),'touch');await run;
 assert.deepEqual(h.calls.at(-1)!.body,{action:'set-power',targetId:id(2),accountRevision:3,remoteRevision:4,rolesRevision:5,canPower:true});
 assert.deepEqual(c.state.note,{area:'person',tone:'ok',text:'Bo may now restart and shut down zeroOS.'});
 assert.equal(c.state.data?.remotePower,'enabled');
 const page=renderToStaticMarkup(React.createElement(()=>detail(c.state,c,c.selected())));assert.match(page,/aria-label="Can restart or shut down zeroOS, for Bo Sample"/);
 h.failNext('Not done. Nothing changed. Refresh and try again; zeroOS on this Mac may ask you to unlock once.');
 await c.togglePower();assert.equal(c.state.note?.tone,'fail');assert.match(c.state.note!.text,/^Not done/,'a 409 (e.g. no fresh auth) shows inline');
 (client as {setPower:UsersAccessClient['setPower']}).setPower=async()=>'disabled';
 await c.togglePower();assert.match(c.state.note!.text,new RegExp(POWER_DISABLED.replace(/[.()]/g,'\\$&')+'$'));
 assert.match(POWER_DISABLED,/switched off on this Mac/);
});

test('rb3 review: Approve only after the code is confirmed; approving moves to People',async()=>{
 const {c,h}=await board();c.tab('requests');
 const t=tx(requestsTab(c.state,c));assert.match(t,/Di Waiting/);assert.match(t,/10:00/);assert.match(t,/Review/);
 c.review('cred_1');
 let body=nodes(dialogBody(c.state,c));
 const approve=()=>body.find(n=>n.type==='button'&&tx(n)==='Approve')!;
 assert.equal(approve().props.disabled,true);assert.match(tx(dialogBody(c.state,c)),/ABAB/);
 await c.approve();assert.equal(h.calls.length,0,'not matched: no request');
 c.match(true);body=nodes(dialogBody(c.state,c));assert.equal(approve().props.disabled,false);
 const approval=c.approve();assert.equal(kind(c),'touch');assert.match(c.state.note!.text,/Confirm on this Mac/);await approval;assert.equal(h.calls[0].body.action,'approve');
 assert.equal(c.state.tab,'people');assert.equal(c.state.sel,id(4));assert.match(c.state.note!.text,/new device can sign in as Di/);
});

test('rb3 invites: shown once at creation, never re-shown for older invites; limit enforced',async()=>{
 const {c,h}=await board();c.askInvite();assert.equal(kind(c),'invite');
 await c.makeInvite();assert.equal(h.calls.length,0,'empty name: Create stays off');
 c.askInvite();c.inviteName('Casey');await c.makeInvite();
 assert.equal(c.state.tab,'invites');assert.equal(c.state.shown,'inv_new');assert.equal(c.madeInvite('inv_new')?.name,'Casey');
 const old=nodes(invitesTab(c.state,c));
 assert.equal(old.some(n=>n.type==='button'&&tx(n)==='Show'),false,'no Show for an invite made elsewhere');
 assert.match(tx(invitesTab(c.state,c)),/2\s+of\s+32\s+max/);
 const fresh=invitesTab(c.state,c),ft=tx(fresh),fn=nodes(fresh);
 assert.match(ft,/New invite for Casey/);assert.match(ft,/1234-5678/);assert.match(ft,/5:00/);assert.match(ft,/shown only now/);
 const copy=fn.find(n=>n.type===CopyText);
 assert.ok(copy,'invite must use the confirmed clipboard control');
 assert.equal(copy.props.text,c.madeInvite('inv_new')!.link);
 assert.equal(copy.key,'inv_new','a new invitation starts a fresh copy status');
 const clip=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{}});
 const control=harness(()=>CopyText(copy.props as Parameters<typeof CopyText>[0]));
 try{
  elements(control.render()).find(n=>n.type==='button')!.props.onClick!();
  const feedback=words(control.render());
  assert.match(feedback,/QR code/);assert.doesNotMatch(feedback,/Copied|invite=|Select and copy the text manually/);
 }finally{control.restore();if(clip)Object.defineProperty(globalThis,'navigator',clip);else Reflect.deleteProperty(globalThis,'navigator');}
 assert.ok(fn.some(n=>n.props.role==='img'&&/QR/.test(String(n.props['aria-label']))));
 assert.equal(fn.some(n=>n.type==='button'&&tx(n)==='Show'),false,'A decision (1): no Show, not even for the invite made here');
 const full=await board(hostView(Array.from({length:32},(_,i)=>person(10+i,'P'+i,{status:'invited',invitations:[{id:'i'+i,status:'prepared',expiresAt:NOW+60_000}]}))));
 full.c.askInvite();assert.equal(full.c.state.dialog,null);assert.match(full.c.state.note!.text,/32 open invites/);
});

test('rb3 tick reloads once something runs out, at most every 3 s',async()=>{
 let t=NOW,loads=0;const h=fakeHost();const client=createUsersAccessClient(h.host,activity as never,()=>NOW);
 const counting:UsersAccessClient={...client,load:async()=>{loads++;return client.load();}};
 const c=new UsersAccessBoardController(counting,{},()=>t);await c.load();loads=0;
 t=NOW+10_000;c.tick();assert.equal(loads,0);
 t=NOW+130_000;c.tick();await new Promise(r=>setImmediate(r));assert.equal(loads,1,'the invite ran out');
 t=NOW+131_000;c.tick();assert.equal(loads,1,'throttled');
});

test('rb3 People row: no Manage button; the whole row is a button that opens the person page (Owner 19:51)',async()=>{
 const {c}=await board();
 const tree=peopleTab(c.state,c),all=nodes(tree);
 assert.equal(all.some(n=>/Manage/.test(tx(n))),false,'no Manage text');
 assert.doesNotMatch(src('src/components/zeroos/users-access/UsersAccessBoard.tsx').replace(/\/\*\*[\s\S]*?\*\//g,''),/Manage/,'no Manage outside comments');
 const rows=all.filter(n=>n.props['data-ua-person']);
 assert.deepEqual(rows.map(r=>r.props['data-ua-person']),[id(1),id(2),id(3)],'listed people only');
 for(const r of rows){assert.equal(r.type,'button');assert.equal(r.props.type,'button');assert.match(String(r.props['aria-label']),/^Open /);
  assert.equal(nodes(r.props.children as React.ReactNode).some(n=>n.type==='button'),false,'no nested buttons');
  assert.ok(nodes(r.props.children as React.ReactNode).some(n=>String(n.props.className).includes('ua-chev')),'chevron');}
 assert.equal(rows[0].props['aria-current'],'true');assert.match(String(rows[0].props.className),/\bsel\b/);assert.equal(rows[1].props['aria-current'],undefined);
 (rows[1].props.onClick as ()=>void)();
 assert.equal(c.state.sel,id(2));assert.equal(c.state.mobileSel,true);
 const again=nodes(personRow(c.selected()!,true,c))[1];assert.equal(again.props['aria-current'],'true');
 const html=renderToStaticMarkup(personRow(c.selected()!,true,c));
 assert.match(html,/^<li><button type="button" class="ua-person sel"[^>]*aria-current="true" aria-label="Open Bo Sample"/);
 const css=src('src/components/zeroos/users-access/usersAccess.css');
 for(const sel of ['.ua-person:hover','.ua-person:active','.ua-person.sel','.ua-person:focus-visible','.ua-chev'])assert.ok(css.includes(sel),sel);
});

test('rb3 page: four tabs, no Access rules/Recovery, person page parts, device details',async()=>{
 const {c}=await board();
 const page=boardView(c.state,c),t=tx(page);
 assert.deepEqual(nodes(page).filter(n=>n.props.role==='tab').map(n=>tx(n).replace(/[\s\d]+$/,'')),['People','Requests','Invites','Activity']);
 for(const gone of ['Access rules','Recovery tab','Remote & sensitive access','Owner','Studio'])assert.equal(t.includes(gone),false,gone);
 assert.match(t,/1 person is waiting to join/);
 const d=tx(detail(c.state,c,c.selected()));
 assert.equal(d.includes('Can restart / shut down zeroOS'),false,'X review M-3: power row hidden while the flag is off');
 for(const want of ['Super','What Ada can use','Chat','BioVault','Devices','iPhone','Sign out everywhere','Block Ada'])assert.ok(d.includes(want),want);
 c.showDevice('dev_1');const dv=tx(dialogBody(c.state,c));assert.doesNotMatch(dv,/address|100\.64/i);assert.match(dv,/Safari/);
 const w=src('src/components/zeroos/users-access/UsersAccessWorkspace.tsx');assert.match(w,/<UsersAccessBoard\/>/);
 const u=src('src/components/zeroos/users.tsx');assert.doesNotMatch(u,/Remote &amp; sensitive access/);
});

test('rb3 the dialog renders in a portal outside the board, so it carries the [data-users-access] scope itself (05C-r01)',()=>{
 const b=src('src/components/zeroos/users-access/UsersAccessBoard.tsx');
 assert.match(b,/<DialogPrimitive\.Overlay className="ua-overlay" data-users-access=""\/>/);
 assert.match(b,/<DialogPrimitive\.Content className="ua-dialog" data-users-access=""/);
 const css=src('src/components/zeroos/users-access/usersAccess.css');
 assert.match(css,/\[data-users-access\]\.ua-dialog\{position:fixed/);assert.match(css,/\[data-users-access\]\.ua-overlay\{position:fixed/);
});

// Helper1 Q2 (api-contract.md 94bf2f02): block clears canPower but KEEPS the stored super flag; unblock restores neither.
test('rb3 blocked Super: Super shows as stored, Power shows off, with a short note; nothing clears Super on block',async()=>{
 const {c,h}=await board({...hostView([person(2,'Bo Sample',{super:true,canPower:true,approvedCredentials:2,status:'blocked'})]),remotePowerRoutes:true} as HostUsersAccessView);
 c.open(id(2));
 const p=c.selected()!;assert.equal(p.super,true,'stored super is kept on a blocked person');
 const page=renderToStaticMarkup(React.createElement(()=>detail(c.state,c,p)));
 assert.match(page,/aria-checked="true" aria-label="Super for Bo Sample"/,'Super shown as stored');
 assert.match(page,/aria-checked="false" aria-label="Can restart or shut down zeroOS, for Bo Sample"/,'Power shown off while blocked');
 assert.match(tx(detail(c.state,c,p)),/Super is kept but does nothing while Bo is blocked\. Restart and shut down is off\./);
 c.askBlock();await c.confirm();
 assert.deepEqual(h.calls.at(-1)!.body,{action:'unblock',targetId:id(2)},'unblock sends no set-super/set-power');
 assert.equal(h.calls.some(x=>x.body.action==='set-super'||x.body.action==='set-power'),false,'block/unblock never touch Super or Power');
 assert.equal(c.state.note?.text,'Bo is unblocked. Restart and shut down stays off until you turn it on again.');
});
test('rb3 block a Super: only "block" is sent; Super is not cleared by the UI',async()=>{
 const {c,h}=await board();c.open(id(2));c.askBlock();await c.confirm();
 assert.deepEqual(h.calls.map(x=>x.body.action),['block']);
 assert.equal(c.state.note?.text,'Bo is blocked.');
});
test('rb3 Helper1 outcome: set-super/set-power/set-feature need {status:"confirmed"} for this person; a mismatched targetId is "Not done"',async()=>{
 const h=fakeHost(),c=createUsersAccessClient(h.host,activity as never,()=>NOW),d=await c.load(),[ada]=d.people;
 const wrong={...h.host,act:async(b:Record<string,unknown>)=>{h.calls.push({body:b});return {status:'confirmed',targetId:id(7)};}} as unknown as Parameters<typeof createUsersAccessClient>[0];
 const w=createUsersAccessClient(wrong,activity as never,()=>NOW);
 for(const run of [()=>w.setSuper(ada,true),()=>w.setPower(ada,false),()=>w.setFeature(ada,'memory',true)])await assert.rejects(run(),(e:unknown)=>e instanceof HostUsersAccessError&&/^Not done/.test(e.message));
 const right={...h.host,act:async()=>({status:'confirmed',targetId:id(1)})} as unknown as Parameters<typeof createUsersAccessClient>[0];
 const r=createUsersAccessClient(right,activity as never,()=>NOW);
 await r.setSuper(ada,true);assert.equal(await r.setPower(ada,true),'confirmed');await r.setFeature(ada,'memory',false);
});

test('rb3 A decision (1): invite secret shown once; Done or leaving Invites drops it for good, no re-show UI',async()=>{
 const {c}=await board();const withNew=()=>{const d=c.state.data!;c.state={...c.state,data:{...d,invites:[...d.invites,{id:'inv_new',name:'Casey',targetId:id(9),createdAt:NOW,openBy:NOW+300_000,state:'prepared'}]}};};
 c.askInvite();c.inviteName('Casey');await c.makeInvite();withNew();
 assert.equal(c.state.shown,'inv_new');assert.match(tx(invitesTab(c.state,c)),/1234-5678/);
 assert.equal('show' in c,false,'no show() on the controller');
 c.tab('people');assert.equal(c.state.shown,null);assert.equal(c.madeInvite('inv_new'),null,'secret gone after leaving Invites');
 c.tab('invites');withNew();assert.doesNotMatch(tx(invitesTab(c.state,c)),/1234-5678|New invite for/);
 c.askInvite();c.inviteName('Dee');await c.makeInvite();withNew();
 const done=nodes(invitesTab(c.state,c)).find(n=>n.type==='button'&&tx(n)==='Done')!;(done.props.onClick as ()=>void)();
 assert.equal(c.state.shown,null);assert.equal(c.madeInvite('inv_new'),null);
 assert.doesNotMatch(src('src/components/zeroos/users-access/UsersAccessBoard.tsx'),/>Show</);
});

test('rb3 A 21:13 (1): Add device makes an invite for THIS person (host invite with targetId), shown once on Invites; blocked people cannot',async()=>{
 const {c,h}=await board();c.open(id(1));
 const btn=nodes(detail(c.state,c,c.selected())).filter(n=>n.type==='button'&&tx(n)==='Add device');
 assert.equal(btn.length,1,'one Add device on the person page');assert.equal(btn[0].props.disabled,false);
 assert.equal(nodes(detail(c.state,c,c.selected())).some(n=>n.type==='button'&&/New invitation/.test(tx(n))),false);
 await c.addDevice();
 assert.deepEqual(h.calls.map(x=>x.body),[{action:'invite',targetId:id(1),accountRevision:3,remoteRevision:4}]);
 assert.equal(c.state.tab,'invites');assert.equal(c.state.shown,'inv_new');
 assert.deepEqual(c.state.made.map(i=>[i.personId,i.name,i.code]),[[id(1),'Ada Example','1234-5678']]);
 assert.equal(c.state.note?.tone,'ok');assert.match(c.state.note!.text,/Ada’s new device/);
 c.open(id(3));
 assert.equal(nodes(detail(c.state,c,c.selected())).find(n=>n.type==='button'&&tx(n)==='Add device')!.props.disabled,true,'blocked: disabled');
 await c.addDevice();assert.equal(h.calls.length,1,'blocked person: nothing sent');
});

test('rb3 A 21:13 (1): a request from someone who already has a device says Approve device; a first request says Approve',async()=>{
 const v=hostView([person(1,'Ada Example',{devices:[{...DEV,id:'dev_1'}],pending:[{id:'cred_2',readBack:RB,expiresAt:NOW+600_000,status:'pending'}]}),
  person(4,'Di Waiting',{status:'pending',pending:[{id:'cred_1',readBack:RB,expiresAt:NOW+600_000,status:'pending'}]})]);
 const {c}=await board(v);
 c.review('cred_2');let t=tx(dialogBody(c.state,c));
 assert.match(t,/New device/);assert.match(t,/Approve a new device for Ada Example\?/);
 assert.deepEqual(nodes(dialogBody(c.state,c)).filter(n=>n.type==='button'&&/^Approve/.test(tx(n))).map(tx),['Approve device']);
 c.close();c.review('cred_1');t=tx(dialogBody(c.state,c));
 assert.match(t,/Request to join/);assert.doesNotMatch(t,/Approve device/);
 assert.deepEqual(nodes(dialogBody(c.state,c)).filter(n=>n.type==='button'&&/^Approve/.test(tx(n))).map(tx),['Approve']);
});

test('Mac without a device inventory reader hides Remove device and sends nothing; Sign out everywhere stays',async()=>{
 const {c,h,client}=await board();c.open(id(1));
 assert.equal(client.removeDeviceWired,false);assert.equal(c.canRemoveDevice(),false);
 const page=detail(c.state,c,c.selected());
 assert.equal(nodes(page).filter(n=>n.type==='button'&&/Remove device/.test(tx(n))).length,0,'no Remove device button');
 assert.equal(nodes(page).some(n=>n.props['data-ua-remove-device']!==undefined),false);
 assert.match(tx(page),/To sign a device out now, block them or use Sign out everywhere/);assert.doesNotMatch(tx(page),/Remove device stops/);
 c.askRemoveDevice('dev_1');
 const refusedDialog=c.state.dialog;
 assert.equal(refusedDialog,null,'no confirm can be opened while not wired');
 c.showDevice('dev_1');const dlg=tx(dialogBody(c.state,c));assert.doesNotMatch(dlg,/Remove device/);assert.match(dlg,/To stop this device now, block Ada or use Sign out everywhere\./);c.close();
 // The MOCK client function stays: called directly it sends nothing and says plainly that nothing changed.
 await assert.rejects(client.removeDevice(c.selected()!,'dev_1'),(e:unknown)=>e instanceof HostUsersAccessError&&/^Not done\..*nothing changed.*Sign out everywhere/.test(e.message));
 assert.equal(h.calls.length,0,'MOCK: no request, no invented route');
 const top=nodes(boardView(c.state,c)).filter(n=>n.type==='button'&&tx(n)==='Sign out everywhere');assert.equal(top.length,1);
 c.askDisconnectAll();
 const dialog=c.state.dialog;
 assert.ok(dialog?.kind==='confirm');
 assert.match(dialog.confirm.text,/remote phones and browsers/i);
 assert.match(dialog.confirm.text,/this Mac stays signed in/i);
 assert.match(tx(detail(c.state,c,c.selected()!)),/remote phones and browsers\. This Mac stays signed in/i);
 await c.confirm();
 assert.deepEqual(h.calls.map(x=>x.body),[{action:'disconnect-all'}]);
 assert.match(c.state.note?.text??'',/remote sessions ended/i);
});

test('Mac Remove device confirms exact person and passkey, and refuses a changed selection or revision',async()=>{
 const view=hostView(PEOPLE()),h=fakeHost(view);
 const devices=[{...DEV,id:'a',name:'iPhone'},{...DEV,id:'b',name:'iPhone'}];
 const client=createUsersAccessClient(h.host,activity,()=>NOW,{devices:async()=>({...DEV_VIEW,version:1,pending:[],people:[{id:id(1),lastSeenAt:null,devices}]})});
 const c=new UsersAccessBoardController(client);await c.load();c.open(id(1));
 const buttons=nodes(detail(c.state,c,c.selected())).filter(n=>n.type==='button'&&tx(n)==='Remove device');
 assert.deepEqual(buttons.map(n=>n.props['aria-label']),['Remove device iPhone (1 of 2)','Remove device iPhone (2 of 2)']);
 c.askRemoveDevice('b');assert.match(tx(dialogBody(c.state,c)),/Remove iPhone \(2 of 2\)\?.*Ada Example/);c.close();assert.equal(h.calls.length,0);
 c.askRemoveDevice('unknown');assert.equal(c.state.dialog,null);
 c.askRemoveDevice('b');c.open(id(2));await c.confirm();assert.equal(h.calls.length,0);
 c.open(id(1));c.askRemoveDevice('b');view.people[0].remoteRevision++;await c.load();await c.confirm();assert.equal(h.calls.length,0);
 c.askRemoveDevice('b');const first=c.confirm();await c.confirm();devices.pop();await first;
 assert.deepEqual(h.calls.map(x=>x.body),[{action:'revoke-device',targetId:id(1),accountRevision:3,remoteRevision:5,credentialId:'b'}]);
 assert.equal(c.state.note?.tone,'ok');assert.deepEqual(c.selected()!.devices.map(d=>d.id),['a']);
 c.open(id(3));assert.equal(c.canRemoveDevice(),false);
 await assert.rejects(client.removeDevice(c.person(id(1))!,'someone-elses-id'),/Nothing changed/);assert.equal(h.calls.length,1);
});

test('rb3 X M8: a set-* answer counts only when it says exactly confirmed for this person',async()=>{
 for(const status of ['disabled','refused','pending','',0,false]){
  const h=fakeHost(),host={...h.host,act:async(b:Record<string,unknown>)=>{h.calls.push({body:b});return {status,targetId:b.targetId};}} as unknown as Parameters<typeof createUsersAccessClient>[0];
  const client=createUsersAccessClient(host,activity as never,()=>NOW),ada=(await client.load()).people.find(p=>p.id===id(1))!;
  await assert.rejects(client.setFeature(ada,'chat',false),(e:unknown)=>e instanceof HostUsersAccessError&&e.message===NOT_DONE,String(status));
  await assert.rejects(client.setSuper(ada,false),(e:unknown)=>e instanceof HostUsersAccessError&&e.message===NOT_DONE,String(status));
 }
});

test('rb3 X L-2: the retired own-device super-approve / super-decline actions are gone from the client contract and pages',()=>{
 for(const f of ['shared/contracts/hostUsersAccess.ts','src/lib/zeroos/hostUsersAccessApi.ts','src/lib/zeroos/usersAccessClient.ts','src/lib/zeroos/usersAccessBoard.ts','src/components/zeroos/users-access/UsersAccessBoard.tsx','src/lib/zeroos/personalUsersAccessView.ts','src/lib/zeroos/personalUsersAccessApi.ts'])
  assert.doesNotMatch(src(f),/super-approve|super-decline/,f);
});

test('rb3 X N-4 (D5): hasDevice is only true for an APPROVED person',()=>{
 for(const status of ['pending','blocked','invited','declined'])assert.equal(hasDevice({status,approvedCredentials:2,devices:[{...DEV}]} as never),false,status);
 assert.equal(hasDevice({status:'approved',approvedCredentials:1,devices:[]} as never),true);
 assert.equal(hasDevice({status:'approved',approvedCredentials:0,devices:[{...DEV}]} as never),true);
 assert.equal(hasDevice({status:'approved',approvedCredentials:0,devices:[]} as never),false);
});

test('rb3 X N-4 (c): Add device refuses an invite answered for anyone else (targetId must be this person)',async()=>{
 const h=fakeHost(),host={...h.host,act:async(b:Record<string,unknown>)=>{h.calls.push({body:b});return {status:'confirmed',targetId:id(9),invitation:{id:'inv_x',secret:'A'.repeat(43),code:'1234-5678',expiresAt:NOW+300_000}};}} as unknown as Parameters<typeof createUsersAccessClient>[0];
 const c=new UsersAccessBoardController(createUsersAccessClient(host,activity as never,()=>NOW),{},()=>NOW);await c.load();c.open(id(1));
 await c.addDevice();
 assert.equal(h.calls.length,1);assert.deepEqual(c.state.made,[],'no invite is shown');assert.equal(c.state.note?.tone,'fail');assert.match(c.state.note!.text,/Check Open invites/);
});

test('Mac Admin production wires per-device removal and verifies the selected credential after one confirmed write',async()=>{
 assert.equal(usersAccessClient.removeDeviceWired,true);
 const ada=toBoardPerson(person(1,'Ada Example',{devices:[{...DEV,id:'a'},{...DEV,id:'b'}]}));
 const body={action:'revoke-device',targetId:ada.id,accountRevision:3,remoteRevision:4,credentialId:'a'};
 for(const result of ['removed','last','still-present','missing-person','lost-sibling','malformed','duplicate-person','failed-read','wrong-echo','unconfirmed','lost-response'] as const){
  const writes:unknown[]=[];
  const host={...fakeHost().host,act:async(b:Record<string,unknown>)=>{writes.push(b);if(result==='lost-response')throw Error('disconnected');
   return {status:result==='unconfirmed'?'pending':'confirmed',...(result==='wrong-echo'?{targetId:id(2)}:{})};}};
  const client=createUsersAccessClient(host as never,activity as never,()=>NOW,{devices:async()=>{
   if(result==='failed-read')throw Error('disconnected');
   const devices=result==='still-present'?[{...DEV,id:'a'},{...DEV,id:'b'}]:result==='malformed'?[{}]:result==='lost-sibling'||result==='last'?[]:[{...DEV,id:'b'}];
   const row={id:ada.id,lastSeenAt:null,devices};
   return {...DEV_VIEW,version:1,pending:[],people:result==='missing-person'?[]:result==='duplicate-person'?[row,row]:[row]};}});
  const action=client.removeDevice(result==='last'?{...ada,devices:[ada.devices[0]]}:ada,'a');
  if(result==='removed'||result==='last')await action;else await assert.rejects(action,/could not verify|couldn’t verify/i,result);
  assert.deepEqual(writes,[body],result);
 }
});

const DEV={id:'cred_dev',name:'Pixel',kind:'phone',client:'Chrome',online:false,lastSeenAt:NOW-5,signedInAt:NOW-9};
function l4(routes:Record<string,{status:number;body:unknown}>){const urls:string[]=[];
 const request=(async(u:string)=>{urls.push(u);const path=u.replace('http://mac','');const x=routes[path]??{status:404,body:{ok:false,code:'ZEROOS-RB3-404',error:{message:'Not found.'}}};
  return {ok:x.status>=200&&x.status<300,status:x.status,json:async()=>x.body};}) as unknown as typeof fetch;
 return {urls,reads:createHelper2Reads('http://mac',request)};}
const INV_LIST={version:1,serverNow:NOW,openWindowSeconds:300,reviewWindowSeconds:900,limit:20,count:3,truncated:false,invites:[
 {id:'inv_1',kind:'person',targetId:id(5),name:'Ed Invited',phase:'open',state:'prepared',createdAt:NOW-180_000,openBy:NOW+120_000,reviewBy:null,expiresAt:NOW+120_000,expiresAtIso:'',secondsLeft:120,credentialId:null},
 {id:'inv_r',kind:'person',targetId:id(4),name:'Di Waiting',phase:'review',state:'spent',createdAt:NOW-400_000,openBy:NOW-100_000,reviewBy:NOW+600_000,expiresAt:NOW+600_000,expiresAtIso:'',secondsLeft:600,credentialId:'cred_1'},
 {id:'inv_s',kind:'super',targetId:'owner',name:'',phase:'open',state:'prepared',createdAt:NOW,openBy:NOW+300_000,reviewBy:null,expiresAt:NOW+300_000,expiresAtIso:'',secondsLeft:300,credentialId:null}]};
const DEV_VIEW={version:1,serverNow:NOW,onlineWindowSeconds:120,owner:{lastSeenAt:NOW,devices:[{...DEV,id:'own',name:'Mac admin phone'}]},
 people:[{id:id(2),lastSeenAt:NOW-5,devices:[DEV]}],pending:[{targetId:id(4),credentialId:'cred_1',device:{name:'Galaxy',kind:'phone',client:'Chrome'}}]};

test('rb3 Helper2 L4: separate invites/devices GETs, `limit` not inviteLimit, person invites only, devices joined by id/credentialId',async()=>{
 const {urls,reads}=l4({'/identity/users-access/invites':{status:200,body:{ok:true,data:INV_LIST}},'/identity/users-access/devices':{status:200,body:{ok:true,data:DEV_VIEW}}});
 const h=fakeHost(),c=createUsersAccessClient(h.host,activity as never,()=>NOW,reads),d=await c.load();
 assert.deepEqual(urls.sort(),['http://mac/identity/users-access/devices','http://mac/identity/users-access/invites']);
 assert.equal(d.inviteLimit,20,'`limit` from the L4 list');
 assert.deepEqual(d.invites.map(i=>[i.id,i.state,i.openBy]),[['inv_1','prepared',NOW+120_000],['inv_r','spent',NOW+600_000]],'no kind:super row (t612u)');
 const bo=d.people.find(p=>p.id===id(2))!;assert.deepEqual(bo.devices.map(x=>x.name),['Pixel']);assert.equal(bo.lastSeenAt,NOW-5);
 assert.equal(d.people.some(p=>p.devices.some(x=>x.id==='own')),false,'the owner block is never shown as a person device');
 assert.deepEqual(d.requests[0].device,{name:'Galaxy',kind:'phone',client:'Chrome'});
 assert.equal(d.extrasNote,undefined);assert.equal(h.calls.length,0,'reads only');
 const legacy=applyHelper2(normalizeView({...hostView(PEOPLE()),inviteLimit:7} as never,NOW),{...INV_LIST,limit:undefined} as never,null);
 assert.equal(legacy.inviteLimit,INVITE_LIMIT,'inviteLimit is not read; the L4 field is `limit`');
});

test('rb3 Helper2 L4: 404 (not live yet) falls back to the view (MOCK); a real refusal envelope is shown, not hidden',async()=>{
 const none=l4({}),h=fakeHost();
 const d=await createUsersAccessClient(h.host,activity as never,()=>NOW,none.reads).load();
 assert.deepEqual(d.invites.map(i=>i.id),['inv_1']);assert.equal(d.inviteLimit,INVITE_LIMIT);assert.equal(d.extrasNote,undefined);
 assert.deepEqual(d.people[0].devices.map(x=>x.id),['dev_1'],'view devices kept');
 const refused=l4({'/identity/users-access/devices':{status:403,body:{ok:false,code:'ZEROOS-IDENTITY-003',error:{message:'Not allowed here.'}}}});
 await assert.rejects(refused.reads.devices(),(e:unknown)=>e instanceof Helper2Error&&e.status===403&&e.code==='ZEROOS-IDENTITY-003'&&e.message==='Not allowed here.');
 const r=await createUsersAccessClient(h.host,activity as never,()=>NOW,refused.reads).load();
 assert.equal(r.extrasNote,'Not allowed here.');
 const c=new UsersAccessBoardController(createUsersAccessClient(h.host,activity as never,()=>NOW,refused.reads),{},()=>NOW);await c.load();
 assert.match(tx(peopleTab(c.state,c)),/could not be loaded: Not allowed here\./);
 const bad=l4({'/identity/users-access/invites':{status:200,body:{ok:false,code:'X',error:{message:'Nope.'}}}});
 await assert.rejects(bad.reads.invites(),/Nope\./);
 assert.match(src('src/lib/zeroos/usersAccessClient.ts'),/createHelper2Reads\('http:\/\/127\.0\.0\.1:8787'\)/,'production wiring calls the L4 reads');
});
test('rb3 phone: never offers set-super, set-power or a BioVault switch (Helper1: phone 403)',()=>{
 for(const f of ['personal/main.ts','personal/ui/phoneShell.ts','personal/ui/capabilityView.ts','personal/ui/approvalWait.ts','src/lib/zeroos/personalUsersAccessApi.ts','src/lib/zeroos/personalUsersAccessView.ts']){
  let s='';try{s=src(f);}catch{continue;}
  assert.doesNotMatch(s,/set-super|set-power|setSuper|setPower/,f);
  // RB3 M3: capabilityView.ts reads the 0007 canPower field (read-only, never sent); nowhere else may build a canPower value.
  const writes=(s.match(/canPower\s*:[^\n]*/g)??[]);
  assert.deepEqual(writes,f==='personal/ui/capabilityView.ts'?['canPower: raw.canPower === true, powerAvailable: raw.powerAvailable === true && raw.canPower === true }, ignoredFields };']:[],f);
  // A grantee can open their own BioVault. Only the manager builds controls for another person.
  if(f.includes('personalUsersAccess'))assert.doesNotMatch(s,/['"]biovault['"]/i,f);
 }
});

test('rb3 BioVault on this Mac: the admin can switch it per person (the BioVault refusal is phone-only, Helper1 0007)',async()=>{
 const {c,h}=await board();c.open(id(1));
 const page=renderToStaticMarkup(React.createElement(()=>detail(c.state,c,c.selected())));
 const m=page.match(/<button[^>]*aria-label="BioVault for Ada Example"[^>]*>/);
 assert.ok(m,'BioVault row and switch are shown on the desktop person page');
 assert.doesNotMatch(m![0],/disabled/,'BioVault switch is not disabled for an unblocked person');
 await c.toggleFeature('biovault','BioVault');
 assert.deepEqual(h.calls.at(-1)!.body,{action:'set-feature',targetId:id(1),accountRevision:3,remoteRevision:4,rolesRevision:5,feature:'biovault',on:true});
 assert.equal(c.state.note?.text,'BioVault is on for Ada.');
});

// RB3 (A 22:17, Helper2 patch 0020): no device address anywhere, this Mac included. Even an older server that still sends
// one (in the view or in GET /identity/users-access/devices) never gets it into the board data or onto the page.
test('rb3 no device address renders on this Mac: dropped at parse, absent from the person page and the device dialog',async()=>{
 const ADDR='100.64.0.9',leak={id:'dev_1',name:'iPhone',kind:'phone',client:'Safari',tailnetAddress:ADDR,address:'fd7a::1',online:true,lastSeenAt:NOW,signedInAt:NOW-1};
 const {c}=await board(hostView([person(1,'Ada Example',{signedIn:true,devices:[leak,{...leak,id:'dev_2',kind:'toaster'}]})]));
 assert.deepEqual(c.state.data!.people[0].devices.map(d=>d.kind),['phone','unknown'],'an unknown kind becomes unknown');
 assert.deepEqual(Object.keys(c.state.data!.people[0].devices[0]).sort(),['client','id','kind','lastSeenAt','name','online','signedInAt'],'exactly Helper2 PersonDevice');
 const joined=applyHelper2(normalizeView(hostView([person(1,'Ada Example')]),NOW),null,{version:1,serverNow:NOW,onlineWindowSeconds:120,owner:{lastSeenAt:null,devices:[]},people:[{id:id(1),lastSeenAt:NOW,devices:[leak]}],pending:[]});
 assert.equal(JSON.stringify(joined).includes(ADDR),false,'the L4 join drops it too');
 const html=renderToStaticMarkup(React.createElement(React.Fragment,null,boardView(c.state,c),detail(c.state,c,c.selected())));
 c.showDevice('dev_1');const body=dialogBody(c.state,c),dlg=tx(body)+' '+JSON.stringify(nodes(body).map(n=>Object.entries(n.props).filter(([k])=>k!=='children').map(([k,v])=>k+'='+String(v))));
 for(const h of [html,dlg]){assert.equal(h.includes(ADDR),false);assert.equal(h.includes('fd7a'),false);assert.doesNotMatch(h,/address|tailnet/i);}
 assert.match(dlg,/Safari/);
 for(const f of ['src/lib/zeroos/usersAccessClient.ts','src/components/zeroos/users-access/UsersAccessBoard.tsx','src/lib/zeroos/personalUsersAccessApi.ts','src/lib/zeroos/personalUsersAccessView.ts'])
  assert.doesNotMatch(src(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm,''),/tailnet|Private network address/i,f);
});

test('Owner baseline Chat has no permission switch; optional controls and Block remain',async()=>{
 const {c,h}=await board();c.open(id(1));
 assert.equal(FEATURES.some(([key])=>key==='chat'),false);assert.equal(FEATURES.some(([key])=>key==='projects'),false);
 const html=renderToStaticMarkup(React.createElement(()=>detail(c.state,c,c.selected())));assert.doesNotMatch(html,/Chat, Projects, Library and Memory are included/);assert.doesNotMatch(html,/aria-label="Chat for/);assert.match(html,/Block Ada/);assert.match(html,/Checking phone access/);
 await c.toggleFeature('chat','Chat');assert.equal(h.calls.length,0);await c.toggleFeature('projects','Projects');assert.equal(h.calls.length,0);await c.toggleFeature('imagine','Imagine');assert.equal(h.calls.at(-1)!.body.feature,'imagine');
});

test('Add device keeps a refusal visible on the resulting screen and creates no share card',async()=>{
 const {h,c}=await board();c.open(id(1));h.failNext('Confirmation declined on this Mac.');
 await c.addDevice();
 const html=renderToStaticMarkup(boardView(c.state,c));assert.match(html,/Confirmation declined on this computer/);
 assert.doesNotMatch(html,/data-ua-new-invite/);assert.equal(h.calls.length,1);
});

test('a missing add-device echo cannot expose an invite listed under another person with the same name',async()=>{
 const invite={id:'inv_wrong',secret:'B'.repeat(43),code:'5678-1234',expiresAt:NOW+300_000};
 const view=hostView([person(1,'Same name'),person(2,'Same name',{invitations:[{id:invite.id,status:'prepared',expiresAt:invite.expiresAt}]})]);
 const host={view:async()=>view,act:async()=>({status:'confirmed' as const,invitation:invite})};
 const c=new UsersAccessBoardController(createUsersAccessClient(host,activity as never,()=>NOW),{},()=>NOW);await c.load();c.open(id(1));await c.addDevice();
 assert.equal(c.state.shown,null);assert.equal(c.state.note?.tone,'fail');
 const html=renderToStaticMarkup(boardView(c.state,c));assert.match(html,/check.*open invites/i);assert.doesNotMatch(html,/5678-1234|data-ua-new-invite/);
});

test('an issued add-device secret stays hidden when its post-issuance directory read fails or the invite is no longer open',async()=>{
 const issued={id:'inv_new',secret:'A'.repeat(43),code:'1234-5678',expiresAt:NOW+300_000};
 for(const status of ['read failure','revoked','spent','expired']){
  let reads=0,writes=0;
  const host={view:async()=>{reads++;if(status==='read failure'&&reads===2)throw Error('synthetic read refusal');
   return hostView([person(1,'Ada Example',{invitations:[{id:issued.id,status,expiresAt:issued.expiresAt}]})]);},
   act:async()=>{writes++;return {status:'confirmed' as const,invitation:issued};}};
  const c=new UsersAccessBoardController(createUsersAccessClient(host,activity as never,()=>NOW),{},()=>NOW);await c.load();c.open(id(1));await c.addDevice();
  assert.equal(writes,1,status);assert.equal(c.state.shown,null,status);
  const html=renderToStaticMarkup(boardView(c.state,c));assert.match(html,/Check Open invites/);assert.doesNotMatch(html,/1234-5678|data-ua-new-invite/);
 }
});

test('Add device never reports ready or redisplays the secret after its authoritative list refresh fails',async()=>{
 const invite={id:'inv_once',secret:'B'.repeat(43),code:'4321-8765',expiresAt:NOW+300_000};
 const v=hostView([person(1,'Test account')]);let reads=0,writes=0;
 const host={view:async()=>{if(++reads===3)throw new HostUsersAccessError('Directory unavailable.');return structuredClone(v);},
  act:async()=>{writes++;v.people[0].invitations.push({id:invite.id,expiresAt:invite.expiresAt,status:'prepared'});return {status:'confirmed' as const,invitation:invite};}};
 const c=new UsersAccessBoardController(createUsersAccessClient(host,activity as never,()=>NOW),{},()=>NOW);
 await c.load();await c.addDevice();
 assert.equal(writes,1);assert.equal(c.state.note?.tone,'fail');assert.match(c.state.note!.text,/Check Open invites/i);
 assert.equal(c.state.shown,null);assert.deepEqual(c.state.made,[]);
 await c.load();assert.doesNotMatch(renderToStaticMarkup(invitesTab(c.state,c)),/data-ua-new-invite|4321-8765|Invite ready/);assert.equal(writes,1);
});

test('leaving Invites while issuance is pending never reopens or re-shares it on return',async()=>{
 const {client}=await board();let resolve!:()=>void;
 const gate=new Promise<void>(done=>{resolve=done;});const original=client.addDevice;
 client.addDevice=async(p,origin)=>{await gate;return original(p,origin);};
 const c=new UsersAccessBoardController(client,{},()=>NOW);await c.load();const first=c.addDevice();
 c.tab('people');c.tab('invites');resolve();await first;
 assert.equal(c.state.busy,false);assert.equal(c.state.shown,null);assert.equal(c.state.note,null);
 assert.doesNotMatch(renderToStaticMarkup(invitesTab(c.state,c)),/data-ua-new-invite|1234-5678/);
});

test('a prepared helper row cannot revive a revoked or differently targeted canonical invite',()=>{
 const base=normalizeView(hostView(PEOPLE()),NOW);
 const helper={...INV_LIST,invites:[INV_LIST.invites[0]]} as never;
 assert.equal(applyHelper2(base,helper,null).invites.length,1);
 for(const fields of [{targetId:id(1)},{openBy:NOW+99_000},{id:'different'}]){
  const changed={...base,invites:base.invites.map(row=>({...row,...fields}))};
  assert.equal(applyHelper2(changed,helper,null).invites.length,0);
 }
 assert.equal(applyHelper2({...base,invites:[]},helper,null).invites.length,0);
 assert.equal(applyHelper2(base,{...INV_LIST,invites:[]} as never,null).invites.length,0);
});

test('only Imagine and BioVault have personal switches; baseline features are not toggles',()=>{
 assert.deepEqual(FEATURES.map(([key])=>key),['imagine','biovault']);
});


test('mixed-device account rows show each device with its own icon instead of labelling Windows as a phone',async()=>{
 const {c}=await board();
 const p=toBoardPerson(person(1,'Mixed devices',{devices:[
  {id:'phone',name:'iPhone',kind:'phone',client:'Safari',lastSeenAt:NOW},
  {id:'pc',name:'Windows PC',kind:'desktop',client:'Edge',lastSeenAt:NOW},
 ]}));
 const row=personRow(p,false,c),summaries=nodes(row).filter(n=>n.props.className==='ua-device-summary');
 assert.equal(summaries.length,2);
 assert.match(renderToStaticMarkup(summaries[0]),/lucide-smartphone/);
 assert.match(renderToStaticMarkup(summaries[1]),/lucide-monitor/);
 assert.match(tx(summaries[0]),/iPhone/);assert.match(tx(summaries[1]),/Windows PC/);
 const empty=renderToStaticMarkup(personRow(toBoardPerson(person(2,'No device')),false,c));
 assert.match(empty,/No devices yet/);assert.doesNotMatch(empty,/lucide-smartphone/);
});

test('Mac user deletion reviews the exact person and retained copies before sending a revision-bound request',async()=>{
 const {c,h}=await board();c.open(id(1));c.askDeleteUser();
 assert.equal(h.calls.length,0);assert.equal(kind(c),'confirm');
 const copy=tx(dialogBody(c.state,c));
 assert.match(copy,/Ada Example/);
 assert.ok(copy.includes('This person and their chats, images, files, projects, Memory and BioVault data will be removed completely. Backups and exports you already made are kept. This can’t be undone.'));assert.doesNotMatch(copy,/Mac|pseudonymous|integrity/);
 c.close();assert.equal(h.calls.length,0);
 c.askDeleteUser();await c.confirm();
 assert.deepEqual(h.calls.map(x=>x.body),[{action:'delete-user',targetId:id(1),accountRevision:3,remoteRevision:4}]);
 assert.equal(c.state.note?.tone,'ok');assert.match(c.state.note!.text,/Ada Example.*deleted/);
});

test('Mac user deletion refuses a changed selection, stale revision, failed directory or missing target',async()=>{
 for(const change of ['selection','account','remote','load failure','missing']){
  const {c,h}=await board();c.open(id(1));c.askDeleteUser();
  if(change==='selection')c.open(id(2));
  else if(change==='load failure')c.state={...c.state,error:'Directory unavailable'};
  else if(change==='missing')c.state.data!.people=c.state.data!.people.filter(p=>p.id!==id(1));
  else c.state.data!.people[0][change==='account'?'accountRevision':'remoteRevision']++;
  await c.confirm();assert.equal(h.calls.length,0,change);assert.notEqual(c.state.note?.tone,'ok',change);
 }
});

test('Mac user deletion never claims nothing changed or success for uncertain replies',async()=>{
 for(const result of ['pending','network','missing echo','wrong echo']){
  const host={view:async()=>hostView(PEOPLE()),act:async()=>{
   if(result==='pending')throw new HostUsersAccessError('Access ended. Data deletion is pending.');
   if(result==='network')throw Error('offline');
   return {status:'confirmed' as const,...(result==='wrong echo'?{targetId:id(2)}:{})};
  }};
  const c=new UsersAccessBoardController(createUsersAccessClient(host,activity as never,()=>NOW),{},()=>NOW);
  await c.load();c.open(id(1));c.askDeleteUser();await c.confirm();
  assert.equal(c.state.note?.tone,'fail',result);assert.doesNotMatch(c.state.note!.text,/Nothing changed|were deleted/);
  assert.match(c.state.note!.text,result==='pending'?/deletion is pending/:/could not be confirmed/);
 }
});

test('Mac user deletion is absent without its host capability and refuses owner, held or retired identities',async()=>{
 const {c,client,h}=await board();
 delete client.deleteUser;
 c.askDeleteUser();assert.equal(c.state.dialog,null);
 assert.doesNotMatch(renderToStaticMarkup(boardView(c.state,c)),/data-ua-delete-user/);
 const wired=createUsersAccessClient(h.host,activity as never,()=>NOW);
 for(const p of [toBoardPerson({...person(1,'Owner'),id:'owner'}),toBoardPerson(person(1,'Held',{status:'held'})),toBoardPerson(person(1,'Retired',{status:'retired'}))]){
  await assert.rejects(()=>wired.deleteUser!(p),/existing user/);
 }
 assert.equal(h.calls.length,0);
});

test('Mac user deletion cannot be submitted twice while its first request is pending',async()=>{
 const {c,client,h}=await board();const original=client.deleteUser!;let release!:()=>void;
 const wait=new Promise<void>(resolve=>{release=resolve;});
 client.deleteUser=async p=>{await wait;return original(p);};
 c.askDeleteUser();const first=c.confirm();c.askDeleteUser();await c.confirm();
 release();await first;assert.equal(h.calls.length,1);
});

test('prompt filter displays signed readback for Mac admin and a selected person',async()=>{
 let on=true,revision=0;
 const pending=deferred<void>(),seen:Record<string,unknown>[]=[];
 const fake={view:async()=>{
  const view=hostView([person(1,'Filter Fixture',{promptFilter:{on:true,revision:0,accountRevision:3}})]);
  return {...view,owner:{...view.owner,promptFilter:{on,revision,accountRevision:9}}};
 },act:async(body:Record<string,unknown>)=>{
  seen.push(body);await pending.promise;on=false;revision++;return {status:'confirmed' as const,targetId:'studio'};
 }};
 const board=new UsersAccessBoardController(createUsersAccessClient(fake));await board.load();
 const people=()=>nodes(peopleTab(board.state,board));
 const lookup=(label:string)=>people().find(row=>row.props.role==='switch'&&row.props['aria-label']===label);
 assert.equal(lookup('Prompt filter for Mac admin')?.props['aria-checked'],true);
 assert.match(tx(detail(board.state,board,board.selected())),/Prompt filter/);
 const operation=board.togglePromptFilter('studio');
 assert.equal(lookup('Prompt filter for Mac admin')?.props['aria-checked'],true);
 assert.deepEqual(seen,[{action:'set-prompt-filter',targetId:'studio',accountRevision:9,filterRevision:0,on:false}]);
 pending.resolve();await operation;
 assert.equal(lookup('Prompt filter for Mac admin')?.props['aria-checked'],false);
 board.dispose();
});

test('Mac Users & Access clears metadata reports when the Admin session changes',async()=>{
 const response=deferred<{reportId:string;kind:'image';reporter:string;at:string}[]>();
 let session='admin-a';
 const fake={view:async()=>({...hostView([]),badResponseVersion:1 as const}),
  act:async()=>({status:'confirmed' as const}),badResponses:()=>response.promise};
 const activity={loadActivity:async()=>({status:'ready' as const,events:[]})};
 const board=new UsersAccessBoardController(createUsersAccessClient(fake,activity),{},()=>NOW,()=>session);
 await board.load();board.tab('activity');session='admin-b';board.refreshPhoneAuthority();
 response.resolve([{reportId:'local-flag',kind:'image',reporter:'Fixture user',at:new Date(NOW).toISOString()}]);
 await settle();assert.equal(board.state.reports,undefined);
 await board.load();await settle();assert.match(tx(boardView(board.state,board)),/Fixture user/);
 board.tab('people');assert.equal(board.state.reports,undefined);board.dispose();
});

test('Mac admin Prompt filter row in the People card keeps the card inset, like the detail pane rows',()=>{
 const css=src('src/components/zeroos/users-access/usersAccess.css'),b=src('src/components/zeroos/users-access/UsersAccessBoard.tsx');
 assert.match(b,/<section className="ua-panel listpanel"[^>]*>[\s\S]*?<div className="ua-section"><h3>Mac admin<\/h3>/);
 assert.ok(css.includes('[data-users-access] .listpanel .ua-section{padding:18px 16px;border-bottom:0}'),'16px sides; .ua-listfoot border is the one divider');
 assert.ok(css.includes('[data-users-access] .ua-section{padding:18px 0;'),'the shared detail-pane section rule is unchanged');
 assert.ok(css.includes('[data-users-access] .listpanel>[data-ua-extras-note]{padding:12px 16px 0}'));
 assert.ok(css.includes('[data-users-access] .ua-panel[aria-label="Bad response reports"],[data-users-access] [data-ua-mac-hold],[data-users-access]>.ua-panel[role=status]{padding:16px 18px}'));
 assert.ok(css.includes('[data-users-access] .ua-dbody{padding:6px 24px 22px}'),'detail rows get their inset from .ua-dbody');
});

test('phone status distinguishes permission, host restrictions, missing model and on-demand use',async()=>{
 const {phoneToolHint}=await import('../src/components/zeroos/users-access/UsersAccessBoard');
 assert.match(phoneToolHint('off',true,true),/Personal tools are off.*Library.*Imagine/);
 assert.match(phoneToolHint('on',true,false),/image model/);
 assert.match(phoneToolHint('on',true,true),/loads on first use/);
 assert.doesNotMatch(phoneToolHint('on',false,true),/first use/);
 assert.match(phoneToolHint('unknown',true,true),/could not/);
 assert.match(phoneToolHint('unset',true,true),/Set up/);
});
