import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import type {HostUsersAccessView} from '../shared/contracts/hostUsersAccess';
import type {ManagedDirectory,ManagedPerson,ManagementContext} from '../shared/contracts/personalManagement';
import {createPersonalUsersAccessApi,parseSuperDevices,phoneRevokeDeviceBody,type PhoneUsersAccessApi} from '../src/lib/zeroos/personalUsersAccessApi';
import {mountPersonalUsersAccess} from '../src/lib/zeroos/personalUsersAccessView';
import {createUsersAccessClient} from '../src/lib/zeroos/usersAccessClient';
import {UsersAccessBoardController,freshApproveText,needsFreshApprove} from '../src/lib/zeroos/usersAccessBoard';
import {dialogBody} from '../src/components/zeroos/users-access/UsersAccessBoard';
import {PersonalRequestError} from './personalClient';
import {readFileSync} from 'node:fs';

// The phone removes one selected device by its opaque handle. Mac role changes use fresh native approval.
const id=(n:number)=>'person_'+String(n).padStart(32,'a');
const H1='dh_'+'A1b2C3d4'.repeat(4),H2='dh_'+'Z9y8X7w6'.repeat(4);
const devicesView=()=>({version:1,serverNow:1,onlineWindowSeconds:120,pending:[],people:[{id:id(1),lastSeenAt:5,devices:[
 {handle:H1,name:'iPhone',kind:'phone',client:'Safari',online:true,lastSeenAt:5},
 {handle:H2,name:'iPad',kind:'tablet',client:'zeroOS app',online:false,lastSeenAt:null}]},
 {id:id(2),lastSeenAt:null,devices:[{handle:'dh_'+'Q'.repeat(32),name:'Old phone',kind:'phone',client:'Safari',online:false,lastSeenAt:null}]}]});

test('rb3 item 6: SuperDevicesView parser keeps only well-formed handles and refuses a malformed view',()=>{
 const out=parseSuperDevices({...devicesView(),people:[{id:id(1),lastSeenAt:null,devices:[{handle:H1,name:'iPhone'},{handle:'cred_123',name:'Leaked id'},{id:'x',name:'No handle'},{handle:H2}]}]});
 assert.deepEqual(out[id(1)].map(d=>d.handle),[H1],'credential ids, missing handles and nameless rows are dropped');
 assert.deepEqual(out[id(1)][0],{handle:H1,name:'iPhone',kind:'unknown',client:'',online:false,lastSeenAt:null});
 for(const bad of [null,[],{version:2,people:[]},{version:1},{version:1,people:[{devices:[]}]},{version:1,people:[{id:id(1)}]}])assert.throws(()=>parseSuperDevices(bad),JSON.stringify(bad));
});

test('rb3 item 6: the phone API reads /users/devices, reads null (shows none) on failure, and Remove device uses the signed action route',async()=>{
 const reads:string[]=[];let writes=0;
 const api=createPersonalUsersAccessApi({read:async p=>{reads.push(p);return devicesView();},write:async path=>{assert.equal(path,'/users/actions');writes++;return {status:'confirmed'};}});
 assert.deepEqual(Object.keys((await api.devices!())!),[id(1),id(2)]);assert.deepEqual(reads,['/users/devices']);
 const down=createPersonalUsersAccessApi({read:async()=>{throw new PersonalRequestError('transport','down');},write:async()=>({})});
 assert.equal(await down.devices!(),null);
 const odd=createPersonalUsersAccessApi({read:async()=>({version:1,people:'x'}),write:async()=>({})});assert.equal(await odd.devices!(),null);
 assert.deepEqual(await api.removeDevice!(phoneRevokeDeviceBody(1,{id:id(1),accountRevision:2,remoteRevision:3},H1)),{status:'confirmed'});
 assert.equal(writes,1);
 assert.deepEqual(phoneRevokeDeviceBody(4,{id:id(1),accountRevision:2,remoteRevision:3},H1),{version:1,action:'revoke-device',grantRevision:4,targetId:id(1),accountRevision:2,remoteRevision:3,handle:H1});
});

