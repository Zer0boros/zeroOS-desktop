import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fullFixture} from './contentLayout.fixture.js';
import {captureDataRoot} from './backupCapture.js';
import {qualifyRestoredRoot} from './restoreQualification.js';
const execute=promisify(execFile);
test('actual schema3 package verification and temporary restore preserve both partitions',async t=>{
 const f=await fullFixture(t);
 const {resolveContentPartition}=await import('./contentPartition.js'),{createConversationOwner}=await import('./conversations.js'),{runPersonalChatRequest}=await import('./chatRequests.js');
 const scope=await resolveContentPartition(f.ticket,f.binding),owner=createConversationOwner(scope),initial=(await owner.loadWorkspace('user')).workspace;
 initial.conversations[0].messages=[{id:'backup_question',role:'user',content:'Synthetic Personal question',createdAt:1}];
 await owner.saveWorkspace('user',initial.conversations,'same',initial.revision);
 const generated=await runPersonalChatRequest(scope,{id:'backup_reply',conversationId:'same',userMessageId:'backup_question',access:'user',capability:'chat',mode:'chat'},()=>true,async()=>({ok:true,text:'Synthetic generated reply preserved by strict reader'}));
 assert.equal(generated.status,'completed');
 const staged=await captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity});
 const output=path.join(f.top,'backup'),restored=path.join(f.top,'restored');
 const env={PATH:process.env.PATH,HOME:f.top,TMPDIR:f.top,ZEROOS_DATA_ROOT:staged.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:f.root,ZEROOS_BACKUP_STAGING_ROOT:staged.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:staged.capturedAt};
 await execute('/bin/bash',['scripts/backup-zeroos-data.sh','--output',output],{cwd:process.cwd(),env,timeout:30000});
 assert.match(await fs.readFile(path.join(output,'BACKUP-INFO.txt'),'utf8'),/backupSchemaVersion=3/);
 await execute('python3',['-B','scripts/backup_inventory.py','verify',output],{env,timeout:10000});
 await execute('python3',['-B','scripts/backup_inventory.py','restore',output,restored],{env,timeout:10000});
 const own=path.relative(f.root,f.personal); // ruling 21: the registered person's partition, no foundation slot
 for(const name of ['conversations/user.json',own+'/conversations/user.json',own+'/projects/index.json'])assert.deepEqual(await fs.readFile(path.join(restored,'ZeroOS',name)),await fs.readFile(path.join(f.root,name)));
 const result=await qualifyRestoredRoot({root:path.join(restored,'ZeroOS'),temporaryPath:restored,backupName:'backup',manifestBytes:await fs.readFile(path.join(output,'MANIFEST.sha256'),'utf8'),recoveryPoint:{backupSchemaVersion:'3',manifestSha256:(await import('node:crypto')).createHash('sha256').update(await fs.readFile(path.join(output,'MANIFEST.sha256'))).digest('hex'),createdAt:staged.capturedAt,includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true}});
 assert.equal(result.offlinePromotion?.contract,'zeroos-protected-checkpoint-v2',JSON.stringify(result.services));
 const receipt=path.join(restored,'RESTORE-QUALIFICATION.json');
 await execute(process.execPath,['--import','tsx','scripts/qualify-zeroos-restore.ts','--temporary-path',restored,'--root',path.join(restored,'ZeroOS'),'--backup-name','backup','--backup-info',path.join(output,'BACKUP-INFO.txt'),'--receipt',receipt],{env,timeout:20000});
 const cli=JSON.parse(await fs.readFile(receipt,'utf8'));assert.equal(cli.offlinePromotion.contract,'zeroos-protected-checkpoint-v2');assert.equal(cli.offlinePromotion.content.manifestSha256,result.recoveryPoint.manifestSha256);
 const promoter="import sys,json;sys.path.insert(0,'scripts');import restore_promotion as p;from content_layout import reader_capability;root,receipt,manifest=sys.argv[1:];v=json.load(open(receipt));reader={'content':reader_capability(p.ROOT)};p.compatible_checkpoint(root,v,reader=reader,manifest_sha=manifest);v['offlinePromotion']['content']['readerFingerprint']='0'*64;\ntry:p.compatible_checkpoint(root,v,reader=reader,manifest_sha=manifest)\nexcept p.PromotionError:print('FORGED_READER_REFUSED')\nelse:raise AssertionError('forged reader accepted')";
 const accepted=await execute('python3',['-B','-c',promoter,path.join(restored,'ZeroOS'),receipt,result.recoveryPoint.manifestSha256!],{env,timeout:10000});assert.match(accepted.stdout,/FORGED_READER_REFUSED/);
 const manifest=await fs.readFile(path.join(output,'MANIFEST.sha256'),'utf8');
 const check=()=>qualifyRestoredRoot({root:path.join(restored,'ZeroOS'),temporaryPath:restored,backupName:'backup',manifestBytes:manifest,recoveryPoint:result.recoveryPoint});
 const unknown=path.join(restored,'unlisted.txt');await fs.writeFile(unknown,'not part of the checkpoint');assert.equal((await check()).overall,'FAIL');await fs.unlink(unknown);
 const unknownDirectory=path.join(restored,'unlisted-directory');await fs.mkdir(unknownDirectory);assert.equal((await check()).overall,'FAIL');await fs.rmdir(unknownDirectory);
 const info=path.join(restored,'RESTORE-INFO.txt');await fs.symlink(path.join(f.root,'conversations/user.json'),info);assert.equal((await check()).overall,'FAIL');await fs.unlink(info);
 const promotionHome=path.join(f.top,'promotion-home');await fs.mkdir(promotionHome);
 const promoted=await execute('python3',['-B','scripts/content-promotion-probe.py',output,promotionHome],{env,timeout:60000});const promotion=JSON.parse(promoted.stdout);assert.equal(promotion.upgrade,'PASS');assert.equal(promotion.downgrade,'PASS');assert.equal(promotion.sameLayoutConfigInert,'PASS');
 const inv=path.join(restored,'ZeroOS/CONTENT-INVENTORY.json'),v=JSON.parse(await fs.readFile(inv,'utf8'));v.epoch++;await fs.writeFile(inv,JSON.stringify(v));
 await assert.rejects((await import('./contentLayout.js')).validateContentInventory((await import('./contentLayout.js')).readContentLayout(path.join(restored,'ZeroOS'),2)),/inventory differs/,'Inventory binding required');
 const bad=await qualifyRestoredRoot({root:path.join(restored,'ZeroOS'),temporaryPath:restored,backupName:'backup',manifestBytes:await fs.readFile(path.join(output,'MANIFEST.sha256'),'utf8'),recoveryPoint:result.recoveryPoint});assert.equal(bad.overall,'FAIL');assert.equal(bad.offlinePromotion,undefined);
 await staged.cleanup();
});

