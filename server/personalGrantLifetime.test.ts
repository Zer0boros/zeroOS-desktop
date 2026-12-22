import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {LEGACY_PRIVATE_AUTHORITY as legacy} from '../shared/contracts/privateConnection.js';
import {PRIVATE_COOKIE} from './privateRequestGuard.js';
mock.module(new URL('./supervisor.js',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');

for (const initial of [false,true]) test(`upload starting with grant=${initial} cannot publish under a later grant`,async t=>{
  const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:{...legacy,mode:'stored-profile',personalTools:true}});
  const a=f.client(f.accounts[0].id); await a.enroll(); await a.login();
  const grant=async(on:boolean)=>{const row=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===a.principal)!;
    await f.identity.hostManage(f.admin,{action:'set-feature',feature:'imagine',targetId:a.principal,on,
      rolesRevision:row.rolesRevision,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision},f.binding);
  };
  if(initial)await grant(true);
  const before=(await a.request('GET','/context')).value.data.toolGrantRevision;
  const target='/library/upload?grant='+(initial?before:before+1),raw=JSON.stringify({name:'delayed.txt',contentBase64:'YQ=='});
  const headers={host:legacy.host,origin:legacy.origin,'content-type':'application/json','content-length':String(Buffer.byteLength(raw)),'x-zeroos-personal':'1',cookie:PRIVATE_COOKIE+'='+a.token(),'x-zeroos-proof':a.proof('POST',target,raw)};
  let received!:()=>void,resume!:()=>void;
  const ready=new Promise<void>(resolve=>{received=resolve;}), gate=new Promise<void>(resolve=>{resume=resolve;});
  const req=Object.assign(Readable.from((async function*(){yield Buffer.from(raw.slice(0,8)); received(); await gate; yield Buffer.from(raw.slice(8));})()),{method:'POST',url:target,headers,rawHeaders:Object.entries(headers).flat()});
  let status=0;const res=Object.assign(new EventEmitter(),{writableEnded:false,setHeader(){},writeHead(s:number){status=s;},end(){},destroy(){}});
  const call=f.handle(req as any,res as any);
  await ready;
  await grant(false);assert.equal((await a.toolRequest('GET','/library')).status,200);await grant(true);
  resume();await call;
  const list=(await a.toolRequest('GET','/library')).value.data.documents;
  assert.notEqual(status,200,'the first-grant body was published under the new grant');
  assert.deepEqual(list,[]);
  assert.equal((await a.toolRequest('POST','/library/upload',{name:'fresh.txt',contentBase64:'YQ=='})).status,200);
});
test('a fresh inactive-mode switch cannot reuse review for a previously revoked grant',async t=>{
  const authority={...legacy,mode:'stored-profile' as const,personalTools:true as true|undefined};
  const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:authority});
  const a=f.client(f.accounts[0].id);await a.enroll();await a.login();
  let admin=f.admin;
  const grant=async(on:boolean)=>{const p=f.identity.hostUsersView(admin,f.binding).people.find(p=>p.id===a.principal)!;await f.identity.hostManage(admin,{action:'set-feature',feature:'biovault',targetId:p.id,on,rolesRevision:p.rolesRevision,accountRevision:p.accountRevision,remoteRevision:p.remoteRevision},f.binding);};
  const select=async(enabled:boolean)=>{if(admin!==f.admin)admin.release();authority.personalTools=enabled?true:undefined;await f.restart();await a.login();const s=await f.identity.issueHostSession({description:'synthetic Mac admin'});admin=f.identity.admit(s.token,'admin')!;};
  await grant(true);assert.equal((await a.toolRequest('GET','/biovault')).status,200);
  await grant(false);assert.equal((await a.toolRequest('GET','/biovault')).status,403);
  await select(false);await grant(true);assert.equal((await a.toolRequest('GET','/biovault')).status,403);
  await select(true);
  const p=f.identity.hostUsersView(admin,f.binding).people.find(p=>p.id===a.principal)!;
  const res=await a.toolRequest('GET','/biovault');
  assert.ok('needsReview' in p && p.needsReview.includes('biovault'));
  assert.notEqual(res.status,200,'a previous revoked grant silently reviewed the new inactive-mode switch');
});

test('each new tool operation binds the selected grant in its signed URL',async t=>{
 const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:{...legacy,mode:'stored-profile',personalTools:true}});
 const client=f.client(f.accounts[0].id);await client.enroll();await client.login();
 const set=async(on:boolean)=>{
  const row=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===client.principal)!;
  await f.identity.hostManage(f.admin,{action:'set-feature',feature:'imagine',targetId:row.id,on,rolesRevision:row.rolesRevision,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision},f.binding);
 };
 await set(true);
 const initial=(await client.request('GET','/context')).value.data.toolGrantRevision;
 const selected={name:'original-selection.txt',contentBase64:'YQ=='};
 const originalPath='/library/upload?grant='+initial;
 const originalProof=client.proof('POST',originalPath,JSON.stringify(selected));
 await set(false);await set(true);
 const next=(await client.request('GET','/context')).value.data.toolGrantRevision;
 assert.ok(next>initial);
 assert.equal((await client.request('POST',originalPath,selected)).status,403);
 const changed=await client.request('POST','/library/upload?grant='+next,selected,true,{'x-zeroos-proof':originalProof});
 assert.notEqual(changed.status,200);
 for(const target of ['/library','/library?grant=0'+next,'/library?grant='+next+'&grant='+initial,'/library?grant=0','/library?grant=9007199254740992','/library?grant='+next+'#']){
  assert.equal((await client.request('GET',target)).status,403,target);
 }
 assert.deepEqual((await client.toolRequest('GET','/library')).value.data.documents,[]);
 assert.equal((await client.toolRequest('POST','/library/upload',selected,next)).status,200);
});
