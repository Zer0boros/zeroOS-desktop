import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { coding, fixture, fs, home, permissions, responses } from './codingBuild.fixture.js';
import { decideBuildReadTool, decideBuildTool } from './codingToolPolicy.js';
const {createBuildToolBroker}=await import('./agentBroker.js');

after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});

test('the approved read tier allows known reads with access, asks for a folder grant, and denies other tools',()=>{
  for(const capability of ['coding.project.search','coding.draft.list','coding.draft.read','coding.draft.status','coding.draft.diff']){
    assert.equal(decideBuildReadTool(capability,true),'allow');
    assert.equal(decideBuildReadTool(capability,false),'ask');
  }
  for(const capability of ['coding.shell','coding.browser','coding.draft.write','coding.project.search.extra']){
    assert.equal(decideBuildReadTool(capability,true),'deny');
    assert.equal(decideBuildReadTool(capability,false),'deny');
  }
});

test('draft edits and sealed checks need the current grant and cannot cross tiers',async()=>{
  const scope={projectId:'synthetic-project',taskId:'synthetic-task',approvalScope:'synthetic-scope'};
  let approved=false, calls=0;
  const broker=createBuildToolBroker({...scope,hasCurrentGrant:()=>approved});
  const signal=new AbortController().signal;
  for(const capability of ['coding.draft.create','coding.draft.write','coding.draft.edit']){
    assert.equal(decideBuildTool(capability,true,'isolated-edits'),'allow');
    assert.equal(decideBuildTool(capability,false,'isolated-edits'),'ask');
    assert.equal(decideBuildTool(capability,true,'sealed-checks'),'deny');
  }
  assert.equal(decideBuildTool('coding.draft.run-check',true,'sealed-checks'),'allow');
  assert.equal(decideBuildTool('coding.draft.run-check',true,'approved-reads'),'deny');
  assert.equal(decideBuildTool('coding.shell',true,'sealed-checks'),'deny');
  const invoke=async()=>++calls;
  await assert.rejects(broker.editWorktree('EDIT',signal,invoke),/approval is required/);
  await assert.rejects(broker.runBoundCheck(signal,invoke),/approval is required/);
  assert.equal(calls,0);
  approved=true;
  assert.equal(await broker.editWorktree('EDIT',signal,invoke),1);
  await assert.rejects(broker.runBoundCheck(signal,async()=>{approved=false;return invoke();}),/approval is required/);
  assert.equal(calls,2);
});

test('the Build broker binds project scope and drops a read result when approval changes',async()=>{
  const f=await fixture();
  const project=(await coding.getCodingBuildCatalog()).projects.find(item=>item.id===f.project.id)!;
  assert.deepEqual(project.readTools,{tier:'approved-reads',decision:'allow',draftEdits:'allow',sealedChecks:'allow'});
  const scope={projectId:f.project.id,taskId:'synthetic-task',approvalScope:project.approvalScope!};
  const signal=new AbortController().signal;
  const request={query:'base',directory:'src',signal};
  const allowed=createBuildToolBroker({...scope,hasCurrentGrant:()=>true});
  assert.deepEqual((await allowed.searchProject(request)).hits.map(hit=>hit.path),['src/base.txt']);
  await assert.rejects(allowed.searchProject({...request,directory:'../outside'}),/outside|relative/);
  const blocked=createBuildToolBroker({...scope,hasCurrentGrant:()=>false});
  await assert.rejects(blocked.searchProject(request),/approval is required/);
  let checks=0;
  const expires=createBuildToolBroker({...scope,hasCurrentGrant:()=>++checks===1});
  await assert.rejects(expires.searchProject(request),/approval is required/);
  assert.equal(checks,2);
  await permissions.revokeProject(f.project.id);
  const revoked=(await coding.getCodingBuildCatalog()).projects.find(item=>item.id===f.project.id)!;
  assert.deepEqual(revoked.readTools,{tier:'approved-reads',decision:'ask',draftEdits:'ask',sealedChecks:'ask'});
});

test('worktree read callbacks are fenced before execution and after a grant change or Stop', async()=>{
  const scope={projectId:'synthetic-project',taskId:'synthetic-task',approvalScope:'synthetic-scope'};
  let approved=false;
  let calls=0;
  const broker=createBuildToolBroker({...scope,hasCurrentGrant:()=>approved});
  const controller=new AbortController();
  const execute=async()=>{calls++;return 'read output';};
  await assert.rejects(broker.readWorktree('LIST',controller.signal,execute),/approval is required/);
  assert.equal(calls,0);
  approved=true;
  assert.equal(await broker.readWorktree('LIST',controller.signal,execute),'read output');
  await assert.rejects(broker.readWorktree('READ',controller.signal,async()=>{approved=false;return execute();}),/approval is required/);
  approved=true;
  await assert.rejects(broker.readWorktree('READ',controller.signal,async()=>{controller.abort(new Error('Stopped'));return execute();}),/Stopped/);
  assert.equal(calls,3);
});

test('the normal Build journals all brokered reads and keeps the READ-before-EDIT binding', {timeout:90_000}, async()=>{
  const f=await fixture();
  responses.push(
    {action:'SEARCH',query:'base',directory:'src'},
    {actions:[{action:'LIST',path:'src'},{action:'READ',path:'src/base.txt',startLine:1,endLine:1}]},
    {action:'EDIT',path:'src/base.txt',search:'base',replace:'updated'},
    {action:'CREATE',path:'src/new.txt',text:'new file\n'},
    {action:'DRAFT_STATUS'},
    {action:'DRAFT_DIFF'},
    {action:'FINAL',summary:'done'},
  );
  const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Inspect this synthetic project and draft.'});
  assert.equal(task.status,'review_ready',JSON.stringify(task.error));
  assert.deepEqual(task.build!.steps.map(({action,outcome})=>[action,outcome]),[
    ['SEARCH','confirmed'],['LIST','confirmed'],['READ','confirmed'],['EDIT','confirmed'],['CREATE','confirmed'],
    ['DRAFT_STATUS','confirmed'],['DRAFT_DIFF','confirmed'],['FINAL','confirmed'],
  ]);
});
