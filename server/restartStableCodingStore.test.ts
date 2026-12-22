import assert from 'node:assert/strict';
import {test,after,afterEach,mock} from 'node:test';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import * as workspaceForms from './codingWorkspaceForms.js';
const limits = { ...workspaceForms.WORKSPACE_LIMITS, storeBytes: Number(workspaceForms.WORKSPACE_LIMITS.storeBytes) };
mock.module(new URL('./codingWorkspaceForms.ts',import.meta.url).href,{namedExports:{...workspaceForms,WORKSPACE_LIMITS:limits}});
const {coding,permissions,fixture,fs,path,git,home,responses}=await import('./codingBuild.fixture.js');
import * as identity from './fsIdentity.js';
import {simulateRootDataVolume,SIMULATED_UUID} from './fsIdentity.fixture.js';
import {parseCodingCandidateGrant} from './agentSessionContracts.js';
import {parseScopedBinding} from '../shared/contracts/scopedAccess.js';
import {rootIdentity} from './lifecycleStoreIO.js';
const {enable,chat,turn,script}=await import('./managedAutoSave.fixture.js');
const exec=promisify(execFile);
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
afterEach(()=>identity.setVolumeSourceForTesting(undefined));

/** Run 3 (coding-store amendment): task.binding.repository and project.buildCreated.repository use the
 * Run 2 optional volume contract. Simulated earlier boot = every persisted device number differs. */
const sha=(v:string)=>createHash('sha256').update(v).digest('hex');
const walk=(v:unknown,d:number):unknown=>Array.isArray(v)?v.map(x=>walk(x,d)):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,['dev','device','commonDevice'].includes(k)&&typeof x==='number'?x+d:walk(x,d)])):v;
const codingFile=(root:string)=>path.join(root,'coding/store.json'),peFile=(root:string)=>path.join(root,'permissions/store.json');
/** Earlier-boot PE and coding store; binding digests recomputed with the owner's formula, as a genuine
 * earlier-boot record has them. Returns the new digest of each bound task. */
async function renumberBoot(root:string,d=2){
 await fs.writeFile(peFile(root),JSON.stringify(walk(JSON.parse(await fs.readFile(peFile(root),'utf8')),d),null,2)+'\n');
 const s=walk(JSON.parse(await fs.readFile(codingFile(root),'utf8')),d) as {tasks:{id:string;binding?:{digest:string}}[]},digests:Record<string,string>={};
 // Review and save-attempt digests are the binding digest itself, so they carry the earlier-boot value too.
 s.tasks=s.tasks.map(t=>{if(!t.binding)return t;const {digest:old,...value}=t.binding,next=digests[t.id]=sha(JSON.stringify(value));return JSON.parse(JSON.stringify(t).replaceAll(old,next));});
 await fs.writeFile(codingFile(root),JSON.stringify(s,null,2)+'\n');return digests;
}
const bytes=async(root:string)=>Promise.all([fs.readFile(peFile(root),'utf8'),fs.readFile(codingFile(root),'utf8')]);
const record=async(root:string,taskId:string)=>JSON.parse(await fs.readFile(codingFile(root),'utf8')).tasks.find((t:{id:string})=>t.id===taskId);
const pe=async()=>(await coding.scopedAccessStatus()).peRevision;
async function scopedProject(key:string){
 const parent=await fs.mkdtemp(path.join(home,key+'-')),repo=path.join(parent,'app');await fs.mkdir(repo);await fs.writeFile(path.join(repo,'index.html'),'<p>x</p>\n');
 await git(repo,'init','-b','main');await git(repo,'add','index.html');await git(repo,'commit','-m','initial');
 const location=await coding.scopedAccessControl({version:1,op:'allow',operationId:key,expectedPeRevision:await pe(),path:parent,kind:'recursive-parent',confirm:true});
 const project=await coding.enrollScopedProject({version:1,path:repo,locationId:location.id,expectedPeRevision:await pe()});
 return {parent,repo,location,project,file:'index.html'};
}
async function managedProject(key:string){
 const parent=await fs.mkdtemp(path.join(home,key+'-'));
 const area=(await coding.managedAreaControl({version:2,operationId:key,op:'allow',parent:{path:parent},makeDefault:true,expectedPeRevision:(await permissions.readManagedArea()).peRevision??0})).area;
 const project=await coding.allocateManagedLocation({area,access:'user',conversationId:key},async p=>p);
 return {parent,repo:project.realPath,project,file:'app/index.html'};
}
async function build(projectId:string,file:string,text:string){
 responses.push({action:'WRITE',path:file,text},{action:'FINAL',summary:'u'});
 const task=await coding.createCodingBuildTask({projectId,prompt:'Update the app page'});
 assert.equal(task.status,'review_ready',JSON.stringify(task.error));return task;
}

