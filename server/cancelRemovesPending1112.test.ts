/** ios1112 4(a) PREPARE-ONLY (box, disposable identity, no sockets, SDK or live data):
 *  "Cancel invite" also retires the never-approved person, so they leave People and are never held again. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {privateListenerFixture} from './privateListener.fixture.js';
import {INVITE_CANCELLED} from './accountDeletion.js';

async function setup(t:test.TestContext,name='Synthetic cancelled person'){
 const f=await privateListenerFixture(t);
 const account=await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:name,expectedRevision:f.identity.snapshot()!.revision});
 const view=()=>f.identity.hostUsersView(f.admin,f.binding).people.find(a=>a.id===account.id);
 const invite=async()=>{const row=view()!;return (await f.identity.hostManage(f.admin,{action:'invite',targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision},f.binding)).invitation!;};
 const cancel=async(id:string)=>{const row=view()!;return f.identity.hostManage(f.admin,{action:'cancel',targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,invitationId:id},f.binding);};
 const stored=()=>f.identity.snapshot()!.accounts.find(a=>a.id===account.id)!;
 return {f,account,view,invite,cancel,stored};
}
test('4(a) cancelling the only invite retires the pending person and removes them from People',async t=>{
 const {f,account,view,invite,cancel,stored}=await setup(t);
 const created=await invite();assert.equal(view()!.status,'invited');
 await cancel(created.id);
 assert.equal(view(),undefined,'no longer listed');
 assert.equal(stored().lifecycle,'retired');assert.equal(stored().reason,INVITE_CANCELLED);
 const remote=(stored() as {remote:{invitations:{id:string;state:string}[]}}).remote;
 assert.equal(remote.invitations.find(i=>i.id===created.id)!.state,'revoked');
 const list=await f.identity.listManagedAccounts(f.admin,f.binding).catch(()=>null);
 if(list)assert(!list.people.some(p=>p.id===stored().id));
 // 69169 purge: the next cleanup sweep removes the retired row completely (it never got into zeroOS).
 assert.equal(await f.identity.sweepHiddenAccounts(),1);
 assert.equal(f.identity.snapshot()!.accounts.some(a=>a.id===created.id||a.id===account.id),false,'row gone after the sweep');
 f.admin.release();
});
test('4(a) a cancelled person is never held again by a restore hold (same rule as the unclean-restart recovery hold)',async t=>{
 const {f,account,invite,cancel,stored}=await setup(t);
 await cancel((await invite()).id);
 await f.identity.applyRestoreHold('Synthetic restore');
 assert.equal(stored().hold,null,'no hold on the cancelled person');
 assert.notEqual(f.identity.snapshot()!.accounts.find(a=>a.id==='studio')?.hold,null,'others are still held');
 f.admin.release();
 const reentry=await f.identity.issueHostSession({description:'synthetic reentry'}),admin=f.identity.admit(reentry.token,'admin')!;
 assert(!f.identity.hostUsersView(admin,f.binding).people.some(p=>p.id===account.id),'not shown as held');
 admin.release();
});
test('4(a) cancel keeps the person while another invite is still open, then retires on the last cancel',async t=>{
 const {view,invite,cancel,stored}=await setup(t);
 const first=await invite(),second=await invite();
 await cancel(first.id);assert.equal(stored().lifecycle,'pending-confirmation');assert.equal(view()!.status,'invited');
 await cancel(second.id);assert.equal(stored().lifecycle,'retired');assert.equal(view(),undefined);
});
test('4(a) a second cancel of the same invite is refused and changes nothing',async t=>{
 const {f,account,invite,cancel}=await setup(t);
 const created=await invite();await cancel(created.id);const before=f.identity.snapshot();
 await assert.rejects(f.identity.hostManage(f.admin,{action:'cancel',targetId:account.id,accountRevision:1,remoteRevision:1,invitationId:created.id},f.binding));
 assert.deepEqual(f.identity.snapshot(),before);
});
test('ios1112 CR LOW-6: an unclean restart holds active people through the recovery hold but never the retired cancelled row',async t=>{
 const {f,account,invite,cancel,stored}=await setup(t);
 const other=await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Synthetic still active',expectedRevision:f.identity.snapshot()!.revision});
 const created=await invite();await cancel(created.id);
 assert.equal(stored().lifecycle,'retired');assert.equal(stored().reason,INVITE_CANCELLED);
 const fs=await import('node:fs/promises');
 await f.restart(async file=>{const s=JSON.parse(await fs.readFile(file,'utf8'));s.authRun={...s.authRun,state:'open',closedAt:null};s.recovery=null;await fs.writeFile(file,JSON.stringify(s)+'\n');});
 const snap=f.identity.snapshot()!;
 assert.match(snap.recovery?.reason??'',/stopped without closing sign-in safely/,'the unclean-restart recovery path ran');
 assert.equal(snap.accounts.find(a=>a.id===other.id)!.hold?.kind,'recovery','an active person is held');
 const retired=snap.accounts.find(a=>a.id===account.id)!;
 assert.equal(retired.hold,null,'the retired cancelled row is never held');
 assert.equal(retired.lifecycle,'retired');assert.equal(retired.reason,INVITE_CANCELLED);
});
