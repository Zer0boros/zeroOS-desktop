// FIX-B1 (d): restoreQualification.ts accepts the fresh layout-2 root that scripts/qualification.py creates for a schema-3
// production install. The root is made by the real owner (prepare -> dataRoot.create -> service folders -> Identity ->
// finish), then the product capture path: Identity fence -> captureDataRoot -> backup script -> verify -> temporary restore -> qualifier (Identity at
// restoreQualification.ts:161 needs the checkpoint store/epoch and the backup's operationId; layout 2 needs the inventory).
// Synthetic temp home only. Where this host has no rsync (CI boxes), a test-only copier with the same -a/--exclude subset is
// put first on PATH for the backup script; the Mac has /usr/bin/rsync and never sees it.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFile,spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import type {RestoreQualification} from './restoreQualification.js';

const execute=promisify(execFile);
const repoRoot=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const sha=(b:string)=>createHash('sha256').update(b).digest('hex');
const OWNER=`import json,os,sys
sys.path.insert(0,sys.argv[1]);import qualification as q
a={'uid':os.getuid(),'username':'synthetic','home':os.environ['HOME']};q.actual_account=lambda:a
from login_binding import create,expected_record
from native_installation import installation_lock
if sys.argv[-1]=='bind':
    with installation_lock(a['home'],a['uid']):
        create(expected_record(a,json.load(open(os.path.join(sys.argv[2],'identity-build.json')))['workspace']))
    print('null')
    sys.exit(0)
print(json.dumps(getattr(q,sys.argv[3])(sys.argv[2])))`;
const RSYNC=`#!/usr/bin/env python3
import fnmatch,os,shutil,sys
args=sys.argv[1:];ex=[a[len('--exclude='):] for a in args if a.startswith('--exclude=')];rest=[a for a in args if not a.startswith('-')]
assert '-a' in args and len(rest)==2,args
src,dst=rest[0].rstrip('/'),rest[1].rstrip('/')
def excluded(rel,isdir):
    for p in ex:
        anchored=p.startswith('/');q=p.lstrip('/');diro=q.endswith('/') or q.endswith('/***');q=q[:-4] if q.endswith('/***') else q.rstrip('/')
        if diro and not isdir:continue
        if fnmatch.fnmatchcase(rel if anchored else os.path.basename(rel),q):return True
    return False
os.makedirs(dst,exist_ok=True);shutil.copystat(src,dst)
for d,dirs,files in os.walk(src):
    r=os.path.relpath(d,src);r='' if r=='.' else r
    dirs[:]=[n for n in dirs if not excluded(os.path.join(r,n),True)]
    for n in dirs:
        s,t=os.path.join(d,n),os.path.join(dst,r,n)
        if os.path.islink(s):os.symlink(os.readlink(s),t)
        else:os.makedirs(t,exist_ok=True);shutil.copystat(s,t)
    for n in files:
        if excluded(os.path.join(r,n),False):continue
        s,t=os.path.join(d,n),os.path.join(dst,r,n)
        if os.path.islink(s):os.symlink(os.readlink(s),t)
        else:shutil.copy2(s,t)
`;

