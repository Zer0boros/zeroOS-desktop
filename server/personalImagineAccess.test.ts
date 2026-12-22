import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection.js';
mock.module(new URL('./supervisor.js',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const {PersonalImagineCapacityError}=await import('./personalImagine.js');

test('a registered person’s generated image stays scoped to the account and grant which requested it',async t=>{
 let ready=false,calls=0,capacity=true,started!:()=>void,finish!:()=>void;
 const began=new Promise<void>(r=>{started=r;}),resume=new Promise<void>(r=>{finish=r;});
 const engine={ready:()=>ready,generate:async(_prompt:string,_signal:AbortSignal,check:()=>void)=>{
  check();if(!capacity)throw new PersonalImagineCapacityError('private capacity detail');calls++;if(calls===2){started();await resume;}check();return Buffer.alloc(512*512*3,17);
 }};
 const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true}},undefined,engine);
 const [a,b]=f.accounts.map(row=>f.client(row.id));
 for(const c of [a,b]){await c.enroll();await c.login();}
 const grant=async(c:typeof a,on:boolean)=>{
  const r=f.identity.hostUsersView(f.admin,f.binding).people.find(person=>person.id===c.principal)!;
  await f.identity.hostManage(f.admin,{action:'set-feature',feature:'imagine',targetId:r.id,on,rolesRevision:r.rolesRevision,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision},f.binding);
 };
 await grant(a,true);
 assert.equal((await a.request('GET','/context')).value.data.availableFeatures.imagine,true);
 const empty=await a.toolRequest('GET','/imagine');assert.equal(empty.status,200,empty.text);
 assert.deepEqual(empty.value.data,{images:[],canGenerate:false,engineState:'idle',canDelete:true,revision:0});
 const input={requestId:randomUUID(),prompt:'A synthetic blue tile'};
 const off=await a.toolRequest('POST','/imagine/generate',input);assert.equal(off.status,503,off.text);assert.equal(calls,0);
 ready=true;capacity=false;const denied=await a.toolRequest('POST','/imagine/generate',input);assert.equal(denied.status,409,denied.text);assert.equal(denied.value.error.code,'PERSONAL_IMAGINE_CAPACITY');assert.ok(!denied.text.includes('private capacity'));assert.equal(calls,0);
 capacity=true;const result=await a.toolRequest('POST','/imagine/generate',input);assert.equal(result.status,200,result.text);
 assert.equal(calls,1);const id=result.value.data.id;
 assert.equal((await a.toolRequest('POST','/imagine/generate',input)).value.data.id,id);assert.equal(calls,1);
 assert.equal((await a.toolRequest('POST','/imagine/generate',{...input,prompt:'changed'})).status,409);
 assert.equal((await a.toolRequest('GET','/imagine/'+id)).value.data.mediaType,'image/png');
 await grant(b,true);
 assert.deepEqual((await b.toolRequest('GET','/imagine')).value.data.images,[]);
 assert.notEqual((await b.toolRequest('GET','/imagine/'+id)).status,200);
 const delayed=a.toolRequest('POST','/imagine/generate',{requestId:randomUUID(),prompt:'Second synthetic tile'});
 await began;await grant(a,false);assert.equal((await a.toolRequest('GET','/imagine/'+id)).status,403);
 await grant(a,true);finish();const refused=await delayed;assert.equal(refused.status,403,refused.text);
 assert.deepEqual((await a.toolRequest('GET','/imagine')).value.data.images.map((image:{id:string})=>image.id),[id]);
 assert.equal((await a.request('GET','/assets/'+id)).status,403);
});
