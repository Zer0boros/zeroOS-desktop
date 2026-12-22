import {LEGACY_PRIVATE_ORIGIN} from '../shared/contracts/privateConnection.js';
import test from 'node:test';import assert from 'node:assert/strict';
import {mountPersonalUsersAccess} from '../src/lib/zeroos/personalUsersAccessView.js';
import {createPersonalUsersAccessApi} from '../src/lib/zeroos/personalUsersAccessApi.js';
import {PersonalRequestError} from './personalClient.js';
import type {ManagedDirectory,ManagedOutcome,ManagementContext} from '../shared/contracts/personalManagement.js';
class Element {className='';textContent='';innerHTML='';hidden=false;disabled=false;dataset:Record<string,string>={};value='';maxLength=0;children:Element[]=[];onclick?:()=>void;oninput?:()=>void;attrs:Record<string,string>={};constructor(readonly tagName:string){}setAttribute(k:string,v:string){this.attrs[k]=v;}append(...n:Element[]){this.children.push(...n);}replaceChildren(...n:Element[]){this.children=n;}all():Element[]{return [this,...this.children.flatMap(c=>c.all())];}querySelectorAll(tag:string){return this.all().filter(n=>n.tagName===tag);}}
const doc={createElement:(tag:string)=>new Element(tag)},context:ManagementContext={version:1,grantRevision:1,actions:['users.list','users.invite']},directory:ManagedDirectory={version:1,grantRevision:1,revision:1,people:[],nextCursor:null};
const settle=()=>new Promise<void>(r=>setImmediate(r));
test('management UI shows durable completion only, and late invitation cannot enter a new view',async()=>{
// Owner ruling 6: Invite shows only when the verified /context capabilities.invite is true, so this view gets it.
 const root=new Element('section');let finish!:(v:ManagedOutcome)=>void,calls=0;const view=mountPersonalUsersAccess(root as unknown as HTMLElement,{load:async()=>directory,act:async()=>{calls++;return new Promise(r=>finish=r);}},()=>{},doc as unknown as Document,LEGACY_PRIVATE_ORIGIN);assert.match(root.className,/personal-users-access/);view.setContext(context,true);await settle();assert.equal(root.all().some(n=>n.textContent==='Working…'),false,'completed metadata reads must clear Working');const invite=root.all().find(n=>n.textContent==='Invite person')!,name=root.all().find(n=>n.attrs['aria-label']==='New person name')!;name.value='Synthetic';invite.onclick!();assert.equal(calls,1);assert.equal(root.all().some(n=>n.textContent==='Change confirmed.'),false);view.setContext(null);view.setContext(context,true);await settle();finish({status:'confirmed',policy:'CANDIDATE_POLICY',invitation:{id:'x'.repeat(22),secret:'x'.repeat(43),code:'1234-5678',expiresAt:10}});await settle();assert.equal(root.all().some(n=>n.textContent==='1234-5678'),false);assert.equal(root.all().some(n=>n.textContent==='Change confirmed.'),false);view.destroy();
});
test('management transport refuses malformed metadata and false success envelopes',async()=>{
 const api=createPersonalUsersAccessApi({read:async()=>({...directory,people:[{id:'person_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',privateText:'must not render'}]}),write:async()=>({status:'pending'})});await assert.rejects(api.load(),e=>e instanceof PersonalRequestError&&e.kind==='malformed');await assert.rejects(api.act({}),e=>e instanceof PersonalRequestError&&e.kind==='malformed');
});
test('terminal or held management rows keep invitation history but never offer refused target actions',async()=>{
 for(const status of ['blocked','held','declined','retired']){
  const root=new Element('section'),view=mountPersonalUsersAccess(root as unknown as HTMLElement,{load:async()=>({...directory,people:[{id:'person_'+'a'.repeat(32),name:'Synthetic',accountRevision:2,remoteRevision:3,status,signedIn:false,invitations:[{id:'claim',status:'spent',expiresAt:10}],pending:[{id:'pending',readBack:'a'.repeat(64),expiresAt:10,status:'pending'}]}]}),act:async()=>{assert.fail('Unavailable target action');}},()=>{},doc as unknown as Document,LEGACY_PRIVATE_ORIGIN);
  view.setContext({...context,actions:['users.list','users.cancel']});await settle();assert.equal(root.all().some(n=>n.textContent==='Invitation: claimed'),true);assert.equal(root.all().some(n=>n.textContent==='Cancel invitation'),false,status+' must not offer a server-refused cancellation');assert.equal(root.all().some(n=>n.textContent==='Approve matching code'||n.textContent==='Decline'),false,status+' must not offer refused credential actions');view.destroy();
 }
});
test('new person input has a visible name label as well as its accessible name',async()=>{
 const root=new Element('section'),view=mountPersonalUsersAccess(root as unknown as HTMLElement,{load:async()=>directory,act:async()=>({status:'confirmed'})},()=>{},doc as unknown as Document,LEGACY_PRIVATE_ORIGIN);view.setContext(context);await settle();const label=root.all().find(n=>n.tagName==='label'&&n.textContent==='New person name');assert.ok(label,'sighted users need to know that Invite takes a name');assert.equal(label.children.some(n=>n.tagName==='input'),true);view.destroy();
});

