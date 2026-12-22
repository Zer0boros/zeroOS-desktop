import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {productFixture} from './codingProductFixture.js';
import {validateCallerFoundation} from './codingCallerFoundation.js';
import {openProductSource} from './codingProductSource.js';

test('PE4 variant3 preserves existing caller-history readers without activating another pair',async t=>{
 const f=await productFixture(true);
 const baseline=await validateCallerFoundation(f.root);assert.equal(baseline.foundationCompatible,true);
 await openProductSource(f.root);
 const file=path.join(f.root,'permissions/store.json');
 const pe=JSON.parse(await fs.readFile(file,'utf8'));
 await fs.writeFile(file,JSON.stringify({...pe,schemaVersion:4,variant:3,revision:pe.revision+1,managedAreas:[]}));
 const outcomes=await Promise.allSettled([validateCallerFoundation(f.root),openProductSource(f.root)]);
 t.diagnostic(JSON.stringify({root:f.root,baseline,outcomes:outcomes.map(r=>r.status==='rejected'?String(r.reason):'fulfilled')}));
 assert.deepEqual(outcomes.map(r=>r.status),['fulfilled','fulfilled']);
});

 test('PE4 retains populated legacy variants and refuses unknown envelopes without history rewrite',async()=>{
 const {parsePermissionStore,permissionVariant}=await import('./permissions.js');const {callerActivationPair}=await import('./codingCallerFoundation.js');
 const f=await productFixture(true),workspaceGrant={id:f.ids.ws,workspaceId:f.ids.ws,root:f.grant.root,scopes:[{kind:'subtree',path:'src'}],operations:['read'],revision:1,grantedAt:1,revokedAt:null};
 for(const variant of [1,2,3] as const){
  const legacy={schemaVersion:variant,principal:'local-owner',savedAt:1,grants:[{projectId:'p',path:f.root+'/app',allowedRoots:['app'],grantedAt:1}],...(variant>=2?{revision:1,workspaceGrants:[workspaceGrant]}:{}),...(variant===3?{callerGrants:f.pe.callerGrants,callerDecisions:[]}: {})};
  const old=parsePermissionStore(legacy),forward=parsePermissionStore({...legacy,schemaVersion:4,variant,revision:2,managedAreas:[]});
  assert.deepEqual(forward.grants,old.grants);assert.deepEqual(forward.workspaceGrants,old.workspaceGrants);assert.deepEqual(forward.callerGrants,old.callerGrants);assert.equal(permissionVariant(forward),variant);assert.deepEqual(callerActivationPair(5,permissionVariant(forward)),callerActivationPair(5,variant));
  assert.throws(()=>parsePermissionStore({...legacy,schemaVersion:5}));assert.throws(()=>parsePermissionStore({...legacy,schemaVersion:4,variant:99,revision:2,managedAreas:[]}));
 }
 });


test('PE4 variants2/3 keep populated workspace history eligible through the existing expiry owner',async t=>{
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');
 for(const variant of [2,3]){const result=await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--import','tsx',path.join(import.meta.dirname,'codingWorkspaceExpiry.worker.ts'),'ordinary'],{cwd:process.cwd(),env:{...process.env,ZEROOS_EXPIRY_PE4_VARIANT:String(variant)},maxBuffer:1024*1024});t.diagnostic('PE4 variant '+variant+' populated expiry: '+result.stdout.trim());}
});
