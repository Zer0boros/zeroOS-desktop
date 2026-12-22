/** Audit F7: two Backup status writes in the same millisecond must not share a temporary file. Routine-safe:
 *  disposable temp root and synthetic scripts; no backup, restore, network or live data. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createBackupService} from './backup.js';
import {ordinaryOperations} from './ordinaryOperations.js';

test('a same-millisecond temporary name held by another writer does not fail or latch Backup persistence',async t=>{
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'zeroos-backup-temp-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const scripts=['backup','verify','restore'].map(n=>path.join(root,`${n}.sh`));for(const s of scripts)await fs.writeFile(s,'#!/bin/bash\n');
  const stateFile=path.join(root,'state','backup-status.json');await fs.mkdir(path.dirname(stateFile));
  await fs.writeFile(stateFile,JSON.stringify({state:'running'}));
  ordinaryOperations.open('running');t.after(()=>{ordinaryOperations.close();ordinaryOperations.open('off');});
  t.mock.method(ordinaryOperations,'failFinalization',()=>undefined);
  const now=Date.now();t.mock.method(Date,'now',()=>now);
  await fs.mkdir(`${stateFile}.tmp-${process.pid}-${now}`); // the other writer's in-flight temporary
  const service=createBackupService({homeDir:root,repoRoot:root,stateFile,backupScript:scripts[0],verifyScript:scripts[1],restoreScript:scripts[2],
    flushPersistentWrites:async()=>undefined,resolveConfig:async()=>({dataRoot:path.join(root,'data'),layoutVersion:1}),runner:async()=>({exitCode:0,stdout:'',stderr:''})});
  const status=await service.status();
  assert.equal(status.state,'failed','interrupted run recorded');
  assert.equal(JSON.parse(await fs.readFile(stateFile,'utf8')).state,'failed');
  assert.equal((ordinaryOperations.failFinalization as unknown as {mock:{callCount():number}}).mock.callCount(),0,'no finalization latch');
});