test('remote people board uses Mac split layout, searchable selection and shared controls without host authority',async()=>{
 const people=['Ada','Bo'].map((name,i)=>({id:'person_'+String(i).repeat(32),name,accountRevision:1,remoteRevision:1,status:'approved',signedIn:true,super:false,rolesRevision:1,features:{chat:true,projects:true,library:true,memory:true,biovault:false,imagine:true},invitations:[],pending:[]}));
 const root=new Element('section');const view=mountPersonalUsersAccess(root as unknown as HTMLElement,{load:async()=>({...directory,people}),act:async()=>({status:'confirmed'})},()=>{},doc as unknown as Document,LEGACY_PRIVATE_ORIGIN);
 view.setContext({...context,actions:[...context.actions,'users.features']});await settle();
 assert.ok(root.all().some(n=>n.className.split(' ').includes('ua-split')),'reuse the Mac list/detail structure, not a separate card grid');
 const search=root.all().find(n=>n.attrs['aria-label']==='Find a person');assert.ok(search);
 const bo=root.all().find(n=>n.attrs['aria-label']==='Open Bo');assert.ok(bo);bo.onclick!();
 const cards=()=>root.all().filter(n=>n.tagName==='article');assert.equal(cards().find(n=>n.dataset.personId===people[0].id)?.hidden,true);assert.equal(cards().find(n=>n.dataset.personId===people[1].id)?.hidden,false);
 search.value='Ada';search.oninput!();assert.equal(root.all().some(n=>n.attrs['aria-label']==='Open Bo'),false);
 assert.ok(root.all().some(n=>n.className==='ua-switch'));
 assert.equal(root.all().some(n=>['Add iPhone','Add device','Make Super','Shut down'].includes(n.textContent)),false);
 view.setContext(null);assert.equal(root.all().some(n=>n.dataset.personId),false,'grant loss clears both panes');view.destroy();
});

test('periodic directory failure remains visible and pagination stays in the people pane',async(t)=>{
 let refresh:()=>void=()=>{},fail=false;
 t.mock.method(globalThis,'setInterval',(fn:()=>void)=>{refresh=fn;return 1;});t.mock.method(globalThis,'clearInterval',()=>{});
 const root=new Element('section'),view=mountPersonalUsersAccess(root as unknown as HTMLElement,{load:async()=>{if(fail)throw Error('offline');return {...directory,nextCursor:'next'};},act:async()=>({status:'confirmed'})},()=>{},doc as unknown as Document,LEGACY_PRIVATE_ORIGIN,{refreshMs:1000});
 view.setContext(context);await settle();
 const people=root.all().find(n=>n.className==='ua-panel listpanel')!;
 assert.ok(people.all().some(n=>n.textContent==='Next people'),'pagination must be reachable without selecting a detail');
 fail=true;refresh();await settle();
 const status=root.all().find(n=>n.attrs.role==='status')!;assert.match(status.textContent,/could not be confirmed/);assert.equal(status.hidden,false);view.destroy();
});

test('Invites tab includes outstanding invitation history and permission-gated cancellation',async()=>{
 const root=new Element('section'),view=mountPersonalUsersAccess(root as unknown as HTMLElement,{load:async()=>({...directory,people:[{id:'person_'+'a'.repeat(32),name:'Ada',accountRevision:1,remoteRevision:1,status:'pending-confirmation',signedIn:false,super:false,invitations:[{id:'invite',status:'prepared',expiresAt:10}],pending:[]}]}),act:async()=>({status:'confirmed'})},()=>{},doc as unknown as Document,LEGACY_PRIVATE_ORIGIN);
 view.setContext({...context,actions:[...context.actions,'users.cancel']},true);await settle();
 root.all().find(n=>n.attrs.role==='tab'&&n.textContent==='Invites')!.onclick!();
 const panel=root.all().find(n=>n.className==='ua-panel ua-card ua-newinv')!;assert.equal(panel.hidden,false);assert.ok(panel.all().some(n=>n.textContent==='Ada'));assert.ok(panel.all().some(n=>n.textContent==='Cancel invitation'));view.destroy();
});

test('remote device rows preserve each device kind and Mac name/client hierarchy',async()=>{
 const id='person_'+'a'.repeat(32),root=new Element('section');
 const view=mountPersonalUsersAccess(root as unknown as HTMLElement,{load:async()=>({...directory,people:[{id,name:'Ada',accountRevision:1,remoteRevision:1,status:'approved',signedIn:true,super:false,rolesRevision:1,features:{chat:true,projects:true,library:true,memory:true,biovault:false,imagine:true},invitations:[],pending:[]}]}),devices:async()=>({[id]:[{handle:'opaque1',name:'iPhone',kind:'phone',client:'Safari',online:false,lastSeenAt:null},{handle:'opaque2',name:'Windows PC',kind:'desktop',client:'Edge',online:true,lastSeenAt:null},{handle:'opaque3',name:'Unidentified device',kind:'unknown',client:'Unknown browser',online:false,lastSeenAt:null}]}),act:async()=>({status:'confirmed'})},()=>{},doc as unknown as Document,LEGACY_PRIVATE_ORIGIN);
 view.setContext({...context,actions:[...context.actions,'users.features']});await settle();
 const rows=root.all().filter(n=>n.className==='ua-device');assert.equal(rows.length,3);
 for(const [i,name,client,kind] of [[0,'iPhone','Safari','phone'],[1,'Windows PC','Edge','desktop']] as const){
  assert.ok(rows[i].all().some(n=>n.tagName==='strong'&&n.textContent===name),'device name must have the Mac heading hierarchy');
  assert.ok(rows[i].all().some(n=>n.tagName==='small'&&n.textContent===client));
  assert.ok(rows[i].all().some(n=>n.dataset.deviceKind===kind),'each device must retain its own icon, not the account’s first device');
 }
 assert.equal(root.all().filter(n=>n.className==='ua-device-summary').length,3);
 const unknown=rows[2].all().find(n=>n.dataset.deviceKind==='unknown')!;assert.ok(unknown);assert.ok(!unknown.innerHTML,'unknown must not imply a tablet or another known platform');
 assert.ok(root.all().find(n=>n.className==='ua-setting')!.children.some(n=>n.className==='ua-tile'));
 view.destroy();
});
