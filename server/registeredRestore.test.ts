import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {admittedRegisteredFoundation,registeredFoundation} from './registeredPrincipals.fixture.js';
import {resolveContentPartition} from './contentPartition.js';
import {createConversationOwner} from './conversations.js';
import {captureDataRoot} from './backupCapture.js';
import {qualifyRestoredRoot} from './restoreQualification.js';
import {readContentLayout,validateContentInventory} from './contentLayout.js';
const execute=promisify(execFile);
const sha=(b:string|Buffer)=>createHash('sha256').update(b).digest('hex');

test('registered actual capture Python verify staged restore and fresh reader preserve all private stores',async t=>{
 const f=await admittedRegisteredFoundation(t);
 for(let n=0;n<f.tickets.length;n++){
  const owner=createConversationOwner(await resolveContentPartition(f.tickets[n],f.binding)),loaded=(await owner.loadWorkspace('user')).workspace;
  await owner.saveWorkspace('user',[{id:'same',title:'Partition '+n,createdAt:1,updatedAt:1,messages:[{id:'question',role:'user',content:'Private '+n,createdAt:1}]}],'same',loaded.revision);
  const reservation=await owner.reserveTextReply('same','question');await reservation.publish({id:'answer',role:'assistant',content:'Private reply '+n,createdAt:2,completionReason:'length'});reservation.release();
  let workspace=(await owner.loadWorkspace('user')).workspace;workspace=await owner.saveWorkspace('user',workspace.conversations.map(c=>({...c,pinned:true})),workspace.currentId,workspace.revision);
  if(n===1)await owner.transitionConversation('same','archived',workspace.revision);if(n===2)await owner.transitionConversation('same','deleted',workspace.revision);
 }
 const staged=await captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity});f.retire.push(()=>staged.cleanup());
 const output=path.join(f.top,'registered-backup'),restored=path.join(f.top,'registered-restore');
 const env={PATH:process.env.PATH,HOME:f.top,TMPDIR:f.top,ZEROOS_DATA_ROOT:staged.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:f.root,ZEROOS_BACKUP_STAGING_ROOT:staged.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:staged.capturedAt};
 await execute('/bin/bash',['scripts/backup-zeroos-data.sh','--output',output],{env,timeout:30000});
 await execute('python3',['-B','scripts/backup_inventory.py','verify',output],{env,timeout:15000});
 const predecessor=process.env.ZEROOS_USERS_PREDECESSOR_SOURCE;if(predecessor)await assert.rejects(execute('python3',['-B',path.join(predecessor,'scripts/backup_inventory.py'),'verify',output],{env,timeout:15000}),e=>String(e).includes('Invalid descriptor'));
 await execute('python3',['-B','scripts/backup_inventory.py','restore',output,restored],{env,timeout:15000});
 const root=path.join(restored,'ZeroOS'),layout=readContentLayout(root,2);assert.equal(layout.descriptorVersion,2);assert.equal(layout.partitions!.length,3);
 for(const part of layout.partitions!)for(const file of ['conversations/user.json','projects/index.json'])assert.deepEqual(await fs.readFile(path.join(root,part.relativePath,file)),await fs.readFile(path.join(f.root,part.relativePath,file)));
 const manifest=await fs.readFile(path.join(output,'MANIFEST.sha256'),'utf8'),recoveryPoint={backupSchemaVersion:'3',manifestSha256:sha(manifest),createdAt:staged.capturedAt,includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true};
 const result=await qualifyRestoredRoot({root,temporaryPath:restored,backupName:'registered-backup',manifestBytes:manifest,recoveryPoint});
 console.info('LIFECYCLE_READER_FINGERPRINT '+result.offlinePromotion?.content?.readerFingerprint);
 assert.equal(result.offlinePromotion?.identity,'protected-v5',JSON.stringify(result.services));
 for(const part of layout.partitions!)assert.equal(result.offlinePromotion!.storeVersions[part.relativePath+'/conversations/user.json'].schemaVersion,7);
 const receipt=path.join(restored,'RESTORE-QUALIFICATION.json');await fs.writeFile(receipt,JSON.stringify(result));
 const python="import sys,json;sys.path.insert(0,'scripts');import restore_promotion as p;from content_layout import reader_capability;v=json.load(open(sys.argv[2]));p.compatible_checkpoint(sys.argv[1],v,reader={'content':reader_capability(p.ROOT)},manifest_sha=sys.argv[3]);print('REGISTERED_COMPATIBLE')";
 assert.match((await execute('python3',['-B','-c',python,root,receipt,sha(manifest)],{env,timeout:10000})).stdout,/REGISTERED_COMPATIBLE/);
 const script="import('./server/contentLayout.ts').then(async m=>{const parts=await m.inspectPersonalStores(m.readContentLayout(process.argv[1],2));console.log(JSON.stringify(parts));})";
 const fresh=JSON.parse((await execute(process.execPath,['--import','tsx','--input-type=module','--eval',script,root],{env,timeout:15000})).stdout);assert.equal(fresh.length,3);assert.ok(fresh.every((p:{stores:Array<{schemaVersion:number}>})=>p.stores[0].schemaVersion===7));
 const lifecyclePredecessor=process.env.ZEROOS_PERSONAL_LIFECYCLE_PREDECESSOR_SOURCE;
 if(lifecyclePredecessor){
  const oldCode=`import fs from 'node:fs';const {validatePersonalWorkspace}=await import(${JSON.stringify(path.join(lifecyclePredecessor,'server/conversations.ts'))});validatePersonalWorkspace({schemaVersion:1,revision:0,access:'user',currentId:'',savedAt:1,conversations:[]});for(const part of ${JSON.stringify(layout.partitions)}){let refused=false;try{validatePersonalWorkspace(JSON.parse(fs.readFileSync(${JSON.stringify(root)}+'/'+part.relativePath+'/conversations/user.json','utf8')));}catch{refused=true;}if(!refused)throw Error('Old Personal reader accepted new lifecycle metadata');}console.log('OLD_READER_REFUSED_NEW_FIELDS');`;
  assert.match((await execute(process.execPath,['--import',path.join(lifecyclePredecessor,'node_modules/tsx/dist/loader.mjs'),'--input-type=module','--eval',oldCode],{cwd:lifecyclePredecessor,env,timeout:15000})).stdout,/OLD_READER_REFUSED_NEW_FIELDS/);
  const oldQualification=`const {qualifyRestoredRoot}=await import(${JSON.stringify(path.join(lifecyclePredecessor,'server/restoreQualification.ts'))});console.log(JSON.stringify(await qualifyRestoredRoot(${JSON.stringify({root,temporaryPath:restored,backupName:'registered-backup',manifestBytes:manifest,recoveryPoint})})));`;
  const old=JSON.parse((await execute(process.execPath,['--import',path.join(lifecyclePredecessor,'node_modules/tsx/dist/loader.mjs'),'--input-type=module','--eval',oldQualification],{cwd:lifecyclePredecessor,env,timeout:15000})).stdout);assert.equal(old.overall,'FAIL');assert.equal(old.offlinePromotion,undefined);assert.ok(old.services.some((s:{service:string;status:string})=>s.service==='Personal content'&&s.status==='FAIL'));
 }
 const inventoryFile=path.join(root,'CONTENT-INVENTORY.json'),inventory=JSON.parse(await fs.readFile(inventoryFile,'utf8'));inventory.partitions[1].stores[0].sha256='0'.repeat(64);await fs.writeFile(inventoryFile,JSON.stringify(inventory));
 await assert.rejects(validateContentInventory(readContentLayout(root,2)),/inventory differs/);
 await assert.rejects(execute('python3',['-B','-c',"import sys;sys.path.insert(0,'scripts');from content_layout import validate_inventory;validate_inventory(sys.argv[1])",root],{env,timeout:10000}),e=>String(e).includes('Personal inventory differs'));
 assert.equal((await qualifyRestoredRoot({root,temporaryPath:restored,backupName:'registered-backup',manifestBytes:manifest,recoveryPoint})).offlinePromotion,undefined);
});

