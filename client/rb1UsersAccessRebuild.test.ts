import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync,readFileSync} from 'node:fs';
import React from 'react';
import {mountPersonalUsersAccess} from '../src/lib/zeroos/personalUsersAccessView';
import {useZeroOS} from '../src/lib/zeroos/store';
import {hostUsersAccessApi} from '../src/lib/zeroos/hostUsersAccessApi';
import type {ManagedDirectory,ManagementContext} from '../shared/contracts/personalManagement';

// Builder rb1 (rebuild 2026-10-30): simplified Users & Access. Fake names and codes only.
type Node=React.ReactElement<Record<string,unknown>>;
function nodes(tree:React.ReactNode):Node[]{if(Array.isArray(tree))return tree.flatMap(nodes);if(!React.isValidElement<Record<string,unknown>>(tree))return [];return [tree,...nodes(tree.props.children as React.ReactNode)];}
function text(tree:React.ReactNode):string{if(Array.isArray(tree))return tree.map(text).join(' ');if(React.isValidElement<{children?:React.ReactNode}>(tree))return text(tree.props.children);return typeof tree==='string'||typeof tree==='number'?String(tree):'';}
function view(render:()=>React.ReactNode,states:Record<number,unknown>={}){
 let index=0;const internals=(React as unknown as {__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE:{H:unknown}}).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;const previous=internals.H;
 internals.H={useSyncExternalStore:(_s:unknown,get:()=>unknown)=>get(),useDebugValue(){},useEffect(){},useLayoutEffect(){},useCallback:(fn:unknown)=>fn,useMemo:(fn:()=>unknown)=>fn(),useRef:(value:unknown)=>({current:value}),
  useState:(initial:unknown)=>{const slot=index++;const value=slot in states?states[slot]:typeof initial==='function'?(initial as ()=>unknown)():initial;return [value,()=>{}];}};
 try{const tree=render();return {tree,all:nodes(tree)};}finally{internals.H=previous;}
}
const src=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');

test('rb1 OFF goes to the ordinary shell gate: no Personal preview branch or probe in AppShell',async()=>{
 const {AppShell}=await import('../src/components/zeroos/AppShell');const old=useZeroOS.getState();
 try{
  useZeroOS.setState({hydrated:true,lifecycle:'off',lifecycleRequest:null,access:'admin',stopIndex:0});
  const off=view(AppShell,{4:true});/* slot 4 = supervisorChecked (RB3 B2 removed the Memory drawer slot) */assert.match(text(off.tree),/Waiting for the local zeroOS service/);assert.doesNotMatch(text(off.tree),/preview/i);
 }finally{useZeroOS.setState(old);}
 const shell=src('src/components/zeroos/AppShell.tsx');
 for(const gone of ['PersonalPreviewPanel','personalPreview','probePreviewSelection','Retry preview check'])assert.equal(shell.includes(gone),false,gone+' must be gone from AppShell');
 assert.match(shell,/Shutting down|ShutdownScreen/,'Q9 shutdown owner stays');
});

test('rb1 workspace: People is the first tab and mounts the Users & Access board (RB3); no preview tab, status strip or unavailable list',async()=>{
 const w=src('src/components/zeroos/users-access/UsersAccessWorkspace.tsx');
 assert.equal(/Personal preview|PersonalPreviewPanel/.test(w),false);
 assert.match(w,/return <>\s*<MacAccessHoldReview\/>\s*<UsersAccessBoard\/>\s*<\/>;/,'RB3: the workspace mounts the board');
 const b=src('src/components/zeroos/users-access/UsersAccessBoard.tsx');
 const {TABS}=await import('../src/lib/zeroos/usersAccessBoard');
 assert.deepEqual(TABS.map(t=>t.id),['people','requests','invites','activity'],'People is the first tab');
 for(const gone of ['data-access-status','General remote access','UnavailableFeatures','OwnerManagementSetupPanel'])assert.equal(w.includes(gone)||b.includes(gone),false,gone);
 const {UNAVAILABLE_FEATURES}=await import('../src/lib/zeroos/usersAccess');
 assert.equal(UNAVAILABLE_FEATURES.some(f=>(f.id as string)==='super'||(f.id as string)==='invites'),false,'Super and invitations exist now');
});

