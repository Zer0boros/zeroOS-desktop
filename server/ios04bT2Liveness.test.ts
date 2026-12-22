// 04b-t2 (closes X 04b review L-3): pins which liveness form each call site uses (D04b-5: live = active, or pending and
// still approvable; revoked never live) and the commit-time re-check in approve. Scenario W: preview session controls on,
// a legacy-policy invitation, the clock past the invitation's 15-minute expiry but inside the credential's preview review
// window. Relaxed (preview) form: pending. Strict form: cancelled.
//  - remoteMetadata and /enroll/begin excludeCredentials use the relaxed form under preview (kills R-L10, R-E1);
//  - management approve/decline and the management listing use the strict form, as base did (kills R-L8, R-L9);
//  - approve re-checks liveness inside the commit, after the async native confirmation (kills R-L11).
// Public behaviour only (HTTP routes, IdentityRuntime methods, the store snapshot). Synthetic keys, in-process transport.
import test from 'node:test';
import assert from 'node:assert/strict';
import {listener04b,newBrowserKey} from './ios04b.fixture.js';
import {registeredAdmissionFixture} from './registeredAdmission.fixture.js';
import {syntheticNativeConfirmation} from './identity.fixture.js';
import {authenticatorFixture} from './webauthn.fixture.js';
import type {ContentPrincipal} from '../shared/contracts/registeredPrincipals.js';

const MIN=60_000,PREVIEW={previewSessionControls:()=>{},assertRemoteScope:()=>{}};
type Row={id:string;state:string;expiresAt:number;invitationId:string};type Invite={id:string;expiresAt:number};

test('04b-t2 L3-1 R-L10/R-E1: under preview, /enroll/begin lists the id for a row past its invitation expiry but inside review',async t=>{
 // rb3-r5 ruling 16: the registered person stands in for the owner phone; it is active (as the owner was) so begin lists its own live ids.
 const f=await listener04b(t,s=>({...s,accounts:s.accounts.map((a,i)=>i===1?{...a,lifecycle:'active' as const}:a)}),PREVIEW);assert.equal(f.identity.remoteMetadata(f.admin).sessionControls,true,'preview session controls are on');
 const invite=await f.identity.prepareRemoteInvitation(f.admin,undefined,f.person);f.advance(10*MIN);
 const b=await f.request('POST','/enroll/begin',{invitation:invite.secret,browserKey:newBrowserKey()});assert.equal(b.status,200,b.text);
 const auth=authenticatorFixture(b.value.data.userHandle),fin=await f.request('POST','/enroll/finish',{id:b.value.data.id,response:auth.registration(b.value.data.challenge)});assert.equal(fin.status,200,fin.text);
 const pending=fin.value.data as {id:string;readBack:string;expiresAt:number};
 f.advance(6*MIN);
 // Preconditions for scenario W, stated so a drifting setup fails loudly instead of passing for the wrong reason.
 const env=f.envelope(),row=env.credentials.find(c=>c.id===pending.id) as unknown as Row,inv=env.invitations.find(i=>i.id===invite.id) as unknown as Invite;
 assert.equal(row.state,'pending');assert.equal(row.invitationId,invite.id);assert.ok(inv.expiresAt<=f.now(),'invitation expired');assert.ok(row.expiresAt>f.now(),'credential still inside its review window');
 // rb3-r5 ruling 16: the store-level remoteMetadata no longer lists credentials, so its R-L10 half is removed.
 const again=await f.beginEnroll();assert.equal(again.status,200,again.text);
 assert.deepEqual(again.value.data.excludeCredentials,[{type:'public-key',id:pending.id}],'excludeCredentials uses the preview-relaxed form (R-E1)');
 // The ordinary (non-preview) approve stays strict at its pre-check; the preview approve accepts the same row.
 await assert.rejects(f.identity.approveRemoteCredential(f.admin,pending.id,pending.readBack,undefined,f.person),{message:'Enrollment unavailable.'});
 assert.equal(f.envelope().credentials.find(c=>c.id===pending.id)!.state,'pending');
 await f.identity.approvePreviewCredential(f.admin,pending.id,pending.readBack,undefined,f.person);
 assert.equal(f.envelope().credentials.find(c=>c.id===pending.id)!.state,'active');
});

