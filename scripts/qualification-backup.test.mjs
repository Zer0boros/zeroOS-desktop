// Explicit opt-in: real backup scripts on a newly created disposable fixture.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {top,root} from './qualification-root.fixture.mjs';
test('fresh qualification root supports real coherent Backup and strict verification',async()=>{
 // Same owners used by startup/ordinary Chat; no model or API server.
 const conversations=await import('../server/conversations.ts');
 const memory=await import('../server/memory.ts');
 await memory.ensureMemoryService();
 await conversations.createConversation({version:1,operationId:'qualification-backup-fixture',access:'admin',expectedRevision:0,experience:'zeroos',projectId:null});
 const capture=await (await import('../server/backupCapture.ts')).captureDataRoot(root,{temporaryRoot:process.env.TMPDIR});
 const repo=fileURLToPath(new URL('..',import.meta.url)),output=path.join(top,'backup');
 const env={...process.env,ZEROOS_DATA_ROOT:capture.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:root,ZEROOS_BACKUP_STAGING_ROOT:capture.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:capture.capturedAt};
 const original=await fs.readFile(path.join(root,'identity/store.json'));
 const backup=spawnSync('/bin/bash',[path.join(repo,'scripts/backup-zeroos-data.sh'),'--output',output],{env,encoding:'utf8'});
 assert.equal(backup.status,0,backup.stdout+backup.stderr);
 const verify=spawnSync('/bin/bash',[path.join(repo,'scripts/verify-zeroos-data-backup.sh'),output],{env,encoding:'utf8'});
 assert.equal(verify.status,0,verify.stdout+verify.stderr);
 assert.deepEqual(await fs.readFile(path.join(root,'identity/store.json')),original);
 await assert.rejects(fs.stat(path.join(output,'ZeroOS/models')),{code:'ENOENT'});
 console.log('REAL_SETUP_BACKUP_VERIFIED '+output+'\n'+verify.stdout);
});
// Retain disposable fixtures and failed output for evidence; no Owner paths.
