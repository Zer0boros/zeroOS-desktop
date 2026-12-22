/** Owner Chat-baseline policy. Disposable canonical files, signed in-process routes, no network or models. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>false,beginAIRequest:()=>false,endAIRequest:()=>{}}});
const {personalPageFixture}=await import('./personalPage.fixture.js');
const {personRoles,parseIdentityStore,personalRouteAllowed}=await import('./identity.js');

test('historical Chat false is readable and unchanged while valid own/private/host projections provide baseline Chat',async t=>{
 const a=await personalPageFixture(t),initial=await a.enrolled(),person=await a.f.ensurePerson();initial.events.get('pagehide')!();
 await a.f.restart(async file=>{
  const store=parseIdentityStore(await fs.readFile(file,'utf8')),roles=personRoles(store,person.id)!;
  roles.features.chat=false;roles.revision++;store.roles=[...(store.roles??[]).filter(r=>r.id!==person.id),roles];
  const historical=JSON.stringify(store);assert.equal(parseIdentityStore(historical).roles!.find(r=>r.id===person.id)!.features.chat,false);
  await fs.writeFile(file,historical+'\n');
 });
 const p=await a.page('','navigate');await p.signIn();const file=path.join(a.f.root,'identity/store.json'),before=await fs.readFile(file,'utf8'),roles=personRoles(a.f.identity.snapshot(),person.id)!;
 assert.equal(roles.features.chat,false,'raw historical value remains false');
 const context=await a.request('GET','/context');assert.equal(context.features.chat,true);assert.ok(Array.isArray((await a.request('GET','/conversations?access=user')).workspace.conversations));
 const row=a.f.identity.snapshot()!.accounts.find(x=>x.id===person.id)!;
 const scope={principal:person.id,storeId:a.f.identity.snapshot()!.storeId,accountRevision:row.revision};
 assert.equal(personalRouteAllowed(scope,'/conversations'),true,'host dispatcher and private listener share this gate');
 assert.equal(personalRouteAllowed({...scope,accountRevision:row.revision+1},'/conversations'),false);assert.equal(personalRouteAllowed({...scope,principal:'retired-person'},'/conversations'),false);
 const host=await a.f.identity.issueHostSession({description:'synthetic policy reader'}),admin=a.f.identity.admit(host.token,'admin')!;
 try{assert.equal(a.f.identity.hostUsersView(admin,a.f.binding).people.find(x=>x.id===person.id)!.features.chat,true);}finally{admin.release();}
 assert.equal(await fs.readFile(file,'utf8'),before,'passive effective policy performs no canonical write');assert.deepEqual(personRoles(a.f.identity.snapshot(),person.id),roles);
});

test('Mac and Super entry owners reject either Chat switch value before confirmation or storage writes',async t=>{
 const a=await personalPageFixture(t);await a.enrolled();const person=await a.f.ensurePerson(),row=a.f.identity.hostUsersView(a.f.admin,a.f.binding).people.find(x=>x.id===person.id)!;
 const file=path.join(a.f.root,'identity/store.json'),before=await fs.readFile(file,'utf8');let confirmations=0,authorizations=0;
 t.mock.method(a.f.identity as never,'hostConfirm' as never,async()=>{confirmations++;});
 for(const on of [false,true]){
  const command={action:'set-feature',targetId:person.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,rolesRevision:row.rolesRevision,feature:'chat',on};
  await assert.rejects(a.f.identity.hostManage(a.f.admin,command,a.f.binding),/Management unavailable/);
  await assert.rejects(a.f.identity.manageAccount(a.f.admin,{...command,version:1,grantRevision:1},a.f.binding,async()=>{authorizations++;return {allowed:true as const,grantRevision:1,check(){}};}),/Management unavailable/);
 }
 assert.equal(confirmations,0);assert.equal(authorizations,0);assert.equal(await fs.readFile(file,'utf8'),before);
});

test('blocking the whole person ends baseline Chat and blocks passive reentry without data loss',async t=>{
 const a=await personalPageFixture(t,undefined,{manualTimers:true}),p=await a.enrolled(),person=await a.f.ensurePerson();p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);
 const row=a.f.identity.hostUsersView(a.f.admin,a.f.binding).people.find(x=>x.id===person.id)!;
 await a.f.identity.hostManage(a.f.admin,{action:'block',targetId:person.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision},a.f.binding);await p.tick(10000);
 assert.equal(p.node('content').hidden,true);assert.equal(p.node('texts').children.length,0);assert.equal(a.getResume(),null);
 await assert.rejects(a.request('GET','/conversations?access=user'));assert.equal((a.f.identity.snapshot()!.accounts.find(x=>x.id===person.id) as {remote:{blocked:boolean}}).remote.blocked,true);
});