test('actual predecessor rejects schema3 and verifies a compatible schema2 checkpoint',async t=>{
 const predecessor=process.env.ZEROOS_PREDECESSOR_SOURCE;if(!predecessor){t.skip('Explicit retained source reader required; not installed69117.');return;}
 const f=await fullFixture(t),staged=await captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity}),output=path.join(f.top,'forward');
 const env={PATH:process.env.PATH,HOME:f.top,TMPDIR:f.top,ZEROOS_DATA_ROOT:staged.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:f.root,ZEROOS_BACKUP_STAGING_ROOT:staged.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:staged.capturedAt};
 await execute('/bin/bash',['scripts/backup-zeroos-data.sh','--output',output],{env,timeout:30000});
 await assert.rejects(execute('python3',['-B',path.join(predecessor,'scripts/backup_inventory.py'),'verify',output],{env,timeout:10000}),e=>String(e).includes('unsupported backup schema version: 3'));
 const compatible=path.join(f.top,'compatible');await fs.cp(output,compatible,{recursive:true});
 for(const name of ['personal','content-layout.json','CONTENT-INVENTORY.json'])await fs.rm(path.join(compatible,'ZeroOS',name),{recursive:true});
 const meta=path.join(compatible,'ZeroOS/.zeroos-root.json'),v=JSON.parse(await fs.readFile(meta,'utf8'));v.layoutVersion=1;await fs.writeFile(meta,JSON.stringify(v));
 const info=path.join(compatible,'BACKUP-INFO.txt');await fs.writeFile(info,(await fs.readFile(info,'utf8')).replace('backupSchemaVersion=3','backupSchemaVersion=2'));await fs.unlink(path.join(compatible,'MANIFEST.sha256'));
 await execute('python3',['-B','scripts/backup_inventory.py','create',compatible],{env,timeout:10000});
 const old=await execute('python3',['-B',path.join(predecessor,'scripts/backup_inventory.py'),'verify',compatible],{env,timeout:10000});assert.match(old.stdout,/validated_json=/);
 await fs.mkdir(path.join(f.top,'.zeroos'));await fs.writeFile(path.join(f.top,'.zeroos/config.json'),JSON.stringify({dataRoot:f.root,layoutVersion:2}));
 const code="import('./server/config.ts').then(async m=>{try{await m.readConfig();throw Error('FORWARD_ACCEPTED');}catch(e){if(!String(e).includes('Only layoutVersion 1'))throw e;console.log('FORWARD_REFUSED');}})";
 const config=await execute(process.execPath,['--import','tsx','--input-type=module','--eval',code],{cwd:predecessor,env,timeout:10000});assert.match(config.stdout,/FORWARD_REFUSED/);
 await fs.writeFile(path.join(f.top,'.zeroos/config.json'),JSON.stringify({dataRoot:path.join(compatible,'ZeroOS'),layoutVersion:1}));
 const accepted=await execute(process.execPath,['--import','tsx','--input-type=module','--eval',"import('./server/config.ts').then(async m=>console.log((await m.readConfig()).layoutVersion))"],{cwd:predecessor,env,timeout:10000});assert.equal(accepted.stdout.trim(),'1');
 await staged.cleanup();
});

