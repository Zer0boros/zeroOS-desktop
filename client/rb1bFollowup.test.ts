import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync,readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {mountPersonalUsersAccess} from '../src/lib/zeroos/personalUsersAccessView';
import type {ManagedDirectory,ManagementContext} from '../shared/contracts/personalManagement';

// Builder rb1b (rebuild 2026-10-30): A's RB1 decisions. Fake names only.
const src=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
class El{textContent='';hidden=false;disabled=false;checked=false;type='';dataset:Record<string,string>={};value='';maxLength=0;children:El[]=[];onclick?:()=>void;onchange?:()=>void;constructor(readonly tagName:string){}setAttribute(){}append(...n:El[]){this.children.push(...n);}replaceChildren(...n:El[]){this.children=n;}all():El[]{return [this,...this.children.flatMap(c=>c.all())];}querySelectorAll(tag:string){return this.all().filter(n=>n.tagName===tag);}}
const doc={createElement:(tag:string)=>new El(tag)},ctx:ManagementContext={version:1,grantRevision:1,actions:['users.list','users.invite','users.approve','users.decline','users.block','users.revoke-sessions','users.cancel']};
const settle=async()=>{for(let i=0;i<4;i++)await new Promise<void>(r=>setImmediate(r));};
const p=(n:number,name:string,status:string)=>({id:'person_'+String(n).repeat(32),name,accountRevision:2,remoteRevision:3,status,signedIn:false,
 invitations:[{id:'inv-'+n,status:'prepared'}],pending:[{id:'cred-'+n,readBack:'d'.repeat(64),expiresAt:Date.now()+600000,status:'pending'}]});
const people=[p(1,'Rania Fake','rejected'),p(2,'Dana Fake','declined'),p(3,'Omar Fake','active'),p(4,'Mira Fake','blocked')];
const dir={version:1,grantRevision:1,revision:1,people,nextCursor:null} as unknown as ManagedDirectory;

test('rb1b a rejected person is closed like declined: shown as Declined, no Sign out everywhere / Block, no request; no Remove invented',async()=>{
 const root=new El('section');const v=mountPersonalUsersAccess(root as unknown as HTMLElement,{load:async()=>dir,act:async()=>({status:'confirmed'}) as never},()=>{},doc as unknown as Document,'https://phone.example.test',{unblock:async()=>{}});v.setContext(ctx);await settle();
 const card=(name:string)=>root.all().find(n=>n.tagName==='article'&&n.all().some(c=>c.tagName==='h2'&&c.textContent===name))!;
 const actions=(name:string)=>card(name).all().filter(n=>n.tagName==='button').map(n=>n.textContent);
 for(const name of ['Rania Fake','Dana Fake']){
  assert.deepEqual(actions(name),[],name+' has no actions');
  assert.equal(card(name).all().some(n=>/^Remove|^Dismiss/.test(n.textContent)),false,'no Remove/Dismiss is invented');}
 assert.equal(card('Rania Fake').all().find(n=>n.textContent==='Declined')?.textContent,'Declined','rejected reads Declined, never the raw code');
 assert.deepEqual(actions('Omar Fake'),['Sign out everywhere','Block access'],'open people keep account actions; invitation actions belong to Invites');
 const cancellations=root.all().filter(n=>n.tagName==='button'&&n.textContent==='Cancel invitation');
 assert.equal(cancellations.length,1,'only the open person has invitation cancellation');
 assert.equal(card('Omar Fake').all().includes(cancellations[0]),false,'cancellation is outside the person article');
 cancellations[0].onclick!();await settle();
 assert.deepEqual(actions('Mira Fake'),['Unblock access'],'blocked keeps only Unblock');
 const requests=root.all().filter(n=>n.tagName==='button'&&/· Passkey device · requested /.test(n.textContent)).map(n=>n.textContent.split(' · ')[0]);
 assert.deepEqual(requests,['Omar Fake'],'closed people raise no request');
 v.destroy();
});