import {El,doc} from './managedPeopleDom.fixture';
const CTX:ManagementContext={version:1,grantRevision:1,actions:['users.list','users.invite','users.approve','users.decline','users.block','users.revoke-sessions','users.cancel']};
const row=(n:number,name:string,status='approved'):ManagedPerson=>({id:id(n),name,accountRevision:2,remoteRevision:3,status,signedIn:false,invitations:[],pending:[],super:false,superChangedAt:null,canPower:false,approvedCredentials:1,rolesRevision:7,features:{chat:true,projects:true,library:false,memory:false,biovault:false,imagine:false}});
const DIR=(people=[row(1,'Ada Example'),row(2,'Bo Closed','blocked')]):ManagedDirectory=>({version:1,grantRevision:1,revision:1,people,nextCursor:null});
const settle=async()=>{for(let i=0;i<6;i++)await new Promise<void>(r=>setImmediate(r));};
function phone(api:PhoneUsersAccessApi,ctx=CTX){const root=new El('section');const v=mountPersonalUsersAccess(root as unknown as HTMLElement,api,()=>{},doc as unknown as Document,'https://phone.example.test');v.setContext(ctx);
 const card=(name:string)=>root.all().find(n=>n.tagName==='article'&&n.all().some(c=>c.tagName==='h2'&&c.textContent===name))!;
 const btn=(name:string,label:string)=>card(name).all().filter(n=>n.tagName==='button'&&n.textContent===label);
 const status=()=>root.all().find(n=>n.attrs.role==='status')!.textContent;return {root,v,card,btn,status};}

test('rb3 item 6 + X N-3: a phone Super sees each device; an eligible person has device actions; the handle never reaches the page',async()=>{
 const api=createPersonalUsersAccessApi({read:async p=>p==='/users/devices'?devicesView():DIR(),write:async()=>assert.fail('nothing is sent')});
 const ph=phone(api);await settle();
 const rows=ph.card('Ada Example').all().filter(n=>(n as El&{className:string}).className==='ua-device');
 assert.equal(rows.length,2);
 for(const [i,name,client] of [[0,'iPhone','Safari'],[1,'iPad','zeroOS app']] as const){assert.ok(rows[i].all().some(n=>n.tagName==='strong'&&n.textContent===name));assert.deepEqual(rows[i].all().filter(n=>n.tagName==='small').map(n=>n.textContent),[client],'device metadata contains client only, no invented seen time');}
 assert.equal(api.removeDeviceWired,true);assert.equal(ph.btn('Ada Example','Remove device').length,2);
 assert.equal(ph.btn('Ada Example','Keep device').length,0,'no confirmation until a specific device is selected');
 assert.equal(ph.card('Bo Closed').all().some(n=>(n as El&{className:string}).className==='ua-device'||n.textContent==='Remove device'),false,'a closed person shows no device actions');
 const dump=JSON.stringify(ph.root.all().map(n=>[n.textContent,n.dataset,n.attrs]));assert.doesNotMatch(dump,/dh_/,'the opaque handle is never put in the page');
 ph.v.destroy();
});

test('rb3 item 6: once wired, Remove device asks first; Keep does nothing; only confirming calls the signed action',async()=>{
 let writes=0;const api:PhoneUsersAccessApi={...createPersonalUsersAccessApi({read:async p=>p==='/users/devices'?devicesView():DIR(),write:async()=>{writes++;return {status:'confirmed'};}}),removeDeviceWired:true};
 const ph=phone(api);await settle();
 ph.btn('Ada Example','Remove device')[1].onclick!();
 assert.ok(ph.card('Ada Example').all().some(n=>n.textContent==='Remove iPad? This passkey can no longer sign in as Ada. Their other devices stay signed in, and their chats and files are kept.'));
 ph.btn('Ada Example','Keep device')[0].onclick!();assert.equal(ph.btn('Ada Example','Keep device').length,0);assert.equal(ph.btn('Ada Example','Remove device').length,2);
 ph.btn('Ada Example','Remove device')[1].onclick!();const confirm=ph.btn('Ada Example','Remove device').find(n=>n.dataset.managementAction==='true')!;confirm.onclick!();await settle();
 assert.equal(writes,1);assert.match(ph.status(),/^Device removed/);
 ph.v.destroy();
});

test('rb3 item 6: once served, Remove device sends revoke-device with the handle of that device only, then re-reads',async()=>{
 const sent:Record<string,unknown>[]=[];let reads=0;
 const api:PhoneUsersAccessApi={load:async()=>{reads++;return DIR();},act:async()=>assert.fail('not via people actions'),devices:async()=>parseSuperDevices(devicesView()),removeDevice:async b=>{sent.push(b);return {status:'confirmed'};},removeDeviceWired:true};
 const ph=phone(api);await settle();const before=reads;
 ph.btn('Ada Example','Remove device')[0].onclick!();ph.btn('Ada Example','Remove device').find(n=>n.dataset.managementAction==='true')!.onclick!();await settle();
 assert.deepEqual(sent,[{version:1,action:'revoke-device',grantRevision:1,targetId:id(1),accountRevision:2,remoteRevision:3,handle:H1}]);
 assert.ok(reads>before,'the list (and the handles) is read again');assert.match(ph.status(),/^Device removed\./);
 ph.v.destroy();
});