test('(d) fresh layout-2 root from qualification.py -> product capture -> backup script -> verify -> temporary restore -> qualifier PASS (Identity :161, inventory)',async t=>{
 const top=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'u28-fresh-restore-')));t.after(()=>fs.rm(top,{recursive:true,force:true}));
 const home=path.join(top,'home');await fs.mkdir(path.join(home,'Desktop'),{recursive:true,mode:0o700});const temporary=path.join(top,'tmp');await fs.mkdir(temporary);
 const ownerRelease=path.join(top,'owner-release');await fs.mkdir(ownerRelease);
 const raw=JSON.stringify({schema:2,mode:'production-required',scope:'production',binding:'login-record-v1',namespace:null,workspace:'zeroos-qualification'});
 await fs.writeFile(path.join(ownerRelease,'identity-build.json'),raw);await fs.writeFile(path.join(ownerRelease,'backend-release.json'),JSON.stringify({identityPolicySha256:sha(raw)}));
 const owner=(action:string)=>{const r=spawnSync('python3',['-B','-c',OWNER,path.join(repoRoot,'scripts'),ownerRelease,action],{encoding:'utf8',env:{...process.env,HOME:home}});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
 owner('bind');
 const root:string=owner('prepare');
 const {create}=await import('./dataRoot.js');assert.equal((await create(root)).ok,true);
 for(const name of ['coding','continuity','deployment','knowledge','permissions'])await fs.mkdir(path.join(root,name),{mode:0o700});
 const {createIdentityRuntime,initializeIdentityStore}=await import('./identity.js');const directory=path.join(root,'identity');await initializeIdentityStore(directory);
 assert.equal(owner('finish').layoutVersion,2);
 const {readContentLayout}=await import('./contentLayout.js');const layout=readContentLayout(root,2);
 // Backup of a layout-2 root needs the two required local stores (shared/contracts/contentLayout.json requiredLocalStores;
 // contentLayout.ts:82 refuses 'Required local store missing.' before them). They are not part of the create step (no invented
 // records); the product writes them on first use. Same shapes as restoreQualification.test.ts's fixture, plus its canonical stores.
 const writeJson=async(file:string,value:unknown)=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,`${JSON.stringify(value,null,2)}\n`);};
 await writeJson(path.join(root,'conversations/admin.json'),{schemaVersion:1,revision:0,access:'admin',currentId:'',conversations:[],savedAt:1});
 await writeJson(path.join(root,'memory/memories.json'),{schemaVersion:1,memories:[],savedAt:1});
 await writeJson(path.join(root,'permissions/store.json'),{schemaVersion:1,principal:'local-owner',grants:[],savedAt:1});
 await writeJson(path.join(root,'deployment/store.json'),{schemaVersion:1,artifacts:[],savedAt:1});
 await writeJson(path.join(root,'coding/store.json'),{schemaVersion:1,projects:[],tasks:[],savedAt:1});
 const bin=path.join(top,'bin');await fs.mkdir(bin);
 const hasRsync=spawnSync('sh',['-c','command -v rsync'],{encoding:'utf8'}).status===0;
 if(!hasRsync){await fs.writeFile(path.join(bin,'rsync'),RSYNC,{mode:0o755});}
 const lifetimes={admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}};
 const identity=createIdentityRuntime({directory,listenerAudience:'host-local',lifetimes});await identity.open();
 // The product's capture path (as backup.ts runs it, and as contentLayoutRoundTrip.test.ts drives it): Identity capture fence,
 // staged capture, the packaged backup script, inventory verify, restore into a temporary folder, then the qualifier.
 // (The HTTP route's restore step additionally needs native Owner approval, backup.ts:830, which a test cannot give.)
 const captureIdentity=async(work:()=>Promise<void>)=>{const gate=await identity.beginBackupCapture(root);try{await gate.wait(work());}finally{gate.release();}};
 const {captureDataRoot}=await import('./backupCapture.js');const staged=await captureDataRoot(root,{temporaryRoot:top,captureIdentity});
 const output=path.join(top,'backup'),restored=path.join(top,'restored');
 const env={PATH:bin+':'+process.env.PATH,HOME:home,TMPDIR:temporary,ZEROOS_DATA_ROOT:staged.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:root,ZEROOS_BACKUP_STAGING_ROOT:staged.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:staged.capturedAt};
 await execute('/bin/bash',['scripts/backup-zeroos-data.sh','--output',output],{cwd:repoRoot,env,timeout:30000});
 assert.match(await fs.readFile(path.join(output,'BACKUP-INFO.txt'),'utf8'),/backupSchemaVersion=3/);
 await execute('python3',['-B','scripts/backup_inventory.py','verify',output],{cwd:repoRoot,env,timeout:10000});
 await execute('python3',['-B','scripts/backup_inventory.py','restore',output,restored],{cwd:repoRoot,env,timeout:10000});
 const evidence=JSON.parse(await fs.readFile(path.join(restored,'ZeroOS/identity/restore-promotion.json'),'utf8'));
 assert.ok(evidence.operationId,'the backup carries the operationId restoreQualification.ts:161 requires');assert.equal(evidence.storeId,layout.storeId);
 const manifest=await fs.readFile(path.join(output,'MANIFEST.sha256'));
 const {qualifyRestoredRoot}=await import('./restoreQualification.js');
 const receipt:RestoreQualification=await qualifyRestoredRoot({root:path.join(restored,'ZeroOS'),temporaryPath:restored,backupName:'backup',manifestBytes:manifest.toString('utf8'),
  recoveryPoint:{backupSchemaVersion:'3',manifestSha256:createHash('sha256').update(manifest).digest('hex'),createdAt:staged.capturedAt,includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true}});
 const identityResult=receipt.services.find(s=>s.service==='Identity');assert.equal(identityResult?.status,'PASS',JSON.stringify(receipt.services));
 assert.equal(receipt.overall,'PASS',JSON.stringify(receipt.services));assert.equal(receipt.offlinePromotion?.contract,'zeroos-protected-checkpoint-v2');
 await staged.cleanup();
 const restoredLayout=readContentLayout(path.join(restored,'ZeroOS'),2);
 assert.deepEqual([restoredLayout.layoutVersion,restoredLayout.storeId,restoredLayout.epoch,restoredLayout.partitions],[2,layout.storeId,layout.epoch,[]]);
 assert.equal(JSON.parse(await fs.readFile(path.join(root,'.zeroos-root.json'),'utf8')).layoutVersion,2,'the live root is untouched by restore');
});
