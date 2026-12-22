import assert from 'node:assert/strict';
import {test} from 'node:test';
import {coding,permissions,fixture,fs,path,git,responses,home,controls,sessions} from './codingBuild.fixture.js';

async function setup(){
 const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'approved-'));
 const repo=path.join(parent,'calculator');await fs.mkdir(repo);await fs.writeFile(path.join(repo,'index.html'),'<p>before</p>\n');
 await git(repo,'init','-b','main');await git(repo,'add','index.html');await git(repo,'commit','-m','initial');
 assert.equal(typeof coding.scopedAccessControl,'function','scoped control must exist');
 const view=await coding.scopedAccessStatus();
 const location=await coding.scopedAccessControl({version:1,op:'allow',operationId:'allow',expectedPeRevision:view.peRevision,path:parent,kind:'recursive-parent',confirm:true});
 return {...f,parent,selected:repo,location};
}
async function enroll(f:Awaited<ReturnType<typeof setup>>,extra:Record<string,unknown>={}){
 const view=await coding.scopedAccessStatus();
 return coding.enrollScopedProject({version:1,path:f.selected,locationId:f.location.id,expectedPeRevision:view.peRevision,...extra});
}
test('one parent approval enrolls existing clean projects and root files Build under frozen v2 authority; saving stays manual',async()=>{
 const f=await setup(),project=await enroll(f);
 assert.deepEqual(project.allowedRoots,[]);assert.deepEqual(project.scope,{kind:'repository-tree',version:1});
 const again=await enroll(f);assert.equal(again.id,project.id);assert.deepEqual(again,project);
 assert.equal((await permissions.authorize('coding.task.create',project.id)).allowed,true);
 const tree=await coding.listProjectTree({projectId:project.id});assert.ok(tree.entries.some(e=>e.path==='index.html'));assert.ok(!tree.entries.some(e=>e.path==='.git'));
 responses.push({action:'LIST',path:'.'},{action:'READ',path:'index.html'},{action:'WRITE',path:'index.html',text:'<p>after</p>\n'},{action:'CREATE',path:'new/nested/note.txt',text:'new\n'},{action:'FINAL',summary:'Updated'});
 const task=await coding.createCodingBuildTask({projectId:project.id,prompt:'Update the app'});
 assert.equal(task.status,'review_ready',JSON.stringify(task.error));assert.equal(task.binding?.version,2);
 assert.equal(await fs.readFile(path.join(f.selected,'index.html'),'utf8'),'<p>before</p>\n');assert.equal(task.savedVersion,undefined);
 const runtime=await sessions.validateAgentSessions(f.root);assert.equal((runtime!.sessions[0].envelope.capabilities[0] as {version:number}).version,2);
 const approved=await coding.reviewTask(task.id,'approve','',task.binding!.digest,true);assert.equal(approved.status,'approved');
 await permissions.revokeProject(project.id);
 await assert.rejects(coding.mergeTask(task.id,task.binding!.digest));
 assert.equal(await fs.readFile(path.join(f.selected,'index.html'),'utf8'),'<p>before</p>\n');
 await assert.rejects(enroll(f),/reallow|revoked|Settle/i);
});
test('scope refuses sibling, symlink, Git-common escape and dirty projects without grants',async()=>{
 const f=await setup();
 await assert.rejects(enroll({...f,selected:f.repo}),/scope|outside/i);
 const alias=path.join(f.parent,'alias');await fs.symlink(f.selected,alias);await assert.rejects(enroll({...f,selected:alias}),/canonical|symlink/i);
 const external=path.join(f.parent,'linked');await git(f.repo,'worktree','add','-b','linked',external);await assert.rejects(enroll({...f,selected:external}),/common|scope|outside/i);
 await fs.writeFile(path.join(f.selected,'index.html'),'dirty');await assert.rejects(enroll(f),/clean|changed/i);
 assert.equal((await coding.scopedAccessStatus()).bindings.length,0);
});
test('revocation fences held generation and parent reallow never revives child authority',async()=>{
 const f=await setup(),p=await enroll(f);let release!:()=>void;
 controls.hold=()=>new Promise<void>(r=>{release=r;});responses.push({action:'WRITE',path:'index.html',text:'bad\n'});
 const pending=coding.createCodingBuildTask({projectId:p.id,prompt:'Update'});while(!release)await new Promise(r=>setTimeout(r,5));
 await coding.scopedAccessControl({version:1,op:'revoke',locationId:f.location.id,expectedPeRevision:(await coding.scopedAccessStatus()).peRevision});
 release();controls.hold=undefined;const task=await pending;assert.notEqual(task.status,'review_ready');assert.equal(await fs.readFile(path.join(f.selected,'index.html'),'utf8'),'<p>before</p>\n');
 assert.equal((await permissions.authorize('coding.task.create',p.id)).allowed,false);
 await coding.scopedAccessControl({version:1,op:'allow',operationId:'reallow',expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,path:f.parent,kind:'recursive-parent',confirm:true});
 assert.equal((await permissions.authorize('coding.task.create',p.id)).allowed,false);await assert.rejects(enroll(f),/revoked|reallow/i);
});

