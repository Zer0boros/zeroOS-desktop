/** Audit S1: a Super phone's create-and-invite (POST /users/actions, invite + displayName) whose P3 peer is lost during the
 *  registered publication. The liveness/decision check used to run inside the publication hooks, latching the Identity
 *  writer with the layout marker stranded. It now runs before and after the writer turn only.
 *  Routine-safe: in-memory P3 fixture, synthetic accounts, temporary roots; no sockets, ports or providers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
const {p3PrivateFixture}=await import('./p3Private.fixture.js');
const {durableIdentityIO}=await import('./identity.js');

for(const point of ['partition','descriptor','identity'] as const)test(`S1: phone peer loss at the ${point} step of /users/actions create-and-invite leaves no marker and no latch`,async t=>{
  let armed=false,lost=false;
  const f:any=await p3PrivateFixture(t,undefined,{io:{read:durableIdentityIO.read,write:async(...args:Parameters<typeof durableIdentityIO.write>)=>{
    await durableIdentityIO.write(...args);if(armed&&point==='identity'&&!lost&&existsSync(path.join(f.root,'.zeroos-layout-incomplete.json'))){lost=true;f.connection.end();}}}});
  const mkdir=fs.mkdir.bind(fs),rename=fs.rename.bind(fs);
  t.mock.method(fs,'mkdir',async(...args:Parameters<typeof fs.mkdir>)=>{const r=await mkdir(...args);if(armed&&point==='partition'&&!lost&&path.dirname(String(args[0]))===path.join(f.root,'personal')){lost=true;f.connection.end();}return r;});
  t.mock.method(fs,'rename',async(...args:Parameters<typeof fs.rename>)=>{await rename(...args);if(armed&&point==='descriptor'&&!lost&&String(args[1])===path.join(f.root,'content-layout.json')){lost=true;f.connection.end();}});
  const enrolled=await f.enroll();await f.approve(enrolled.done);
  const role=async(action:'set-super'|'set-invite',on:boolean)=>{const r=f.identity.hostUsersView(f.admin,f.binding).people.find((r:any)=>r.id===f.accounts[0].id)!;await f.identity.hostManage(f.admin,{action,targetId:r.id,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision,rolesRevision:r.rolesRevision,...(action==='set-super'?{super:on}:{canInvite:on})},f.binding);};
  await role('set-super',true);await role('set-invite',true);await f.client.login(enrolled.done.credentialId);
  const board=await f.client.request('GET','/users');assert.equal(board.status,200,board.text);
  const accounts=f.identity.snapshot()!.accounts.length;
  armed=true;
  const r=await f.client.request('POST','/users/actions',{version:1,action:'invite',grantRevision:board.value.data.grantRevision,displayName:'Synthetic S1',expectedRevision:f.identity.snapshot()!.revision});
  armed=false;
  assert.equal(lost,true,'the peer was lost during publication');
  assert.notEqual(r.status,200,'nothing is confirmed to a gone caller');assert.equal(r.value?.data?.invitation??null,null,'no invitation delivered');
  assert.equal(f.identity.latched??null,null,'writer not latched');
  assert.equal(existsSync(path.join(f.root,'.zeroos-layout-incomplete.json')),false,'no stranded marker');
  const people=f.identity.snapshot()!.accounts;assert.equal(people.length,accounts+1,'committed pending person kept');
  const created=people.at(-1)!;assert.equal(created.lifecycle,'pending-confirmation');assert.equal(created.remote.invitations.length,0,'no invitation for the gone caller');
  // Reconnect (new P3 connection, same device keys), sign in again, and the same route works.
  f.connection.handle=f.a.issue().handle;await f.client.login(enrolled.done.credentialId);
  const again=await f.client.request('GET','/users');assert.equal(again.status,200,again.text);
  const next=await f.client.request('POST','/users/actions',{version:1,action:'invite',grantRevision:again.value.data.grantRevision,displayName:'Synthetic S1 again',expectedRevision:f.identity.snapshot()!.revision});
  assert.equal(next.status,200,next.text);assert.ok(next.value.data.invitation,'a live caller still gets the invitation');
});

// Delta N1: a Mac Admin delete of the inviting Super that starts while the Super's create is inside the publication hooks
// sets the in-memory remoteChanging fence. The hooks check saved fields only, so the publication finishes without a latch;
// the in-memory fence refuses the create after the turn; the delete refuses visibly (its review is stale) and a fresh
// delete then confirms.
test('N1: a concurrent Mac Admin delete of the inviting Super mid-publication leaves no latch and a consistent outcome',async t=>{
  let armed=false,started=false,fenced=false,deleting:Promise<unknown>|undefined;
  const f:any=await p3PrivateFixture(t,undefined,{io:{read:durableIdentityIO.read,write:durableIdentityIO.write}});
  const enrolled=await f.enroll();await f.approve(enrolled.done);
  const superId=f.accounts[0].id;
  const row=()=>f.identity.hostUsersView(f.admin,f.binding).people.find((r:any)=>r.id===superId)!;
  const role=async(action:'set-super'|'set-invite',on:boolean)=>{const r=row();await f.identity.hostManage(f.admin,{action,targetId:r.id,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision,rolesRevision:r.rolesRevision,...(action==='set-super'?{super:on}:{canInvite:on})},f.binding);};
  await role('set-super',true);await role('set-invite',true);await f.client.login(enrolled.done.credentialId);
  const board=await f.client.request('GET','/users');assert.equal(board.status,200,board.text);
  // The Users view and the delete's own checks are fenced while the layout marker exists, so the only window is after the
  // create's build has passed and before its publication hook first runs: the prepare step's probe of the new folder.
  const lstat=fs.lstat.bind(fs);
  t.mock.method(fs,'lstat',async(...args:Parameters<typeof fs.lstat>)=>{
    if(armed&&!started&&path.dirname(String(args[0]))===path.join(f.root,'personal')&&!existsSync(String(args[0]))){
      started=true;
      deleting=f.identity.hostManage(f.admin,{action:'delete-user',targetId:superId,accountRevision:r0.accountRevision,remoteRevision:r0.remoteRevision},f.binding);
      deleting!.catch(()=>undefined);
      for(let i=0;i<2000&&!(f.identity as any).remoteChanging.has(superId);i++)await new Promise(resolve=>setImmediate(resolve));
      fenced=(f.identity as any).remoteChanging.has(superId);
    }
    return lstat(...args);});
  const accounts=f.identity.snapshot()!.accounts.length;
  const r0=row(); // the Admin's review, read before the publication (the Users view is fenced while the marker exists)
  armed=true;
  const r=await f.client.request('POST','/users/actions',{version:1,action:'invite',grantRevision:board.value.data.grantRevision,displayName:'Synthetic N1',expectedRevision:f.identity.snapshot()!.revision});
  armed=false;assert.equal(started,true);assert.equal(fenced,true,'the delete held its in-memory fence during the hooks');
  const deletion=await deleting!.then(v=>({ok:true,v}),e=>({ok:false,e}));
  assert.equal(f.identity.latched??null,null,'writer not latched');
  assert.equal(existsSync(path.join(f.root,'.zeroos-layout-incomplete.json')),false,'no stranded marker');
  assert.notEqual(r.status,200,'the create is refused after the turn');assert.equal(r.value?.data?.invitation??null,null);
  const people=f.identity.snapshot()!.accounts;assert.equal(people.length,accounts+1,'committed pending person kept');
  assert.equal(people.at(-1)!.remote.invitations.length,0);
  assert.equal(deletion.ok,false,'the stale delete refuses visibly');assert.equal(people.some((a:any)=>a.id===superId),true,'the Super still exists');
  // Consistent and recoverable: a fresh Mac Admin delete of the Super now confirms.
  const r1=row();
  const again=await f.identity.hostManage(f.admin,{action:'delete-user',targetId:superId,accountRevision:r1.accountRevision,remoteRevision:r1.remoteRevision},f.binding);
  assert.equal(again.status,'confirmed');assert.equal(f.identity.snapshot()!.accounts.some((a:any)=>a.id===superId),false);
  assert.equal(f.identity.latched??null,null);
});
