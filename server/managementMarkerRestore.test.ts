import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {admittedRegisteredFoundation} from './registeredPrincipals.fixture.js';
import {MANAGEMENT_MARKER} from '../shared/contracts/personalManagement.js';
import {resolveContentPartition} from './contentPartition.js';
import {createConversationOwner} from './conversations.js';
import {captureDataRoot} from './backupCapture.js';
import {qualifyRestoredRoot} from './restoreQualification.js';
import {readContentLayout,validateContentInventory} from './contentLayout.js';
const execute=promisify(execFile);
const sha=(b:string|Buffer)=>createHash('sha256').update(b).digest('hex');

test('management policy actual capture staged restore and predecessor promotion refusal preserve canonical bytes',async t=>{
 const predecessor=process.env.ZEROOS_USERS03_PREDECESSOR_SOURCE;if(!predecessor){t.skip('Exact Users03 predecessor required');return;}
 const f=await admittedRegisteredFoundation(t,store=>{store.management={...MANAGEMENT_MARKER};const a=store.accounts[2] as import('./identity.js').RegisteredAccount;a.remote.version=2;a.remote.invitations=[{id:'c3ludGhldGlj',secretHash:'a'.repeat(64),codeHash:'b'.repeat(64),state:'spent',expiresAt:300001,claimedAt:299000,browserDigest:'c'.repeat(64),epoch:store.epoch,accountRevision:a.revision,generation:store.authRun.generation,policy:'candidate-v1'}];});
 for(let n=0;n<f.tickets.length;n++){
  const owner=createConversationOwner(await resolveContentPartition(f.tickets[n],f.binding)),loaded=(await owner.loadWorkspace('user')).workspace;
  await owner.saveWorkspace('user',[{id:'same',title:'Partition '+n,createdAt:1,updatedAt:1,messages:[{id:'question',role:'user',content:'Private '+n,createdAt:1}]}],'same',loaded.revision);
  const reservation=await owner.reserveTextReply('same','question');await reservation.publish({id:'answer',role:'assistant',content:'Private reply '+n,createdAt:2,completionReason:'length'});reservation.release();
 }
 const staged=await captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity});f.retire.push(()=>staged.cleanup());
 const output=path.join(f.top,'registered-backup'),restored=path.join(f.top,'registered-restore');
 const env={PATH:process.env.PATH,HOME:f.top,TMPDIR:f.top,ZEROOS_DATA_ROOT:staged.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:f.root,ZEROOS_BACKUP_STAGING_ROOT:staged.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:staged.capturedAt};
 await execute('/bin/bash',['scripts/backup-zeroos-data.sh','--output',output],{env,timeout:30000});
 await execute('python3',['-B','scripts/backup_inventory.py','verify',output],{env,timeout:15000});

 await execute('python3',['-B','scripts/backup_inventory.py','restore',output,restored],{env,timeout:15000});
 const root=path.join(restored,'ZeroOS'),layout=readContentLayout(root,2);assert.equal(layout.descriptorVersion,2);assert.equal(layout.partitions!.length,3);
 for(const part of layout.partitions!)for(const file of ['conversations/user.json','projects/index.json'])assert.deepEqual(await fs.readFile(path.join(root,part.relativePath,file)),await fs.readFile(path.join(f.root,part.relativePath,file)));
 const manifest=await fs.readFile(path.join(output,'MANIFEST.sha256'),'utf8'),recoveryPoint={backupSchemaVersion:'3',manifestSha256:sha(manifest),createdAt:staged.capturedAt,includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true};
 const result=await qualifyRestoredRoot({root,temporaryPath:restored,backupName:'registered-backup',manifestBytes:manifest,recoveryPoint});
 assert.equal(result.offlinePromotion?.identity,'protected-v5',JSON.stringify(result.services));
 for(const part of layout.partitions!)assert.equal(result.offlinePromotion!.storeVersions[part.relativePath+'/conversations/user.json'].schemaVersion,7);
 const receipt=path.join(restored,'RESTORE-QUALIFICATION.json');await fs.writeFile(receipt,JSON.stringify(result));
 const python="import sys,json;sys.path.insert(0,'scripts');import restore_promotion as p;from content_layout import reader_capability;v=json.load(open(sys.argv[2]));p.compatible_checkpoint(sys.argv[1],v,reader={'content':reader_capability(p.ROOT)},manifest_sha=sys.argv[3]);print('REGISTERED_COMPATIBLE')";
 assert.match((await execute('python3',['-B','-c',python,root,receipt,sha(manifest)],{env,timeout:10000})).stdout,/REGISTERED_COMPATIBLE/);
 assert.equal((await execute('git',['-C',predecessor,'rev-parse','HEAD'])).stdout.trim(),'b2207d74cf2a1223d18024e0dcc7428786d32419');
 const readIdentity="import fs from 'node:fs';const m=await import('./server/identity.ts');m.parseIdentityStore(fs.readFileSync(process.argv[1]+'/identity/store.json','utf8'));";
 await assert.rejects(execute(process.execPath,['--import','tsx','--input-type=module','--eval',readIdentity,root],{cwd:predecessor,env,timeout:15000}),e=>String(e).includes('management'));
 const readRemote="import fs from 'node:fs';const m=await import('./server/identityRemoteStore.ts');m.parseRemoteIdentity(JSON.parse(fs.readFileSync(process.argv[1]+'/identity/store.json','utf8')).accounts[2].remote);";await assert.rejects(execute(process.execPath,['--import','tsx','--input-type=module','--eval',readRemote,root],{cwd:predecessor,env,timeout:15000}),e=>String(e).includes('remote-store'));
 await assert.rejects(execute('python3',['-B','-c',python,root,receipt,sha(manifest)],{cwd:predecessor,env,timeout:10000}));
 const restoredIdentity=JSON.parse(await fs.readFile(path.join(root,'identity/store.json'),'utf8')),sourceIdentity=JSON.parse(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8'));assert.deepEqual(restoredIdentity.management,sourceIdentity.management);assert.deepEqual(restoredIdentity.accounts[2].remote,sourceIdentity.accounts[2].remote);

 const script="import('./server/contentLayout.ts').then(async m=>{const parts=await m.inspectPersonalStores(m.readContentLayout(process.argv[1],2));console.log(JSON.stringify(parts));})";
 const fresh=JSON.parse((await execute(process.execPath,['--import','tsx','--input-type=module','--eval',script,root],{env,timeout:15000})).stdout);assert.equal(fresh.length,3);assert.ok(fresh.every((p:{stores:Array<{schemaVersion:number}>})=>p.stores[0].schemaVersion===7));
 const inventoryFile=path.join(root,'CONTENT-INVENTORY.json'),inventory=JSON.parse(await fs.readFile(inventoryFile,'utf8'));inventory.partitions[1].stores[0].sha256='0'.repeat(64);await fs.writeFile(inventoryFile,JSON.stringify(inventory));
 await assert.rejects(validateContentInventory(readContentLayout(root,2)),/inventory differs/);
 await assert.rejects(execute('python3',['-B','-c',"import sys;sys.path.insert(0,'scripts');from content_layout import validate_inventory;validate_inventory(sys.argv[1])",root],{env,timeout:10000}),e=>String(e).includes('Personal inventory differs'));
 assert.equal((await qualifyRestoredRoot({root,temporaryPath:restored,backupName:'registered-backup',manifestBytes:manifest,recoveryPoint})).offlinePromotion,undefined);
});

