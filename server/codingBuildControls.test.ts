import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {coding,config,fixture,fs,path,git,responses,calls,home,sessions} from './codingBuild.fixture.js';

after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});

test('created Build project uses existing grant then Apply saves exactly one local version and permits next Build',async()=>{
 const f=await fixture();
 const project=await coding.createCodingBuildProject({destination:home,name:'owner-project'});
 assert.deepEqual(project.allowedRoots,['app']);assert.ok(project.buildCreated);
 assert.equal(await git(project.realPath,'rev-list','--count','HEAD'),'1');
 responses.push({action:'CREATE',path:'app/new.txt',text:'new\n'},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:project.id,prompt:'Build approved created project'});
 assert.equal(task.status,'review_ready');
 await coding.reviewTask(task.id,'approve','',task.binding!.digest);
 const merged=await coding.mergeTask(task.id,task.binding!.digest);
 assert.equal(merged.status,'merged');assert.ok(merged.savedVersion);
 assert.equal(await git(project.realPath,'rev-list','--count','HEAD'),'2');
 assert.equal(await git(project.realPath,'status','--porcelain'),'');
 await assert.rejects(coding.mergeTask(task.id,task.binding!.digest),/repeated/);
 responses.push({action:'WRITE',path:'app/new.txt',text:'next\n'},{action:'FINAL',summary:'next'});
 assert.equal((await coding.createCodingBuildTask({projectId:project.id,prompt:'Build next ordinary candidate'})).status,'review_ready');
 assert.equal(await git(f.repo,'status','--porcelain'),'');
});

test('imported Apply preserves no-auto-commit and unconfirmed project creation cannot overwrite',async()=>{
 const f=await fixture();const base=await git(f.repo,'rev-parse','HEAD');
 responses.push({action:'CREATE',path:'src/new.txt',text:'imported\n'},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build imported candidate'});
 await coding.reviewTask(task.id,'approve','',task.binding!.digest);await coding.mergeTask(task.id,task.binding!.digest);
 assert.equal(await git(f.repo,'rev-parse','HEAD'),base);
 assert.equal(await fs.readFile(path.join(f.repo,'src/new.txt'),'utf8'),'imported\n');
 const before=(await coding.listStatus()).projects.length;
 await assert.rejects(coding.createCodingBuildProject({destination:path.dirname(f.repo),name:path.basename(f.repo)}));
 assert.equal((await coding.listStatus()).projects.length,before);
});

test('crashed task explicit disposition preserves Runtime/history; Continue seeds fresh isolated task without replay',async()=>{
 const child=spawn(process.execPath,['--experimental-test-module-mocks','--import','tsx',path.join(import.meta.dirname,'codingBuildCrash.worker.ts')],{stdio:['ignore','pipe','pipe'],env:{...process.env,ZEROOS_BUILD_FIXTURE_HOME:home}});
 const closed=once(child,'close');let text='';let errors='';child.stderr.on('data',b=>{errors+=String(b);});
 let childHome:string|undefined;
 try {
  const info=await new Promise<{root:string;repo:string;id:string}>((resolve,reject)=>{
   const timer=setTimeout(()=>reject(new Error('crash fixture timeout '+errors)),20000);
   child.stdout.on('data',b=>{text+=String(b);const line=text.split('\n').find(s=>s.startsWith('{'));if(line){clearTimeout(timer);resolve(JSON.parse(line));}});child.once('error',reject);
  });
  child.kill('SIGKILL');await closed;childHome=path.dirname(info.root);
  await config.writeConfig({dataRoot:info.root,layoutVersion:1});
  const old=(await coding.listStatus()).tasks.find(t=>t.id===info.id)!;
  const runtimeFile=path.join(info.root,sessions.agentSessionFile);
  const runtimeBefore=await fs.readFile(runtimeFile,'utf8');
  await assert.rejects(coding.disposeInterruptedBuildTask(info.id,false),/confirmation/);
  const disposed=await coding.disposeInterruptedBuildTask(info.id,true);
  assert.equal(disposed.status,'failed');assert.ok(disposed.interruption);
  assert.deepEqual(disposed.build,old.build);assert.equal(await fs.readFile(runtimeFile,'utf8'),runtimeBefore);
  const predecessor=JSON.stringify(disposed);calls.length=0;responses.length=0;
  responses.push({action:'READ',path:'src/crash.txt'},{action:'CREATE',path:'src/continued.txt',text:'fresh\n'},{action:'FINAL',summary:'continued'});
  const next=await coding.continueCodingBuildTask(info.id,{prompt:'Continue verified retained work'},false);
  assert.equal(next.status,'review_ready',JSON.stringify(next.error));assert.equal(next.continuedFrom!.taskId,info.id);
  assert.notEqual(next.worktreePath,old.worktreePath);assert.equal(calls.length,3);
  assert.ok(calls[1].at(-1)!.content.includes('confirmed before crash'));
  assert.equal(await fs.readFile(path.join(next.worktreePath!,'src/crash.txt'),'utf8'),'confirmed before crash\n');
  assert.equal(JSON.stringify((await coding.listStatus()).tasks.find(t=>t.id===info.id)),predecessor);
  assert.equal(await git(info.repo,'status','--porcelain'),'');
  const history=(await sessions.validateAgentSessions(info.root))!.sessions;
  assert.equal(history.length,2);assert.notEqual(history[0].incarnation,history[1].incarnation);
 }finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');await closed;if(childHome && childHome!==home)await fs.rm(childHome,{recursive:true,force:true});}
});
