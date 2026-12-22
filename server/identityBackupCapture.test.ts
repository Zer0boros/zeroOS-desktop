// Disposable capture only; no scripts, real roots, models or installed readers.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';
import { captureDataRoot } from './backupCapture.js';
import { createIdentityRuntime, initializeIdentityStore, durableIdentityIO, protectIdentityBackupCapture } from './identity.js';
import { syntheticHostEntryAuthority, syntheticNativeConfirmation } from './identity.fixture.js';
const lifetimes={admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}};
async function fixture(){const root=await fs.mkdtemp(path.join(os.tmpdir(),'identity-backup-'));const source=path.join(root,'live');await fs.mkdir(source);await initializeIdentityStore(path.join(source,'identity'));return {root,source};}
async function observe(root:string){const runtime=createIdentityRuntime({directory:path.join(root,'identity'),listenerAudience:'host-local',lifetimes,hostEntryAuthority:syntheticHostEntryAuthority});await runtime.open();const result={state:runtime.state,held:runtime.snapshot()?.accounts.every(a=>!!a.hold)};await runtime.close({timeoutMs:100});return result;}
test('M3 protected capture copied outside the promoter holds content without changing live canonical bytes',async()=>{
 const {root,source}=await fixture();const store=await fs.readFile(path.join(source,'identity/store.json'),'utf8');const evidence=await fs.readFile(path.join(source,'identity/restore-promotion.json'),'utf8');
 const capture=await captureDataRoot(source,{temporaryRoot:root});const copied=path.join(root,'copied-checkpoint');await fs.cp(capture.dataRoot,copied,{recursive:true});
 const actual=await observe(copied);assert.ok(actual.state!=='ready'||actual.held,`copied checkpoint admitted unheld: ${JSON.stringify(actual)}`);
 assert.equal(await fs.readFile(path.join(source,'identity/store.json'),'utf8'),store);assert.equal(await fs.readFile(path.join(source,'identity/restore-promotion.json'),'utf8'),evidence);
 assert.equal(await fs.readFile(path.join(capture.dataRoot,'identity/store.json'),'utf8'),store);
});
test('M3 characterization: arbitrary live-root copy is indistinguishable from normal clean restart',async()=>{
 const {root,source}=await fixture();const copied=path.join(root,'raw-copy');await fs.cp(source,copied,{recursive:true});assert.deepEqual(await observe(copied),{state:'ready',held:false});assert.deepEqual(await observe(source),{state:'ready',held:false});
});

test('M3 missing or mismatched Identity evidence refuses a generated checkpoint',async()=>{
 for(const value of [null,'{}',JSON.stringify({schemaVersion:1,kind:'zeroos-identity-restore',storeId:'different',epoch:0,operationId:null})]){
  const {root,source}=await fixture();const file=path.join(source,'identity/restore-promotion.json');if(value===null)await fs.unlink(file);else await fs.writeFile(file,value);
  await assert.rejects(captureDataRoot(source,{temporaryRoot:root}),/Identity capture metadata|Restore evidence/);
 }
});