test('record comparison: v1 pair exact, v2 pair ignores only the boot-scoped device, mixed pair refuses',()=>{
 const v1={path:'/a',device:5,inode:7,commonPath:'/a/.git',commonDevice:5,commonInode:8},volume={kind:'root-data' as const,uuid:SIMULATED_UUID},v2={...v1,volume};
 const same=identity.sameRecordedRepository;assert.equal(typeof same,'function');
 assert.equal(same(v1,{...v1}),true);assert.equal(same(v1,{...v1,device:6}),false,'v1 stays boot-scoped');
 assert.equal(same(v2,{...v2,device:9,commonDevice:9}),true,'earlier-boot v2 record');
 for(const other of [{...v2,inode:70},{...v2,commonInode:80},{...v2,path:'/b'},{...v2,commonPath:'/b/.git'},{...v2,volume:{kind:'root-data' as const,uuid:'BBBBBBBB-2222-4333-8444-555555555555'}}])assert.equal(same(v2,other),false);
 assert.equal(same(v1,v2),false,'mixed');assert.equal(same(v2,v1),false,'mixed');
});

test('A: scoped approval made before renumbering admits a new Build after it; mixed binding forms refuse',async()=>{
 simulateRootDataVolume();const f=await fixture(),s=await scopedProject('a');
 await renumberBoot(f.root);
 assert.equal((await permissions.authorize('coding.task.create',s.project.id)).allowed,true);
 const task=await build(s.project.id,s.file,'<p>y</p>\n');
 const stored=await record(f.root,task.id);
 assert.equal(stored.binding.version,2);assert.deepEqual(stored.binding.repository.volume,{kind:'root-data',uuid:SIMULATED_UUID});
 assert.notEqual(stored.binding.scopedBinding.repository.device,stored.binding.repository.device,'binding PE record is from the earlier boot');
 // Admission parser: earlier-boot binding vs current capture passes; a mixed v1/v2 pair refuses.
 const binding=parseScopedBinding(stored.binding.scopedBinding),current=identity.stableRepository(stored.binding.repository);
 const grant={capability:'coding.task.candidate',operation:'generate',version:2,policyRef:'coding.task.create',taskId:'task_00000000-0000-4000-8000-000000000003',projectId:s.project.id,submission:{version:1,sha256:'a'.repeat(64)},repository:current,projectPath:s.repo,roots:[],approvalScope:'b'.repeat(64),grantedAt:binding.grantedAt,worktreePath:path.join(f.root,'.zeroos/coding-worktrees/task_00000000-0000-4000-8000-000000000003'),scopedBinding:binding};
 parseCodingCandidateGrant(grant);
 const {volume:_v,...plain}=current;
 assert.throws(()=>parseCodingCandidateGrant({...grant,repository:plain}),/scoped binding mismatch/);
 const {volume:_w,...legacy}=binding.repository;
 assert.throws(()=>parseCodingCandidateGrant({...grant,scopedBinding:{...binding,repository:legacy}}),/scoped binding mismatch/);
 assert.throws(()=>parseCodingCandidateGrant({...grant,repository:{...current,inode:current.inode+1}}),/scoped binding mismatch/);
});

