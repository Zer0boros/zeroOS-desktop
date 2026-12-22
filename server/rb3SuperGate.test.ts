import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const {rb3SuperGate}=await import('./rb3SuperGate.js');

test('RB3 Super gate stub: only a live ticket holding the standing management grant counts as Super',async t=>{
 const f=await registeredAdmissionFixture(t),[a0]=f.accounts.map(a=>a.id),superPhone=f.client(a0),ordinary=f.client(f.accounts[1].id);
 await superPhone.enroll();await superPhone.login();await ordinary.enroll();await ordinary.login();
 const before=f.identity.admitRemote(superPhone.token(),false)!;try{assert.equal(rb3SuperGate(before),false,'no standing management yet');}finally{before.release();}
 const row=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===a0)! as unknown as {accountRevision:number;remoteRevision:number;rolesRevision:number};
 await f.identity.hostManage(f.admin,{action:'set-super',targetId:a0,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,rolesRevision:row.rolesRevision,super:true},f.binding);
 await superPhone.login();
 const sup=f.identity.admitRemote(superPhone.token(),false)!,plain=f.identity.admitRemote(ordinary.token(),false)!;
 try{
  assert.equal(rb3SuperGate(sup),true);
  assert.equal(rb3SuperGate({...sup}),false,'a copied ticket carries no proof');
  assert.equal(rb3SuperGate(plain),false,'an ordinary person is not a Super');
  assert.equal(rb3SuperGate({} as never),false,'a malformed ticket is refused, not thrown');
 }finally{sup.release();plain.release();}
});