test('M3 repeated restore from the same archived copy holds again after release; clean restart stays usable',async()=>{
 const {root,source}=await fixture();const capture=await captureDataRoot(source,{temporaryRoot:root});
 const archive=await fs.readFile(path.join(capture.dataRoot,'identity/restore-promotion.json'),'utf8');
 for(let i=0;i<2;i++){
  const restored=path.join(root,'restore-'+i);await fs.cp(capture.dataRoot,restored,{recursive:true});const directory=path.join(restored,'identity');
  const options={directory,reviewTtlMs:60000,listenerAudience:'host-local' as const,lifetimes,hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:syntheticNativeConfirmation};
  const runtime=createIdentityRuntime(options);await runtime.open();assert.ok(runtime.snapshot()?.accounts.every(a=>a.hold?.kind==='restore'));
  const host=await runtime.issueHostSession({description:'synthetic'});assert.equal(runtime.admit(host.token,'personal'),null);
  const ticket=runtime.admit(host.token,'admin')!;assert.ok(ticket);const op={kind:'review-hold' as const,targetId:'studio',expectedRevision:runtime.snapshot()!.accounts[0].revision};
  const review=runtime.review(ticket,op);assert.equal(review.status,'ready');if(review.status!=='ready')throw Error('review');assert.equal((await runtime.commit(ticket,op,review.effect.operationId)).status,'confirmed');ticket.release();
  await runtime.close({timeoutMs:100});const clean=createIdentityRuntime(options);await clean.open();assert.equal(clean.snapshot()?.accounts[0].hold,null);
  const fresh=await clean.issueHostSession({description:'synthetic fresh'});const content=clean.admit(fresh.token,'personal');assert.ok(content);content.release();await clean.close({timeoutMs:100});
  const next=await captureDataRoot(restored,{temporaryRoot:root});assert.ok((await observe(next.dataRoot)).held,'new backup of consumed/released state must be protected');
  assert.equal(await fs.readFile(path.join(capture.dataRoot,'identity/restore-promotion.json'),'utf8'),archive,'archived protection is never consumed');
 }
});
for(const point of ['before-replace','after-replace','directory-sync'])test(`M3 ${point} capture evidence failure publishes no usable stage and leaves live bytes`,async()=>{
 const {root,source}=await fixture();const before=await fs.readFile(path.join(source,'identity/restore-promotion.json'),'utf8');const originalRename=fs.rename.bind(fs),originalOpen=fs.open.bind(fs);let hit=false;
 const rename=mock.method(fs,'rename',async(a:Parameters<typeof fs.rename>[0],b:Parameters<typeof fs.rename>[1])=>{if(String(b).includes('zeroos-backup-capture-')&&String(b).endsWith('restore-promotion.json')&&point!=='directory-sync'){hit=true;if(point==='after-replace')await originalRename(a,b);throw Error('injected '+point);}return originalRename(a,b);});
 const open=mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{const handle=await originalOpen(...args);if(point==='directory-sync'&&String(args[0]).includes('zeroos-backup-capture-')&&String(args[0]).endsWith('/identity')){mock.method(handle,'sync',async()=>{hit=true;throw Error('injected directory-sync');});}return handle;});
 try{await assert.rejects(captureDataRoot(source,{temporaryRoot:root}),/injected/);assert.equal(hit,true);assert.equal(await fs.readFile(path.join(source,'identity/restore-promotion.json'),'utf8'),before);assert.equal((await fs.readdir(root)).filter(n=>n.startsWith('zeroos-backup-capture-')).length,0);}finally{rename.mock.restore();open.mock.restore();}
});
test('M3 capture detects Identity source drift at its evidence publication boundary',async()=>{
 const {root,source}=await fixture();const original=fs.rename.bind(fs);let hit=false;
 const hook=mock.method(fs,'rename',async(a:Parameters<typeof fs.rename>[0],b:Parameters<typeof fs.rename>[1])=>{await original(a,b);if(String(b).includes('zeroos-backup-capture-')&&String(b).endsWith('restore-promotion.json')){hit=true;await fs.appendFile(path.join(source,'identity/store.json'),' ');}});
 try{await assert.rejects(captureDataRoot(source,{temporaryRoot:root}),/Identity capture changed/);assert.equal(hit,true);}finally{hook.mock.restore();}
});
test('M3 legacy absence is unchanged; partial Identity or overlapping directories refuse',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'identity-legacy-capture-'));const source=path.join(root,'live');await fs.mkdir(source);
 const capture=await captureDataRoot(source,{temporaryRoot:root});await assert.rejects(fs.stat(path.join(capture.dataRoot,'identity')), {code:'ENOENT'});
 await fs.mkdir(path.join(source,'identity'));await assert.rejects(captureDataRoot(source,{temporaryRoot:root}),/metadata is incomplete/);
 await initializeIdentityStore(path.join(source,'identity'));await assert.rejects(protectIdentityBackupCapture(source,source),/separate real directories/);
});
for(const after of [false,true])test(`M3 protected copy hold write failure ${after?'after':'before'} replacement survives restart`,async()=>{
 const {root,source}=await fixture();const capture=await captureDataRoot(source,{temporaryRoot:root});const directory=path.join(capture.dataRoot,'identity');
 const runtime=createIdentityRuntime({directory,listenerAudience:'host-local',lifetimes,io:{read:durableIdentityIO.read,write:async(dir,bytes)=>{if(after)await durableIdentityIO.write(dir,bytes);throw Error('injected hold failure');}}});
 assert.equal(await runtime.open(),'unreadable');const restarted=await observe(capture.dataRoot);assert.ok(restarted.state!=='ready'||restarted.held);
});
test('M3 evidence-aware reader refuses missing, future, mismatched and malformed checkpoint evidence',async()=>{
 for(const mutation of ['missing','future','mismatch','extra','schema']){
  const {root,source}=await fixture();const capture=await captureDataRoot(source,{temporaryRoot:root});const f=path.join(capture.dataRoot,'identity/restore-promotion.json');const e=JSON.parse(await fs.readFile(f,'utf8'));
  if(mutation==='missing')await fs.unlink(f);else {if(mutation==='future')e.epoch++;if(mutation==='mismatch')e.storeId='mismatch';if(mutation==='extra')e.extra=true;if(mutation==='schema')e.schemaVersion=2;await fs.writeFile(f,JSON.stringify(e));}
  assert.equal((await observe(capture.dataRoot)).state,'unreadable',mutation);
 }
});