test('manual scoped Apply remains exact human approval, explicit local commit and no standing save',async()=>{
 const f=await setup(),p=await enroll(f),head=await git(f.selected,'rev-parse','HEAD');
 responses.push({action:'WRITE',path:'index.html',text:'<p>human</p>\n'},{action:'FINAL',summary:'Done'});
 const task=await coding.createCodingBuildTask({projectId:p.id,prompt:'Update'});assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 await assert.rejects(coding.mergeTask(task.id,task.binding!.digest),/human approval/i);
 const approved=await coding.reviewTask(task.id,'approve','',task.binding!.digest,true);const merged=await coding.mergeTask(task.id,approved.binding!.digest);assert.equal(merged.status,'merged',JSON.stringify(merged.error));
 assert.equal(await fs.readFile(path.join(f.selected,'index.html'),'utf8'),'<p>human</p>\n');assert.equal(merged.savedVersion?.parent,head);assert.equal(await git(f.selected,'rev-parse','HEAD'),merged.savedVersion?.commit);assert.equal(merged.build?.version===5?merged.build.saveIntent:undefined,null);
});
test('closed PE6 and project v2 persist alongside legacy grants; scope replacement never widens historical tasks',async()=>{
 const f=await setup(),p=await enroll(f);const file=path.join(f.root,'permissions/store.json'),before=JSON.parse(await fs.readFile(file,'utf8'));
 assert.equal(before.schemaVersion,6);assert.throws(()=>permissions.scopedGrant(before,p.id,{...before.scopedLocations[0].dataRoot,ino:before.scopedLocations[0].dataRoot.ino+1}),/root|scope/i);assert.deepEqual(before.grants.find((g:{projectId:string})=>g.projectId===f.project.id).allowedRoots,['src']);
 assert.throws(()=>permissions.parsePermissionStore({...before,extra:true}));assert.throws(()=>permissions.parsePermissionStore({...before,scopedBindings:before.scopedBindings.map((b:object)=>({...b,scope:{version:1,kind:'full-access'}}))}));
 await permissions.grantProject({projectId:f.project.id,path:f.repo,allowedRoots:['src']});assert.equal(JSON.parse(await fs.readFile(file,'utf8')).schemaVersion,6);
 await assert.rejects(permissions.grantProject({projectId:p.id,path:f.selected,allowedRoots:['src']}),/scoped/i);
 const oldCode=await fs.readFile(path.join(f.root,'coding/store.json'),'utf8');assert.equal(coding.parseCodingStore(JSON.parse(oldCode)).projects.find(x=>x.id===p.id)?.version,2);
 const state=await coding.scopedAccessStatus();assert.equal(state.bindings.length,1);
 const full={...before,scopedBindings:Array.from({length:1024},(_,i)=>({...before.scopedBindings[0],id:'bind_capacity_'+i,projectId:'proj_capacity_'+i}))};permissions.parsePermissionStore(full);
 permissions.parsePermissionStore({...full,scopedLocations:full.scopedLocations.map((l:object)=>({...l,revokedAt:Date.now()})),scopedBindings:full.scopedBindings.map((b:object)=>({...b,revokedAt:Date.now()}))});
 assert.throws(()=>permissions.parsePermissionStore({...full,scopedBindings:[...full.scopedBindings,{...full.scopedBindings[0],id:'bind_overflow',projectId:'proj_overflow'}]}),/capacity/i);
 await assert.rejects(coding.scopedAccessControl({version:1,op:'allow',operationId:'overlap',expectedPeRevision:state.peRevision,path:f.selected,kind:'recursive-parent',confirm:true}),/overlap/i);
});
test('revocation after a temporary Apply file opens fences primary publication',async t=>{
 const f=await setup(),p=await enroll(f);responses.push({action:'WRITE',path:'index.html',text:'<p>must not publish</p>\n'},{action:'FINAL',summary:'Done'});
 const task=await coding.createCodingBuildTask({projectId:p.id,prompt:'Update'});assert.equal(task.status,'review_ready');await coding.reviewTask(task.id,'approve','',task.binding!.digest,true);
 const {applyHelperHooks}=await import('./codingApplyHelper.js');
 let hit=false;
 t.after(()=>{delete applyHelperHooks.at;});
 applyHelperHooks.at=async event=>{
  if(hit||event.when!=='before'||event.op!=='place'||event.name!=='index.html')return;
  const temps=(await fs.readdir(f.selected)).filter(name=>name.startsWith('.zeroos-apply-'));
  assert.equal(temps.length,1);
  await permissions.revokeProject(p.id);
  hit=true;
 };
 await assert.rejects(coding.mergeTask(task.id,task.binding!.digest));assert.equal(hit,true);assert.equal(await fs.readFile(path.join(f.selected,'index.html'),'utf8'),'<p>before</p>\n');
 assert.deepEqual((await fs.readdir(f.selected)).filter(name=>name.startsWith('.zeroos-apply-')),[]);
});
test('PE5 option 1b remains usable after adding PE6 scope, and external sources stay excluded from managed capture',async()=>{
 const f=await fixture();const {enable,chat,turn,script}=await import('./managedAutoSave.fixture.js');await enable('coexist');
 const before=JSON.parse(await fs.readFile(path.join(f.root,'permissions/store.json'),'utf8'));
 const parent=await fs.mkdtemp(path.join(home,'separate-'));await coding.scopedAccessControl({version:1,op:'allow',operationId:'coexist',expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,path:parent,kind:'recursive-parent',confirm:true});
 const pe=JSON.parse(await fs.readFile(path.join(f.root,'permissions/store.json'),'utf8'));assert.equal(pe.schemaVersion,6);assert.deepEqual(pe.autoSaveConsents,before.autoSaveConsents);
 const id=await chat('legacy-after-pe6'),{issued}=await turn(id,'legacy-after-pe6');script('<p>draft</p>\n');const task=await coding.submitConversationCodingTask(issued.reservation,false);assert.equal(task.status,'review_ready',JSON.stringify(task.error));assert.notEqual(task.build?.version,4,'zer0a-gates: the legacy consent is inert; the draft waits for Review');assert.equal(task.savedVersion??null,null);
 const deps=await coding.describeManagedDependencies();await deps.verify();
});
test('branch drift during held scoped generation refuses even when HEAD commit is unchanged',async()=>{
 const f=await setup(),p=await enroll(f);let release!:()=>void;controls.hold=()=>new Promise<void>(r=>{release=r;});responses.push({action:'WRITE',path:'index.html',text:'<p>wrong branch</p>\n'},{action:'FINAL',summary:'Done'});
 const pending=coding.createCodingBuildTask({projectId:p.id,prompt:'Update'});while(!release)await new Promise(r=>setTimeout(r,5));await git(f.selected,'switch','-c','other');release();controls.hold=undefined;
 const task=await pending;assert.notEqual(task.status,'review_ready');assert.equal(await fs.readFile(path.join(f.selected,'index.html'),'utf8'),'<p>before</p>\n');
});
test('legacy revoked project is visibly denied and can only enroll with explicit reallow',async()=>{
 const f=await setup();const old=await coding.registerProject({path:f.selected,allowedRoots:['index.html']});await permissions.grantProject({projectId:old.id,path:f.selected,allowedRoots:['index.html']});await permissions.revokeProject(old.id);
 const state=await coding.scopedAccessStatus();assert.ok(state.revokedProjectIds.includes(old.id));await assert.rejects(enroll(f),/revoked|reallow/i);
 const next=await enroll(f,{reallow:true});assert.equal(next.id,old.id);assert.equal((await permissions.authorize('coding.task.create',old.id)).allowed,true);
});
