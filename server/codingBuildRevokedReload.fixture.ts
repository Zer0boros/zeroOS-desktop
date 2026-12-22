/** Fresh-process half of the opt-in native qualification. Only a synthetic
 * shared home created by codingBuild.fixture is accepted. */
import assert from 'node:assert/strict';
import type { BuildRun } from './codingBuild.js';
import { mock } from 'node:test';
import { coding, config, fs, git, home, path } from './codingBuild.fixture.js';
import { producer } from './codingBuildRun.fixture.js';
assert.ok(process.env.ZEROOS_BUILD_FIXTURE_HOME && producer);
const taskId = process.argv[2];
const before = await coding.listStatus();
const task = before.tasks.find(row => row.id === taskId);
assert.equal(task?.status, 'cancelled');
const old = task.build?.runs?.find(row => row.argv[0] === '--test');
assert.equal(old?.state, 'running');
assert.equal(old.result, undefined);
assert.ok(old.bundle.startsWith(home + '/') && old.producer.incarnation !== producer.incarnation);
const project = before.projects.find(row => row.id === task.projectId)!;
assert.ok(project.realPath.startsWith(home + '/'));
const base = await git(project.realPath, 'rev-parse', 'HEAD');
const receipt = path.join(old.bundle, 'control/receipt.json');
const retained = await fs.stat(receipt);
await assert.rejects(coding.getCodingBuildTaskPage(taskId), /authority unavailable/);
const allowed = await coding.scopedAccessControl({version:1,op:'allow',operationId:'historical-return',
  expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,path:project.realPath,kind:'exact-project',confirm:true});
const revision = (await coding.scopedAccessStatus()).peRevision;
const selection = {version:1,path:project.realPath,locationId:allowed.id,expectedPeRevision:revision};
await assert.rejects(coding.enrollScopedProject({...selection,expectedPeRevision:revision-1,reallow:true}), /stale/);
await assert.rejects(coding.enrollScopedProject(selection), /Settle existing/);
await git(project.realPath,'switch','-c','different');
await assert.rejects(coding.enrollScopedProject({...selection,reallow:true}), /named branch changed/);
await git(project.realPath,'switch','main');
assert.equal((await coding.listStatus()).tasks.find(row=>row.id===taskId)?.build?.runs?.find(row=>row.id===old.id)?.state,'running');
const root=(await config.readConfig()).dataRoot;
assert.ok(root.startsWith(home+'/'));
const storePath=path.join(root,'coding/store.json'), oldStore=await fs.readFile(storePath);
const originalOpen=fs.open.bind(fs);
let revokedWhileWriting=false;
const hook=mock.method(fs,'open',async (...args:Parameters<typeof fs.open>)=>{
  if (!revokedWhileWriting && String(args[0]).startsWith(storePath+'.tmp-')) {
    revokedWhileWriting=true;
    await coding.scopedAccessControl({version:1,op:'revoke',locationId:allowed.id,expectedPeRevision:revision});
  }
  return originalOpen(...args);
});
try {
  await assert.rejects(coding.enrollScopedProject({...selection,reallow:true}),/scoped recovery selection changed/);
  assert.ok(revokedWhileWriting);
  assert.deepEqual(await fs.readFile(storePath),oldStore);
} finally { hook.mock.restore(); }
const retry=await coding.scopedAccessControl({version:1,op:'allow',operationId:'retry-recovery',
  expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,path:project.realPath,kind:'exact-project',confirm:true});
const retrySelection=async()=>({...selection,locationId:retry.id,
  expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,reallow:true});