test('rb3 item 6: without users.revoke-sessions, or without a device list, there is nothing to press',async()=>{
 const api:PhoneUsersAccessApi={...createPersonalUsersAccessApi({read:async p=>p==='/users/devices'?devicesView():DIR(),write:async()=>({status:'confirmed'})}),removeDeviceWired:true};
 const ph=phone(api,{...CTX,actions:CTX.actions.filter(a=>a!=='users.revoke-sessions')});await settle();
 assert.equal(ph.btn('Ada Example','Remove device').length,0);ph.v.destroy();
 const none=phone({load:async()=>DIR(),act:async()=>({status:'confirmed'})});await settle();
 assert.equal(none.card('Ada Example').all().some(n=>/^Device:|Remove device/.test(n.textContent)),false,'a desktop/host api without devices shows none');none.v.destroy();
});

test('missing or closed target authority hides new Super actions; changing the caller drops earlier device confirmation',async()=>{
 const current=row(1,'Ada Example'),old={id:id(3),name:'Legacy',accountRevision:1,remoteRevision:1,status:'approved',signedIn:false,invitations:[],pending:[]};
 let calls=0;const api=createPersonalUsersAccessApi({read:async p=>p==='/users/devices'?devicesView():DIR([current,old,row(4,'Held','held'),{...row(5,'Other Super'),super:true}]),write:async()=>{calls++;return {status:'confirmed'};}});
 const ph=phone(api,{...CTX,actions:[...CTX.actions,'users.unblock','users.features']});await settle();
 for(const name of ['Legacy','Held','Other Super'])assert.equal(ph.card(name).all().some(n=>n.attrs.role==='switch'||['Remove device','Unblock access'].includes(n.textContent)),false,name);
 ph.btn('Ada Example','Remove device')[0].onclick!();const confirmation=ph.btn('Ada Example','Remove device').find(n=>n.dataset.managementAction==='true')!;
 ph.v.setContext(null);ph.v.setContext(CTX);await settle();confirmation.onclick!();await settle();
 assert.equal(calls,0,'detached confirmation from earlier grant cannot revoke anything');ph.v.destroy();
});

// ---- Mac: approve-fresh for a Super / canPower person's new device ----
const NOW=1_800_000_000_000;
// X I-4: a typed fixture (no cast). approvedCredentials is a server extra (not in ManagedPerson on this base).
const SERVER_EXTRAS:Record<string,unknown>={approvedCredentials:1};
// Extra fields the server may send (super, canPower, devices, …) ride on the Record part.
const person=(n:number,name:string,extra:Partial<ManagedPerson>&Record<string,unknown>={}):ManagedPerson=>({id:id(n),name,accountRevision:3,remoteRevision:4,status:'approved',signedIn:false,invitations:[],pending:[{id:'cred_'+n,readBack:'ab'.repeat(32),expiresAt:NOW+600_000,status:'pending'}],...SERVER_EXTRAS,...extra});
function hostView(people:ManagedPerson[]):HostUsersAccessView{return {version:1,serverNow:NOW,reviewMs:900_000,revision:1,origin:'https://mac.example.ts.net',owner:{blocked:false,revision:1,credentials:[],invitations:[]},people};}
async function board(people:ManagedPerson[],act:(b:Record<string,unknown>)=>Promise<unknown>){
 const host={view:async()=>structuredClone(hostView(people)),act} as unknown as Parameters<typeof createUsersAccessClient>[0];
 const c=new UsersAccessBoardController(createUsersAccessClient(host,{} as never,()=>NOW),{},()=>NOW);await c.load();return c;}
type N=React.ReactElement<Record<string,unknown>>;
function nodes(t:React.ReactNode):N[]{if(Array.isArray(t))return t.flatMap(nodes);if(!React.isValidElement<Record<string,unknown>>(t))return [];return [t,...nodes(t.props.children as React.ReactNode)];}