for(const kind of ['managed','scoped'] as const)test(`${kind} candidate bound before renumbering: inspection, Review and Apply with its digests${kind==='scoped'?' and local version':''}`,async()=>{
 simulateRootDataVolume();const f=await fixture(),p=kind==='managed'?await managedProject('c'):await scopedProject('d');
 const task=await build(p.project.id,p.file,'<p>w</p>\n'),before=await record(f.root,task.id);
 assert.deepEqual(before.binding.repository.volume,{kind:'root-data',uuid:SIMULATED_UUID});
 if(kind==='managed')assert.deepEqual(JSON.parse(await fs.readFile(codingFile(f.root),'utf8')).projects.find((x:{id:string})=>x.id===p.project.id).buildCreated.repository.volume,{kind:'root-data',uuid:SIMULATED_UUID});
 const digest=(await renumberBoot(f.root))[task.id]!;assert.notEqual(digest,before.binding.digest);
 if(kind==='managed'){
  const root=await rootIdentity((await (await import('./config.js')).readConfig()).dataRoot);
  const scope=await coding.prepareCandidateInspection(root,{taskId:task.id,projectId:p.project.id,bindingDigest:digest},async()=>{});
  assert.equal(scope.bindingDigest,digest);assert.deepEqual(scope.repository.volume,{kind:'root-data',uuid:SIMULATED_UUID});
  assert.equal((await coding.readCandidateInspection(scope,async()=>{})).review,task.diff);
 }
 const approved=await coding.reviewTask(task.id,'approve','',digest,kind==='scoped');
 assert.equal(approved.status,'approved');assert.equal(approved.review?.candidateDigest,digest);
 const merged=await coding.mergeTask(task.id,digest);
 assert.equal(merged.status,'merged',JSON.stringify(merged.error));
 assert.equal(await fs.readFile(path.join(p.repo,p.file),'utf8'),'<p>w</p>\n');
 if(kind==='scoped'){assert.ok(merged.savedVersion,'explicit local version');assert.equal(await git(p.repo,'rev-parse','HEAD'),merged.savedVersion!.commit);assert.equal(await git(p.repo,'status','--porcelain'),'');}
 assert.equal((await record(f.root,task.id)).binding.digest,digest,'binding never rewritten');
});

test('ZER0-created folder: reviewed saving after renumbering through the conversation Build flow',async()=>{
 simulateRootDataVolume();const f=await fixture();await enable('e');const id=await chat('e-chat');
 const {project,issued}=await turn(id,'e1');script('<p>one</p>\n');
 const applyReviewed=async(task:Awaited<ReturnType<typeof coding.submitConversationCodingTask>>)=>{
  assert.equal(task.status,'review_ready',JSON.stringify(task.error));
  assert.equal(task.savedVersion??null,null);
  assert.notEqual(task.build?.version,4);
  const before=await git(project.realPath,'rev-parse','HEAD');
  await assert.rejects(coding.mergeTask(task.id,task.binding!.digest),/approv/i);
  assert.equal(await git(project.realPath,'rev-parse','HEAD'),before);
  const approved=await coding.reviewTask(task.id,'approve','',task.binding!.digest);
  return coding.mergeTask(task.id,approved.binding!.digest);
 };
 const first=await applyReviewed(await coding.submitConversationCodingTask(issued.reservation,false));
 assert.equal(first.status,'merged',JSON.stringify(first.error));
 await renumberBoot(f.root);
 const second=await turn(id,'e2',project);responses.push({action:'READ',path:'app/index.html'},{action:'EDIT',path:'app/index.html',search:'one',replace:'two'},{action:'FINAL',summary:'done'});
 const revised=await applyReviewed(await coding.submitConversationCodingTask(second.issued.reservation,false));
 assert.equal(revised.status,'merged',JSON.stringify(revised.error));
 assert.equal(revised.review?.candidateDigest,revised.binding!.digest);
 assert.equal(revised.savedVersion?.parent,first.savedVersion!.commit);
 assert.equal(await fs.readFile(path.join(project.realPath,'app/index.html'),'utf8'),'<p>two</p>\n');
 assert.equal(await git(project.realPath,'rev-parse','HEAD'),revised.savedVersion!.commit);
});

