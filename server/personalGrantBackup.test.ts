import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection.js';
mock.module(new URL('./supervisor.js',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const {parseIdentityStore}=await import('./identity.js');

test('backup after real enrollment and a new grant compares exact parsed values and preserves array order',async t=>{
 const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true}});
 const user=f.client(f.accounts[0].id);await user.enroll();await user.login();
 const capture=async()=>{const fence=await f.identity.beginBackupCapture(f.root);try{fence.assertCurrent();}finally{fence.release();}};
 await capture();
 const person=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===user.principal)!;
 await f.identity.hostManage(f.admin,{action:'set-feature',feature:'biovault',targetId:person.id,on:true,accountRevision:person.accountRevision,remoteRevision:person.remoteRevision,rolesRevision:person.rolesRevision},f.binding);
 await capture();
 const file=path.join(f.root,'identity','store.json'),source=await fs.readFile(file,'utf8');
 for(const change of ['role revision','account ordering']){
  const different=JSON.parse(source);
  if(change==='role revision')different.roles[0].revision++;
  else {const first=different.accounts.length-2;[different.accounts[first],different.accounts[first+1]]=[different.accounts[first+1],different.accounts[first]];}
  const bytes=JSON.stringify(different);parseIdentityStore(bytes);
  try {
   await fs.writeFile(file,bytes);
   await assert.rejects(capture,/does not match its writer/,change);
  } finally {await fs.writeFile(file,source);}
 }
 await capture();
});