test('actual reviewed 2b37d31 readers retain old-format copy and refuse registered forward bytes',async t=>{
 const predecessor=process.env.ZEROOS_USERS_PREDECESSOR_SOURCE;if(!predecessor){t.skip('Exact reviewed2b37d31 reader required');return;}
 assert.equal((await execute('git',['-C',predecessor,'rev-parse','HEAD'])).stdout.trim(),'2b37d317480b10f3cebef088f233d3f9f1f47ae7');
 const f=await registeredFoundation(t),legacy=path.join(f.top,'legacy-copy');await fs.cp(f.root,legacy,{recursive:true});
 await f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Synthetic forward',expectedRevision:(await f.store()).revision});
 const env={PATH:process.env.PATH,HOME:f.top,TMPDIR:f.top};
 const node="import fs from 'node:fs';const layout=await import('./server/contentLayout.ts'),identity=await import('./server/identity.ts');layout.readContentLayout(process.argv[1],2);identity.parseIdentityStore(fs.readFileSync(process.argv[1]+'/identity/store.json','utf8'));console.log('OLD_READ_ACCEPTED')";
 assert.match((await execute(process.execPath,['--import','tsx','--input-type=module','--eval',node,legacy],{cwd:predecessor,env,timeout:15000})).stdout,/OLD_READ_ACCEPTED/);
 await assert.rejects(execute(process.execPath,['--import','tsx','--input-type=module','--eval',node,f.root],{cwd:predecessor,env,timeout:15000}),e=>String(e).includes('Invalid content descriptor'));
 const identityOnly="import fs from 'node:fs';const m=await import('./server/identity.ts');m.parseIdentityStore(fs.readFileSync(process.argv[1]+'/identity/store.json','utf8'));";
 await assert.rejects(execute(process.execPath,['--import','tsx','--input-type=module','--eval',identityOnly,f.root],{cwd:predecessor,env,timeout:15000}),e=>String(e).includes('Error: store'));
 const py="import sys;sys.path.insert(0,'scripts');from content_layout import read_layout;read_layout(sys.argv[1],2);print('OLD_READ_ACCEPTED')";
 assert.match((await execute('python3',['-B','-c',py,legacy],{cwd:predecessor,env,timeout:10000})).stdout,/OLD_READ_ACCEPTED/);
 await assert.rejects(execute('python3',['-B','-c',py,f.root],{cwd:predecessor,env,timeout:10000}),e=>String(e).includes('Invalid descriptor'));
 assert.equal(readContentLayout(legacy,2).descriptorVersion,1);assert.equal(readContentLayout(f.root,2).descriptorVersion,2);
});
