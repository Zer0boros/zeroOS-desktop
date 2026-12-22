import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { PathLike } from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createBioVaultService } from './biovault.js';
import { validateLifecycleIntegrity } from './lifecycleIntegrity.js';
import { inventory, validateDestination } from './relocationValidation.js';
import { qualifyRestoredRoot } from './restoreQualification.js';
import { captureDataRoot } from './backupCapture.js';
async function fixture(t: TestContext) {
  const temporaryPath = await fs.mkdtemp('/private/tmp/a05-validators-');
  t.after(() => fs.rm(temporaryPath, { recursive: true, force: true }));
  const root = path.join(temporaryPath, 'ZeroOS');
  for (const name of ['assets','biovault','coding','continuity','conversations','deployment','knowledge','library','memory','permissions','projects']) await fs.mkdir(path.join(root,name), {recursive:true});
  const json = (file: string, value: unknown) => fs.writeFile(path.join(root,file),JSON.stringify(value));
  await fs.writeFile(path.join(root,'.zeroos-root'),'');
  await json('.zeroos-root.json',{product:'zeroOS',layoutVersion:1,createdAt:'2026-09-23T00:00:00Z'});
  await json('conversations/admin.json',{schemaVersion:1,access:'admin',revision:0,currentId:'',savedAt:1,conversations:[]});
  await json('memory/memories.json',{schemaVersion:1,memories:[],savedAt:1});
  const service=createBioVaultService(async()=>root);
  const qualify = () => qualifyRestoredRoot({temporaryPath,root,backupName:'zeroOS-data-backup-20260923-000000',recoveryPoint:{backupSchemaVersion:'2',createdAt:'2026-09-23T00:00:00Z',includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true}});
  return {temporaryPath,root,service,qualify,json};
}
for (const boundary of ['lifecycle','relocation','restore'] as const) {
  test(`${boundary} refuses pending BioVault custody without modifying any bytes`,async(t)=>{
    const {root,service,qualify}=await fixture(t);
    const rename=fs.rename;
    const fault=t.mock.method(fs,'rename',async(from: PathLike,to: PathLike)=>{if(String(to)===path.join(root,'biovault','vault.json'))throw new Error('synthetic publication failure');return rename(from,to);});
    await assert.rejects(service.importDocument({title:'Synthetic',originalName:'fixture.txt',source:'Synthetic test',base64:Buffer.from('Synthetic non-health document').toString('base64')}));
    fault.mock.restore();
    const before=await inventory(root);
    if(boundary==='lifecycle')await assert.rejects(validateLifecycleIntegrity(root),/BioVault.*recovery|pending/i);
    if(boundary==='relocation')await assert.rejects(validateDestination(root,before),/BioVault.*recovery|pending/i);
    if(boundary==='restore') {
      const result=await qualify();const item=result.services.find(x=>x.service==='BioVault');
      assert.equal(item?.status,'FAIL');assert.match(item!.message,/recovery|pending/i);
    }
    assert.deepEqual(await inventory(root),before);
    await service.recoverImports();
    assert.equal((await validateLifecycleIntegrity(root)).ok,true);
    await validateDestination(root,await inventory(root));
    assert.equal((await qualify()).services.find(x=>x.service==='BioVault')?.status,'PASS');
  });
}
test('synthetic capture preserves exact pending intent and payload; no archive or Restore operation',async(t)=>{
  const {root,temporaryPath,service}=await fixture(t);
  const rename=fs.rename;
  const fault=t.mock.method(fs,'rename',async(from: PathLike,to: PathLike)=>{if(String(to)===path.join(root,'biovault','vault.json'))throw new Error('synthetic publication failure');return rename(from,to);});
  await assert.rejects(service.importDocument({title:'Synthetic',originalName:'fixture.txt',source:'Synthetic test',base64:Buffer.from('Synthetic bytes').toString('base64')}));fault.mock.restore();
  const before=await inventory(root);const capture=await captureDataRoot(root,{temporaryRoot:path.join(temporaryPath,'capture')});
  assert.deepEqual(await inventory(capture.dataRoot),before);
  assert.ok(Object.keys(before).some(p=>p.endsWith('/intent.json')));
  assert.ok(Object.keys(before).some(p=>p.endsWith('/payload')));
});
test('all read-only validators preserve schema-v1 and legacy extra files exactly',async(t)=>{
  const {root,json,qualify}=await fixture(t);
  await json('biovault/vault.json',{schemaVersion:1,body:{heightCm:null,weightKg:null},documents:[],updatedAt:null});
  await fs.writeFile(path.join(root,'biovault','vault.json.old.tmp'),'legacy synthetic');
  await fs.writeFile(path.join(root,'biovault','unlisted-legacy'),'preserve me');
  const before=await inventory(root);
  await validateLifecycleIntegrity(root);await validateDestination(root,before);
  assert.equal((await qualify()).services.find(x=>x.service==='BioVault')?.status,'PASS');
  assert.deepEqual(await inventory(root),before);
});
