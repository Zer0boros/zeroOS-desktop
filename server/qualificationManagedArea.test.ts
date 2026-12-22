import test,{mock,after} from 'node:test';
import assert from 'node:assert/strict';
const nativeFs=await import('node:fs/promises'),nativeOs=await import('node:os'),nativePath=await import('node:path');
const syntheticHome=await nativeFs.realpath(await nativeFs.mkdtemp(nativePath.join(nativeOs.tmpdir(),'coding-build-')));
process.env.HOME=syntheticHome;process.env.ZEROOS_BUILD_FIXTURE_HOME=syntheticHome;
const actual=await import('./qualification.js');
let selectedParent='';
mock.module(new URL('./qualification.ts',import.meta.url).href,{namedExports:{...actual,qualificationWorkspaceParent:()=>selectedParent}});
const {coding,permissions,fixture,fs,path,home}=await import('./codingBuild.fixture.js');
after(async()=>{await coding.prepareForShutdown();});
test('managed defaults and Allow use the verified qualification parent without adopting ordinary folders',async()=>{
 await fixture();selectedParent=path.join(home,'qualification');await fs.mkdir(selectedParent);
 const old=path.join(home,'zeroOS Workspaces');await fs.mkdir(old);await fs.writeFile(path.join(old,'sentinel'),'ordinary record');
 const observed=await permissions.readManagedArea();assert.equal(observed.defaults.parentPath,path.join(selectedParent,'zeroOS Workspaces'));
 await assert.rejects(fs.stat(observed.defaults.parentPath));
 const allowed=await coding.managedAreaControl({version:1,operationId:'qualification-area',expectedPeRevision:observed.peRevision,op:'allow',parent:'home'});
 assert.equal(allowed.area.path,observed.defaults.parentPath);assert.equal(await fs.readFile(path.join(old,'sentinel'),'utf8'),'ordinary record');
 const pe=await permissions.readManagedArea();assert.equal(pe.areas.length,1);assert.equal(pe.area?.path,allowed.area.path);
});
test('explicit occupied ordinary parent still refuses; qualification does not acquire its authority',async()=>{
 await fixture();selectedParent=path.join(home,'qualification');
 await assert.rejects(coding.managedAreaControl({version:1,operationId:'explicit-old',expectedPeRevision:0,op:'allow',parent:{path:home}}),/Existing unregistered/);
 assert.equal((await permissions.readManagedArea()).areas.length,0);
 assert.equal(await fs.readFile(path.join(home,'zeroOS Workspaces/sentinel'),'utf8'),'ordinary record');
});
