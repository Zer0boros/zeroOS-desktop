import assert from 'node:assert/strict';
import {test,after,afterEach} from 'node:test';
import {createHash} from 'node:crypto';
import {coding,permissions,fixture,fs,path,home,sessions,calls,config} from './codingBuild.fixture.js';
import {simulateRootDataVolume} from './fsIdentity.fixture.js';
import {setVolumeSourceForTesting} from './fsIdentity.js';
const {sourceBuild}=await import('./seedScenario.fixture.js');
const {captureDataRoot}=await import('./backupCapture.js');
const {validateManagedCapture}=await import('./managedCapture.js');
const adapter=await import('./conversationCodingAdapter.js'),backup=await import('./backup.js');
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
afterEach(()=>setVolumeSourceForTesting(undefined));
async function inventory(root:string){const out:Record<string,string>={};async function visit(dir:string){for(const name of (await fs.readdir(dir)).sort()){const p=path.join(dir,name),st=await fs.lstat(p);if(st.isDirectory())await visit(p);else out[path.relative(root,p)]=st.isSymbolicLink()?'link:'+await fs.readlink(p):createHash('sha256').update(await fs.readFile(p)).digest('hex');}}await visit(root);return out;}
async function source(kind:'review_ready'|'approved'|'failed',renumber:boolean,legacy=false){
 if(legacy)setVolumeSourceForTesting(null);else simulateRootDataVolume();const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'capture-source-'));
 await coding.managedAreaControl({version:2,operationId:'area',op:'allow',parent:{path:parent},makeDefault:true,expectedPeRevision:(await permissions.readManagedArea()).peRevision});
 const s=await sourceBuild(kind,'source-'+kind);await sessions.closeAgentSessionAdmission(f.root);
 const file=path.join(f.root,sessions.agentSessionFile),runtime=JSON.parse(await fs.readFile(file,'utf8'));
 if(renumber){runtime.sessions.find((r:any)=>r.origin.taskId===s.task.id).origin.dataRoot.dev+=2;await fs.writeFile(file,JSON.stringify(runtime,null,2)+'\n');}
 const captured=await captureDataRoot(f.root,{temporaryRoot:home}),manifest=(await validateManagedCapture(captured.dataRoot))!;
 return {...f,...s,captured,manifest};
}
for(const kind of ['review_ready','approved','failed'] as const)for(const renumber of [false,true])test(`captured ${kind} inspection and explicit Adopt ${renumber?'after renumbering':'same boot'}`,async t=>{
 const s=await source(kind,renumber),original=await inventory(s.root),project=await inventory(s.project.realPath),captured=await inventory(s.captured.dataRoot);
 assert.equal(s.manifest.version,4);
 // Only the verified restore-status boundary is stubbed; capture validation and adoption are real.
 t.mock.method(backup.backup,'status',async()=>({restore:{state:'succeeded',verification:'passed',temporaryPath:path.dirname(s.captured.dataRoot)}} as Awaited<ReturnType<typeof backup.backup.status>>));
 const inspected=await adapter.inspectRestoredCodingCapture('user',s.manifest.captureId,s.project.id);assert.equal(inspected.label,'Restored work — read only');assert.ok(inspected.files.some(f=>f.path==='app/index.js'));
 await config.writeConfig({dataRoot:s.captured.dataRoot,layoutVersion:1});
 await assert.rejects(coding.prepareCodingSeed(s.project.id,{taskId:s.task.id,submission:coding.codingSubmissionDigest(s.task)},'no-authority'),/read only/);
 const target=await fixture(),parent=await fs.mkdtemp(path.join(home,'adopt-target-'));
 await coding.managedAreaControl({version:2,operationId:'target',op:'allow',parent:{path:parent},makeDefault:true,expectedPeRevision:(await permissions.readManagedArea()).peRevision});
 const proposal=await adapter.proposeRestoredCodingAdoption('user',s.manifest.captureId,s.project.id),result=await adapter.adoptRestoredCodingCapture({version:1,...proposal,access:'user',captureId:s.manifest.captureId,codingProjectId:s.project.id});
 const adopted=(await coding.listStatus()).tasks.find(x=>x.id===result.taskId)!;
 assert.equal(adopted.status,kind==='failed'?'failed':'review_ready',JSON.stringify(adopted.error));assert.equal(adopted.review,undefined);assert.equal(calls.length,0);assert.notEqual(adopted.projectId,s.project.id);assert.notEqual(target.root,s.root);
 assert.deepEqual(await fs.readFile(path.join(adopted.worktreePath!,'app/index.js')),await fs.readFile(path.join(s.task.worktreePath!,'app/index.js')));
 assert.deepEqual(await inventory(s.root),original);assert.deepEqual(await inventory(s.project.realPath),project);assert.deepEqual(await inventory(s.captured.dataRoot),captured);
});
for(const fault of ['uuid','inode','path','mixed','invalid-capture','unsettled'] as const)test(`captured draft refuses ${fault} with unchanged bytes`,async()=>{
 const s=await source('review_ready',false),file=path.join(s.captured.dataRoot,sessions.agentSessionFile),runtime=JSON.parse(await fs.readFile(file,'utf8')),session=runtime.sessions.find((r:any)=>r.origin.taskId===s.task.id),origin=session.origin.dataRoot;
 if(fault==='uuid')origin.volume.uuid='BBBBBBBB-2222-4333-8444-555555555555';
 if(fault==='inode')origin.ino++;
 if(fault==='path')origin.path+='/different';
 if(fault==='mixed')delete origin.volume;
 if(fault==='unsettled')session.lifecycle='interrupted';
 if(fault==='invalid-capture')await fs.appendFile(path.join(s.captured.dataRoot,s.manifest.locations[0].bundle.path),'bad');
 else await fs.writeFile(file,JSON.stringify(runtime,null,2)+'\n');
 const before=await inventory(s.captured.dataRoot),original=await inventory(s.root);
 await assert.rejects(coding.prepareCapturedCodingSeed(s.captured.dataRoot,s.manifest.captureId,s.project.id,'refuse'));
 assert.deepEqual(await inventory(s.captured.dataRoot),before);assert.deepEqual(await inventory(s.root),original);
});
for(const renumber of [false,true])test(`legacy captured draft ${renumber?'refuses changed device':'same boot remains readable'}`,async()=>{
 const s=await source('review_ready',false,true);
 if(renumber){const file=path.join(s.captured.dataRoot,sessions.agentSessionFile),runtime=JSON.parse(await fs.readFile(file,'utf8'));runtime.sessions.find((r:any)=>r.origin.taskId===s.task.id).origin.dataRoot.dev+=2;await fs.writeFile(file,JSON.stringify(runtime,null,2)+'\n');}
 const before=await inventory(s.captured.dataRoot);
 const prepare=()=>coding.prepareCapturedCodingSeed(s.captured.dataRoot,s.manifest.captureId,s.project.id,'legacy');
 if(renumber)await assert.rejects(prepare(),/not positively settled/);else await(await prepare()).verify();
 assert.deepEqual(await inventory(s.captured.dataRoot),before);
});
