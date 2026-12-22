/** OPT-IN SYNTHETIC ONLY. Export disposable timeline for the C14 full recovery driver. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {registeredAdmissionFixture} from './registeredAdmission.fixture.js';
import {seedLocalStores} from './contentLayout.fixture.js';
import {captureDataRoot} from './backupCapture.js';
const exec=promisify(execFile),output=process.env.ZEROOS_C14_FIXTURE;
test('C14 actual writer timeline legacy enrollment latest content and restrictions',{skip:!output,timeout:60000},async t=>{
 assert.ok(output?.startsWith('/private/tmp/'));await fs.mkdir(output!,{recursive:true});
 const f=await registeredAdmissionFixture(t,undefined,{},[]);await seedLocalStores(f.root,f.personal,true);
 const capture=async(name:string)=>{
  const c=await captureDataRoot(f.root,{temporaryRoot:output!,captureIdentity:async work=>{const gate=await f.identity.beginBackupCapture(f.root);try{await gate.wait(work());}finally{gate.release();}}});
  try{await exec('/bin/bash',['scripts/backup-zeroos-data.sh','--output',path.join(output!,name)],{cwd:process.cwd(),env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:path.dirname(f.root),TMPDIR:output!,ZEROOS_DATA_ROOT:c.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:f.root,ZEROOS_BACKUP_STAGING_ROOT:c.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:c.capturedAt},timeout:20000});}finally{await c.cleanup();}
 };
 assert.equal(f.identity.snapshot()!.schemaVersion,3);await capture('pre-enrollment');
 // The first enrolled phone is a registered person (labels kept for the C14 driver).
 const owner=f.client((await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'First registered',expectedRevision:f.identity.snapshot()!.revision})).id);await owner.enroll();await owner.login();assert.equal(f.identity.snapshot()!.schemaVersion,5);
 const created=await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Post-enrollment ordinary',expectedRevision:f.identity.snapshot()!.revision}),ordinary=f.client(created.id);await ordinary.enroll();await ordinary.login();
 for(const [client,label] of [[owner,'OWNER LATEST'],[ordinary,'ORDINARY LATEST']] as const){
  const project=await client.request('POST','/projects/create',{id:'latest-project',name:label,expectedRevision:0});assert.equal(project.status,200,project.text);
  const saved=await client.request('POST','/conversations/save',{access:'user',expectedRevision:0,currentId:'latest',conversations:[{id:'latest',title:label,projectId:'latest-project',createdAt:1,updatedAt:2,messages:[{id:'m',role:'user',content:label+' saved after enrollment',createdAt:1}]}]});assert.equal(saved.status,200,saved.text);
 }
 await f.identity.revokeRemoteCredential(f.admin,ordinary.auth.id,undefined,ordinary.principal);await f.identity.setRemoteBlocked(f.admin,true,undefined,ordinary.principal);assert.equal(f.identity.admitRemote(ordinary.token()),null);
 // Capture admission is real: a concurrent Identity mutation must be refused.
 const fence=await f.identity.beginBackupCapture(f.root);try{await assert.rejects(f.identity.prepareRemoteInvitation(f.admin,undefined,ordinary.principal),/capture/);}finally{fence.release();}
 await capture('latest');
 const state=f.identity.snapshot()!,account=state.accounts.find(a=>a.id===ordinary.principal)!;
 assert.equal(state.schemaVersion,5);assert.equal('remote' in account&&account.remote.blocked,true);
 await fs.writeFile(path.join(output!,'synthetic-sessions.json'),JSON.stringify({tokens:[owner.token(),ordinary.token()],browserKey:owner.browserKey}));
 f.admin.release();assert.equal(await f.identity.close({timeoutMs:1000}),'clean');await fs.cp(f.root,path.join(output!,'current-root'),{recursive:true});
 await fs.writeFile(path.join(output!,'timeline.json'),JSON.stringify({legacyVersion:3,currentVersion:5,ordinary:ordinary.principal,partition:'partitionId' in account?account.partitionId:null,ownerPartition:(f.identity.snapshot()!.accounts.find(a=>a.id===owner.principal) as {partitionId:string}).partitionId,storeId:state.storeId,blocked:true,revoked:true,writerFenceRefusal:true,authentication:'actual cryptographic verifier, synthetic authenticator/native confirmation; no native claim'},null,2));
});