const pePath=path.join(root,'permissions/store.json');
const allowedPe=await fs.readFile(pePath);
const configPath=config.configFilePath(), configured=await fs.readFile(configPath);
assert.ok(configPath.startsWith(home+'/'));
const shadow=await fs.mkdtemp(path.join(home,'different-root-'));
let retargeted=false;
const redirect=mock.method(fs,'open',async (...args:Parameters<typeof fs.open>)=>{
  if (!retargeted && String(args[0]).startsWith(storePath+'.tmp-')) {
    retargeted=true;
    await fs.writeFile(configPath,JSON.stringify({...JSON.parse(configured.toString()),dataRoot:shadow}));
  }
  return originalOpen(...args);
});
try {
  await assert.rejects(coding.enrollScopedProject(await retrySelection()),/Scoped recovery root or reservation changed/);
  assert.ok(retargeted);
} finally {
  redirect.mock.restore();
  await fs.writeFile(configPath,configured);
}
assert.deepEqual(await fs.readFile(storePath),oldStore);
assert.deepEqual(await fs.readdir(shadow),[]);
const originalRename=fs.rename.bind(fs);
for (const stage of ['issue','final'] as const) {
  if (stage==='final') {
    // Recreate this exact fixture once to exercise the other interrupted handoff.
    await fs.writeFile(storePath,oldStore);
    await fs.writeFile(pePath,allowedPe);
  }
  let codingWrites=0, interrupted=false;
  const interrupt=mock.method(fs,'rename',async (...args:Parameters<typeof fs.rename>)=>{
    await originalRename(...args);
    const target=String(args[1]);
    if (target===storePath) codingWrites++;
    if (stage==='issue' && target===storePath && codingWrites===2) {
      // Custody is already closed, and the ordinary enrollment owner just
      // published its inert project record. Withdraw before the PE write.
      interrupted=true;
      await coding.scopedAccessControl({version:1,op:'revoke',locationId:retry.id,
        expectedPeRevision:(await coding.scopedAccessStatus()).peRevision});
    }
    if (stage==='final' && target===pePath && !interrupted) {
      // Simulate an interrupted caller immediately after the genuine PE grant
      // was committed and before ordinary enrollment writes the project ID.
      interrupted=true;
      throw Error('synthetic interruption after PE issuance');
    }
  });
  try {
    await assert.rejects(coding.enrollScopedProject(await retrySelection()),
      stage==='issue'?/stale scoped revision/:/synthetic interruption after PE issuance/);
    assert.ok(interrupted);
  } finally { interrupt.mock.restore(); }
  const partial=await coding.listStatus();
  const closed:BuildRun|undefined=partial.tasks.find(row=>row.id===taskId)?.build?.runs?.find(row=>row.id===old.id);
  assert.equal(closed?.state,'released');
  assert.equal(closed.result?.status,'unknown');
  const binding=(await coding.scopedAccessStatus()).bindings.find(row=>row.projectId===project.id)!;
  assert.equal(binding.revokedAt===null,stage==='final');
  assert.notEqual(partial.projects.find(row=>row.id===project.id)?.scopedBindingId,binding.id);
  assert.equal((await coding.getCodingBuildCatalog()).projects.find(row=>row.id===project.id)?.approvalScope,null);
  if (stage==='issue') {
    await assert.rejects(coding.getCodingBuildTaskPage(taskId),/authority unavailable/);
    await coding.scopedAccessControl({version:1,op:'allow',operationId:'return-after-withdrawal',
      expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,path:project.realPath,kind:'exact-project',confirm:true});
  } else {
    const page=await coding.getCodingBuildTaskPage(taskId);
    assert.equal(page.task?.status,'cancelled');
    assert.equal(page.runs.find(row=>row.id===old.id)?.result?.tests,undefined);
  }
  await assert.rejects(coding.mergeTask(taskId));
  const returned=await coding.enrollScopedProject(await retrySelection());
  assert.equal(returned.id,project.id);
}
const restored = await coding.getCodingBuildTaskPage(taskId);
assert.equal(restored.task?.status,'cancelled');
const released = restored.runs.find(row=>row.id===old.id);
assert.equal(released?.state,'released');
assert.equal(released.result?.status,'unknown');
assert.equal(released.result?.tests,undefined);
assert.equal(released.result?.stdout,'');
assert.equal(released.result?.stderr,'');
const stillRetained = await fs.stat(receipt);
assert.equal(stillRetained.ino, retained.ino);
assert.equal(stillRetained.size, retained.size);
assert.equal(await git(project.realPath,'rev-parse','HEAD'),base);
assert.equal(await git(project.realPath,'status','--porcelain'),'');
console.info('Historical revoked command released with outcome unknown and original receipt retained',old.id);
