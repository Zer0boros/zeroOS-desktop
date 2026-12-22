import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';
import {loadPersonalPreview,initializeSelectedIdentity} from './personalPreview.js';import {RequiredRootBinding} from './identitySelection.js';import {previewFixture} from './personalPreview.fixture.js';
test('absent selection stays closed, wrong profile/root/package cannot enable',async t=>{
 const f=await previewFixture(t);assert.equal(loadPersonalPreview(null),null);
 assert.throws(()=>loadPersonalPreview(new RequiredRootBinding({...f.binding.selection,scope:'production'}),f.release),/selection/);
 assert.throws(()=>loadPersonalPreview(f.binding,f.release+'-wrong'),/selection/);
 assert.throws(()=>loadPersonalPreview(new RequiredRootBinding({...f.binding.selection,personalPreview:{...f.binding.selection.personalPreview!,schema:2 as 1}}),f.release),/selection/,'wrong schema must refuse');
 assert.throws(()=>loadPersonalPreview(new RequiredRootBinding({...f.binding.selection,workspaceParent:f.home}),f.release),/namespace/,'home cannot be the preview namespace');
 assert.throws(()=>loadPersonalPreview(new RequiredRootBinding({...f.binding.selection,root:path.join(f.home,'outside')}),f.release),/namespace/);
 const selected=loadPersonalPreview(f.binding,f.release)!;assert.ok(selected);assert.throws(selected.assertProvisioned,/provisioning/);
 await fs.appendFile(path.join(f.release,'personal-dist/personal.js'),'drift');assert.throws(selected.assertCurrent,/asset/);
});
test('packaged initializer selects schema3, leaves local bytes and refuses existing/partial stores',async t=>{
 const f=await previewFixture(t);let effects=0;
 await initializeSelectedIdentity(f.binding,()=>{effects++;},f.release);assert.equal(effects,1);
 const store=JSON.parse(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8'));assert.equal(store.schemaVersion,3,'verified profile must reach actual initializer');
 assert.equal(await fs.readFile(path.join(f.root,'local-sentinel.txt'),'utf8'),'local only');
 await assert.rejects(initializeSelectedIdentity(f.binding,()=>{effects++;},f.release),/exists|partial/);assert.equal(effects,1);
 await fs.unlink(path.join(f.root,'identity/store.json'));await assert.rejects(initializeSelectedIdentity(f.binding,()=>{effects++;},f.release),/exists|partial/);assert.equal(effects,1);
});
test('legacy initializer stays schema2 and cancelled native frontier creates no Identity',async t=>{
 const f=await previewFixture(t),legacy=new RequiredRootBinding({...f.binding.selection,personalPreview:undefined});
 await assert.rejects(initializeSelectedIdentity(f.binding,()=>{throw Error('cancelled');},f.release),/cancelled/);
 assert.equal(await fs.stat(path.join(f.root,'identity')).then(()=>true,()=>false),false);
 await initializeSelectedIdentity(legacy,()=>{},f.release);assert.equal(JSON.parse(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8')).schemaVersion,2);
});
test('configuration and package changes after selection refuse before setup effects',async t=>{
 const f=await previewFixture(t),selected=loadPersonalPreview(f.binding,f.release)!;
 await fs.appendFile(path.join(f.binding.selection.configurationDirectory,'config.json'),' ');assert.throws(selected.assertCurrent,/configuration/);
 let effects=0;await assert.rejects(initializeSelectedIdentity(f.binding,()=>{effects++;},f.release));assert.equal(effects,0);
});

test('reply capability is exact package data, checked again with marker/config/assets',async t=>{
 const closed=await previewFixture(t);assert.equal(loadPersonalPreview(closed.binding,closed.release)!.personalReplies,false,'old preview remains closed');
 const f=await previewFixture(t,true),selected=loadPersonalPreview(f.binding,f.release)!;
 assert.equal(selected.personalReplies,true,'selected package reaches reply capability');
 const profile=f.binding.selection.personalPreview!;
 for(const value of [false,1,'true',null])assert.throws(()=>loadPersonalPreview(new RequiredRootBinding({...f.binding.selection,personalPreview:{...profile,personalReplies:value} as unknown as typeof profile}),f.release),/selection|capability/,'nonliteral capability refuses');
 assert.throws(()=>loadPersonalPreview(new RequiredRootBinding({...f.binding.selection,scope:'production'}),f.release),/selection/,'production cannot select replies');
 const {createHash}=await import('node:crypto'),file=path.join(f.release,'personal-preview.json'),marker=JSON.parse(await fs.readFile(file,'utf8'));delete marker.personalReplies;
 const bytes=JSON.stringify(marker);await fs.writeFile(file,bytes);
 assert.throws(selected.assertCurrent,/changed/,'marker drift refuses before inference');
 assert.throws(()=>loadPersonalPreview(new RequiredRootBinding({...f.binding.selection,personalPreview:{...profile,markerSha256:createHash('sha256').update(bytes).digest('hex')}}),f.release),/binding/,'selected capability cannot be injected into a closed marker even with fresh hash');
 marker.personalReplies=false;const falseBytes=JSON.stringify(marker);await fs.writeFile(file,falseBytes);
 assert.throws(()=>loadPersonalPreview(new RequiredRootBinding({...f.binding.selection,personalPreview:{...profile,markerSha256:createHash('sha256').update(falseBytes).digest('hex')}}),f.release),/binding/,'capability value must match even when marker keys and fresh hash match');
});

test('L5 :16 literal capability check alone refuses each non-literal selection with its own message',async t=>{
 const open=await previewFixture(t,true),openProfile=open.binding.selection.personalPreview!;
 for(const value of [1,'true'])assert.throws(()=>loadPersonalPreview(new RequiredRootBinding({...open.binding.selection,personalPreview:{...openProfile,personalReplies:value} as unknown as typeof openProfile}),open.release),{message:'Personal package selection differs.'},`personalReplies ${JSON.stringify(value)} must refuse at selection, not later at marker binding`);
 const closed=await previewFixture(t),closedProfile=closed.binding.selection.personalPreview!;
 assert.equal('personalReplies' in closedProfile,false,'closed fixture is the otherwise-valid key set');
 assert.throws(()=>loadPersonalPreview(new RequiredRootBinding({...closed.binding.selection,personalPreview:{...closedProfile,personalReplies:false} as unknown as typeof closedProfile}),closed.release),{message:'Personal package selection differs.'},'present personalReplies:false must refuse at selection');
});
test('L5 :27 marker key-set check alone refuses an extra key even with a fresh hash and every value matching',async t=>{
 const {createHash}=await import('node:crypto'),f=await previewFixture(t,true),profile=f.binding.selection.personalPreview!,file=path.join(f.release,'personal-preview.json');
 const marker=JSON.parse(await fs.readFile(file,'utf8'));assert.equal(marker.personalReplies,true);
 const extra=JSON.stringify({...marker,unreviewed:'x'});await fs.writeFile(file,extra);
 assert.throws(()=>loadPersonalPreview(new RequiredRootBinding({...f.binding.selection,personalPreview:{...profile,markerSha256:createHash('sha256').update(extra).digest('hex')}}),f.release),{message:'Personal selection binding changed.'},'extra marker key must refuse at key-set binding');
 const {productTree:_omitted,...missing}=marker,missingBytes=JSON.stringify(missing);await fs.writeFile(file,missingBytes);
 assert.throws(()=>loadPersonalPreview(new RequiredRootBinding({...f.binding.selection,personalPreview:{...profile,markerSha256:createHash('sha256').update(missingBytes).digest('hex')}}),f.release),{message:'Personal selection binding changed.'},'missing marker key must refuse (also covered by the productTree value comparison)');
});
