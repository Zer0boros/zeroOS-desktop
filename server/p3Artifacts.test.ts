import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {previewFixture} from './personalPreview.fixture.js';
import {RequiredRootBinding} from './identitySelection.js';
import {inventoryDigest} from './personalPreview.js';
import {loadP3Artifacts,P3ProductInventoryUnavailable} from './p3Artifacts.js';
const hash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
async function fixture(t:test.TestContext,present=true,enrollment=false){
 const f=await previewFixture(t),pins:Record<string,string>={};
 await fs.mkdir(path.join(f.release,'.zeroos-runtime'));await fs.mkdir(path.join(f.release,'server'));
 for(const name of ['p3-peer-query','zeroos-p3','zeroos-p3-setup',...(enrollment?['zeroos-p3-enroll']:[])]){const bytes='synthetic executable '+name;await fs.writeFile(path.join(f.release,'.zeroos-runtime',name),bytes,{mode:0o700});pins[name]=hash(bytes);}
 const raw=JSON.stringify(pins),inventory=present?{'server/p3ArtifactPins.json':hash(raw)}:{};
 if(present)await fs.writeFile(path.join(f.release,'server/p3ArtifactPins.json'),raw);
 await fs.writeFile(path.join(f.release,'product-source-inventory.json'),JSON.stringify(inventory));
 const old=f.binding.selection.personalPreview!,marker={schema:old.schema,address:old.address,productCommit:old.productCommit,productTree:old.productTree,assets:old.assets,productInventorySha256:inventoryDigest(inventory)},bytes=JSON.stringify(marker);
 await fs.writeFile(path.join(f.release,'personal-preview.json'),bytes);
 const binding=new RequiredRootBinding({...f.binding.selection,personalPreview:{...marker,markerSha256:hash(bytes),release:f.release}});
 return {...f,binding,pins,inventory};
}
test('package-selected P3 artifacts require the upstream inventory anchor; old absence stays absent',async t=>{
 const f=await fixture(t),p=await loadP3Artifacts(f.binding,f.release);assert.ok(p);assert.equal(p.child.path,path.join(f.release,'.zeroos-runtime/zeroos-p3'));await p.assertCurrent();
 const old=await fixture(t,false);assert.equal(await loadP3Artifacts(old.binding,old.release),null);assert.equal(await loadP3Artifacts(null,old.release),null);
});
test('metadata edits, binary substitution, self-rehashed inventory and unknown paths refuse',async t=>{
 for(const mode of ['metadata','binary','inventory','path','symlink','writable','hardlink']){const f=await fixture(t),meta=path.join(f.release,'server/p3ArtifactPins.json'),child=path.join(f.release,'.zeroos-runtime/zeroos-p3');
 if(mode==='metadata')await fs.writeFile(meta,JSON.stringify({...f.pins,'zeroos-p3':'a'.repeat(64)}));
 if(mode==='binary')await fs.writeFile(child,'replacement');
 if(mode==='inventory'){const changed=JSON.stringify({...f.pins,'zeroos-p3':'a'.repeat(64)});await fs.writeFile(meta,changed);await fs.writeFile(path.join(f.release,'product-source-inventory.json'),JSON.stringify({'server/p3ArtifactPins.json':hash(changed)}));}
 if(mode==='path'){await fs.writeFile(path.join(f.release,'product-source-inventory.json'),JSON.stringify({...f.inventory,'../elsewhere':'a'.repeat(64)}));}
 if(mode==='symlink'){await fs.rename(child,child+'.real');await fs.symlink(child+'.real',child);}
 if(mode==='writable')await fs.chmod(child,0o722);
 if(mode==='hardlink')await fs.link(child,child+'.copy');
 if(mode==='inventory'||mode==='path')await assert.rejects(loadP3Artifacts(f.binding,f.release),P3ProductInventoryUnavailable);else await assert.rejects(loadP3Artifacts(f.binding,f.release));
 }
});
test('captured package recheck refuses replacement and unanchored local manifest',async t=>{
 const f=await fixture(t),p=(await loadP3Artifacts(f.binding,f.release))!;await fs.writeFile(path.join(f.release,'.zeroos-runtime/zeroos-p3-setup'),'changed');await assert.rejects(p.assertCurrent());
 const old=await fixture(t,false);await fs.writeFile(path.join(old.release,'server/p3ArtifactPins.json'),JSON.stringify(old.pins));await assert.rejects(loadP3Artifacts(old.binding,old.release));
});

test('synchronous artifact custody is captured across full verification and rejects same-byte replacement',async t=>{
 const f=await fixture(t),p=(await loadP3Artifacts(f.binding,f.release))!;assert.equal(p.assertCurrentSync(),undefined);
 const file=p.child.path,bytes=await fs.readFile(file);await fs.rename(file,file+'.retained');await fs.writeFile(file,bytes,{mode:0o700});
 assert.throws(()=>p.assertCurrentSync());await assert.rejects(p.assertCurrent());
});