test('rb3 item 6: approving a new device for a Super shows the Touch ID dialog until this Mac answers',async()=>{
 const calls:Record<string,unknown>[]=[];let answer!:(v:unknown)=>void;
 const c=await board([person(2,'Bo Sample',{super:true})],b=>{calls.push(b);return new Promise(r=>answer=r);});
 c.review('cred_2');assert.ok(nodes(dialogBody(c.state,c)).some(n=>n.props['data-ua-fresh-approve']!==undefined),'the review says a fresh confirmation will be asked');
 c.match(true);const run=c.approve();
 assert.equal(c.state.dialog?.kind,'touch');assert.equal((c.state.dialog as {title:string}).title,'Approve a new device for Bo?');assert.equal(c.state.note?.tone,'wait');
 assert.deepEqual(calls.map(b=>b.action),['approve'],'one approve; the server and this Mac do the fresh check');
 answer({status:'confirmed',targetId:id(2)});await run;
 assert.equal(c.state.dialog,null);assert.equal(c.state.note?.tone,'ok');assert.equal(c.state.note?.text,'The new device can sign in as Bo now.');
});

// X delta2 review D2-6: approve() while another action is running leaves the review dialog and note alone
// (it used to set the Touch ID dialog and "Confirm on this Mac" before run() saw busy, leaving a stale note).
test('rb3 delta3 D2-6: approve while busy sends nothing and shows no Touch ID dialog or stale note',async()=>{
 for(const extra of [{super:true},{}] as Record<string,unknown>[]){
  const calls:Record<string,unknown>[]=[];
  const c=await board([person(2,'Bo Sample',extra)],async b=>{calls.push(b);return {status:'confirmed',targetId:id(2)};});
  c.review('cred_2');c.match(true);
  (c as unknown as {set(p:Record<string,unknown>):void}).set({busy:true});
  const before=c.state.dialog;await c.approve();
  assert.equal(c.state.dialog,before,'the review dialog stays as it was');assert.equal(c.state.note,null,'no "Confirm on this Mac" note');
  assert.equal(calls.length,0,'nothing is sent');
  (c as unknown as {set(p:Record<string,unknown>):void}).set({busy:false});await c.approve();
  assert.deepEqual(calls.map(b=>b.action),['approve'],'once free, approve works');}
});

test('rb3 item 6: a User\'s new device has no Touch ID step; a refused fresh approve says Not done',async()=>{
 const calls:Record<string,unknown>[]=[];
 const u=await board([person(1,'Ada Example')],async b=>{calls.push(b);return {status:'confirmed',targetId:id(1)};});
 u.review('cred_1');assert.equal(nodes(dialogBody(u.state,u)).some(n=>n.props['data-ua-fresh-approve']!==undefined),false);
 u.match(true);const run=u.approve();assert.notEqual(u.state.dialog?.kind,'touch');await run;assert.equal(calls.length,1);assert.equal(u.state.note?.tone,'ok');
 const {HostUsersAccessError}=await import('../src/lib/zeroos/hostUsersAccessApi');
 const s=await board([person(2,'Bo Sample',{super:true})],async()=>{throw new HostUsersAccessError('Not done. Nothing changed. Refresh and try again.');});
 s.review('cred_2');s.match(true);await s.approve();assert.equal(s.state.note?.tone,'fail');assert.match(s.state.note!.text,/^Not done/);assert.equal(s.state.dialog,null);
 assert.equal(needsFreshApprove({super:false,canPower:true}),true);assert.equal(needsFreshApprove({super:false,canPower:false}),false);
 assert.match(freshApproveText({name:'Cy Test',super:false,canPower:true}),/^Cy can restart and shut down zeroOS, so this Mac asks you to confirm/);
 assert.match(freshApproveText({name:'Bo Sample',super:true,canPower:true}),/^Bo is a Super, so/);
});

test('Personal management uses only its directory, device list and signed action endpoint',()=>{
 const t=readFileSync(new URL('./personalClient.ts',import.meta.url),'utf8');
 const routes=(method:string)=>[...t.matchAll(new RegExp("method==='"+method+"'&&\\[([^\\]]*)\\]\\.includes\\(target\\)",'g'))]
  .flatMap(m=>m[1].split(',').map(x=>x.trim().slice(1,-1))).filter(p=>p.startsWith('/users'));
 assert.deepEqual(routes('GET'),['/users','/users/devices']);assert.deepEqual(routes('POST'),['/users/actions']);
});

