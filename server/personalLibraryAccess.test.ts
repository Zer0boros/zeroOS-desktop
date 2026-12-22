import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection.js';
mock.module(new URL('./supervisor.js',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');

test('baseline Library stays private and survives account blocking', async t=>{
  const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true}});
  const [one,two]=f.accounts.map(person=>f.client(person.id));
  for(const person of [one,two]){await person.enroll();await person.login();}
  const grant=async(id:string,on:boolean)=>{
    const row=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===id)!;
    await f.identity.hostManage(f.admin,{action:on?'unblock':'block',targetId:id,...(!on?{accountRevision:row.accountRevision,remoteRevision:row.remoteRevision}:{})},f.binding);
  };
  const ctx=async(c:typeof one)=>(await c.request('GET','/context')).value.data.availableFeatures;
  const requestData={name:'synthetic report.txt',contentBase64:Buffer.from('disposable text').toString('base64')};
  assert.equal((await one.toolRequest('GET','/library')).status,200);
  assert.equal((await ctx(one)).library,true);
  assert.equal((await ctx(two)).library,true);
  const uploaded=await one.toolRequest('POST','/library/upload',requestData);
  assert.equal(uploaded.status,200,uploaded.text);
  const id=uploaded.value.data.id;
  assert.equal((await one.toolRequest('GET','/library/'+id)).value.data.contentBase64,requestData.contentBase64);
  assert.deepEqual((await two.toolRequest('GET','/library')).value.data.documents,[]);
  assert.notEqual((await two.toolRequest('GET','/library/'+id)).status,200);
  await grant(one.principal,false);
  assert.equal((await one.request('GET','/context')).status,401);
  assert.notEqual((await one.toolRequest('GET','/library/'+id)).status,200);
  assert.notEqual((await one.toolRequest('POST','/library/upload',requestData)).status,200);
  await grant(one.principal,true);await one.login();
  const list=await one.toolRequest('GET','/library');
  assert.deepEqual(list.value.data.documents.map((d:{id:string})=>d.id),[id]);
  assert.equal((await one.toolRequest('GET','/library/'+id)).value.data.contentBase64,requestData.contentBase64);
});

test('legacy profile cannot serve private Library even to a person with a saved Library switch', async t=>{
  const f=await registeredAdmissionFixture(t);
  const a=f.client(f.accounts[0].id);await a.enroll();await a.login();
  const row=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===a.principal)!;
  await f.identity.hostManage(f.admin,{action:'set-feature',feature:'library',targetId:a.principal,on:true,rolesRevision:row.rolesRevision,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision},f.binding);
  const ctx=(await a.request('GET','/context')).value.data;
  assert.equal(ctx.features.library,true);
  assert.equal(ctx.availableFeatures,undefined);
  assert.equal((await a.toolRequest('GET','/library')).status,403);
});

test('a saved grant from before private BioVault needs one explicit Mac confirmation', async t=>{
  const fs=await import('node:fs/promises');
  const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true}});
  const a=f.client(f.accounts[0].id);await a.enroll();await a.login();
  const hostRow=()=>f.identity.hostUsersView(f.admin,f.binding).people.find(row=>row.id===a.principal)!;
  const request=(row:{accountRevision:number;remoteRevision:number;rolesRevision:number},on:boolean)=>({
    action:'set-feature',feature:'biovault',targetId:a.principal,on,rolesRevision:row.rolesRevision,
    accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,
  });
  await f.identity.hostManage(f.admin,request(hostRow(),true),f.binding);
  await f.restart(async file=>{
    const store=JSON.parse(await fs.readFile(file,'utf8'));
    for(const role of store.roles)delete role.reviewedTools;
    await fs.writeFile(file,JSON.stringify(store));
  });
  await a.login();
  const host=await f.identity.issueHostSession({description:'synthetic admin after restart'}),ticket=f.identity.admit(host.token,'admin')!;
  t.after(()=>ticket.release());
  const before=f.identity.hostUsersView(ticket,f.binding).people.find(row=>row.id===a.principal)!;
  assert.equal('needsReview' in before&&before.needsReview.includes('biovault'),true);
  assert.equal((await a.request('GET','/context')).value.data.availableFeatures.biovault,false);
  assert.equal((await a.toolRequest('GET','/biovault')).status,403);
  await f.identity.hostManage(ticket,request(before,true),f.binding);
  assert.equal((await a.request('GET','/context')).value.data.availableFeatures.biovault,true);
  const after=f.identity.hostUsersView(ticket,f.binding).people.find(row=>row.id===a.principal)!;
  assert.equal('needsReview' in after&&after.needsReview.includes('biovault'),false);assert.equal(after.rolesRevision,before.rolesRevision+1);
  assert.equal((await a.toolRequest('GET','/biovault')).status,200);
  await assert.rejects(f.identity.hostManage(ticket,request(before,false),f.binding));
});

test('old Library request stays refused after unrelated optional access changes in the same session',async t=>{
  const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true}});
  const a=f.client(f.accounts[0].id);await a.enroll();await a.login();
  const grant=async(on:boolean)=>{
    const row=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===a.principal)!;
    await f.identity.hostManage(f.admin,{action:'set-feature',feature:'imagine',targetId:a.principal,on,rolesRevision:row.rolesRevision,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision},f.binding);
  };
  await grant(true);
  const ticket=f.identity.admitRemote(a.token(),false)!;t.after(()=>ticket.release());
  const old=f.identity.authorizePersonalTool(ticket,'library');old.check();
  await grant(false);assert.throws(old.check);
  await grant(true);assert.throws(old.check);
  f.identity.authorizePersonalTool(ticket,'library').check();
});
