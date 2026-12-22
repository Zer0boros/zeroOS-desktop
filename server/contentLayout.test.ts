import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {partitionFixture} from './contentPartition.fixture.js';
import {resolveContentPartition} from './contentPartition.js';
import {RequiredRootBinding} from './identitySelection.js';
import {readContentLayout} from './contentLayout.js';

test('layout2 capability requires coherent descriptor and preserves both scope roots',async t=>{
 const f=await partitionFixture(t);const layout=readContentLayout(f.root,2);assert.equal(layout.layoutVersion,2);assert.equal(layout.storeId,f.store.storeId);layout.check();
 const scope=await resolveContentPartition(f.ticket,f.binding);assert.equal(scope.principal,f.person!.id);
 const config=JSON.parse(await fs.readFile(path.join(f.config,'config.json'),'utf8'));const binding=new RequiredRootBinding({...f.binding.selection});binding.assertConfigurationFile(path.join(f.config,'config.json'),JSON.stringify(config));
});
test('layout2 descriptor drift and missing metadata refuse without initialization',async t=>{
 const f=await partitionFixture(t),layout=readContentLayout(f.root,2),file=path.join(f.root,'content-layout.json');
 await fs.unlink(file);assert.throws(()=>layout.check());assert.throws(()=>readContentLayout(f.root,2));await assert.rejects(fs.stat(file));
});

import {captureDataRoot} from './backupCapture.js';
import {serializePersonalContent,withPersonalCapture} from './personalContentQueue.js';
import {inspectPersonalStores} from './contentLayout.js';
import {qualifyRestoredRoot} from './restoreQualification.js';
import {fullFixture} from './contentLayout.fixture.js';
test('capture excludes direct Personal writers and releases the fence on failure',async t=>{
 const f=await fullFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);
 let release!:()=>void,entered!:()=>void;const ready=new Promise<void>(r=>entered=r),blocked=new Promise<void>(r=>release=r);
 const write=serializePersonalContent(scope,async()=>{entered();await blocked;});await ready;
 let captured=false;const capture=withPersonalCapture(f.root,async()=>{captured=true;await assert.rejects(serializePersonalContent(scope,async()=>undefined));throw Error('synthetic capture failure');});
 await new Promise(r=>setImmediate(r));assert.equal(captured,false,'capture must drain writer');release();await write;await assert.rejects(capture,/synthetic/);
 assert.equal(captured,true);await serializePersonalContent(scope,async()=>undefined);
});
test('whole-root layout2 capture qualifies both same-ID stores without changing local bytes',async t=>{
 const f=await fullFixture(t),before=await fs.readFile(path.join(f.root,'conversations/user.json'));
 const staged=await captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity});
 assert.deepEqual(await fs.readFile(path.join(staged.dataRoot,'conversations/user.json')),before);
 const personal=JSON.parse(await fs.readFile(path.join(staged.dataRoot,path.relative(f.root,f.personal),'conversations/user.json'),'utf8'));assert.equal(personal.conversations[0].title,'Personal');
 const result=await qualifyRestoredRoot({root:staged.dataRoot,temporaryPath:staged.stagingRoot,backupName:'synthetic',recoveryPoint:{backupSchemaVersion:'3',createdAt:new Date().toISOString(),includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true}});
 assert.notEqual(result.overall,'FAIL',JSON.stringify(result.services));assert.equal(result.offlinePromotion,undefined,'A staging parser run without a package manifest is not promotion evidence.');
 const inv=JSON.parse(await fs.readFile(path.join(staged.dataRoot,'CONTENT-INVENTORY.json'),'utf8'));assert.equal(inv.layoutVersion,2);assert.equal(inv.partitions[0].stores.length,2);
 assert.deepEqual(await fs.readFile(path.join(f.root,'conversations/user.json')),before);await staged.cleanup();
});
test('required Personal store absence and bad references refuse capture without repair',async t=>{
 const f=await fullFixture(t),file=path.join(f.personal,'projects/index.json');await fs.unlink(file);
 await assert.rejects(captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity}));await assert.rejects(fs.stat(file));
 await fs.writeFile(file,JSON.stringify({schemaVersion:4,revision:0,projects:[],savedAt:1}));
 const c=path.join(f.personal,'conversations/user.json'),v=JSON.parse(await fs.readFile(c,'utf8'));v.conversations[0].projectId='missing';await fs.writeFile(c,JSON.stringify(v));
 await assert.rejects(inspectPersonalStores(readContentLayout(f.root,2)),/reference/);
});

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const execute=promisify(execFile);
const pythonLayout=(root:string)=>execute('python3',['-B','-c',"import sys;sys.path.insert(0,'scripts');from content_layout import read_layout;read_layout(sys.argv[1],2)",root],{cwd:process.cwd(),env:{PATH:process.env.PATH,TMPDIR:process.env.TMPDIR},timeout:10000});
test('TS and Python reject unknown profiles paths manifests partial state and epoch drift',async t=>{
 const f=await fullFixture(t),descriptor=path.join(f.root,'content-layout.json'),original=await fs.readFile(descriptor,'utf8');
 await pythonLayout(f.root);
 for(const change of [(d:any)=>d.partitions[0].profile='unknown',(d:any)=>d.partitions[0].relativePath='../outside',(d:any)=>d.storeId='wrong',(d:any)=>d.extra=true,(d:any)=>d.partitions[0].partitionId='wrong']){
  const d=JSON.parse(original);change(d);await fs.writeFile(descriptor,JSON.stringify(d));assert.throws(()=>readContentLayout(f.root,2));await assert.rejects(pythonLayout(f.root));
 }
 await fs.writeFile(descriptor,original);
 const pending=path.join(f.root,'.zeroos-layout-incomplete.json');await fs.writeFile(pending,'{}');assert.throws(()=>readContentLayout(f.root,2));await assert.rejects(pythonLayout(f.root));await fs.unlink(pending);
 const cap=readContentLayout(f.root,2),store=path.join(f.root,'identity/store.json'),raw=await fs.readFile(store,'utf8'),v=JSON.parse(raw);v.epoch++;await fs.writeFile(store,JSON.stringify(v));assert.throws(()=>cap.check());await fs.writeFile(store,raw);
 const dir=path.join(f.root,'personal');await fs.rename(dir,dir+'-retained');await fs.symlink(dir+'-retained',dir);assert.throws(()=>readContentLayout(f.root,2));await assert.rejects(pythonLayout(f.root));
});

