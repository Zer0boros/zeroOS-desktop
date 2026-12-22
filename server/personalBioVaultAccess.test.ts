import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection.js';
mock.module(new URL('./supervisor.js',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');

test('Admin-granted BioVault keeps each person’s health records separate across signed reads, revocation and regrant',async t=>{
 const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true}});
 const [a,b]=f.accounts.map(row=>f.client(row.id));
 for(const c of [a,b]){await c.enroll();await c.login();}
 const grant=async(c:typeof a,on:boolean)=>{
  const row=f.identity.hostUsersView(f.admin,f.binding).people.find(person=>person.id===c.principal)!;
  await f.identity.hostManage(f.admin,{action:'set-feature',feature:'biovault',targetId:row.id,on,rolesRevision:row.rolesRevision,remoteRevision:row.remoteRevision,accountRevision:row.accountRevision},f.binding);
 };
 assert.equal((await a.request('GET','/context')).value.data.availableFeatures.biovault,false);
 await grant(a,true);const context=(await a.request('GET','/context')).value.data;
 assert.equal(context.availableFeatures.biovault,true);
 const first=await a.toolRequest('GET','/biovault');assert.equal(first.status,200,first.text);
 assert.deepEqual(first.value.data.measurements,[]);assert.equal(first.value.data.heightCm,null);
 const input={heightCm:171,expectedRevision:first.value.data.revision};
 const profile=await a.toolRequest('POST','/biovault/profile',input);assert.equal(profile.status,200,profile.text);
 const record=await a.toolRequest('POST','/biovault/measurement',{expectedRevision:profile.value.data.revision,date:'2026-01-12',kg:72});
 assert.equal(record.status,200,record.text);assert.equal(record.value.data.weightKg,72);
 assert.equal((await a.toolRequest('POST','/biovault/profile',input)).status,409);
 assert.equal((await b.toolRequest('GET','/biovault')).status,403);
 await grant(b,true);
 const other=await b.toolRequest('GET','/biovault');
 assert.equal(other.value.data.weightKg,null);assert.equal(other.value.data.heightCm,null);assert.deepEqual(other.value.data.measurements,[]);
 assert.equal((await b.toolRequest('POST','/biovault/profile',{...input,principal:a.principal})).status,403);
 await grant(a,false);
 assert.equal((await a.toolRequest('GET','/biovault')).status,403);
 assert.equal((await a.toolRequest('POST','/biovault/profile',input)).status,403);
 await grant(a,true);
 assert.equal((await a.toolRequest('GET','/biovault',{},context.toolGrantRevision)).status,403);
 assert.deepEqual((await a.toolRequest('GET','/biovault')).value.data,record.value.data);
 assert.equal((await a.request('GET','/api/biovault')).status,403);
});
