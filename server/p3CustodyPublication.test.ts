/** 69167 regression (box, synthetic): owned registered publication vs. immutable P3 TLS custody.
 * Real custody, artifacts and registered publisher; no live roots, credentials, network, SDK or models.
 * Desired behaviour (was Astra's custody-publication RED): unchanged custody stays valid at every publication boundary,
 * genuine custody/artifact/configuration changes still fail closed (terminal), and ordinary admission stays fenced. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {custodyFixture} from './p3Custody.fixture.js';
import {loadP3Artifacts} from './p3Artifacts.js';
import {readP3Custody} from './p3Custody.js';
import {loadPersonalSelection} from './personalPreview.js';
import {parseIdentityStore,durableIdentityIO} from './identity.js';
import {prepareRegisteredProvision} from './registeredProvisioning.js';

async function setup(t:test.TestContext){
 const f=await custodyFixture(t,'configured');
 const artifacts=(await loadP3Artifacts(f.binding,f.release))!;
 const custody=readP3Custody(f.binding,f.storeId,artifacts)!;
 return {f,artifacts,custody,tls:custody.input!.tls,ordinary:loadPersonalSelection(f.binding,f.release)!};
}
const marker=(root:string)=>path.join(root,'.zeroos-layout-incomplete.json');

test('owned registered publication keeps unchanged TLS custody valid at every boundary (Astra custody RED -> GREEN; CR A1)',async t=>{
 const {f,tls,ordinary}=await setup(t);
 const file=path.join(f.root,'identity/store.json'),before=await fs.readFile(file,'utf8');
 const plan=await prepareRegisteredProvision(f.root,f.binding,parseIdentityStore(before),'Synthetic unpublished invite',()=>{},new Date().toISOString());
 const seen:Array<{at:string;valid:boolean;marker:boolean;ordinaryFenced:boolean}>=[];
 const observe=async(at:string)=>{let fenced=false;try{ordinary.assertCurrent();}catch{fenced=true;}const m=await fs.lstat(marker(f.root)).then(()=>true,()=>false);seen.push({at,valid:tls.valid(),marker:m,ordinaryFenced:fenced});};
 const rename=fs.rename.bind(fs),mkdir=fs.mkdir.bind(fs),unlink=fs.unlink.bind(fs);
 t.mock.method(fs,'rename',async(...a:Parameters<typeof fs.rename>)=>{await rename(...a);await observe('after-rename:'+path.basename(String(a[1])));});
 t.mock.method(fs,'mkdir',async(...a:Parameters<typeof fs.mkdir>)=>{const r=await mkdir(...a);await observe('after-mkdir:'+path.basename(String(a[0])));return r;});
 t.mock.method(fs,'unlink',async(...a:Parameters<typeof fs.unlink>)=>{if(String(a[0])===marker(f.root))await observe('before-marker-unlink');return unlink(...a);});
 await observe('before-publish');
 await plan.publish();await observe('after-publish');
 const bytes=JSON.stringify(plan.next,null,2)+'\n';
 await durableIdentityIO.write(path.join(f.root,'identity'),bytes,before);await observe('after-identity-write');
 await plan.finish(bytes);await observe('after-finish');
 console.log(JSON.stringify({probe:'owned-publication-custody',seen}));
 assert.ok(seen.some(s=>s.at==='after-rename:content-layout.json'),'descriptor boundary observed');
 assert.ok(seen.some(s=>s.at==='before-marker-unlink'),'finish boundary observed');
 for(const s of seen)assert.equal(s.valid,true,`custody must stay valid at ${s.at}`);
 for(const s of seen)assert.equal(s.ordinaryFenced,s.marker,`ordinary admission is fenced exactly while the marker exists (${s.at})`);
 assert.equal(tls.valid(),true);
});

for(const change of ['leaf.pem','bundle.json','artifact','config','root'] as const)
test(`genuine custody change still fails closed and stays terminal: ${change}`,async t=>{
 const {f,tls}=await setup(t);
 assert.equal(tls.valid(),true);
 if(change==='leaf.pem'||change==='bundle.json'){const p=path.join(f.paths.slot,change),b=await fs.readFile(p);await fs.rm(p);await fs.writeFile(p,b,{mode:0o600});}
 else if(change==='artifact'){const p=path.join(f.release,'.zeroos-runtime','zeroos-p3'),b=await fs.readFile(p);await fs.rm(p);await fs.writeFile(p,b,{mode:0o700});}
 else if(change==='config'){const p=path.join(f.binding.selection.configurationDirectory,'config.json');await fs.writeFile(p,f.configBytes+' ');}
 else {const moved=f.root+'-moved';await fs.rename(f.root,moved);await fs.mkdir(f.root,{mode:0o700});}
 assert.equal(tls.valid(),false,`${change} must invalidate custody`);
 assert.equal(tls.valid(),false,'invalidation is terminal');
});

test('an arbitrary (foreign/stale) incomplete marker is not permission: ordinary admission stays closed, custody unaffected',async t=>{
 const {f,tls,ordinary}=await setup(t);
 await fs.writeFile(marker(f.root),'{}',{mode:0o600});
 assert.throws(()=>ordinary.assertCurrent(),/Content transition incomplete/);
 assert.equal(tls.valid(),true,'custody does not read ordinary content layout at all (no marker-keyed exemption)');
 await fs.rm(marker(f.root));
 assert.doesNotThrow(()=>ordinary.assertCurrent());
});