test('legacy v1 binding and provenance keep exact semantics, are never upgraded and refuse after renumbering',async()=>{
 identity.setVolumeSourceForTesting(null);const f=await fixture(),p=await managedProject('l');
 const first=await build(p.project.id,p.file,'<p>l1</p>\n');
 const provenance=()=>fs.readFile(codingFile(f.root),'utf8').then(t=>JSON.parse(t).projects.find((x:{id:string})=>x.id===p.project.id).buildCreated);
 assert.equal((await provenance()).repository.volume,undefined);assert.equal((await record(f.root,first.id)).binding.repository.volume,undefined);
 simulateRootDataVolume();
 assert.equal((await coding.reviewTask(first.id,'approve','',first.binding!.digest)).status,'approved','same boot: legacy unchanged');
 assert.equal((await coding.mergeTask(first.id,first.binding!.digest)).status,'merged');
 assert.equal((await provenance()).repository.volume,undefined,'never upgraded');
 identity.setVolumeSourceForTesting(null);const second=await build(p.project.id,p.file,'<p>l2</p>\n');simulateRootDataVolume();
 const digest=(await renumberBoot(f.root))[second.id]!,head=await git(p.repo,'rev-parse','HEAD'),[peBytes]=await bytes(f.root),bound=(await record(f.root,second.id)).binding,origin=await provenance();
 await assert.rejects(coding.reviewTask(second.id,'approve','',digest),/fresh candidate/i);
 await assert.rejects(coding.mergeTask(second.id,digest));
 assert.equal((await bytes(f.root))[0],peBytes,'PE never rewritten');assert.deepEqual((await record(f.root,second.id)).binding,bound,'binding never upgraded');
 assert.deepEqual(await provenance(),origin,'provenance never upgraded');assert.equal(await git(p.repo,'rev-parse','HEAD'),head);
 assert.equal((await record(f.root,second.id)).status,'failed','the refused stale candidate is consumed (existing behaviour)');
});

test('v2 candidate refuses another volume, no helper, replacement, mount-over and revoked scope after renumbering',async()=>{
 const f=await fixture();simulateRootDataVolume();const s=await scopedProject('n');let n=0;
 const candidate=async()=>{simulateRootDataVolume();const task=await build(s.project.id,s.file,`<p>n${++n}</p>\n`);return {task,digest:(await renumberBoot(f.root))[task.id]!};};
 const refused=async(c:{task:{id:string};digest:string},why:string,action=()=>coding.reviewTask(c.task.id,'approve','',c.digest,true))=>{
  const head=await git(s.repo,'rev-parse','HEAD'),[peBytes]=await bytes(f.root),bound=(await record(f.root,c.task.id)).binding;
  await assert.rejects(action(),Error,why);
  assert.equal((await bytes(f.root))[0],peBytes,why);assert.deepEqual((await record(f.root,c.task.id)).binding,bound,why);
  assert.equal(await git(s.repo,'rev-parse','HEAD'),head,why);assert.equal(await fs.readFile(path.join(s.repo,'index.html'),'utf8'),'<p>x</p>\n',why);
 };
 let c=await candidate();simulateRootDataVolume({uuid:'BBBBBBBB-2222-4333-8444-555555555555'});await refused(c,'another Data volume');
 c=await candidate();identity.setVolumeSourceForTesting(null);await refused(c,'no verified helper');
 c=await candidate();await fs.rename(s.repo,s.repo+'.old');await fs.mkdir(s.repo);await git(s.repo,'init','-b','main');
 await assert.rejects(coding.reviewTask(c.task.id,'approve','',c.digest,true),Error,'replacement');
 await fs.rm(s.repo,{recursive:true});await fs.rename(s.repo+'.old',s.repo);
 // Mount-over/clone: same path, inode and UUID, but the current device is not this boot's verified Data volume.
 c=await candidate();const now=(await fs.lstat(s.repo)).dev,bound=(await record(f.root,c.task.id)).binding.repository;
 assert.equal(identity.sameRepositoryObserved(bound,{path:bound.path,device:now+10,inode:bound.inode,commonPath:bound.commonPath,commonDevice:now+10,commonInode:bound.commonInode}),false,'mount-over (other current device) refuses');
 assert.equal((await coding.reviewTask(c.task.id,'approve','',c.digest,true)).status,'approved','restored folder is accepted');
 await coding.scopedAccessControl({version:1,op:'revoke',locationId:s.location.id,expectedPeRevision:await pe()});
 await refused(c,'revoked scope',()=>coding.mergeTask(c.task.id,c.digest));
});

