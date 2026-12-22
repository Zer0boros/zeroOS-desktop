// OPT-IN: actual Backup owner, packager and source readers on disposable roots.
// No product server, native confirmation, installed reader or live selection.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
if(process.env.ZEROOS_CONFIG_BACKUP_QUALIFICATION!=='1')throw Error('Explicit synthetic qualification opt-in required');
const repo=fileURLToPath(new URL('..',import.meta.url));
const baseline=process.env.ZEROOS_PREDECESSOR_SOURCE;
if(!baseline?.startsWith('/private/tmp/'))throw Error('Exact predecessor source checkout required');
const execute=promisify(execFile);
const {fullFixture}=await import('../server/contentLayout.fixture.ts');
const {createBackupService}=await import('../server/backup.ts');
const {OrdinaryOperations}=await import('../server/ordinaryOperations.ts');
for(const layoutVersion of [1,2])test(`schema4 layout${layoutVersion}: real owner→packager→old refusal→matched staged readers`,async t=>{
 const f=await fullFixture(t);
 if(layoutVersion===1){await fs.rm(path.join(f.root,'personal'),{recursive:true});await fs.unlink(path.join(f.root,'content-layout.json'));const marker=path.join(f.root,'.zeroos-root.json'),v=JSON.parse(await fs.readFile(marker,'utf8'));v.layoutVersion=1;await fs.writeFile(marker,JSON.stringify(v));}
 await fs.mkdir(path.join(f.top,'.zeroos'),{mode:0o700});await fs.mkdir(path.join(f.top,'Desktop'));
 const config=path.join(f.top,'.zeroos/config.json'),bytes=JSON.stringify({dataRoot:f.root,layoutVersion})+'\n';await fs.writeFile(config,bytes,{mode:0o600});
 await fs.mkdir(path.join(f.root,'runtime/mlx/bin'),{recursive:true});await fs.symlink('/usr/bin/false',path.join(f.root,'runtime/mlx/bin/python'));
 const env={...process.env,HOME:f.top,TMPDIR:f.top};
 const operations=new OrdinaryOperations();operations.open('running');
 const service=createBackupService({homeDir:f.top,repoRoot:repo,stateFile:path.join(f.top,'status.json'),identity:f.runtime,audit:{append:async()=>{}},operationCoordinator:operations,resolveConfig:async()=>({dataRoot:f.root,layoutVersion}),flushPersistentWrites:async()=>{},runner:async(command,args,options)=>{
  try{const r=await execute(command,args,{cwd:options.cwd,env:{...options.env,...env},maxBuffer:2*1024*1024});return {exitCode:0,...r};}catch(e){return {exitCode:Number(e.code)||1,stdout:e.stdout??'',stderr:e.stderr??String(e)};}
 }});
 assert.equal((await service.start({includeConfiguration:true})).accepted,true);await service.waitForCurrentRun();const status=service.peek();assert.equal(status.state,'succeeded',status.error);assert.equal(status.verification,'passed');
 const backup=path.join(f.top,'Desktop',status.backupName);
 assert.equal(await fs.readFile(path.join(backup,'.zeroos/config.json'),'utf8'),bytes);
 assert.deepEqual(await fs.readdir(path.join(backup,'.zeroos')),['config.json']);await assert.rejects(fs.stat(path.join(backup,'ZeroOS/runtime')),{code:'ENOENT'});
 const info=await fs.readFile(path.join(backup,'BACKUP-INFO.txt'),'utf8');assert.match(info,/backupSchemaVersion=4\n/);assert.match(info,/includedRuntime=0\n/);
 await assert.rejects(execute('/bin/bash',[path.join(baseline,'scripts/verify-zeroos-data-backup.sh'),backup],{env}),e=>{assert.match(e.stderr,/unsupported backup schema version: 4/);return true;});
 const oldDestination=path.join(f.top,'old-refused');
 await assert.rejects(execute('/usr/bin/python3',['-B',path.join(baseline,'scripts/backup_inventory.py'),'restore',backup,oldDestination],{env}),e=>{assert.match(e.stderr,/unsupported backup schema version: 4/);return true;});
 await assert.rejects(fs.stat(oldDestination),{code:'ENOENT'});
 const staged=path.join(f.top,'matched-restore');await execute('/usr/bin/python3',['-B',path.join(repo,'scripts/backup_inventory.py'),'restore',backup,staged],{env});
 const result=await execute(process.execPath,['--import',path.join(repo,'node_modules/tsx/dist/loader.mjs'),path.join(repo,'scripts/qualify-zeroos-restore.ts'),'--temporary-path',staged,'--root',path.join(staged,'ZeroOS'),'--backup-name',status.backupName,'--backup-info',path.join(backup,'BACKUP-INFO.txt'),'--receipt',path.join(staged,'RESTORE-QUALIFICATION.json')],{env,cwd:repo,maxBuffer:2*1024*1024});
 assert.match(result.stdout,/qualification_overall=(PASS|DEGRADED)/);const receipt=JSON.parse(await fs.readFile(path.join(staged,'RESTORE-QUALIFICATION.json'),'utf8'));assert.ok(receipt.offlinePromotion);assert.equal(receipt.recoveryPoint.includedConfiguration,true);assert.equal(receipt.recoveryPoint.contentLayoutVersion,layoutVersion);
 assert.equal(await fs.readFile(path.join(staged,'.zeroos/config.json'),'utf8'),bytes);
 // The TypeScript qualification entry must refuse the same closed schema4 bytes as Python,
 // before writing any receipt or making an offline-promotion claim.
 for(const [name,bad] of [
  ['unknown-field',info+'unknownForwardField=1\n'],
  ['duplicate-field',info+'includedConfiguration=1\n'],
  ['bad-header',info.replace('zeroOS data backup','different header')],
  ['malformed-line',info+'not-a-key-value\n'],
  ['source-exclusion-disabled',info.replace('sourceCheckoutExcluded=1','sourceCheckoutExcluded=0')],
  ['bare-CR-malformed',info.replace('excludedPaths=','excludedPaths=fragment\rnot-a-key-value\r')],
  ['invalid-UTF8',Buffer.concat([Buffer.from(info.slice(0,info.indexOf('excludedPaths=')+14)),Buffer.from([255]),Buffer.from(info.slice(info.indexOf('excludedPaths=')+14))])],
 ])await t.test(`closed metadata parity: ${name}`,async()=>{
  const metadata=path.join(backup,'BACKUP-INFO.txt'),rejectedReceipt=path.join(staged,'RESTORE-QUALIFICATION.json'),previousReceipt=await fs.readFile(rejectedReceipt);
  await fs.unlink(rejectedReceipt);await fs.writeFile(metadata,bad);
  try{
   await assert.rejects(execute('/usr/bin/python3',['-B',path.join(repo,'scripts/backup_inventory.py'),'verify',backup],{env}));
   await assert.rejects(execute(process.execPath,['--import',path.join(repo,'node_modules/tsx/dist/loader.mjs'),path.join(repo,'scripts/qualify-zeroos-restore.ts'),'--temporary-path',staged,'--root',path.join(staged,'ZeroOS'),'--backup-name',status.backupName,'--backup-info',metadata,'--receipt',rejectedReceipt],{env,cwd:repo,maxBuffer:2*1024*1024}),error=>{assert.match(error.stderr,/configuration-only recovery point/);return true;});
   await assert.rejects(fs.stat(rejectedReceipt),{code:'ENOENT'});
  }finally{await fs.writeFile(metadata,info);await fs.writeFile(rejectedReceipt,previousReceipt);}
 });
 const compatibility=await execute('/usr/bin/python3',['-B','-c',"import json,sys;from pathlib import Path;sys.path.insert(0,sys.argv[1]);import restore_promotion as r,content_layout as c;p=Path(sys.argv[2]);v=json.loads((p/'RESTORE-QUALIFICATION.json').read_text());print(r.compatible_checkpoint(p/'ZeroOS',v,reader={'content':c.reader_capability(Path(sys.argv[1]).parent)},manifest_sha=v['recoveryPoint']['manifestSha256'])['contract'])",path.join(repo,'scripts'),staged],{env,cwd:repo});
 assert.match(compatibility.stdout,/zeroos-protected-checkpoint-v[12]/);
 f.ticket.release();assert.equal(await f.runtime.close({timeoutMs:2000}),'clean');
 const comparison=await execute('/usr/bin/python3',['-B','-c',"import json,sys;sys.path.insert(0,sys.argv[1]);from checkpoint_binding import payload;a=payload(sys.argv[2],omit_runtime=True);b=payload(sys.argv[3],omit_runtime=True);print(json.dumps({'sourceOnly':[x for x in a if x not in b],'archiveOnly':[x for x in b if x not in a]}))",path.join(repo,'scripts'),f.root,path.join(backup,'ZeroOS')],{env});
 console.log('SETUP_DISPOSABLE_COMPARISON '+comparison.stdout.trim());
 const setup=await execute('/usr/bin/python3',['-B','-c',"import json,sys;sys.path.insert(0,sys.argv[1]);from identity_setup import checkpoint_selection;s={'scope':'preview','workspaceParent':sys.argv[4],'configurationDirectory':sys.argv[5],'root':sys.argv[2]};p,c=checkpoint_selection(s,sys.argv[3],'source-frontier-only',False);print(json.dumps(c))",path.join(repo,'scripts'),f.root,backup,f.top,path.dirname(config)],{env});
 assert.match(setup.stdout,/protected-capture/);assert.match(setup.stdout,/configurationOnlyRuntimeExcluded/);
 const frontier=()=>execute('/usr/bin/python3',['-B','-c',"import sys;sys.path.insert(0,sys.argv[1]);from identity_setup import checkpoint_selection;checkpoint_selection({'scope':'preview','workspaceParent':sys.argv[4],'configurationDirectory':sys.argv[5],'root':sys.argv[2]},sys.argv[3],'source-frontier-only',False)",path.join(repo,'scripts'),f.root,backup,f.top,path.dirname(config)],{env});
 const canonical=path.join(f.root,'conversations/admin.json'),original=await fs.readFile(canonical);await fs.appendFile(canonical,' ');
 await assert.rejects(frontier(),e=>{assert.match(e.stderr,/payload differs/);return true;});await fs.writeFile(canonical,original);
 await fs.appendFile(config,' ');await assert.rejects(frontier(),e=>{assert.match(e.stderr,/exact selected config/);return true;});await fs.writeFile(config,bytes);
 if(layoutVersion===2){const generated=path.join(backup,'ZeroOS/CONTENT-INVENTORY.json'),originalInventory=await fs.readFile(generated);await fs.appendFile(generated,' ');await assert.rejects(frontier(),e=>{assert.match(e.stderr,/payload digest mismatch/);return true;});await fs.writeFile(generated,originalInventory);}
 const verify=()=>execute('/usr/bin/python3',['-B',path.join(repo,'scripts/backup_inventory.py'),'verify',backup],{env});
 const metadata=path.join(backup,'BACKUP-INFO.txt');
 for(const bad of [info.replace('includedConfiguration=1','includedConfiguration=0'),info.replace('includedRuntime=0','includedRuntime=1'),info.replace(`contentLayoutVersion=${layoutVersion}`,`contentLayoutVersion=${layoutVersion===1?2:1}`)]){await fs.writeFile(metadata,bad);await assert.rejects(verify());}
 await fs.writeFile(metadata,info);
 const extra=path.join(backup,'.zeroos/credentials.json');await fs.writeFile(extra,'{"synthetic":"never allowed"}');await assert.rejects(verify());await fs.unlink(extra);
 await verify();

 console.log(JSON.stringify({layoutVersion,realBackupOwner:'PASS',exactConfig:'PASS',runtimeExcluded:'PASS',predecessor:'eb8b78a refuses schema4',matchedPythonRestore:'PASS',matchedTSParsers:receipt.overall,promotionCompatibility:compatibility.stdout.trim(),native:'NOT RUN'}));
});