test('optional enrollment artifact inherits exact package authority while old three-artifact selection stays valid',async t=>{
 const f=await fixture(t,true,true),p=(await loadP3Artifacts(f.binding,f.release))!;
 assert.equal(p.enroll?.path,path.join(f.release,'.zeroos-runtime/zeroos-p3-enroll'));await p.assertCurrent();
 const old=await fixture(t);assert.equal((await loadP3Artifacts(old.binding,old.release))!.enroll,undefined);
 await fs.writeFile(path.join(f.release,'.zeroos-runtime/zeroos-p3-enroll'),'substituted');assert.throws(()=>p.assertCurrentSync());
});

test('all five signed Personal rows require an independent final inventory pin',async t=>{
 const {personalNativePins}=await import('./personalNativeInventory.js');
 const f=await fixture(t,true,true);
 const names=['p3-peer-query','zeroos-p3','zeroos-p3-setup','zeroos-p3-enroll','personal-caddy'];
 const rows=names.map(name=>({path:'.zeroos-runtime/'+name,type:'file',mode:0o700,bytes:19,sha256:hash('signed '+name)}));
 const file=f.release+'.inventory.json';
 const publish=async(files:typeof rows)=>{
   const raw=JSON.stringify({schema:1,files,digest:inventoryDigest(files)});
   await fs.writeFile(file,raw,{mode:0o600});return hash(raw);
 };
 const pin=await publish(rows);
 assert.deepEqual(Object.entries(personalNativePins(f.release,pin)).sort(),rows.map((r,i)=>[names[i],r.sha256]).sort());
 assert.throws(()=>personalNativePins(f.release,undefined));
 for(const name of names){
   const kept=rows.filter(row=>row.path!=='.zeroos-runtime/'+name);
   const other=await publish(kept);
   assert.throws(()=>personalNativePins(f.release,other));assert.throws(()=>personalNativePins(f.release,pin));
 }
 const duplicate=await publish([...rows,rows[0]]);
 assert.throws(()=>personalNativePins(f.release,duplicate));
});

test('installed Personal reopens all four signed P3 executables after restart',async t=>{
 const {publishedAccess,rebindAccess}=await import('./personalAccess.fixture.js');
 const f=await publishedAccess(t),selected=f.binding.selection.personalAccess!;
 const {markerSha256,release,nativeInventoryRequired,...original}=selected;
 const names=['p3-peer-query','zeroos-p3','zeroos-p3-setup','zeroos-p3-enroll','personal-caddy'];
 const metadata='server/p3ArtifactPins.json';
 const suppliers=JSON.stringify(Object.fromEntries(names.slice(0,4).map(n=>[n,hash('supplier '+n)])));
 const product={[metadata]:hash(suppliers)};
 const marker={...original,productInventorySha256:inventoryDigest(product)};
 const rawMarker=JSON.stringify(marker);
 await fs.mkdir(path.join(release,'server'));
 await fs.writeFile(path.join(release,metadata),suppliers);
 await fs.writeFile(path.join(release,'personal-access.json'),rawMarker);
 await fs.writeFile(path.join(release,'product-source-inventory.json'),JSON.stringify(product));
 await fs.mkdir(path.join(release,'.zeroos-runtime'));
 const rows=[];
 for(const name of names){
   const relative='.zeroos-runtime/'+name,bytes=Buffer.from('signed '+name);
   await fs.writeFile(path.join(release,relative),bytes,{mode:0o700});
   rows.push({path:relative,type:'file',mode:0o700,bytes:bytes.length,sha256:hash(bytes)});
 }
 const inventory=JSON.stringify({schema:1,files:rows,digest:inventoryDigest(rows)});
 await fs.writeFile(release+'.inventory.json',inventory,{mode:0o600});
 const key='ZEROOS_RELEASE_PERSONAL_INVENTORY_SHA256',previous=process.env[key];
 t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
 const open=async()=>loadP3Artifacts(await rebindAccess({...f,access:{...marker,markerSha256:hash(rawMarker),release,nativeInventoryRequired:true}}),release);
 delete process.env[key];
 await assert.rejects(open());
 process.env[key]=hash(inventory);
 for(let start=0;start<2;start++){const p=await open();assert.ok(p?.enroll);await p.assertCurrent();}
 for(const name of names.slice(0,4)){
   const leaf=path.join(release,'.zeroos-runtime',name);
   await fs.writeFile(leaf,'supplier '+name);
   await assert.rejects(open());
   await fs.writeFile(leaf,'signed '+name);
 }
});

test('forged complete inventory under the controller pin refuses',async t=>{
 const {personalNativePins}=await import('./personalNativeInventory.js');
 const root=await fs.mkdtemp('/private/tmp/rda-forged-');t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const release=root+'/release';await fs.mkdir(release);
 const names=['p3-peer-query','zeroos-p3','zeroos-p3-setup','zeroos-p3-enroll','personal-caddy'];
 const rows=(tag:string)=>names.map(n=>({path:'.zeroos-runtime/'+n,type:'file',mode:0o700,bytes:5,sha256:hash(tag+n)}));
 const genuine=JSON.stringify({schema:1,files:rows('signed ')});
 await fs.writeFile(release+'.inventory.json',genuine,{mode:0o600});const pin=hash(genuine);
 assert.equal(personalNativePins(release,pin)['personal-caddy'],hash('signed personal-caddy'));
 await fs.writeFile(release+'.inventory.json',JSON.stringify({schema:1,files:rows('attacker ')}),{mode:0o600});
 assert.throws(()=>personalNativePins(release,pin));
});
