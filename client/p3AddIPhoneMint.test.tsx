/** 205 S8-c: Add iPhone with a saved invite client (gate 2026-12-07-205-add-iphone-mint.md §2, easy-phone-setup §10 "Per phone").
 * Safe: in-memory fetch doubles and synthetic people only. */
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createP3HostApi} from '../src/lib/zeroos/p3HostApi';
import {phoneInvite} from '../src/components/zeroos/users-access/UsersAccessBoard';
import {createUsersAccessClient,type BoardPerson,type BoardData,type UsersAccessClient} from '../src/lib/zeroos/usersAccessClient';
import {UsersAccessBoardController,PHONE_MINT_DRAFT,PHONE_MINT_NOT_CREATED,PHONE_NOT_CREATED,PHONE_UNDELIVERED,PHONE_SETUP_UNAVAILABLE} from '../src/lib/zeroos/usersAccessBoard';
import type {P3SetupView} from '../shared/contracts/p3Setup';
import type {P3PhoneInvitationResult} from '../shared/contracts/p3PhoneInvitation';

const now=1800000000000,fingerprint='d'.repeat(64);
const person:BoardPerson={id:'person_'+'a'.repeat(32),name:'Synthetic Casey',accountRevision:3,remoteRevision:4,status:'approved',signedIn:false,super:false,superChangedAt:null,canPower:false,canInvite:false,rolesRevision:0,features:{chat:true,projects:true,library:false,memory:false,imagine:true,biovault:false},approvedCredentials:1,devices:[],lastSeenAt:null};
const data:BoardData={serverNow:now,fetchedAt:now,reviewMs:900000,origin:'https://zeroos.home.arpa:8443',people:[person],requests:[],invites:[],inviteLimit:32,remotePower:'disabled'};
const vector=(JSON.parse(readFileSync(new URL('../shared/contracts/p3Codec.vectors.json',import.meta.url),'utf8')) as {invitation:{text:string;passphrase:string}}).invitation;
const manualSetup:P3SetupView={status:'ready',storeId:'synthetic-store',epoch:1,revision:8,configurationSha256:'a'.repeat(64),custody:{state:'configured',recordSha256:'b'.repeat(64),serverId:'srvabcdefghijklmnop',generation:'01234567-89ab-4cde-8f01-23456789abcd',origin:'https://zeroos.home.arpa',caPin:'sha256:'+'c'.repeat(64),expiresAt:'2030-01-01T00:00:00.000Z',node:{tailnetId:'synthetic-network',selfStableId:'synthetic-server',selfKey:'nodekey:'+'a'.repeat(64),hostname:'synthetic-service',controlUrl:'https://controlplane.tailscale.com'}},provider:{state:'absent'}};
const savedSetup:P3SetupView={...manualSetup,provider:{state:'configured',fingerprint}};
const issued=(keyUntil=now+86400000,expiresAt=now+300000):P3PhoneInvitationResult=>({status:'prepared',targetId:person.id,invitation:{id:'AAAAAAAAAAAAAAAAAAAAAA',text:vector.text,passphrase:vector.passphrase,expiresAt,keyUntil}});
const json=(value:unknown,status=200)=>Response.json({ok:true,data:value},{status});
const words=(html:string)=>html.replace(/<[^>]+>/g,' ').replace(/&#x27;|&#39;/g,"'").replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();

test('the host API mint sends the exact six-key body, no key, and accepts the server key expiry when it covers the invitation',async()=>{
 let sent:unknown;const api=createP3HostApi('',async(_url,init)=>{sent=JSON.parse(String(init?.body));return json(issued());});
 const input={targetId:person.id,accountRevision:3,remoteRevision:4,configurationSha256:'a'.repeat(64),recordSha256:'b'.repeat(64),providerFingerprint:fingerprint};
 assert.equal((await api.mint(input,new AbortController().signal)).status,'prepared');assert.deepEqual(sent,input);
 for(const reply of [issued(now+1000,now+300000),{...issued(),targetId:'person_'+'b'.repeat(32)},{...issued(),extra:true}]){const bad=createP3HostApi('',async()=>json(reply));assert.equal((await bad.mint(input,new AbortController().signal)).status,'unknown');}
 for(const status of ['not-created','unknown','prepared-but-undelivered'] as const){const api409=createP3HostApi('',async()=>json({status},409));assert.deepEqual(await api409.mint(input,new AbortController().signal),{status});}
 let posts=0;const none=createP3HostApi('',async()=>{posts++;return json(issued());});assert.equal((await none.mint({...input,providerFingerprint:'bad'},new AbortController().signal)).status,'not-created');assert.equal(posts,0);
});

test('UsersAccessClient uses the mint shape when an invite client is saved and the unchanged manual shape when none is',async()=>{
 for(const [setup,expected] of [[savedSetup,{targetId:person.id,accountRevision:3,remoteRevision:4,configurationSha256:'a'.repeat(64),recordSha256:'b'.repeat(64),providerFingerprint:fingerprint}],[manualSetup,{targetId:person.id,accountRevision:3,remoteRevision:4,configurationSha256:'a'.repeat(64),recordSha256:'b'.repeat(64),authKey:'tskey-auth-SYNTHETIC_PHONE_ONLY',keyUntil:now+60000}]] as const){
  let request:unknown;const api=createP3HostApi('',async(_url,init)=>{if(!init?.method)return json(setup);request=JSON.parse(String(init.body));return json(issued(now+60000));});
  const client=createUsersAccessClient({} as never,{} as never,()=>now,undefined,api),signal=new AbortController().signal,view=await client.phoneSetup!(signal);
  await client.addIPhone!(person,view,'tskey-auth-SYNTHETIC_PHONE_ONLY',now+60000,signal);assert.deepEqual(request,expected);
 }
});

function board(setup:P3SetupView,result:()=>P3PhoneInvitationResult=()=>issued()){
 const current=structuredClone(data);const calls:{key:string;keyUntil:number}[]=[];
 const client={load:async()=>structuredClone(current),phoneSetup:async()=>structuredClone(setup),addIPhone:async(p:BoardPerson,_view:P3SetupView,key:string,keyUntil:number)=>{calls.push({key,keyUntil});const r=result();if(r.status==='prepared'){current.people[0].remoteRevision++;current.invites=[{id:r.invitation.id,name:p.name,targetId:p.id,createdAt:now,openBy:r.invitation.expiresAt,state:'prepared'}];}return r;}} as unknown as UsersAccessClient;
 const c=new UsersAccessBoardController(client,{data:structuredClone(current),sel:person.id},()=>now,()=>'synthetic-host');
 return {c,calls};
}

test('with a saved invite client the Add iPhone step has no key fields: one plain sentence and one button that works at once',async()=>{
 const f=board(savedSetup);await f.c.addIPhone();assert.equal(f.c.state.phone?.phase,'draft');
 const html=renderToStaticMarkup(phoneInvite(f.c.state,f.c)!),text=words(html);
 assert.ok(text.includes(PHONE_MINT_DRAFT),text);assert.doesNotMatch(html,/type="password"|datetime-local|Phone join key|Key expiry|tag:zeroos-phone/);assert.match(text,/Create iPhone invitation/);
 assert.doesNotMatch(text,/Tailscale|tailnet|tag|auth key|OAuth/i,'no jargon on the main step');
 assert.equal(f.c.canMakePhone(),true);await f.c.makePhone();assert.deepEqual(f.calls,[{key:'',keyUntil:0}]);assert.equal(f.c.state.phone?.phase,'prepared');
});

test('without a saved invite client the manual key form is shown exactly as before',async()=>{
 const f=board(manualSetup);await f.c.addIPhone();const html=renderToStaticMarkup(phoneInvite(f.c.state,f.c)!);
 assert.match(html,/Phone join key/);assert.match(html,/Key expiry \(your local time\)/);assert.equal(f.c.canMakePhone(),false);assert.doesNotMatch(words(html),new RegExp(PHONE_MINT_DRAFT.slice(0,30)));
});

test('every Add iPhone failure says what to do next, in plain words',async()=>{
 for(const [setup,status,expected] of [[savedSetup,'not-created',PHONE_MINT_NOT_CREATED],[manualSetup,'not-created',PHONE_NOT_CREATED],[savedSetup,'prepared-but-undelivered',PHONE_UNDELIVERED]] as const){
  const f=board(setup,()=>({status}));await f.c.addIPhone();if(setup===manualSetup){f.c.phoneDraft('key','tskey-auth-SYNTHETIC_PHONE_ONLY');f.c.phoneDraft('keyUntil',new Date(now+60000).toISOString());}
  await f.c.makePhone();assert.equal(f.c.state.note?.text,expected);
 }
 for(const line of [PHONE_MINT_NOT_CREATED,PHONE_NOT_CREATED,PHONE_UNDELIVERED,PHONE_SETUP_UNAVAILABLE])assert.match(line,/\b(then|Check|Open|press|Press|try)\b/,'names a next step: '+line);
 assert.doesNotMatch(PHONE_MINT_NOT_CREATED,/Nothing (was )?changed/,'never claims nothing changed when a key may remain');
});