test('Coding v6: closed wire envelope, legacy content versions, encoded capacity and canonical publication',async()=>{
 simulateRootDataVolume();const f=await fixture(),p=await managedProject('wire');
 const task=await build(p.project.id,p.file,'<p>wire</p>\n');
 const wire=JSON.parse(await fs.readFile(codingFile(f.root),'utf8'));
 assert.equal(wire.schemaVersion,6);assert.equal(wire.contentVersion,1);
 assert.equal(coding.parseCodingStore(wire).schemaVersion,1);
 const {contentVersion:_c,...legacyForward}=wire;
 assert.throws(()=>coding.parseCodingStore({...legacyForward,schemaVersion:1}),/requires Coding v6/);
 for(const invalid of [{...wire,contentVersion:6},{...wire,extra:true},{...wire,contentVersion:undefined},{...wire,projects:[],tasks:[]}])assert.throws(()=>coding.parseCodingStore(invalid));
 const {emptyWorkspaceFields}=workspaceForms;
 const {emptyCallerFields}=await import('./codingCallerForms.js');
 for(const version of [1,2,3,4,5] as const){
  const payload={...coding.parseCodingStore(wire),schemaVersion:version,...(version>=2?emptyWorkspaceFields():{}),...(version>=3?{recoverySlots:[],resolutions:[]}:{}),...(version>=4?{threadExpiry:null}:{}),...(version===5?{caller:emptyCallerFields()}: {})};
  const encoded=coding.encodeCodingStore(payload);
  assert.equal(encoded.schemaVersion,6);assert.equal(encoded.contentVersion,version);
  const parsed=coding.parseCodingStore(encoded);assert.equal(parsed.schemaVersion,version);
  if(version===5){
   const {openProductSource}=await import('./codingProductSource.js');
   const pe={schemaVersion:3,principal:'local-owner',grants:[],workspaceGrants:[],callerGrants:[],callerDecisions:[],revision:0,savedAt:1};
   const source=await openProductSource(f.root,{identity:rootIdentity,readBytes:async(_root,relative)=>relative==='coding/store.json'?Buffer.from(JSON.stringify(encoded)):relative==='permissions/store.json'?Buffer.from(JSON.stringify(pe)):null});
   assert.equal(source.code.schemaVersion,5,'v6 does not deactivate caller product reads');await source.finish();
  }
  assert.deepEqual(parsed.tasks.find(t=>t.id===task.id)?.binding,task.binding,'no digest or binding rewrite');
  assert.deepEqual(coding.encodeCodingStore(parsed),encoded,'exact round trip');
  const legacy={...payload,projects:[],tasks:[]};
  assert.equal(JSON.stringify(coding.encodeCodingStore(legacy)),JSON.stringify(legacy),'legacy wire unchanged');
  assert.equal(coding.parseCodingStore(legacy).schemaVersion,version);
  if(version>=2){
   const limit=limits.storeBytes;
   try{limits.storeBytes=Buffer.byteLength(JSON.stringify(payload,null,2)+'\n');assert.throws(()=>coding.parseCodingStore(encoded),/capacity/,'forward envelope overhead counts');}finally{limits.storeBytes=limit;}
   await fs.writeFile(codingFile(f.root),JSON.stringify(encoded,null,2)+'\n');
   const before=await fs.readFile(codingFile(f.root),'utf8');
   assert.equal((await coding.readCodingWorkspaceStore(f.root)).schemaVersion,version);
   assert.equal(await fs.readFile(codingFile(f.root),'utf8'),before,'load has no write effect');
   await coding.mutateCodingWorkspaceStore(f.root,()=>{},'prospective');
   const saved=JSON.parse(await fs.readFile(codingFile(f.root),'utf8'));
   assert.equal(saved.schemaVersion,6);assert.equal(saved.contentVersion,version);
   assert.equal(coding.parseCodingStore(saved).tasks.find(t=>t.id===task.id)?.status,'review_ready');
   if(version>=3)await (await import('./codingWorkspaceRecovery.js')).validateWorkspaceRecoveryBindings(f.root,await coding.readCodingWorkspaceStore(f.root) as Parameters<typeof import('./codingWorkspaceRecovery.js').validateWorkspaceRecoveryBindings>[1],true);
  }
 }
});

