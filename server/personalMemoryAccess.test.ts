import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection.js';
mock.module(new URL('./supervisor.js',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');

test('signed Personal Memory is baseline, owns its notes, and preserves them across account blocking',async t=>{
 const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true}});
 const [owner,other]=f.accounts.map(row=>f.client(row.id));
 const setGrant=async(person:typeof owner,on:boolean)=>{
  const row=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===person.principal)!;
  await f.identity.hostManage(f.admin,{action:on?'unblock':'block',targetId:row.id,...(!on?{accountRevision:row.accountRevision,remoteRevision:row.remoteRevision}:{})},f.binding);
 };
 for(const person of [owner,other]){await person.enroll();await person.login();}
 const visible=async(person:typeof owner)=>(await person.request('GET','/context')).value.data.availableFeatures.memory;
 assert.equal((await owner.toolRequest('GET','/memory')).status,200);
 assert.equal(await visible(owner),true);assert.equal(await visible(other),true);
 const first=await owner.toolRequest('GET','/memory'); assert.equal(first.status,200,first.text);
 const input={title:'Personal note',body:'Synthetic fact',expectedRevision:first.value.data.revision};
 const made=await owner.toolRequest('POST','/memory/create',input);assert.equal(made.status,200,made.text);
 const {memory,revision}=made.value.data;
 const edit={id:memory.id,title:'Updated title',body:'Updated synthetic fact',expectedRevision:revision};
 const stale=await owner.toolRequest('POST','/memory/update',{...edit,expectedRevision:input.expectedRevision});
 assert.equal(stale.status,409);assert.equal(stale.value.error.code,'PERSONAL_MEMORY_CHANGED');
 const empty=await other.toolRequest('GET','/memory');
 assert.deepEqual(empty.value.data.memories,[]);
 assert.notEqual((await other.toolRequest('POST','/memory/update',{...edit,expectedRevision:empty.value.data.revision})).status,200);
 assert.notEqual((await other.toolRequest('POST','/memory/archive',{id:memory.id,expectedRevision:empty.value.data.revision})).status,200);
 assert.notEqual((await other.toolRequest('POST','/memory/create',{...input,principal:owner.principal})).status,200);
 await setGrant(owner,false);
 assert.equal((await owner.request('GET','/context')).status,401);
 for(const [target,body] of [['/memory/create',input],['/memory/update',edit],['/memory/archive',{id:memory.id,expectedRevision:revision}]] as const){
  const denied=await owner.toolRequest('POST',target,body);assert.notEqual(denied.status,200);
 }
 assert.notEqual((await owner.toolRequest('GET','/memory')).status,200);
 await setGrant(owner,true);await owner.login();
 assert.equal((await owner.toolRequest('GET','/memory')).value.data.memories[0].id,memory.id);
 const updated=await owner.toolRequest('POST','/memory/update',edit);assert.equal(updated.status,200,updated.text);
 assert.equal(updated.value.data.memory.title,edit.title);
 const archived=await owner.toolRequest('POST','/memory/archive',{id:memory.id,expectedRevision:updated.value.data.revision});
 assert.equal(archived.status,200,archived.text);assert.equal(archived.value.data.memory.status,'archived');
 assert.deepEqual((await other.toolRequest('GET','/memory')).value.data.memories,[]);
 for(const url of ['/api/memory','/memory?principal='+owner.principal,'/memory/../library'])assert.notEqual((await other.request('GET',url)).status,200);
});
