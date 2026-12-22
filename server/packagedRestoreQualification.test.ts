// Explicit opt-in: real Backup/Restore scripts in an isolated required-Identity
// package fixture. No installed package, native session, model or personal data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fullFixture} from './contentLayout.fixture.js';
import {captureDataRoot} from './backupCapture.js';
const execute=promisify(execFile),repo=process.cwd();
test('required production-profile package uses the actual Restore CLI on staged roots without opening live authority',async t=>{
 const f=await fullFixture(t),release=path.join(f.top,'release');await fs.mkdir(release);
 for(const dir of ['server','shared','scripts'])await fs.cp(path.join(repo,dir),path.join(release,dir),{recursive:true});
 for(const file of ['package.json','package-lock.json','runtime-manifest.json','content-layout-capabilities.json'])await fs.copyFile(path.join(repo,file),path.join(release,file));
 await fs.symlink(await fs.realpath(path.join(repo,'node_modules')),path.join(release,'node_modules'));
 const python=path.join(release,'runtime/python/Python3.framework/Versions/3.9/bin/python3.9');
 await fs.mkdir(path.dirname(python),{recursive:true});
 await fs.writeFile(python,'#!/bin/sh\nexec /usr/bin/python3 "$@"\n',{mode:0o755});
 const node=path.join(release,'runtime/node/bin/node');await fs.mkdir(path.dirname(node),{recursive:true});await fs.copyFile(process.execPath,node);await fs.chmod(node,0o755);
 const home=path.join(f.top,'synthetic-live-home');await fs.mkdir(path.join(home,'.zeroos'),{recursive:true});const sentinel=path.join(home,'.zeroos/config.json');await fs.writeFile(sentinel,'unselected canonical sentinel');
 // A valid hash-bound production Identity policy, not just an arbitrary marker.
 // The offline reader must not attempt actual-account/live-workspace selection.
 const policy=JSON.stringify({schema:1,mode:'production-required',scope:'production',account:'synthetic',uid:os.userInfo().uid,home,namespace:null,workspace:'zeroos-qualification'});
 await fs.writeFile(path.join(release,'identity-build.json'),policy);await fs.writeFile(path.join(release,'backend-release.json'),JSON.stringify({identityPolicySha256:createHash('sha256').update(policy).digest('hex')}));
 await execute('/usr/bin/python3',['-B','-c',"import sys;sys.path.insert(0,sys.argv[1]);from identity_selection import policy;p=policy(sys.argv[2]);assert p['scope']=='production' and p['mode']=='production-required'",path.join(release,'scripts'),release],{env:process.env,timeout:10000});
 await execute(node,['--import',path.join(release,'node_modules/tsx/dist/loader.mjs'),'--input-type=module','-e',"await import('./server/permissions.ts');await import('./server/codingAgent.ts');"],{cwd:release,env:{...process.env,HOME:home,TMPDIR:f.top},timeout:15000,maxBuffer:1024*1024});
 await fs.unlink(path.join(f.root,'conversations/admin.json'));
 const sourceUser=await fs.readFile(path.join(f.root,'conversations/user.json'));
 const capture=await captureDataRoot(f.root,{captureIdentity:f.captureIdentity});t.after(capture.cleanup);
 const backup=path.join(f.top,'zeroOS-data-backup-20261102-000002');
 const env={...process.env,HOME:home,TMPDIR:f.top,PATH:path.dirname(process.execPath)+':'+process.env.PATH,ZEROOS_DATA_ROOT:capture.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:f.root,ZEROOS_BACKUP_STAGING_ROOT:capture.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:capture.capturedAt};
 await execute('/bin/bash',[path.join(release,'scripts/backup-zeroos-data.sh'),'--output',backup],{env,timeout:30000,maxBuffer:2*1024*1024});
 const result=await execute('/bin/bash',[path.join(release,'scripts/restore-zeroos-data.sh'),backup],{env,timeout:30000,maxBuffer:2*1024*1024});
 assert.match(result.stdout,/qualification_overall=PASS/);
 const restored=/^Temporary restore: (.+)$/m.exec(result.stdout)?.[1];assert.ok(restored);assert.ok(restored.startsWith(f.top+path.sep));
 const receipt=JSON.parse(await fs.readFile(path.join(restored,'RESTORE-QUALIFICATION.json'),'utf8'));
 for(const name of ['Permissions','Coding','Managed captures'])assert.equal(receipt.services.find((s:any)=>s.service===name)?.status,'PASS',name);
 await assert.rejects(fs.stat(path.join(restored,'ZeroOS/conversations/admin.json')),{code:'ENOENT'});
 await assert.rejects(fs.stat(path.join(home,'zeroos-qualification')),{code:'ENOENT'});
 assert.equal(await fs.readFile(sentinel,'utf8'),'unselected canonical sentinel');assert.deepEqual(await fs.readFile(path.join(f.root,'conversations/user.json')),sourceUser);
 const tempParent=path.dirname(restored);await assert.rejects(fs.stat(path.join(tempParent,'.zeroos')),{code:'ENOENT'});
 // Importing read-only owners is not selection. Their real IO/path entry points
 // must still refuse this unselected installed package, without a default path.
 await execute(node,['--import',path.join(release,'node_modules/tsx/dist/loader.mjs'),'--input-type=module','-e',`
 import assert from 'node:assert/strict';
 const integrity=await import('./server/stateIntegrity.ts');
 const audit=await import('./server/lifecycleAudit.ts');
 const logs=await import('./server/systemLogs.ts');
 const config=await import('./server/config.ts');
 const {createBackupService}=await import('./server/backup.ts');
 const {OrdinaryOperations}=await import('./server/ordinaryOperations.ts');
 const refused=/Installed Identity release is not selected/;
 assert.throws(()=>integrity.sessionMarkerPath(),refused);
 assert.throws(()=>integrity.recoveryLogPath(),refused);
 assert.throws(()=>audit.lifecycleAuditPath(),refused);
 await assert.rejects(integrity.inspectPreviousSession(),refused);
 await assert.rejects(integrity.markSessionRunning(),refused);
 await assert.rejects(integrity.appendRecoveryLog('synthetic refused write'),refused);
 await assert.rejects(audit.lifecycleAudit.path(),refused);
 await assert.rejects(logs.systemLogs.list(),refused);
 await assert.rejects(config.readConfig(),refused);
 const operations=new OrdinaryOperations();operations.open('running');
 const backup=createBackupService({operationCoordinator:operations});
 await assert.rejects(backup.status(),refused);
 `],{cwd:release,env,timeout:15000,maxBuffer:1024*1024});
 assert.deepEqual(await fs.readdir(path.join(home,'.zeroos')),['config.json']);assert.equal(await fs.readFile(sentinel,'utf8'),'unselected canonical sentinel');
 console.log('PACKAGED_REQUIRED_RESTORE: actual pinned-Node shell→production-policy CLI→owning parsers PASS; no live selection or fallback files');
});