async function managed(t:test.TestContext){
 let at=Date.now();t.mock.method(Date,'now',()=>at);
 const f=await registeredAdmissionFixture(t,undefined,{...PREVIEW,now:()=>at});
 // rb3-r5 ruling 16: the registered-admission fixture already configures management.
 const list=async()=>f.identity.hostUsersView(f.admin,f.binding) as unknown as {people:{id:string;status:string;accountRevision:number;remoteRevision:number;pending:{id:string;status:string}[]}[]};
 /** Legacy-policy invitation for a registered account, claimed after `delay`, finished at once (preview review window starts then). */
 const enrolPending=async(account:ContentPrincipal,delay:number)=>{
  const invite=await f.identity.prepareRemoteInvitation(f.admin,undefined,account);at+=delay;const user=f.client(account);
  const b=await user.request('POST','/enroll/begin',{invitation:invite.secret,browserKey:user.browserKey},false);assert.equal(b.status,200,b.text);
  const r=await user.request('POST','/enroll/finish',{id:b.value.data.id,response:user.auth.bind(b.value.data).registration(b.value.data.challenge)},false);assert.equal(r.status,200,r.text);
  return {invite,pending:r.value.data as {id:string;readBack:string;expiresAt:number}};
 };
 const act=async(action:'approve'|'decline',account:ContentPrincipal,p:{id:string;readBack:string})=>{const b=await list(),row=b.people.find(x=>x.id===account)!;
  try{await f.identity.hostManage(f.admin,{action,targetId:account,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,credentialId:p.id,...(action==='approve'?{readBack:p.readBack}:{})},f.binding);return {status:200,text:''};}
  catch(e){return {status:403,text:String((e as Error).message)};}};
 const remote=(account:ContentPrincipal)=>(f.identity.snapshot()!.accounts.find(a=>a.id===account) as unknown as {remote:{credentials:Row[];invitations:Invite[]}}).remote;
 return {f,list,enrolPending,act,remote,advance:(ms:number)=>{at+=ms;},now:()=>at};
}

test('04b-t2 L3-2 R-L8/R-L9: management listing and approve/decline use the strict form under preview (cancelled, refused); inside the window they see pending and approve',async t=>{
 const m=await managed(t),[late,control]=[m.f.accounts[0].id,m.f.accounts[1].id] as ContentPrincipal[];
 const w=await m.enrolPending(late,10*MIN),c=await m.enrolPending(control,0);
 m.advance(6*MIN);
 const lateRow=m.remote(late).credentials.find(x=>x.id===w.pending.id)!,lateInv=m.remote(late).invitations.find(i=>i.id===w.invite.id)!;
 assert.ok(lateInv.expiresAt<=m.now(),'invitation expired');assert.ok(lateRow.expiresAt>m.now(),'credential inside its preview review window');assert.equal(lateRow.state,'pending');
 const ctlRow=m.remote(control).credentials.find(x=>x.id===c.pending.id)!,ctlInv=m.remote(control).invitations.find(i=>i.id===c.invite.id)!;
 assert.ok(ctlInv.expiresAt>m.now()&&ctlRow.expiresAt>m.now(),'control row: invitation and credential both unexpired');
 const board=await m.list(),person=board.people.find(p=>p.id===late)!,ctl=board.people.find(p=>p.id===control)!;
 assert.deepEqual(person.pending.map(p=>[p.id,p.status]),[[w.pending.id,'cancelled']],'listing uses the strict form (R-L9)');
 assert.notEqual(person.status,'pending');
 assert.deepEqual(ctl.pending.map(p=>[p.id,p.status]),[[c.pending.id,'pending']],'control: strict form is pending inside the invitation window');assert.equal(ctl.status,'pending');
 for(const action of ['approve','decline'] as const){const r=await m.act(action,late,w.pending);assert.equal(r.status,403,`${action} must be refused under the strict form (R-L8): ${r.text}`);}
 assert.equal(m.remote(late).credentials.find(x=>x.id===w.pending.id)!.state,'pending','refused actions change nothing');
 const ok=await m.act('approve',control,c.pending);assert.equal(ok.status,200,ok.text);
 assert.equal(m.remote(control).credentials.find(x=>x.id===c.pending.id)!.state,'active');
});

test('04b-t2 L3-3 R-L11: approve re-checks liveness inside the commit; expiry during the native confirmation refuses with "Enrollment expired."',async t=>{
 let during:(()=>void)|undefined,calls=0;
 const f=await listener04b(t,undefined,{nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>{calls++;const run=during;during=undefined;run?.();return {valid:()=>true};}}});
 const e=await f.enroll(),row=()=>f.envelope().credentials.find(c=>c.id===e.pending.id)!;
 f.advance(row().expiresAt-f.now()-1000);assert.ok(row().expiresAt>f.now(),'pending and unexpired at the approve pre-check (1 s left)');
 during=()=>f.advance(1000);const before=calls; // the native confirmation itself (120 s) stays valid
 await assert.rejects(f.approve(e.pending),{message:'Enrollment expired.'},'the commit-time re-check refuses (not the pre-check)');
 assert.equal(calls,before+1,'the confirmation ran between the pre-check and the commit');assert.equal(during,undefined);
 assert.equal(row().state,'pending','nothing committed');
 // Control: the same flow with nothing changing during confirmation approves.
 const g=await f.enroll();await f.approve(g.pending);assert.equal(f.envelope().credentials.find(c=>c.id===g.pending.id)!.state,'active');
});