test('rb1 A override: Users & Access renders no Owner management setup controls (status, Configure/Revoke, Refresh/Cancel, Details ids)',async()=>{
 const {UsersAccessView}=await import('../src/components/zeroos/users');
 const {renderToStaticMarkup}=await import('react-dom/server');
 const page=renderToStaticMarkup(React.createElement(UsersAccessView));
 const code=src('src/components/zeroos/users-access/UsersAccessBoard.tsx')+src('src/components/zeroos/users-access/UsersAccessWorkspace.tsx');
 assert.doesNotMatch(code,/OwnerManagementSetup/,'setup panel must not mount');
 for(const label of [/Protected Owner management/,/Configure Owner management|Revoke Owner management/,/Refresh setup status|Cancel request/,/Selected root|Protected account|Store \/ epoch/,/Not configured|Configured/])assert.doesNotMatch(page,label);
 // RB3 A8: the unused setup panel and its API are deleted, not kept for a later decision.
 assert.equal(existsSync('src/components/zeroos/users-access/OwnerManagementSetupPanel.tsx'),false,'setup panel deleted');
 assert.doesNotMatch(src('src/lib/zeroos/usersAccessApi.ts'),/OwnerManagementSetup|ownerManagementSetup|PersonalPreview|personalPreview|PERSONAL_PREVIEW|OWNER_MANAGEMENT/,'setup and preview APIs deleted');
 assert.doesNotMatch(src('src/lib/zeroos/usersAccess.ts'),/"Owner"/,'no Owner account template (Ruling 1)');
});

test('rb1 Disconnect all access asks once in the page, then sends exactly disconnect-all (RB3 board controller, real host API)',async()=>{
 const {createUsersAccessClient}=await import('../src/lib/zeroos/usersAccessClient');
 const {UsersAccessBoardController}=await import('../src/lib/zeroos/usersAccessBoard');
 const old=hostUsersAccessApi.act;const calls:unknown[]=[];hostUsersAccessApi.act=async b=>{calls.push(b);return {status:'confirmed'};};
 try{
  const c=new UsersAccessBoardController(createUsersAccessClient(hostUsersAccessApi,{loadActivity:async()=>({status:'ready',events:[]})} as never));
  c.askDisconnectAll();await new Promise(r=>setImmediate(r));assert.deepEqual(calls,[],'the first click only opens the confirm');
  assert.equal(c.state.dialog?.kind,'confirm');
  await c.confirm();assert.deepEqual(calls,[{action:'disconnect-all'}]);
 }finally{hostUsersAccessApi.act=old;}
});

class El{textContent='';hidden=false;disabled=false;checked=false;type='';dataset:Record<string,string>={};value='';maxLength=0;children:El[]=[];onclick?:()=>void;onchange?:()=>void;constructor(readonly tagName:string){}setAttribute(){}append(...n:El[]){this.children.push(...n);}replaceChildren(...n:El[]){this.children=n;}all():El[]{return [this,...this.children.flatMap(c=>c.all())];}querySelectorAll(tag:string){return this.all().filter(n=>n.tagName===tag);}}
const doc={createElement:(tag:string)=>new El(tag)},ctx:ManagementContext={version:1,grantRevision:1,actions:['users.list','users.invite','users.approve','users.decline','users.block','users.revoke-sessions','users.cancel']};
const settle=async()=>{for(let i=0;i<4;i++)await new Promise<void>(r=>setImmediate(r));};
const person={id:'person_'+'c'.repeat(32),name:'Lena Fake',accountRevision:2,remoteRevision:3,status:'pending-confirmation',signedIn:false,invitations:[],pending:[{id:'cred-lena',readBack:'d'.repeat(64),expiresAt:Date.now()+600000,status:'pending'}]};
const dir:ManagedDirectory={version:1,grantRevision:1,revision:1,people:[person],nextCursor:null} as unknown as ManagedDirectory;
function board(extras:Parameters<typeof mountPersonalUsersAccess>[5],acts:unknown[]=[]){const root=new El('section');const v=mountPersonalUsersAccess(root as unknown as HTMLElement,{load:async()=>dir,act:async b=>{acts.push(b);return {status:'confirmed'} as never;}},()=>{},doc as unknown as Document,'https://phone.example.test',extras);v.setContext(ctx);return {root,v,find:(t:string)=>root.all().find(n=>n.textContent===t),starts:(t:string)=>root.all().filter(n=>n.tagName==='button'&&n.textContent.startsWith(t))};}