for (const oldCommit of ['7842d329f6684a8d9eaf7dcc1ac1b82261c66e59','96b3e68dd134826ea06a03edc26e1acbbc6b51fc']) test(`old executable ${oldCommit.slice(0,7)} refuses forward Coding on load with no durable changes`,async()=>{
 const old=await fs.mkdtemp(path.join(home,'old-source-')),archive=path.join(old,'source.tar');
 await exec('/usr/bin/git',['archive','--format=tar','-o',archive,oldCommit],{cwd:process.cwd()});
 await exec('/usr/bin/tar',['-xf',archive,'-C',old]);await fs.symlink(await fs.realpath('node_modules'),path.join(old,'node_modules'));
 const child=path.join(old,'check.mjs');await fs.writeFile(child,`
 import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import {createHash} from 'node:crypto';import {mock} from 'node:test';import {execFileSync} from 'node:child_process';
 mock.module(new URL('./server/supervisor.ts',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'})}});
 const coding=await import('./server/codingAgent.ts');const c=JSON.parse(process.env.CASE);
 const files=[c.pe,c.coding],before=await Promise.all(files.map(p=>fs.readFile(p))),head=()=>execFileSync('/usr/bin/git',['-C',c.repo,'rev-parse','HEAD'],{encoding:'utf8'});const h=head();
 const stored=JSON.parse(before[1]);assert.equal(stored.tasks.find(t=>t.id===c.task).status,'review_ready');
 async function inventory(root){const out={};async function visit(dir){for(const name of (await fs.readdir(dir)).sort()){const p=path.join(dir,name),st=await fs.lstat(p);if(st.isSymbolicLink())out[p]='link:'+await fs.readlink(p);else if(st.isDirectory())await visit(p);else if(st.isFile())out[p]=createHash('sha256').update(await fs.readFile(p)).digest('hex');}}await visit(root);return out;}
 const roots=[path.dirname(path.dirname(c.coding)),c.repo],snapshots=await Promise.all(roots.map(inventory));
 assert.throws(()=>coding.parseCodingStore(stored),/schema is unsupported/);
 assert.equal(stored.schemaVersion,6);

 await assert.rejects(coding.reviewTask(c.task,'approve','',c.digest,c.local));await assert.rejects(coding.mergeTask(c.task,c.digest));
 for(let i=0;i<files.length;i++)assert.deepEqual(await fs.readFile(files[i]),before[i]);assert.equal(head(),h);
 assert.deepEqual(await Promise.all(roots.map(inventory)),snapshots,'all synthetic durable bytes, project files and Git index unchanged');console.log('old refused unchanged: '+JSON.stringify({reader:process.env.OLD_COMMIT,provenance:c.provenance,status:stored.tasks.find(t=>t.id===c.task).status,files:snapshots.map(s=>Object.keys(s).length)}));
 `);
 const run=async(c:Record<string,unknown>)=>(await exec(process.execPath,['--experimental-test-module-mocks','--import','tsx',child],{cwd:old,env:{...process.env,HOME:home,CASE:JSON.stringify(c),OLD_COMMIT:oldCommit}})).stdout;
 // Binding-only case first: this is the confirmed old-reader load/mutation defect.
 identity.setVolumeSourceForTesting(null);let f=await fixture();const l=await managedProject('ol');simulateRootDataVolume();
 const lt=await build(l.project.id,l.file,'<p>o</p>\n');assert.equal((await record(f.root,lt.id)).binding.repository.volume?.kind,'root-data');
 console.log(await run({pe:peFile(f.root),coding:codingFile(f.root),repo:l.repo,task:lt.id,digest:lt.binding!.digest,local:false,provenance:false}));
 simulateRootDataVolume();f=await fixture();const m=await managedProject('om'),mt=await build(m.project.id,m.file,'<p>o</p>\n');
 console.log(await run({pe:peFile(f.root),coding:codingFile(f.root),repo:m.repo,task:mt.id,digest:mt.binding!.digest,local:false,provenance:true}));
});