test('one layout2 root resolves local and Personal same-ID records separately through real tickets',async t=>{
 const f=await fullFixture(t);const {conversationPartitionAccess}=await import('./contentPartition.js');
 const personal=conversationPartitionAccess(await resolveContentPartition(f.ticket,f.binding));
 const p=JSON.parse(await fs.readFile(path.join(personal.root,'conversations/user.json'),'utf8'));assert.equal(p.conversations[0].title,'Personal');
 f.ticket.release();assert.equal(await f.runtime.close({timeoutMs:1000}),'clean');
 const {createIdentityRuntime}=await import('./identity.js');
 const host=createIdentityRuntime({directory:path.join(f.root,'identity'),listenerAudience:'host-local',lifetimes:{admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}},hostEntryAuthority:{authorize:async()=>({admin:true,valid:()=>true})}});
 await host.open();const session=await host.issueHostSession({description:'synthetic local'}),ticket=host.admit(session.token)!;
 try{const local=conversationPartitionAccess(await resolveContentPartition(ticket,f.binding));assert.equal(local.root,f.root);assert.notEqual(local.root,personal.root);const v=JSON.parse(await fs.readFile(path.join(local.root,'conversations/user.json'),'utf8'));assert.equal(v.conversations[0].id,p.conversations[0].id);assert.equal(v.conversations[0].title,'Local');}finally{ticket.release();await host.close({timeoutMs:1000});}
});
test('layout1 selection refuses forward content and layout2 changes do not rewrite config',async t=>{
 const f=await fullFixture(t),{assertSelectedContentLayout}=await import('./contentLayout.js');
 assert.throws(()=>assertSelectedContentLayout(f.root,1));
 const before=await fs.readFile(path.join(f.config,'config.json'));
 const marker=path.join(f.root,'.zeroos-root.json'),v=JSON.parse(await fs.readFile(marker,'utf8'));v.layoutVersion=1;await fs.writeFile(marker,JSON.stringify(v));
 assert.throws(()=>readContentLayout(f.root,1));await assert.rejects(resolveContentPartition(f.ticket,f.binding));assert.deepEqual(await fs.readFile(path.join(f.config,'config.json')),before);
});
test('capture timeout refuses without forcing a pending writer to release',async t=>{
 const f=await fullFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);let release!:()=>void,entered!:()=>void;
 const ready=new Promise<void>(r=>entered=r),hold=new Promise<void>(r=>release=r);
 const writer=serializePersonalContent(scope,async()=>{entered();await hold;});await ready;
 let captured=false;await assert.rejects(withPersonalCapture(f.root,async()=>{captured=true;},{timeoutMs:10}),/settle/);assert.equal(captured,false);
 let second=false;const queued=serializePersonalContent(scope,async()=>{second=true;});await new Promise(r=>setImmediate(r));assert.equal(second,false);release();await writer;await queued;assert.equal(second,true);
});
test('capture refuses partial Personal records and changes made during traversal',async t=>{
 const f=await fullFixture(t),temp=path.join(f.personal,'projects/index.json.tmp-incomplete');await fs.writeFile(temp,'partial');
 await assert.rejects(captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity}),/Unsettled/);await fs.unlink(temp);
 let changed=false;
 await assert.rejects(captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity,beforeEntry:async name=>{if(name===path.relative(f.root,f.personal)+'/projects/index.json'){const file=path.join(f.root,name),v=JSON.parse(await fs.readFile(file,'utf8'));v.revision++;await fs.writeFile(file,JSON.stringify(v));changed=true;}}}));assert.equal(changed,true);
 const outside=path.join(f.top,'outside.json');await fs.writeFile(outside,'{}');const file=path.join(f.personal,'projects/index.json');await fs.unlink(file);await fs.symlink(outside,file);
 await assert.rejects(captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity}));assert.equal(await fs.readFile(outside,'utf8'),'{}');
});
test('a copied or self-asserted capability cannot qualify Personal stores',async t=>{
 const f=await fullFixture(t),cap=readContentLayout(f.root,2);
 await assert.rejects(inspectPersonalStores({...cap,check:()=>{}}),/Unissued/);
 await fs.writeFile(path.join(f.root,'content-layout-capabilities.json'),JSON.stringify({qualified:true,layouts:[1,2]}));
 await fs.unlink(path.join(f.personal,'projects/index.json'));await assert.rejects(inspectPersonalStores(cap));
});
test('ordinary config writer cannot downgrade or retarget a layout2 selection',async t=>{
 const f=await fullFixture(t),dir=path.join(f.top,'.zeroos');await fs.mkdir(dir);const file=path.join(dir,'config.json'),before=await fs.readFile(path.join(f.config,'config.json'));await fs.writeFile(file,before);
 const code="import('./server/config.ts').then(async m=>{try{await m.writeConfig({dataRoot:process.env.HOME+'/other',layoutVersion:1});throw Error('UNEXPECTED_WRITE');}catch(e){if(!String(e).includes('stopped coordinator'))throw e;console.log('REFUSED');}})";
 const result=await execute(process.execPath,['--import','tsx','--input-type=module','--eval',code],{env:{PATH:process.env.PATH,HOME:f.top,TMPDIR:f.top},timeout:10000});assert.equal(result.stdout.trim(),'REFUSED');assert.deepEqual(await fs.readFile(file),before);
});
test('a supplied manifest digest alone is not package qualification',async t=>{
 const f=await fullFixture(t),staged=await captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity});
 const result=await qualifyRestoredRoot({root:staged.dataRoot,temporaryPath:staged.stagingRoot,backupName:'synthetic',recoveryPoint:{backupSchemaVersion:'3',manifestSha256:'a'.repeat(64),createdAt:staged.capturedAt,includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true}});
 assert.equal(result.offlinePromotion,undefined,'Digest alone must not mint a v2 receipt');await staged.cleanup();
});
test('a forward content inventory cannot be disguised as layout1',async t=>{
 const f=await partitionFixture(t,'host-local');await fs.writeFile(path.join(f.root,'CONTENT-INVENTORY.json'),'{}');assert.throws(()=>readContentLayout(f.root,1),/Forward content/);
 const code="import sys;sys.path.insert(0,'scripts');from content_layout import read_layout;read_layout(sys.argv[1],1)";
 await assert.rejects(execute('python3',['-B','-c',code,f.root],{env:{PATH:process.env.PATH,TMPDIR:f.top}}));
});