test('rb1 (RB3 M3 retarget) a phone Super sees registered people only: no own-device request row, no Approve as Super; the badge counts people requests',async()=>{
 const b=board({});await settle();
 const badge=b.root.all().find(n=>n.tagName==='h3'&&n.textContent==='Requests')!.children[0];assert.equal(badge.textContent,' 1');
 assert.equal(b.starts('Your device').length,0);assert.equal(b.find('Approve as Super'),undefined);
 assert.equal(b.starts('Lena Fake · Passkey device · requested ').length,1);
 assert.equal(b.root.all().some(n=>/Your device|Approved as Super/.test(n.textContent??'')),false);
 const v=src('src/lib/zeroos/personalUsersAccessView.ts');
 for(const gone of ['ownRequests','OwnRequest','renderOwnDetail','super-approve','super-decline',"'Your device'",'Approve as Super'])assert.equal(v.includes(gone),false,gone+' must be gone from the phone view');
 b.v.destroy();
});

test('rb1 a person request shows Approve as User / Decline (never Super); mockup names; phone board without extras has no own requests',async()=>{
 const acts:unknown[]=[];const b=board({},acts);await settle();
 assert.equal(b.starts('Your device').length,0);assert.ok(b.find('Invite person'));assert.ok(b.find('Block access'));assert.equal(b.find('Invite'),undefined);assert.equal(b.find('Block'),undefined);
 assert.ok(b.find('Check the code on their screen, then approve. Each request has a 15-minute review window.'));
 b.starts('Lena Fake · Passkey device · requested ')[0].onclick!();assert.equal(b.find('Approve as Super'),undefined);const user=b.find('Approve as User')!;assert.equal(user.disabled,true);assert.ok(b.find('Decline'));
 assert.ok(b.find("Ask them in person or by phone. Don't approve a code someone only sent you."));
 assert.ok(b.find('Waiting for approval'),'lifecycle shown in words');assert.equal(b.find('pending-confirmation'),undefined);
 const box=b.root.all().find(n=>n.tagName==='input'&&n.type==='checkbox')!;box.checked=true;box.onchange!();user.onclick!();await settle();
 assert.deepEqual(acts.map(a=>(a as {action:string;credentialId:string}).action+':'+(a as {credentialId:string}).credentialId),['approve:cred-lena']);b.v.destroy();
});

test('rb1 copy: no contradictory "No invitation can be sent" / "Not implemented" on Users & Access or Settings access',()=>{
 for(const f of ['src/components/zeroos/users.tsx','src/lib/zeroos/usersAccess.ts','src/components/zeroos/users-access/UsersAccessWorkspace.tsx','src/components/zeroos/users-access/UsersAccessBoard.tsx','src/lib/zeroos/usersAccessClient.ts'])
  assert.doesNotMatch(src(f),/No invitation can be sent|Not implemented|Manage additional users|There are no additional user accounts/,f);
});

// RB3: 'rb1 host wiring: only pending own devices become requests…' is retired with HostUsersAccess (RB3-PLAN: no separate own-devices section).