test('Model Library files in runtime archives never select the live configuration', async t => {
  const {createHash} = await import('node:crypto');
  const {createModelLibrary} = await import('./modelLibrary.js');
  const f = await fullFixture(t);
  const local = path.join(f.top, 'selected-config');
  const foreign = path.join(f.top, 'archived-config');
  const store = 'model-library.json';
  const point = {createdAt: '2026-09-13T00:00:00Z', runtimeExcludedByDefault: true,
    modelsExcluded: true, lifecycleMarkerExcluded: true};
  const v1 = {version: 1, approvals: [], folders: [], assignments: {chat: null, coding: null, research: null},
    overrides: [], autoPick: false};
  await fs.mkdir(local, {mode: 0o700});
  await fs.mkdir(foreign, {mode: 0o700});
  await fs.mkdir(path.join(f.root, 'runtime'), {recursive: true});
  await fs.writeFile(path.join(local, store), JSON.stringify(v1), {mode: 0o600});
  const original = await fs.stat(path.join(local, store));
  const live = createModelLibrary({configurationDirectory: () => local});
  const nested = path.join('library', 'models', store);
  await fs.mkdir(path.dirname(path.join(f.root, nested)), {recursive: true});
  await fs.writeFile(path.join(f.root, nested), '{"document":"ordinary"}');
  const staged = await captureDataRoot(f.root, {temporaryRoot: f.top, includeRuntime: true,
    captureIdentity: f.captureIdentity});
  const content = await captureDataRoot(f.root, {temporaryRoot: f.top, captureIdentity: f.captureIdentity});
  const frozen = path.join(content.stagingRoot, '.zeroos');
  await fs.mkdir(frozen, {mode: 0o700});
  await fs.writeFile(path.join(frozen, 'config.json'), JSON.stringify({dataRoot: f.root, layoutVersion: 2}), {mode: 0o600});
  const env = {PATH: process.env.PATH, HOME: f.top, TMPDIR: f.top,
    ZEROOS_DATA_ROOT: staged.dataRoot, ZEROOS_BACKUP_ORIGINAL_ROOT: f.root,
    ZEROOS_BACKUP_STAGING_ROOT: staged.stagingRoot, ZEROOS_BACKUP_CAPTURED_AT: staged.capturedAt,
    ZEROOS_BACKUP_CONFIG_DIR: foreign};
  for (const version of [1, 2, 9]) {
    const assignments = version === 1 ? v1.assignments : {...v1.assignments, vision: null, image: null};
    const bytes = JSON.stringify({...v1, version, assignments, autoPick: true});
    const tempName = store+'.tmp-kept';
    const tempBytes = JSON.stringify({...v1, autoPick: true});
    await fs.writeFile(path.join(foreign, store), bytes);
    await fs.writeFile(path.join(foreign, tempName), tempBytes);
    await fs.writeFile(path.join(foreign, 'config.json'), JSON.stringify({dataRoot: f.root, layoutVersion: 2}));
    const capturedEnv = {...env, ZEROOS_DATA_ROOT: content.dataRoot, ZEROOS_BACKUP_STAGING_ROOT: content.stagingRoot,
      ZEROOS_BACKUP_CAPTURED_AT: content.capturedAt, ZEROOS_BACKUP_CONFIG_SNAPSHOT: path.join(frozen, 'config.json')};
    const configOutput = path.join(f.top, 'config-only-'+version);
    await execute('/bin/bash', ['scripts/backup-zeroos-data.sh', '--include-configuration', '--output', configOutput],
      {env: capturedEnv});
    assert.deepEqual(await fs.readdir(path.join(configOutput, '.zeroos')), ['config.json']);
    if (version === 1) {
      const contentOutput = path.join(f.top, 'content-only');
      await execute('/bin/bash', ['scripts/backup-zeroos-data.sh', '--output', contentOutput], {env: capturedEnv});
      await assert.rejects(fs.stat(path.join(contentOutput, '.zeroos')), {code: 'ENOENT'});
      assert.equal(await fs.readFile(path.join(contentOutput, 'ZeroOS', nested), 'utf8'), '{"document":"ordinary"}');
    }
    const output = path.join(f.top, 'backup-'+version);
    const restored = path.join(f.top, 'restore-'+version);
    await execute('/bin/bash', ['scripts/backup-zeroos-data.sh', '--include-runtime', '--output', output], {env});
    await execute('/usr/bin/python3', ['-B', 'scripts/backup_inventory.py', 'restore', output, restored], {env});
    const manifestBytes = await fs.readFile(path.join(output, 'MANIFEST.sha256'), 'utf8');
    const manifestSha256 = createHash('sha256').update(manifestBytes).digest('hex');
    const args = {root: path.join(restored, 'ZeroOS'), temporaryPath: restored, backupName: 'fixture', manifestBytes};
    const recoveryPoint = {...point, backupSchemaVersion: '3', includedRuntime: true, manifestSha256};
    const result = await qualifyRestoredRoot({...args, recoveryPoint});
    assert.notEqual(result.overall, 'FAIL', JSON.stringify(result.services.filter(x => x.status === 'FAIL')));
    assert.equal(result.services.find(s => s.service === 'Package content binding')?.status, 'PASS');
    assert.match(result.services.find(s => s.service === 'Machine-local state')!.message, /inert/);
    const configOnly = await qualifyRestoredRoot({...args, recoveryPoint: {...recoveryPoint, backupSchemaVersion: '4',
      contentLayoutVersion: 2, includedConfiguration: true, includedRuntime: false}});
    assert.equal(configOnly.services.find(s => s.service === 'Machine-local state')?.status, 'FAIL');
    const corrupt = await qualifyRestoredRoot({...args, recoveryPoint: {...recoveryPoint, manifestSha256: '0'.repeat(64)}});
    assert.equal(corrupt.services.find(s => s.service === 'Package content binding')?.status, 'FAIL');
    assert.deepEqual(live.getModelAssignments(), v1.assignments);
    assert.equal(await fs.readFile(path.join(local, store), 'utf8'), JSON.stringify(v1));
    assert.equal((await fs.stat(path.join(local, store))).ino, original.ino);
    assert.deepEqual(await fs.readdir(local), [store]);
    assert.equal(await fs.readFile(path.join(restored, '.zeroos', store), 'utf8'), bytes);
    assert.equal(await fs.readFile(path.join(restored, '.zeroos', tempName), 'utf8'), tempBytes);
    assert.equal(await fs.readFile(path.join(restored, 'ZeroOS', nested), 'utf8'), '{"document":"ordinary"}');
  }
  await content.cleanup();
  await staged.cleanup();
});
