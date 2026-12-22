import assert from 'node:assert/strict';import {test,after} from 'node:test';import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {coding,permissions,fixture,fs,path,home} from './codingBuild.fixture.js';
const exec=promisify(execFile);
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
test('populated PE5 remains legacy until explicit v2; actual Slice3 reader refuses forward reads and writes without effects',async()=>{
 const f=await fixture(),a=(await coding.managedAreaControl({version:1,op:'allow',operationId:'legacy',expectedPeRevision:0,parent:'home'})).area;
 await (await import('./managedAutoSave.fixture.js')).legacyConsent('legacy-save',a);// zer0a-gates: pre-removal store shape
 await coding.allocateManagedLocation({area:a,access:'user',conversationId:'populated'},async p=>p);
 const peFile=path.join(f.root,'permissions/store.json'),codeFile=path.join(f.root,'coding/store.json'),original=await fs.readFile(peFile),legacy=JSON.parse(original.toString());assert.equal(legacy.schemaVersion,5);assert.equal(legacy.defaultAreaId,undefined);
 const old=await fs.mkdtemp(path.join(home,'slice3-reader-')),archive=path.join(old,'source.tar');await exec('/usr/bin/git',['archive','--format=tar','-o',archive,'2c6f0281cec0f36071de6ff89a8606e75b188deb']);await exec('/usr/bin/tar',['-xf',archive,'-C',old]);await fs.symlink(await fs.realpath('node_modules'),path.join(old,'node_modules'));
 const child=path.join(old,'check.mjs');await fs.writeFile(child,`import assert from 'node:assert/strict';import fs from 'node:fs/promises';const pe=await import('./server/permissions.ts'),capture=await import('./server/managedCapture.ts');const files=JSON.parse(process.env.FILES),before=await Promise.all(files.map(p=>fs.readFile(p)));if(process.env.FORWARD==='0'){pe.parsePermissionStore(JSON.parse(before[0]));await pe.status();}else{assert.throws(()=>pe.parsePermissionStore(JSON.parse(before[0])));await assert.rejects(pe.grantProject({projectId:'new',path:process.env.REPO,allowedRoots:['src']}));if(process.env.CAPTURE){const manifest=JSON.parse(await fs.readFile(process.env.CAPTURE));assert.throws(()=>capture.parseManagedCapture(manifest));}}for(let i=0;i<files.length;i++)assert.deepEqual(await fs.readFile(files[i]),before[i]);`);
 const check=async(forward:string,capture?:string)=>exec(process.execPath,['--import','tsx',child],{cwd:old,env:{...process.env,HOME:home,FILES:JSON.stringify([peFile,codeFile]),FORWARD:forward,REPO:f.repo,...(capture?{CAPTURE:capture}:{})}});
 await check('0');assert.deepEqual(await fs.readFile(peFile),original);
 await coding.managedAreaControl({version:2,op:'set-default',operationId:'upgrade',areaId:a.id,expectedRevision:a.revision,expectedPeRevision:legacy.revision});
 const next=JSON.parse(await fs.readFile(peFile,'utf8'));assert.equal(next.defaultAreaId,a.id);assert.equal(next.schemaVersion,6);assert.deepEqual(next.grants,legacy.grants);assert.deepEqual(next.managedAreas,legacy.managedAreas);assert.deepEqual(next.autoSaveConsents,legacy.autoSaveConsents);await check('1');
 const staged=await (await import('./backupCapture.js')).captureDataRoot(f.root,{temporaryRoot:home});await check('1',path.join(staged.dataRoot,'coding/managed-capture/manifest.json'));
 // New process sees the selected area, without rewriting grants or default.
 const restart=path.join(old,'restart.mjs');await fs.writeFile(restart,`import assert from 'node:assert/strict';import fs from 'node:fs/promises';const pe=await import(${JSON.stringify(new URL('./permissions.ts',import.meta.url).href)});const before=await fs.readFile(process.env.FILE);assert.equal((await pe.readManagedArea()).area.id,process.env.AREA);assert.deepEqual(await fs.readFile(process.env.FILE),before);`);
 await exec(process.execPath,['--import','tsx',restart],{cwd:process.cwd(),env:{...process.env,HOME:home,FILE:peFile,AREA:a.id}});
});

test('closed multi-area parser bounds records, preserves scoped authority and reserves revocations',async()=>{
 const f=await fixture(),a=(await coding.managedAreaControl({version:2,op:'allow',operationId:'bounds',expectedPeRevision:0,parent:{path:await fs.mkdtemp(path.join(home,'bounds-'))},makeDefault:true})).area;
 const file=path.join(f.root,'permissions/store.json'),raw=JSON.parse(await fs.readFile(file,'utf8'));
 const areas=Array.from({length:64},(_,i)=>({...a,id:'area_'+i.toString(16).padStart(64,'0'),path:path.join(home,'area'+i)}));
 const full={...raw,managedAreas:areas,defaultAreaId:areas[0].id};permissions.parsePermissionStore(full);permissions.parsePermissionStore({...full,managedAreas:areas.map(a=>({...a,revokedAt:Number.MAX_SAFE_INTEGER}))});
 assert.throws(()=>permissions.parsePermissionStore({...full,managedAreas:[...areas,{...a,id:'area_'+'f'.repeat(64)}]}),/capacity/);
 assert.throws(()=>permissions.parsePermissionStore({...raw,defaultAreaId:'unknown'}));assert.throws(()=>permissions.parsePermissionStore({...raw,defaultAreaId:undefined}));
 const legacy={...full,schemaVersion:5};delete legacy.defaultAreaId;delete legacy.scopedLocations;delete legacy.scopedBindings;assert.throws(()=>permissions.parsePermissionStore(legacy),/identity/);
 await fs.writeFile(file,JSON.stringify(full));const parent=await fs.mkdtemp(path.join(home,'full-'));await assert.rejects(coding.managedAreaControl({version:2,op:'allow',operationId:'too-many',expectedPeRevision:full.revision,parent:{path:parent},makeDefault:false}),/capacity/);await assert.rejects(fs.stat(path.join(parent,'zeroOS Workspaces')));
 await coding.managedAreaControl({version:2,op:'revoke',operationId:'full-revoke',expectedPeRevision:full.revision,areaId:areas[0].id,expectedRevision:areas[0].revision});assert.equal((await permissions.readManagedArea()).area,null);
});

test('populated scoped access and scoped standing save survive multi-area opt-in unchanged',async()=>{
 const {setup,enable}=await import('./scopedSave.fixture.js'),f=await setup();await enable(f);
 const file=path.join(f.root,'permissions/store.json'),before=JSON.parse(await fs.readFile(file,'utf8')),authority=await permissions.authorizeScopedSave(f.project.id);
 const parent=await fs.mkdtemp(path.join(home,'coexist-'));await coding.managedAreaControl({version:2,op:'allow',operationId:'coexist',expectedPeRevision:before.revision,parent:{path:parent},makeDefault:true});
 const after=JSON.parse(await fs.readFile(file,'utf8'));for(const key of ['scopedLocations','scopedBindings','scopedSave','grants'])assert.deepEqual(after[key],before[key]);authority.fence();const current=await permissions.authorizeScopedSave(f.project.id);assert.deepEqual(current.consent,authority.consent);assert.equal(current.grantDigest,authority.grantDigest);
});
