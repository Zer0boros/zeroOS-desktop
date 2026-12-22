/** Disposable local custody only. No provider calls, listeners, SDK or native command execution. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {custodyFixture} from './p3Custody.fixture.js';
import {createHash} from 'node:crypto';
import {creationFacts,objectID,PortableCreation} from './portableCreation.js';
import type {MobileInvitationRecord} from './identityMobileInvitations.js';
import {loadP3Artifacts} from './p3Artifacts.js';
import {readP3Custody} from './p3Custody.js';
import {RequiredRootBinding} from './identitySelection.js';
import {readP3InvitationCustody,planP3InvitationCustody,p3InvitationCustodyPaths,preparePortableProvider,PORTABLE_PROVIDER_CORRESPONDENCE} from './p3InvitationCustody.js';
const credentials={clientId:'synthetic-client',clientSecret:'tskey-client-SYNTHETIC_ONLY_NOT_A_CREDENTIAL',networkRequirementsConfirmed:true};
async function fixture(t:test.TestContext){const f=await custodyFixture(t,'configured'),artifacts=(await loadP3Artifacts(f.binding,f.release))!,persisted=readP3Custody(f.binding,f.storeId,artifacts)!;return {...f,artifacts,persisted};}
async function reopen(f:Awaited<ReturnType<typeof fixture>>){const binding=new RequiredRootBinding(f.binding.selection),artifacts=(await loadP3Artifacts(binding,f.release))!,persisted=readP3Custody(binding,f.storeId,artifacts)!;return {...f,binding,artifacts,persisted};}
const read=(f:Awaited<ReturnType<typeof fixture>>)=>readP3InvitationCustody(f.binding,f.storeId,f.persisted,f.artifacts);
const hex=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');

test('portable rebind preserves exact historical keys and permits only settled provider replacement',async t=>{
 const f=await fixture(t);
 planP3InvitationCustody(f.binding,f.storeId,f.persisted,f.artifacts,credentials,null).publish(()=>{});
 const local=await reopen(f),selected=read(local);
 assert(selected.provider&&selected.view.state==='configured');
 const paths=p3InvitationCustodyPaths(local.binding,f.storeId);
 const operation='ab824919-8aa9-40c5-87bb-e78bd11990f3';
 const config=path.join(local.binding.selection.configurationDirectory,'config.json');
 const original=fs.readFileSync(config),changed=Buffer.concat([original,Buffer.from(' ')]);
 const receipt={operationId:operation,keyId:'synthetic-key',binding:selected.provider.binding,cleanup:'none'} as MobileInvitationRecord;
 const stage=path.join(local.binding.selection.configurationDirectory,'.portable-custody-'+operation);
 const slot=path.join(stage,'.zeroos-p3-provider',hex(f.storeId));
 fs.mkdirSync(slot,{recursive:true,mode:0o700});
 const file=path.join(slot,'credentials.json');
 const before=fs.readFileSync(paths.file);
 const copied=fs.openSync(file,'wx',0o600);
 const prior=(()=>{try{
  fs.writeFileSync(copied,before);fs.fsyncSync(copied);
  return creationFacts(fs.fstatSync(copied,{bigint:true}));
 }finally{fs.closeSync(copied);}})();
 const creation=new PortableCreation(stage,objectID(fs.lstatSync(stage,{bigint:true})));
 const creator={creation,credentials:prior,historical:null,slot:creationFacts(fs.lstatSync(slot,{bigint:true}))};
 const context={binding:local.binding,persisted:local.persisted,artifacts:local.artifacts,receipts:[receipt]};
 assert.throws(()=>preparePortableProvider(stage,local.persisted,hex(original),hex(changed),operation,[],context));
 assert.deepEqual(fs.readFileSync(paths.file),before);
 assert.equal(preparePortableProvider(stage,local.persisted,hex(original),hex(changed),operation,[receipt],context,creator),true);
 assert.deepEqual(fs.readFileSync(paths.file),before);
 const handoff=path.join(slot,PORTABLE_PROVIDER_CORRESPONDENCE);
 assert(fs.existsSync(handoff));
 assert.equal(creation.require(file)?.kind,'file');
 assert.notEqual(creation.require(file)?.id,prior.id);
 assert.equal(creation.require(handoff)?.kind,'file');
 fs.renameSync(paths.slot,paths.slot+'-retained');
 fs.renameSync(slot,paths.slot);
 fs.writeFileSync(config,changed);
 const restored=await reopen({...local,binding:new RequiredRootBinding({...local.binding.selection,configSha256:hex(changed)})});
 const active=read(restored);
 assert(active.provider&&active.view.state==='configured');
 assert.equal(active.provider.binding.configurationSha256,hex(changed));
 const historical={operationId:operation,keyId:receipt.keyId!,binding:receipt.binding};
 assert.equal(active.provider.revocationAuthorized?.(historical),true);
 assert.equal(active.provider.revocationAuthorized?.({...historical,keyId:'another'}),false);
 assert.equal(active.provider.revocationAuthorized?.({...historical,binding:active.provider.binding}),false);
 const rotated={...credentials,clientSecret:credentials.clientSecret+'-new'};
 const plan=planP3InvitationCustody(restored.binding,f.storeId,restored.persisted,restored.artifacts,rotated,active.view.fingerprint,true,()=>[receipt]);
 assert.throws(()=>plan.check());
 const settled={...receipt,cleanup:'revoked' as const};
 const approved=planP3InvitationCustody(restored.binding,f.storeId,restored.persisted,restored.artifacts,rotated,active.view.fingerprint,true,()=>[settled]);
 approved.publish(()=>{});approved.published();
 const restarted=read(await reopen(restored));
 assert(restarted.provider);
 assert.equal(restarted.provider.revocationAuthorized,undefined);
 assert.deepEqual(fs.readFileSync(path.join(paths.slot+'-retained','credentials.json')),before);
});
test('provider setup is local, private, secret-free in views and requires a fresh selection after publication',async t=>{
 const f=await fixture(t),before=fs.readFileSync(path.join(f.paths.slot,'bundle.json')),config=fs.readFileSync(path.join(f.binding.selection.configurationDirectory,'config.json'));
 assert.equal(read(f).view.state,'absent');const p=planP3InvitationCustody(f.binding,f.storeId,f.persisted,f.artifacts,credentials,null);let frontier=0;
 assert(!JSON.stringify(p.proposal).includes(credentials.clientSecret));const view=p.publish(()=>frontier++);assert.equal(view.state,'configured');assert.equal(frontier,2);p.published();assert.throws(()=>read(f),/unavailable|restart/i);
 const reopened=await reopen(f),selected=read(reopened);assert.equal(selected.view.state,'configured');assert(selected.provider);selected.provider.check();
 assert(!JSON.stringify(selected.view).includes(credentials.clientId));const paths=p3InvitationCustodyPaths(reopened.binding,f.storeId);assert.equal(fs.statSync(paths.slot).mode&0o777,0o700);assert.equal(fs.statSync(paths.file).mode&0o777,0o600);
 assert.deepEqual(fs.readFileSync(path.join(f.paths.slot,'bundle.json')),before);assert.deepEqual(fs.readFileSync(path.join(f.binding.selection.configurationDirectory,'config.json')),config);
 assert.throws(()=>p.publish(()=>{}));
});
test('missing, partial, linked, public-mode, unknown and mismatched records never become ready or repair themselves',async t=>{
 for(const mode of ['partial','duplicate','mode','link','store','extra','configuration','replacement']){
  const f=await fixture(t),p=planP3InvitationCustody(f.binding,f.storeId,f.persisted,f.artifacts,credentials,null);p.publish(()=>{});const reopened=await reopen(f),paths=p3InvitationCustodyPaths(reopened.binding,f.storeId),active=read(reopened),raw=fs.readFileSync(paths.file,'utf8');
  if(mode==='partial')fs.unlinkSync(paths.file);
  if(mode==='duplicate')fs.writeFileSync(paths.file,raw.replace('{','{"version":1,'));
  if(mode==='mode')fs.chmodSync(paths.file,0o644);
  if(mode==='link')fs.linkSync(paths.file,path.join(f.base,'hardlink'));
  if(mode==='store')fs.writeFileSync(paths.file,raw.replace(f.storeId,'other-store'));
  if(mode==='extra')fs.writeFileSync(path.join(paths.slot,'unknown'),'preserve');
  if(mode==='configuration')fs.appendFileSync(path.join(f.binding.selection.configurationDirectory,'config.json'),' ');
  if(mode==='replacement'){fs.renameSync(paths.file,path.join(f.base,'retained'));fs.writeFileSync(paths.file,raw,{mode:0o600});}
  assert.throws(()=>active.provider!.check());
  if(mode!=='replacement'){assert.throws(()=>read(reopened));assert.throws(()=>planP3InvitationCustody(reopened.binding,f.storeId,reopened.persisted,reopened.artifacts,credentials,null));}
 }
});
test('rotation binds existing fingerprint and rejects drift before retirement or replacement',async t=>{
 const f=await fixture(t);planP3InvitationCustody(f.binding,f.storeId,f.persisted,f.artifacts,credentials,null).publish(()=>{});
 const reopened=await reopen(f),selected=read(reopened);assert.equal(selected.view.state,'configured');if(selected.view.state!=='configured')return;
 assert.throws(()=>planP3InvitationCustody(reopened.binding,f.storeId,reopened.persisted,reopened.artifacts,credentials,null));
 const plan=planP3InvitationCustody(reopened.binding,f.storeId,reopened.persisted,reopened.artifacts,{...credentials,clientSecret:credentials.clientSecret+'-rotated'},selected.view.fingerprint);
 const file=p3InvitationCustodyPaths(reopened.binding,f.storeId).file;fs.appendFileSync(file,' ');assert.throws(()=>plan.publish(()=>{}));assert(fs.readFileSync(file,'utf8').endsWith(' '));
});
test('provider checks preserve ordinary layout fences but do not recurse into an owned publication',async t=>{
 const f=await fixture(t);planP3InvitationCustody(f.binding,f.storeId,f.persisted,f.artifacts,credentials,null).publish(()=>{});
 const reopened=await reopen(f),selected=read(reopened);let ordinary=0;
 t.mock.method(reopened.binding,'assertConfigurationFile',()=>{ordinary++;throw Error('ordinary fenced');});

 selected.provider!.check();assert.equal(ordinary,0);
 assert.throws(()=>read(reopened),/unavailable|fenced/);
 fs.appendFileSync(path.join(f.paths.slot,'bundle.json'),' ');assert.throws(()=>selected.provider!.check());
});
test('successful rotation retires the old provider and only a fresh selection accepts the new fingerprint',async t=>{
 const f=await fixture(t);planP3InvitationCustody(f.binding,f.storeId,f.persisted,f.artifacts,credentials,null).publish(()=>{});
 const current=await reopen(f),old=read(current);assert.equal(old.view.state,'configured');if(old.view.state!=='configured')return;
 const plan=planP3InvitationCustody(current.binding,f.storeId,current.persisted,current.artifacts,{...credentials,clientSecret:credentials.clientSecret+'-rotated'},old.view.fingerprint),next=plan.publish(()=>{});plan.published();
 assert.equal(next.state,'configured');assert.notDeepEqual(next,old.view);assert.throws(()=>old.provider!.check());
 const restarted=await reopen(current),fresh=read(restarted);assert.deepEqual(fresh.view,next);fresh.provider!.check();
 assert(fs.readFileSync(p3InvitationCustodyPaths(restarted.binding,f.storeId).file,'utf8').includes('-rotated'));
});
test('a growing credential file is read through a fixed allocation and rejected without an unbounded read',async t=>{
 const f=await fixture(t);planP3InvitationCustody(f.binding,f.storeId,f.persisted,f.artifacts,credentials,null).publish(()=>{});const current=await reopen(f),file=p3InvitationCustodyPaths(current.binding,f.storeId).file;
 const open=fs.openSync,readSync=fs.readSync,readFile=fs.readFileSync;let credentialFd=-1,requests=0,allocated=0;
 t.mock.method(fs,'openSync',((...args:Parameters<typeof fs.openSync>)=>{const fd=open(...args);if(String(args[0])===file)credentialFd=fd;return fd;}) as typeof fs.openSync);
 t.mock.method(fs,'readFileSync',((...args:Parameters<typeof fs.readFileSync>)=>{assert.notEqual(args[0],credentialFd);assert.notEqual(String(args[0]),file);return readFile(...args);}) as typeof fs.readFileSync);
 t.mock.method(fs,'readSync',((...args:Parameters<typeof fs.readSync>)=>{if(args[0]===credentialFd){requests++;allocated=Math.max(allocated,(args[1] as Buffer).byteLength);if(requests===1)fs.appendFileSync(file,' '.repeat(10000));}return Reflect.apply(readSync,fs,args);}) as typeof fs.readSync);
 assert.throws(()=>read(current));assert.equal(requests,1);assert.equal(allocated,4097);
});
test('failed rename after retirement retains staged custody and never reports a successful configuration',async t=>{
 const f=await fixture(t),plan=planP3InvitationCustody(f.binding,f.storeId,f.persisted,f.artifacts,credentials,null),rename=fs.renameSync;
 t.mock.method(fs,'renameSync',((from,to)=>{if(String(to).includes('.zeroos-p3-provider'))throw Error('synthetic publication fault');return rename(from,to);}) as typeof fs.renameSync);
 assert.throws(()=>plan.publish(()=>{}));assert.throws(()=>plan.published());assert.throws(()=>f.binding.assertRoot(f.root),/restart/);
 const reopened=await reopen(f);assert.throws(()=>read(reopened));
});
