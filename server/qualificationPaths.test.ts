// Synthetic path-plumbing test only: Python output is injected. This is NOT the
// genuine account/Python/backend proof, which requires the final package.
import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import os from 'node:os';

test('qualification selection isolates config and lifecycle markers; normal paths remain unchanged', async t => {
 const top=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'qualification-paths-')));
 const home=path.join(top,'home'),release=path.join(top,'releases','release'),config=path.join(home,'zeroos-qualification/.zeroos'),root=path.join(home,'zeroos-qualification/data');
 await fs.mkdir(config,{recursive:true});await fs.mkdir(root);await fs.mkdir(path.join(home,'.zeroos'));
 await fs.mkdir(path.join(release,'server'),{recursive:true});
 for(const dir of ['server','shared','src','scripts'])await fs.cp(new URL('../'+dir,import.meta.url),path.join(release,dir),{recursive:true});
 await fs.symlink(await fs.realpath(new URL('../node_modules',import.meta.url)),path.join(release,'node_modules'));
 await fs.writeFile(path.join(release,'package.json'),'{}');
 await fs.writeFile(path.join(release,'qualification-build.json'),'{}');
 await fs.writeFile(path.join(home,'.zeroos/config.json'),'ordinary sentinel');
 await fs.writeFile(path.join(home,'.zeroos/last-session.json'),'ordinary marker sentinel');
 await fs.writeFile(path.join(config,'config.json'),JSON.stringify({dataRoot:root,layoutVersion:1}));
 const before=process.env.HOME;process.env.HOME=home;
 t.after(async()=>{process.env.HOME=before;mock.restoreAll();await fs.rm(top,{recursive:true,force:true});});
 let selected:Record<string,unknown>={home,root,uid:process.getuid!(),configurationDirectory:config};
 mock.module('node:child_process',{namedExports:{execFile:()=>{throw Error('No process allowed');},exec:()=>{throw Error('No process allowed');},spawnSync:()=>{throw Error('No process allowed');},execFileSync:()=>JSON.stringify(selected),spawn:()=>{throw Error('No worker may start in path-only tests');}}});
 const load=(name:string, instance='')=>{
  const url=pathToFileURL(path.join(release,'server',name));
  if(instance)url.searchParams.set('test',instance);
  return import(url.href);
 };
 const selection=await load('qualification.ts');
 assert.equal(selection.qualificationWorkspaceParent(),home);
 selection.selectQualification();
 assert.equal(selection.qualificationWorkspaceParent(),path.dirname(config));
 assert.equal(selection.qualificationConfigurationDirectory(),config);
 assert.equal(selection.qualificationDataRoot(),root);
 assert.throws(()=>selection.qualificationConfigurationDirectory('/different-home'),/account changed/);
 assert.throws(()=>selection.qualificationWorkspaceParent('/different-home'),/account changed/);
 const cfg=await load('config.ts');assert.equal((await cfg.readConfig()).dataRoot,root);
 assert.equal(cfg.configFilePath(),path.join(config,'config.json'));
 await assert.rejects(cfg.writeConfig({dataRoot:top}),/root changes/);
 const state=await load('stateIntegrity.ts');await state.markSessionRunning();await state.markCleanShutdown();
 assert.equal(JSON.parse(await fs.readFile(path.join(config,'last-session.json'),'utf8')).state,'clean');
 assert.equal(await fs.readFile(path.join(home,'.zeroos/config.json'),'utf8'),'ordinary sentinel');
 assert.equal(await fs.readFile(path.join(home,'.zeroos/last-session.json'),'utf8'),'ordinary marker sentinel');
 // The new required-package selection has no qualification-build marker.
 // Losing its binding must never select the ordinary HOME/ZeroOS runtime.
 await fs.unlink(path.join(release,'qualification-build.json'));selection.selectQualification();
 assert.equal(selection.qualificationDataRoot(),null,'legacy fallback is unchanged');
 const identity=await load('identitySelection.ts');
 const embeddingOverride=process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR;
 delete process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR; // Exercise defaults, independent of safe-harness fixture override.
 t.after(()=>{if(embeddingOverride===undefined)delete process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR;else process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR=embeddingOverride;});
 const semantic=await load('semanticRecall.ts');
 const mlx=await load('mlxRuntime.ts'),dataRoot=await load('dataRoot.ts'),offline=await load('offlineRootTransition.ts');
 {
  // S5-A review F2 (C1), case "data root selected": a mapped release (ai-runtime.json) with a well-formed verified
  // interpreter still fails closed while no data root is selected. The production block below accepts the same
  // interpreter once the required root is selected.
  assert.equal(selection.qualificationDataRoot(),null);
  const key='ZEROOS_RELEASE_MLX_PYTHON', original=process.env[key];
  await fs.writeFile(path.join(release,'ai-runtime.json'),'{}');
  try {
   process.env[key]=path.join(top,'runtimes','mlx','a'.repeat(64),'Python Bin','python3.12');
   const unselected=await load('mlxRuntime.ts','unselected');
   assert.throws(()=>unselected.mainRuntimeDependencies(),{name:'RuntimePreflightError',code:'MLX_INTERPRETER_INCOMPATIBLE'});
  } finally {
   if(original===undefined)delete process.env[key];else process.env[key]=original;
   await fs.unlink(path.join(release,'ai-runtime.json'));
  }
 }
 // RB3 phone B1: written after the consumers load (an installed Identity release that is not yet selected refuses ~/.zeroos;
 // the product selects first, server/qualificationStartup.ts). Production carries its profile workspace (FROZEN v2).
 await fs.writeFile(path.join(release,'identity-build.json'),'{}');
 for(const scope of ['preview','production']) {
  const workspace=path.dirname(config),selectedRoot=scope==='production'?path.join(workspace,scope+'-runtime-root'):path.join(home,scope+'-runtime-root');await fs.mkdir(selectedRoot);
  const st=await fs.lstat(selectedRoot);
  selected={mode:'production-required',scope,home,root:selectedRoot,workspaceParent:scope==='production'?workspace:home,configurationDirectory:config,rootIdentity:[st.dev,st.ino],...(scope==='production'?{workspace:path.basename(workspace)}:{})};
  identity.selectRequiredIdentity();
  const requiredSelection=selected;
  await fs.writeFile(path.join(release,'qualification-build.json'),'{}');
  selected={home,root,uid:process.getuid!(),configurationDirectory:config};selection.selectQualification();
  selected=requiredSelection;
  assert.equal(selection.qualificationDataRoot(),selectedRoot,'F3 required root wins when both markers are present');
  await fs.unlink(path.join(release,'qualification-build.json'));selection.selectQualification();
  assert.equal(mlx.mainRuntimeDependencies()[0],path.join(selectedRoot,'runtime/mlx/bin/python'),'F2 actual main MLX consumer uses selected root');
  assert.equal(mlx.mainRuntimeInterpreter(),'data-root','X29 log token for the selected data root');
  if(scope==='production') {
   const key='ZEROOS_RELEASE_MLX_PYTHON', original: string|undefined=process.env[key];
   const interpreter=path.join(top,'runtimes','mlx','a'.repeat(64),'Python Bin','python3.12');
   await fs.writeFile(path.join(release,'ai-runtime.json'),'{}');
   try {
    process.env[key]=interpreter;
    const mapped=await load('mlxRuntime.ts','mapped');
    assert.equal(mapped.mainRuntimeDependencies()[0],interpreter);
    assert.equal(mapped.mainRuntimeInterpreter(),'release:aaaaaaaaaaaa/Python%20Bin/python3.12','X29 log token names the digest and the path inside it only');
    const observed: string[]=[];
    const worker=mapped.createAIRuntime({exists:()=>true,spawn:(command:string,args:readonly string[])=>{
     observed.push(command,...args);
     throw new Error('synthetic spawn blocked');
    }});
    await assert.rejects(worker.startAIRuntime(),/MLX worker could not be started/);
    assert.equal(observed[0],'/usr/bin/sandbox-exec');
    assert.match(observed[2],/\(deny network\*\)/);
    assert.equal(observed[3],interpreter);
    process.env[key]='/foreign/python';
    const foreign=await load('mlxRuntime.ts','foreign');
    assert.throws(()=>foreign.mainRuntimeDependencies(),{code:'MLX_INTERPRETER_INCOMPATIBLE'});
    // S5-A review F2 (C1), case "ai-runtime.json present": the same valid interpreter in a release whose ai-runtime.json
    // was deleted fails closed; it is never accepted for an unmapped release.
    process.env[key]=interpreter;
    const unmapped=await load('mlxRuntime.ts','descriptor-deleted');
    await fs.rename(path.join(release,'ai-runtime.json'),path.join(release,'ai-runtime.json.deleted'));
    try {
     assert.throws(()=>unmapped.mainRuntimeDependencies(),{name:'RuntimePreflightError',code:'MLX_INTERPRETER_INCOMPATIBLE'});
    } finally {
     await fs.rename(path.join(release,'ai-runtime.json.deleted'),path.join(release,'ai-runtime.json'));
    }
    assert.equal(unmapped.mainRuntimeDependencies()[0],interpreter,'the same instance accepts it again once ai-runtime.json is back');
    // X20 (F3): a mapped release (ai-runtime.json) whose launcher did not pass the verified interpreter refuses;
    // it never falls back to the old <data root>/runtime/mlx interpreter.
    delete process.env[key];
    const unbound=await load('mlxRuntime.ts','unbound');
    assert.throws(()=>unbound.mainRuntimeDependencies(),{name:'RuntimePreflightError',code:'MLX_RELEASE_RUNTIME_MISSING',message:/Reinstall zeroOS on this computer/});
   } finally {
    if(original===undefined)delete process.env[key];else process.env[key]=original;
   }
  }
  assert.equal((await dataRoot.create(selectedRoot)).ok,true);
  const sentinel=path.join(selectedRoot,'conversations','sentinel.txt');await fs.writeFile(sentinel,'synthetic retained content');
  const destination=path.join(home,scope+'-move-target');let writes=0,prepared=0,approved=0;
  const authority={home,repository:release,readConfig:async()=>({dataRoot:selectedRoot,layoutVersion:1}),writeConfig:async()=>{writes++;throw Error('No configuration publication expected');}};
  const move=await offline.runRetiredRootChange({action:'move',from:selectedRoot,to:destination},()=>{approved++;},{authority,prepareMutation:async()=>{prepared++;}});
  assert.equal(move.ok,false,'F1 required-root Move refuses even with an empty runtime');
  assert.equal(move.error.code,'MOVE_RUNTIME_DEPENDENCY');assert.equal(writes,0);assert.equal(prepared,1);assert.equal(approved,1);
  assert.equal(await fs.readFile(sentinel,'utf8'),'synthetic retained content');
  assert.equal((await authority.readConfig()).dataRoot,selectedRoot);
  await assert.rejects(fs.stat(destination));await assert.rejects(fs.stat(path.join(selectedRoot,'runtime')));

  assert.equal(selection.qualificationDataRoot(),selectedRoot,'required package owns runtime default');
  const mappedMarker=path.join(release,'ai-runtime.json');
  if(scope==='production') {
   // 205 S6 (docs/architecture-gates/2026-12-07-205-recall-e5.md D1, D2, D8): ai-runtime.json (written above) maps this
   // release, so Recall takes the release route: the model only from the release folder (the override is ignored) and the
   // interpreter only from the shared resolver. This module instance was loaded without a verified interpreter, so it
   // refuses; it never falls back to the selected root's runtime.
   const pin=await load('semanticExecution.ts');
   const shipped=path.join(release,'models','recall',pin.SEMANTIC_MODEL_DIRECTORY);
   assert.equal(semantic.semanticModelPath(),shipped,'mapped release: the built-in Recall model folder');
   process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR=path.join(home,'explicit-synthetic-model');
   assert.equal(semantic.semanticModelPath(),shipped,'mapped release: the model override is ignored');
   delete process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR;
   assert.throws(()=>semantic.semanticRuntimeDependencies(),{name:'RuntimePreflightError',code:'MLX_RELEASE_RUNTIME_MISSING'},'mapped release: no data-root interpreter fallback');
   // The assertions below exercise the development route (D3, unchanged): the release is unmapped for them, then mapped again.
   await fs.rename(mappedMarker,mappedMarker+'.unmapped');
  }
  // Development route (no ai-runtime.json): the selected root owns the Recall runtime and model defaults.
  assert.equal(semantic.semanticRuntimeDependencies()[0],path.join(selectedRoot,'runtime/mlx/bin/python'));
  assert.ok(semantic.semanticModelPath().startsWith(path.join(selectedRoot,'models/recall')+path.sep));
  process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR=path.join(home,'explicit-synthetic-model');
  assert.equal(semantic.semanticModelPath(),path.join(home,'explicit-synthetic-model'),'explicit model policy is unchanged');
  assert.equal(semantic.semanticRuntimeDependencies()[0],path.join(selectedRoot,'runtime/mlx/bin/python'),'model override cannot change selected runtime root');
  delete process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR;
  if(scope==='production')await fs.rename(mappedMarker+'.unmapped',mappedMarker);
  await fs.rename(selectedRoot,selectedRoot+'-retained');
  assert.throws(()=>selection.qualificationDataRoot(),/root directory binding changed/,'stale root must not fall back');
  assert.throws(()=>mlx.mainRuntimeDependencies(),/root directory binding changed/,'F2 actual MLX consumer refuses stale root');
 }
});