// RB3 (A 22:17, Helper2 patch 0020): PhoneDevice is exactly {handle,name,kind,client,online,lastSeenAt}; no address ever renders.
test('rb3 phone: a device address from the server is dropped at parse and never renders; PhoneDevice keys are exact',async()=>{
 const leaky=()=>({...devicesView(),people:[{id:id(1),lastSeenAt:5,devices:[{handle:H1,name:'iPhone',kind:'phone',client:'Safari',tailnetAddress:'100.64.0.9',address:'fd7a::1',online:true,lastSeenAt:5}]}]});
 assert.deepEqual(Object.keys(parseSuperDevices(leaky())[id(1)][0]).sort(),['client','handle','kind','lastSeenAt','name','online']);
 assert.equal(parseSuperDevices({...devicesView(),people:[{id:id(1),lastSeenAt:5,devices:[{handle:H1,name:'X',kind:'toaster'}]}]})[id(1)][0].kind,'unknown');
 const ph=phone(createPersonalUsersAccessApi({read:async p=>p==='/users/devices'?leaky():DIR(),write:async()=>assert.fail('nothing is sent')}));await settle();
 const page=ph.root.all().map(n=>n.textContent+' '+Object.values(n.attrs).join(' ')+' '+Object.values(n.dataset).join(' ')).join('\n');
 assert.ok(ph.card('Ada Example').all().some(n=>n.tagName==='strong'&&n.textContent==='iPhone'));
 assert.ok(ph.card('Ada Example').all().some(n=>n.tagName==='small'&&n.textContent==='Safari'));
 assert.equal(/100\.64|fd7a|address|tailnet/i.test(page),false);
});

// An empty SuperDevicesView is a plain 'No devices yet', not an error; a read failure shows no device line at all.
// RB3 A3 (Rulings 4, 16): there is no Owner-phone path, so an OwnDevicesView is not a people list (test below).
for (const [label,view] of [['SuperDevicesView with empty lists',()=>({version:1,serverNow:1,onlineWindowSeconds:120,pending:[],people:[{id:id(1),lastSeenAt:null,devices:[]}]})],
 ['SuperDevicesView with no people',()=>({version:1,serverNow:1,onlineWindowSeconds:120,pending:[],people:[]})]] as const)
 test(`rb3 phone: an empty device list shows 'No devices yet', not an error (${label})`,async()=>{
  const ph=phone(createPersonalUsersAccessApi({read:async p=>p==='/users/devices'?view():DIR(),write:async()=>assert.fail('nothing is sent')}));await settle();
  const empty=ph.card('Ada Example').all().filter(n=>n.dataset.devicesEmpty!==undefined);
  assert.equal(empty.length,1);assert.equal(empty[0].textContent,'No devices yet');assert.equal(empty[0].tagName,'p');assert.equal(empty[0].attrs.role,undefined,'plain text, no alert');
  assert.equal(ph.card('Ada Example').all().some(n=>(n as El&{className:string}).className==='ua-device'||n.textContent==='Remove device'),false);
  assert.equal(ph.card('Bo Closed').all().some(n=>n.dataset.devicesEmpty!==undefined),false,'closed people show no device section');
  assert.doesNotMatch(ph.status(),/could not|not done|error|failed|retry/i,'no error');
 });
test('RB3 A3: no Owner-phone carve-out: an OwnDevicesView is not read as an empty people list (same rule for everyone)',async()=>{
 assert.throws(()=>parseSuperDevices({version:1,serverNow:1,onlineWindowSeconds:120,lastSeenAt:null,devices:[]}));
 const ph=phone(createPersonalUsersAccessApi({read:async p=>p==='/users/devices'?{version:1,serverNow:1,onlineWindowSeconds:120,lastSeenAt:null,devices:[]}:DIR(),write:async()=>assert.fail('nothing is sent')}));await settle();
 assert.equal(ph.card('Ada Example').all().some(n=>n.dataset.devicesEmpty!==undefined||(n as El&{className:string}).className==='ua-device'),false);
 for(const f of ['src/lib/zeroos/personalUsersAccessApi.ts','src/lib/zeroos/personalUsersAccessView.ts'])assert.doesNotMatch(readFileSync(f,'utf8'),/owner'?s phone|owner phone/i,f);
});
test('rb3 phone: an unreadable device list shows no device line and no empty state',async()=>{
 const ph=phone(createPersonalUsersAccessApi({read:async p=>{if(p==='/users/devices')throw new PersonalRequestError('transport','down');return DIR();},write:async()=>({})}));await settle();
 assert.equal(ph.card('Ada Example').all().some(n=>n.dataset.devicesEmpty!==undefined||(n as El&{className:string}).className==='ua-device'),false);
});
