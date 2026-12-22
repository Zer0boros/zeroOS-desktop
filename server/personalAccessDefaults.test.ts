// Disposable registered fixture; mocked Supervisor admission; no listeners, models or owner data.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection.js';
mock.module(new URL('./supervisor.js',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const authority={...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile' as const,personalTools:true as const};

test('active baseline access and default Imagine require no per-feature grant',async t=>{
 const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:authority});
 const a=f.client(f.accounts[0].id);await a.enroll();await a.login();
 const c=(await a.request('GET','/context')).value.data;
 for(const feature of ['chat','projects','library','memory','imagine'])assert.equal(c.availableFeatures[feature],true,feature);
 assert.equal(c.availableFeatures.biovault,false);
 assert.equal(c.toolGrantRevision,0);
 assert.equal((await a.toolRequest('GET','/library')).status,200);
 assert.equal((await a.toolRequest('GET','/memory')).status,200);
 assert.equal((await a.toolRequest('GET','/biovault')).status,403);
});

test('Super and invite grants never confer BioVault; separate accounts retain their own optional permissions',async t=>{
 const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:authority});
 const [a,b]=f.accounts.map(p=>f.client(p.id));for(const c of [a,b]){await c.enroll();await c.login();}
 const row=(id:string)=>f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===id)!;
 const act=async(id:string,body:Record<string,unknown>)=>{
  const p=row(id);await f.identity.hostManage(f.admin,{targetId:id,accountRevision:p.accountRevision,remoteRevision:p.remoteRevision,rolesRevision:p.rolesRevision,...body},f.binding);
 };
 await act(a.principal,{action:'set-super',super:true});
 await act(a.principal,{action:'set-invite',canInvite:true});
 await a.login(); // Super change invalidates the prior account session.
 await act(b.principal,{action:'set-feature',feature:'biovault',on:true});
 const ca=(await a.request('GET','/context')).value.data,cb=(await b.request('GET','/context')).value.data;
 assert.deepEqual(ca.capabilities,{super:true,invite:true});assert.equal(ca.availableFeatures.biovault,false);
 assert.equal(cb.availableFeatures.biovault,true);
 assert.equal((await a.toolRequest('GET','/biovault')).status,403);
 assert.equal((await b.toolRequest('GET','/biovault')).status,200);
 assert.equal(row(a.principal).features.biovault,false);assert.equal(row(b.principal).features.biovault,true);
});

test('baseline-off changes refuse; Imagine remains revocable with stale-grant protection',async t=>{
 const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:authority});
 const a=f.client(f.accounts[0].id);await a.enroll();await a.login();
 const act=async(feature:string,on:boolean)=>{
  const p=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===a.principal)!;
  return f.identity.hostManage(f.admin,{action:'set-feature',targetId:p.id,accountRevision:p.accountRevision,remoteRevision:p.remoteRevision,rolesRevision:p.rolesRevision,feature,on},f.binding);
 };
 for(const feature of ['projects','library','memory'])await assert.rejects(act(feature,false));
 const ticket=f.identity.admitRemote(a.token(),false)!;t.after(()=>ticket.release());
 const before=f.identity.authorizePersonalTool(ticket,'imagine');before.check();
 await act('imagine',false);assert.throws(before.check);
 assert.equal((await a.request('GET','/context')).value.data.availableFeatures.imagine,false);
 assert.equal((await a.toolRequest('GET','/imagine')).status,403);
 await act('imagine',true);assert.throws(before.check);
 assert.equal((await a.request('GET','/context')).value.data.availableFeatures.imagine,true);
});

test('browser enrollment names the account bound to the invitation, never a caller-selected account',async t=>{
 const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:authority});
 const a=f.client(f.accounts[0].id);
 const invitation=await f.identity.prepareRemoteInvitation(f.admin,undefined,a.principal);
 const r=await a.request('POST','/enroll/begin',{invitation:invitation.secret,browserKey:a.browserKey},false);
 assert.equal(r.status,200,r.text);
 assert.equal(r.value.data.displayName,f.accounts[0].displayName);
 assert.notEqual(r.value.data.displayName,f.accounts[1].displayName);
 const forged=await a.request('POST','/enroll/begin',{invitation:invitation.secret,browserKey:a.browserKey,displayName:f.accounts[1].displayName},false);
 assert.equal(forged.status,403);
});
