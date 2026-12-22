import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {INSTALLATION_DIAGNOSTICS_PATH} from '../shared/contracts/installationDiagnostics.js';
import {collectInstallationDiagnostics,pairedStudioDiagnosticsSession,readInstallationHistory,readRecoveryLogSummary} from './installationDiagnostics.js';
import {createInstallationDiagnosticsHandler} from './routes/installationDiagnostics.js';
import {CONTENT_UI_ORIGIN,TRUSTED_UI_ORIGIN} from './requestGuard.js';
import type {RouteContext} from './routes/types.js';

const name='63c17dbe-557e-46d4-8f45-1b7e01333333.json';
const canRead=()=>{};
const applyReceipt={
  version:2,binding:'a'.repeat(64),
  steps:['retain-controller','retain-viewer','publish-inventory','publish-runtime','publish-viewer','publish-controller'],
  state:'rolled-back',intent:6,undone:6,failure:'startup-unhealthy',identities:[[1,2],[2,3],[2,4],[2,5],[2,6],[2,7]],
};
const observe=()=>({lifecycle:'ready' as const, startupErrors:0, models:{chat:true,codingService:'ready' as const,vision:null,image:false}});

async function fixture(t: import('node:test').TestContext) {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'installer-diagnostics-')));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const history=path.join(home,'Library','Application Support','zeroOS','installer-history');
  await fs.mkdir(history,{recursive:true,mode:0o700});
  const config=path.join(home,'config');
  await fs.mkdir(config);
  return {home,history,config,receipt:path.join(history,name)};
}

test('diagnostics projects a stopped update receipt and bounded log counts without exposing raw data', async t=>{
  const {home,config,receipt}=await fixture(t);
  await fs.writeFile(receipt,JSON.stringify(applyReceipt),{mode:0o600});
  await fs.writeFile(path.join(config,'recovery.log'),'warning: private text\nfailed: /private/secret\nready\n',{mode:0o600});
  let rootRead:string|undefined;
  const snapshot=await collectInstallationDiagnostics({home,configuration:config,root:'/fixture-root',check:canRead},observe,async root=>{
    rootRead=root;return {failed:4095,saveFailed:1,interrupted:0};
  });
  assert.equal(rootRead,'/fixture-root');
  assert.equal(snapshot.history,'available');
  assert.deepEqual(snapshot.events,[{state:'rolled-back',step:'startup-check',failure:'startup-unhealthy',reversed:6}]);
  assert.deepEqual(snapshot.recoveryLog,{warnings:1,errors:1});
  assert.equal(snapshot.replies.failed,4095);
  assert.doesNotMatch(JSON.stringify(snapshot),/private|secret|fixture-root|63c17dbe|aaaaaa/);
});

test('untrusted files, text, overlarge receipts and redirected logs cannot supply diagnostics', async t=>{
  const {home,history,config,receipt}=await fixture(t);
  await fs.writeFile(receipt,'{"message":"run this now"}',{mode:0o600});
  assert.deepEqual(await readInstallationHistory(home,canRead),{history:'unavailable',events:[]});
  await fs.writeFile(receipt,'x'.repeat(9000));
  assert.equal((await readInstallationHistory(home,canRead)).history,'unavailable');
  await fs.unlink(receipt);
  const outside=path.join(home,'elsewhere');
  await fs.writeFile(outside,JSON.stringify(applyReceipt),{mode:0o600});
  await fs.symlink(outside,receipt);
  await fs.symlink(outside,path.join(config,'recovery.log'));
  assert.equal((await readInstallationHistory(home,canRead)).history,'unavailable');
  assert.equal(await readRecoveryLogSummary(config,canRead),null);
  await fs.rename(history,history+'.old');
  await fs.symlink(history+'.old',history);
  assert.equal((await readInstallationHistory(home,canRead)).history,'unavailable');
});

test('ended sessions cannot receive data after an async observation', async t=>{
  const {home,config}=await fixture(t);
  let live=true;
  await assert.rejects(collectInstallationDiagnostics({
    home,configuration:config,root:'/fixture',check:()=>{if(!live)throw Error('ended');},
  },observe,async()=>{
    live=false;
    return {failed:0,saveFailed:0,interrupted:0};
  }),/ended/);
});

test('installation diagnostics requires its exact local read capability before inspecting anything', async()=>{
  let reads=0;
  const handler=createInstallationDiagnosticsHandler(async()=>{reads++;throw Error('fixture observation');});
  for (const [method,pathname,origin,allowed,status] of [
    ['GET',INSTALLATION_DIAGNOSTICS_PATH,CONTENT_UI_ORIGIN,false,403],
    ['GET',INSTALLATION_DIAGNOSTICS_PATH,TRUSTED_UI_ORIGIN,true,403],
    ['GET',INSTALLATION_DIAGNOSTICS_PATH+'?root=/secret',CONTENT_UI_ORIGIN,true,403],
    ['POST',INSTALLATION_DIAGNOSTICS_PATH,CONTENT_UI_ORIGIN,true,405],
    ['GET',INSTALLATION_DIAGNOSTICS_PATH,CONTENT_UI_ORIGIN,true,409],
  ] as const) {
    let code:number|undefined; const headers:Record<string,string>={};
    const context = {
      req:{method,headers:{origin}},
      res:{setHeader:(key:string,value:string)=>{headers[key]=value;}},
      url:new URL('http://127.0.0.1:8787'+pathname),
      installationDiagnosticsAdmission:allowed?{home:'/fixture',configuration:'/fixture/config',root:'/fixture',check:canRead}:undefined,
      sendJson:(_res:unknown,actual:number)=>{code=actual;},
      readJson:()=>{throw Error('must not read body');},
    } as unknown as RouteContext;
    assert.equal(await handler(context),true);
    assert.equal(code,status);
    if (status===405) assert.equal(headers.Allow,'GET');
  }
  assert.equal(reads,1);
});

test('unproven committed frontiers and malformed app identities are unavailable', async t=>{
  const {home,receipt}=await fixture(t);
  for (const bad of [
    {...applyReceipt,state:'committed',failure:null,intent:3,undone:0},
    {...applyReceipt,steps:[...applyReceipt.steps].reverse()},
    {...applyReceipt,binding:'untrusted'},
    {...applyReceipt,identities:[[1,2],[1,2],[2,4],[2,5],[2,6],[2,7]]},
  ]) {
    await fs.writeFile(receipt,JSON.stringify(bad),{mode:0o600});
    assert.deepEqual(await readInstallationHistory(home,canRead),{history:'unavailable',events:[]});
  }
});

test('only the host-local Studio content session can receive a diagnostic capability', ()=>{
  const session={audience:'host-local',hostCeiling:'content',context:'personal',principal:'studio'};
  assert.equal(pairedStudioDiagnosticsSession(session),true);
  for (const denied of [undefined,{...session,audience:'private-device'},
    {...session,hostCeiling:'admin'},{...session,context:'admin'},{...session,principal:'remote'}]) {
    assert.equal(pairedStudioDiagnosticsSession(denied),false);
  }
});