test('rb1b Users & Access hides Technical details (no Permission Engine / Administration boundary disclosures)',async()=>{
 const {UsersAccessView}=await import('../src/components/zeroos/users');
 const html=renderToStaticMarkup(React.createElement(UsersAccessView));
 assert.doesNotMatch(html,/Remote &amp; sensitive access/,'RB3 (mockup A-v2): the access summary panel is gone');
 assert.doesNotMatch(html,/Technical details|Current local session · Permission Engine|Administration boundary/);
});

test('rb1b Security lists no "Not implemented" rows; Access rules has no Design contract or Delegated help',()=>{
 const sec=src('src/components/zeroos/system/Security.tsx');
 assert.doesNotMatch(sec,/Not implemented|Kill Switch \/ full erase|Session lock \/ isolate service/);
 assert.match(sec,/YubiKey hardware authentication/,'the other planned rows remain');
 const rules=src('src/components/zeroos/users-access/UsersAccessWorkspace.tsx');
 assert.doesNotMatch(rules,/Design contract|Delegated help/);
 assert.doesNotMatch(rules,/Roles, without shortcuts/,'RB3 (mockup A-v2): the Access rules table is removed');
});

test('rb1b the unreachable legacy local panel and personalPreviewSelection are gone',()=>{
 const panel=src('src/components/zeroos/users-access/UsersAccessPanel.tsx');
 assert.doesNotMatch(panel,/LocalUsersAccessPanel|LEGACY_INVITE_REASON|DelegationBlock|InviteDialog|PersonPermissions|directory:DirectoryResult/);
 assert.match(panel,/export function UsersAccessPanel/);assert.match(panel,/export function selectedManagementOrigin/);
 assert.equal(existsSync(new URL('../src/lib/zeroos/personalPreviewSelection.ts',import.meta.url)),false);
});

test('rb3 X review H1 phone: never offers Add device, New invitation or Approve device, and sends no invite with a targetId; a first request keeps Approve as User',async()=>{
 const d2={version:1,grantRevision:1,revision:1,people:[p(5,'Lena Fake','approved'),p(6,'Theo Fake','pending')],nextCursor:null} as unknown as ManagedDirectory;
 const acts:Record<string,unknown>[]=[];const root=new El('section');const v=mountPersonalUsersAccess(root as unknown as HTMLElement,{load:async()=>d2,act:async(b:Record<string,unknown>)=>{acts.push(b);return {status:'confirmed'};}} as never,()=>{},doc as unknown as Document,'https://phone.example.test',{unblock:async()=>{}});v.setContext(ctx);await settle();
 const all=()=>root.all().filter(n=>n.tagName==='button').map(n=>n.textContent);const text=()=>root.all().map(n=>n.textContent).join('|');
 const never=()=>{for(const l of ['Add device','New invitation','Approve device'])assert.equal(all().includes(l),false,l+' is Mac-only');};
 never();
 const open=(name:string)=>root.all().find(n=>n.tagName==='button'&&n.textContent.startsWith(name+' · '))!.onclick!();
 open('Lena Fake');never();assert.equal(all().some(l=>/^Approve/.test(l)),false,'no approve at all for an existing person');assert.ok(all().includes('Decline'));
 assert.match(text(),/This is a new device for Lena Fake\. Only the Mac can approve it\./);
 root.all().find(n=>n.tagName==='button'&&n.textContent==='Back to requests')!.onclick!();
 open('Theo Fake');never();assert.ok(all().includes('Approve as User'));
 for(const b of root.all().filter(n=>n.tagName==='button'))if(!b.disabled&&b.textContent!=='Approve as User'&&!/ · /.test(b.textContent)&&b.textContent!=='Back to requests'){b.onclick?.();await settle();}
 assert.equal(acts.some(a=>a.action==='invite'&&'targetId' in a),false,'no invite with a targetId is ever sent from the phone');
 assert.doesNotMatch(src('src/lib/zeroos/personalUsersAccessView.ts'),/'Add device'|'Approve device'|add\([^)]*'invite'/);v.destroy();
});
